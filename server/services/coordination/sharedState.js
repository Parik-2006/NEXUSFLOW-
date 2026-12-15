/**
 * server/services/coordination/sharedState.js — NEXUSFLOW Phase 5 (Tasks 4–6)
 *
 * MongoDB-backed coordination primitives shared by every backend instance.
 * No Redis or other paid infrastructure: the application's existing MongoDB
 * deployment is the coordination store.
 *
 * Design rules
 *  - Every decision is ONE atomic single-document update (aggregation-pipeline
 *    update with upsert) — never read-then-write — so concurrent requests on
 *    different instances cannot both pass a limit.
 *  - Time comparisons use the database clock ($$NOW), so instance clock skew
 *    cannot widen or shrink a window.
 *  - Expiry is enforced at query time; TTL indexes only reclaim storage.
 *  - Keys are SHA-256 hashed: no raw e-mail addresses, IPs, tokens or prompts
 *    are stored in coordination records.
 *  - Storage is bounded: window arrays never exceed `max` entries, lease arrays
 *    never exceed `max` slots, and every document carries an expiry.
 *  - When the store is unreachable the primitives THROW CoordinationUnavailable;
 *    callers fail closed (authentication answers 503; AI answers "unavailable").
 */
import crypto from "node:crypto";
import mongoose from "mongoose";

export class CoordinationUnavailableError extends Error {
  constructor(message = "Shared coordination store unavailable.") {
    super(message);
    this.name = "CoordinationUnavailableError";
    this.code = "COORDINATION_UNAVAILABLE";
  }
}

/** "mongo" (default: correct for one or many instances) or "memory" (single instance only). */
export function coordinationMode(env = process.env) {
  return String(env.COORDINATION_STORE || "mongo").toLowerCase() === "memory" ? "memory" : "mongo";
}

export const hashKey = (raw) => crypto.createHash("sha256").update(String(raw)).digest("hex").slice(0, 40);
export const newToken = () => crypto.randomBytes(16).toString("hex");

const COLLECTIONS = {
  windows: "coord_windows",
  leases: "coord_leases",
  breakers: "coord_breakers",
  cache: "coord_ai_cache",
  epochs: "coord_ai_epochs",
  inflight: "coord_ai_inflight",
};
export const COORDINATION_COLLECTIONS = Object.freeze({ ...COLLECTIONS });

let indexesReady = null;
function db() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) throw new CoordinationUnavailableError();
  return mongoose.connection.db;
}
function col(name) {
  const d = db();
  if (!indexesReady) {
    // Background, best-effort (startup also awaits ensureCoordinationIndexes):
    // never an unhandled rejection; retried on next use after a failure.
    indexesReady = ensureCoordinationIndexes(d).catch(() => { indexesReady = null; });
  }
  return d.collection(COLLECTIONS[name]);
}

/**
 * Coordination index contract — the single source of truth, also used by
 * scripts/migrations/phase5IndexMigration.js. TTL indexes reclaim storage only;
 * expiry is always re-checked in queries.
 */
const TTL = { expireAfterSeconds: 0, name: "ttl_expiresAt" };
export const COORDINATION_INDEXES = Object.freeze([
  { collection: COLLECTIONS.windows, key: { expiresAt: 1 }, options: TTL },
  { collection: COLLECTIONS.leases, key: { expiresAt: 1 }, options: TTL },
  { collection: COLLECTIONS.breakers, key: { expiresAt: 1 }, options: TTL },
  { collection: COLLECTIONS.cache, key: { expiresAt: 1 }, options: TTL },
  { collection: COLLECTIONS.cache, key: { teamId: 1 }, options: { name: "teamId_1" } },
  { collection: COLLECTIONS.inflight, key: { expiresAt: 1 }, options: TTL },
].map((s) => Object.freeze(s)));

const BEHAVIOUR = ["unique", "sparse", "expireAfterSeconds", "partialFilterExpression"];
const norm = (o, v) => (o === "unique" || o === "sparse" ? Boolean(v) : JSON.stringify(v ?? null));
/**
 * An existing index satisfies a spec when key and behavioural options match,
 * whatever its name: e.g. "expiresAt_1" built by the Phase 5 migration before
 * 2026-12-16 is equivalent to "ttl_expiresAt". Same key with different options
 * is NOT equivalent, so createIndex still fails loudly (IndexOptionsConflict).
 */
export function indexSatisfies(existing, spec) {
  if (JSON.stringify(existing.key) !== JSON.stringify(spec.key)) return false;
  return BEHAVIOUR.every((o) => norm(o, existing[o]) === norm(o, spec.options[o]));
}

