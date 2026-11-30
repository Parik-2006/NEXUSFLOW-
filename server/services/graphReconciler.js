/**
 * server/services/graphReconciler.js — NEXUSFLOW Phase 5.1 (Task 7)
 *
 * Durable, bounded eventual consistency for the derived task-graph fields
 * (dependencyCount, dependentCount, priorityScore) across backend instances.
 *
 * State per workspace (collection coord_graph_state, MongoDB, no paid queue):
 *   { _id: teamId, revision, reconciledRevision, reconciledAt, leaseToken, leaseUntil }
 *
 *  1. Every recompute request increments `revision` FIRST (durable pending work).
 *  2. One worker per workspace holds a lease (owner token + expiry). It loops
 *     "read revision r → recompute → CAS reconciledRevision = r (only while it
 *     still owns the lease)" until reconciledRevision ≥ revision.
 *  3. A periodic reconciler (every GRAPH_RECONCILE_INTERVAL_MS, default 60 s)
 *     re-runs dirty workspaces and expired leases (crashed workers), and also
 *     marks dirty any workspace whose tasks were modified after the previous
 *     sweep (`updatedAt`) — this covers a process crash between a mutation's
 *     commit and its recompute request.
 *
 * Guarantee: after the last graph mutation, derived fields converge within one
 * recompute (normally immediately) or, after a crash, within roughly one
 * reconcile interval + lease TTL — without any further mutation. Readers can
 * check `getGraphConsistency(teamId)` (exposed by the dependency-graph API).
 * This is eventual, not strong, consistency.
 */
import crypto from "node:crypto";
import mongoose from "mongoose";

const COLLECTION = "coord_graph_state";
const num = (v, d, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
export const graphConfig = () => ({
  leaseMs: num(process.env.GRAPH_LEASE_MS, 60_000, 1_000, 600_000),
  intervalMs: num(process.env.GRAPH_RECONCILE_INTERVAL_MS, 60_000, 500, 3_600_000),
  maxLoops: 5,
});

const col = () => {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return null;
  return mongoose.connection.db.collection(COLLECTION);
};
const tid = (teamId) => String(teamId);

/** Durable "graph changed" marker. Returns the new revision (or null without a DB). */
export async function markGraphDirty(teamId) {
  const c = col();
  if (!c) return null;
  const doc = await c.findOneAndUpdate(
    { _id: tid(teamId) },
    { $inc: { revision: 1 }, $setOnInsert: { reconciledRevision: 0, leaseToken: null, leaseUntil: new Date(0) } },
    { upsert: true, returnDocument: "after" },
  );
  return doc?.revision ?? null;
}

async function acquireLease(teamId) {
  const c = col();
  const token = crypto.randomUUID();
  const { leaseMs } = graphConfig();
  const doc = await c.findOneAndUpdate(
    { _id: tid(teamId), $expr: { $lte: ["$leaseUntil", "$$NOW"] } },
    [{ $set: { leaseToken: token, leaseUntil: { $add: ["$$NOW", leaseMs] } } }],
    { returnDocument: "after" },
  );
  return doc?.leaseToken === token ? token : null;
}
/** Fencing check: is this worker still the lease owner? */
async function stillOwner(teamId, token) {
  const doc = await col().findOne({ _id: tid(teamId), leaseToken: token, $expr: { $gt: ["$leaseUntil", "$$NOW"] } }, { projection: { _id: 1 } });
  return Boolean(doc);
}
async function releaseLease(teamId, token) {
  await col().updateOne({ _id: tid(teamId), leaseToken: token }, { $set: { leaseToken: null, leaseUntil: new Date(0) } });
}

/**
 * runReconcile(teamId, recompute) — recompute(teamId, { fence }) is the
 * graph recompute pass. Returns { ran, reconciledRevision, loops } or
 * { ran: false, reason } when another worker owns the workspace.
 */
export async function runReconcile(teamId, recompute) {
  const c = col();
  if (!c) return { ran: false, reason: "no_database" };
  const token = await acquireLease(teamId);
  if (!token) return { ran: false, reason: "leased_elsewhere" };
  try {
    let result = null;
    for (let loop = 1; loop <= graphConfig().maxLoops; loop++) {
      const state = await c.findOne({ _id: tid(teamId) });
      const target = state?.revision ?? 0;
      result = await recompute(teamId, { fence: () => stillOwner(teamId, token) });
      // CAS: only the current owner may advance, and never backwards.
      await c.updateOne(
        { _id: tid(teamId), leaseToken: token, reconciledRevision: { $lt: target } },
        [{ $set: { reconciledRevision: target, reconciledAt: "$$NOW", leaseUntil: { $add: ["$$NOW", graphConfig().leaseMs] } } }],
      );
      const after = await c.findOne({ _id: tid(teamId) }, { projection: { revision: 1, reconciledRevision: 1, leaseToken: 1 } });
      if (after?.leaseToken !== token) return { ran: true, stale: true, loops: loop, result }; // lost the lease: newer owner continues
      if ((after?.reconciledRevision ?? 0) >= (after?.revision ?? 0)) return { ran: true, reconciledRevision: after.reconciledRevision, loops: loop, result };
    }
    return { ran: true, loops: graphConfig().maxLoops, pending: true, result }; // reconciler finishes the rest
  } finally {
    await releaseLease(teamId, token).catch(() => {});
  }
}

export async function getGraphConsistency(teamId) {
  const c = col();
  if (!c) return { consistent: null, reason: "no_database" };
  const s = await c.findOne({ _id: tid(teamId) }, { projection: { revision: 1, reconciledRevision: 1, reconciledAt: 1 } });
  if (!s) return { consistent: true, revision: 0, reconciledRevision: 0 };
  return { consistent: (s.reconciledRevision ?? 0) >= (s.revision ?? 0), revision: s.revision ?? 0, reconciledRevision: s.reconciledRevision ?? 0, reconciledAt: s.reconciledAt ?? null };
}

/**
 * One reconciliation sweep: (a) workspaces whose tasks changed since the last
 * sweep are marked dirty (crash-gap coverage), (b) every dirty workspace whose
 * lease is free or expired is reconciled. Bounded per sweep.
 */
let lastSweepAt = null;
export async function reconcileSweep(recompute, { limit = 50 } = {}) {
  const c = col();
  if (!c) return { swept: 0 };
  const since = lastSweepAt;
  const sweepStart = new Date();
  if (since) {
    const Task = mongoose.models.Task;
    if (Task) {
      const touched = await Task.collection.distinct("teamId", { updatedAt: { $gt: since } });
      for (const t of touched.slice(0, limit)) {
        const s = await c.findOne({ _id: tid(t) }, { projection: { reconciledAt: 1 } });
        if (!s?.reconciledAt || s.reconciledAt < sweepStart) await markGraphDirty(t);
      }
    }
  }
  lastSweepAt = new Date(sweepStart.getTime() - 1_000); // small overlap; marking is idempotent
  const dirty = await c.find({ $expr: { $and: [{ $lt: ["$reconciledRevision", "$revision"] }, { $lte: ["$leaseUntil", "$$NOW"] }] } }).limit(limit).toArray();
  let swept = 0;
  for (const d of dirty) {
    const r = await runReconcile(d._id, recompute).catch(() => null);
    if (r?.ran) swept++;
  }
  return { swept, dirty: dirty.length };
}

let timer = null;
export function startGraphReconciler(recompute) {
  if (timer) return timer;
  const { intervalMs } = graphConfig();
  timer = setInterval(() => { reconcileSweep(recompute).catch(() => {}); }, intervalMs);
  timer.unref?.();
  return timer;
}
export function stopGraphReconciler() {
  if (timer) clearInterval(timer);
  timer = null;
}
export function resetGraphReconcilerForTests() { lastSweepAt = null; }