export async function ensureCoordinationIndexes(d = db()) {
  const byCollection = new Map();
  for (const s of COORDINATION_INDEXES) byCollection.set(s.collection, [...(byCollection.get(s.collection) || []), s]);
  await Promise.all([...byCollection].map(async ([name, specs]) => {
    const c = d.collection(name);
    const have = await c.indexes().catch((err) => { if (err?.code === 26) return []; throw err; }); // 26 = NamespaceNotFound
    for (const s of specs) {
      if (!have.some((i) => indexSatisfies(i, s))) await c.createIndex(s.key, s.options);
    }
  }));
}

const isDup = (err) => err?.code === 11000;
async function withStore(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CoordinationUnavailableError) throw err;
    if (isDup(err)) throw err;
    // Network / selection / not-primary errors: the store is unavailable.
    if (/Mongo(Network|ServerSelection|NotConnected|Topology)|ECONNREFUSED|not primary|connection/i.test(`${err?.name} ${err?.message}`)) {
      throw new CoordinationUnavailableError();
    }
    throw err;
  }
}
/** Retry an upsert once per concurrent-insert race (E11000 on _id). */
async function upsertRetry(fn, tries = 4) {
  for (let i = 0; ; i++) {
    try { return await withStore(fn); } catch (err) { if (!isDup(err) || i >= tries - 1) throw err; }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Sliding-window counters (Task 4: authentication; Task 5: AI quotas)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * consumeWindow(key, { windowMs, max, id? }) — atomically drop expired hits and
 * record a new one only if fewer than `max` remain.
 * → { allowed, retryAfterMs, id }   (`id` lets the caller refund this hit)
 */
export async function consumeWindow(rawKey, { windowMs, max, id = newToken() }) {
  const _id = hashKey(rawKey);
  const live = { $filter: { input: { $ifNull: ["$hits", []] }, as: "h", cond: { $gt: ["$$h.t", { $subtract: ["$$NOW", windowMs] }] } } };
  const doc = await upsertRetry(() => col("windows").findOneAndUpdate(
    { _id },
    [
      { $set: { hits: live } },
      { $set: { lastAllowed: { $lt: [{ $size: "$hits" }, max] }, now: "$$NOW" } },
      { $set: {
        hits: { $cond: ["$lastAllowed", { $concatArrays: ["$hits", [{ t: "$$NOW", id }]] }, "$hits"] },
        expiresAt: { $add: ["$$NOW", windowMs] },
      } },
    ],
    { upsert: true, returnDocument: "after", projection: { hits: 1, lastAllowed: 1, now: 1 } },
  ));
  const value = doc; // driver 6: findOneAndUpdate resolves to the document
  if (value.lastAllowed) return { allowed: true, retryAfterMs: 0, id };
  const oldest = value.hits?.[0]?.t ? new Date(value.hits[0].t).getTime() : value.now.getTime();
  return { allowed: false, retryAfterMs: Math.max(1, oldest + windowMs - new Date(value.now).getTime()), id: null };
}

/** Remove one recorded hit (e.g. a multi-limit acquisition failed later). */
export async function refundWindow(rawKey, id) {
  if (!id) return;
  await withStore(() => col("windows").updateOne({ _id: hashKey(rawKey) }, { $pull: { hits: { id } } }));
}

/** Forget a key (e.g. successful login clears its failure counter). */
export async function resetWindow(rawKey) {
  await withStore(() => col("windows").deleteOne({ _id: hashKey(rawKey) }));
}

// ─────────────────────────────────────────────────────────────────────────────
// Concurrency leases (Task 5): bounded slots with owner tokens and expiry
// ─────────────────────────────────────────────────────────────────────────────
/**
 * acquireLease(key, { max, ttlMs }) → token | null
 * Expired slots (crashed owners) are reclaimed atomically inside the same update.
 */
export async function acquireLease(rawKey, { max, ttlMs }) {
  const _id = hashKey(rawKey);
  const token = newToken();
  const live = { $filter: { input: { $ifNull: ["$slots", []] }, as: "s", cond: { $gt: ["$$s.expiresAt", "$$NOW"] } } };
  const doc = await upsertRetry(() => col("leases").findOneAndUpdate(
    { _id },
    [
      { $set: { slots: live } },
      { $set: { granted: { $lt: [{ $size: "$slots" }, max] } } },
      { $set: {
        slots: { $cond: ["$granted", { $concatArrays: ["$slots", [{ token, expiresAt: { $add: ["$$NOW", ttlMs] } }]] }, "$slots"] },
        expiresAt: { $add: ["$$NOW", ttlMs] },
      } },
    ],
    { upsert: true, returnDocument: "after", projection: { granted: 1 } },
  ));
  return doc?.granted ? token : null;
}

/** Release only the caller's own slot: a stale owner can never free another request's lease. */
export async function releaseLease(rawKey, token) {
  if (!token) return false;
  const r = await withStore(() => col("leases").updateOne({ _id: hashKey(rawKey) }, { $pull: { slots: { token } } }));
  return r.modifiedCount === 1;
}

export async function activeLeaseCount(rawKey) {
  const doc = await withStore(() => col("leases").aggregate([
    { $match: { _id: hashKey(rawKey) } },
    { $project: { n: { $size: { $filter: { input: "$slots", as: "s", cond: { $gt: ["$$s.expiresAt", "$$NOW"] } } } } } },
  ]).toArray());
  return doc[0]?.n ?? 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared circuit breakers (Task 5)
// ─────────────────────────────────────────────────────────────────────────────
const BLOCKING = ["CIRCUIT_OPEN", "RATE_LIMITED", "DISABLED"];
const RETENTION_MS = 24 * 3600_000;

/**
 * Mirrors CircuitBreakerRegistry semantics with shared state:
 *  HEALTHY/DEGRADED → allowed; OPEN/RATE_LIMITED/DISABLED until openUntil;
 *  then exactly ONE instance wins the conditional OPEN→HALF_OPEN transition
 *  and receives a probe token; a crashed probe expires after probeTtlMs.
 * DISABLED (bad credentials, payment required, retired model) expires after
 * disabledMs so a fixed configuration recovers without a cluster-wide restart.
 */
export class SharedCircuitBreakers {
  constructor({ failureThreshold = 3, cooldownMs = 60_000, disabledMs = 3600_000, probeTtlMs = 60_000 } = {}) {
    Object.assign(this, { failureThreshold, cooldownMs, disabledMs, probeTtlMs });
  }

  async acquire(key) {
    const _id = hashKey(`breaker:${key}`);
    const c = col("breakers");
    const cur = await withStore(() => c.aggregate([
      { $match: { _id } },
      { $project: { state: 1, openUntil: 1, probeToken: 1, probeExpiresAt: 1, now: "$$NOW" } },
    ]).toArray());
    const s = cur[0];
    if (!s || s.state === "HEALTHY" || s.state === "DEGRADED") return { allowed: true, state: s?.state || "HEALTHY" };
    const now = s.now.getTime();
    if (BLOCKING.includes(s.state) && s.openUntil && s.openUntil.getTime() > now) {
      return { allowed: false, state: s.state, retryAt: s.state === "DISABLED" ? null : s.openUntil.getTime() };
    }
    // Cooldown elapsed (or HALF_OPEN with an expired/released probe): race for the single probe.
    const token = newToken();
    const r = await withStore(() => c.updateOne(
      { _id, $expr: { $or: [
        { $and: [{ $in: ["$state", BLOCKING] }, { $lte: ["$openUntil", "$$NOW"] }] },
        { $and: [{ $eq: ["$state", "HALF_OPEN"] }, { $lte: ["$probeExpiresAt", "$$NOW"] }] },
      ] } },
      [{ $set: { state: "HALF_OPEN", probeToken: token, probeExpiresAt: { $add: ["$$NOW", this.probeTtlMs] }, expiresAt: { $add: ["$$NOW", RETENTION_MS] } } }],
    ));
    if (r.modifiedCount === 1) return { allowed: true, state: "HALF_OPEN", probe: true, token };
    return { allowed: false, state: "HALF_OPEN", retryAt: null };
  }

  async success(key) {
    await withStore(() => col("breakers").updateOne(
      { _id: hashKey(`breaker:${key}`) },
      [{ $set: { state: "HEALTHY", failures: 0, openUntil: null, probeToken: null, probeExpiresAt: null, lastSuccessAt: "$$NOW", expiresAt: { $add: ["$$NOW", RETENTION_MS] } } }],
      { upsert: true },
    ));
  }

  /** Release a probe slot without an outcome (cancel / deadline). Only the probe owner may release. */
  async release(key, token) {
    if (!token) return;
    await withStore(() => col("breakers").updateOne(
      { _id: hashKey(`breaker:${key}`), probeToken: token },
      { $set: { probeToken: null, probeExpiresAt: new Date(0) } },
    ));
  }

  async failure(key, err) {
    const kind = err?.kind;
    let set;
    if (["AUTH", "PERMISSION", "POLICY", "MODEL_UNAVAILABLE"].includes(kind)) {
      set = { state: "DISABLED", openUntil: { $add: ["$$NOW", this.disabledMs] } };
    } else if (kind === "RATE_LIMIT" || kind === "QUOTA_EXHAUSTED") {
      const ms = err.retryAfterMs ?? (kind === "QUOTA_EXHAUSTED" ? 10 * this.cooldownMs : this.cooldownMs);
      set = { state: "RATE_LIMITED", openUntil: { $add: ["$$NOW", ms] } };
    } else {
      const failures = { $add: [{ $ifNull: ["$failures", 0] }, 1] };
      const open = { $or: [{ $eq: ["$state", "HALF_OPEN"] }, { $gte: [failures, this.failureThreshold] }] };
      set = {
        failures,
        state: { $cond: [open, "CIRCUIT_OPEN", "DEGRADED"] },
        openUntil: { $cond: [open, { $add: ["$$NOW", this.cooldownMs] }, null] },
      };
    }
    await upsertRetry(() => col("breakers").updateOne(
      { _id: hashKey(`breaker:${key}`) },
      [{ $set: { ...set, probeToken: null, probeExpiresAt: null, expiresAt: { $add: ["$$NOW", RETENTION_MS] } } }],
      { upsert: true },
    ));
  }

  async snapshot(keys) {
    const ids = new Map(keys.map((k) => [hashKey(`breaker:${k}`), k]));
    const docs = await withStore(() => col("breakers").find({ _id: { $in: [...ids.keys()] } }).toArray());
    return Object.fromEntries(docs.map((d) => [ids.get(d._id), { state: d.state, failures: d.failures ?? 0, openUntil: d.openUntil ? d.openUntil.getTime() : null }]));
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared AI cache, workspace epochs and in-flight leases (Task 6)
// ─────────────────────────────────────────────────────────────────────────────
export const CACHE_MAX_VALUE_BYTES = 64 * 1024;

export async function workspaceEpoch(teamId) {
  const d = await withStore(() => col("epochs").findOne({ _id: String(teamId ?? "-") }, { projection: { epoch: 1 } }));
  return d?.epoch ?? 0;
}
/** Revision-based invalidation: bumping the epoch makes every older key unreachable on every instance. */
export async function bumpWorkspaceEpoch(teamId) {
  const t = String(teamId ?? "-");
  await upsertRetry(() => col("epochs").updateOne({ _id: t }, { $inc: { epoch: 1 } }, { upsert: true }));
  await withStore(() => col("cache").deleteMany({ teamId: t })); // best-effort storage reclamation
}

export async function cacheGet(key) {
  const d = await withStore(() => col("cache").findOne({ _id: key, $expr: { $gt: ["$expiresAt", "$$NOW"] } }, { projection: { value: 1 } }));
  return d?.value ?? null;
}

/**
 * cacheSet — stores only the validated result (never the prompt). Values larger
 * than CACHE_MAX_VALUE_BYTES are not cached. `ownerToken` (optional) must still
 * hold the in-flight lease, so a stale owner whose lease was taken over cannot
 * overwrite the newer owner's result.
 */
export async function cacheSet(key, value, { teamId, ttlMs, ownerToken = null }) {
  const bytes = Buffer.byteLength(JSON.stringify(value));
  if (bytes > CACHE_MAX_VALUE_BYTES) return false;
  if (ownerToken) {
    const held = await withStore(() => col("inflight").findOne({ _id: key, token: ownerToken }, { projection: { _id: 1 } }));
    if (!held) return false;
  }
  await upsertRetry(() => col("cache").updateOne(
    { _id: key },
    [{ $set: { value: { $literal: value }, teamId: String(teamId ?? "-"), expiresAt: { $add: ["$$NOW", ttlMs] } } }],
    { upsert: true },
  ));
  return true;
}

/** acquireInflight(key, ttlMs) → token | null (expired owners are taken over atomically). */
export async function acquireInflight(key, ttlMs) {
  const token = newToken();
  // One atomic upsert: take ownership only if there is no owner or the owner's lease expired.
  const take = { $or: [{ $not: ["$expiresAt"] }, { $lte: ["$expiresAt", "$$NOW"] }] };
  const doc = await upsertRetry(() => col("inflight").findOneAndUpdate(
    { _id: key },
    [
      { $set: { _take: take } },
      { $set: {
        token: { $cond: ["$_take", token, "$token"] },
        expiresAt: { $cond: ["$_take", { $add: ["$$NOW", ttlMs] }, "$expiresAt"] },
      } },
      { $unset: "_take" },
    ],
    { upsert: true, returnDocument: "after", projection: { token: 1 } },
  ));
  return doc?.token === token ? token : null;
}
export async function releaseInflight(key, token) {
  if (!token) return;
  await withStore(() => col("inflight").deleteOne({ _id: key, token }));
}
export async function inflightActive(key) {
  const d = await withStore(() => col("inflight").findOne({ _id: key, $expr: { $gt: ["$expiresAt", "$$NOW"] } }, { projection: { _id: 1 } }));
  return Boolean(d);
}

/** Test / operator helper: clear every coordination collection (never used at runtime). */
export async function clearCoordinationState() {
  if (mongoose.connection.readyState !== 1) return;
  const d = mongoose.connection.db;
  await Promise.all(Object.values(COLLECTIONS).map((n) => d.collection(n).deleteMany({})));
}
