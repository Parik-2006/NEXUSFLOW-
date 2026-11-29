/**
 * server/services/ai/aiCoordinator.js — NEXUSFLOW Phase 5 (Tasks 5 & 6)
 *
 * One async facade over AI usage limits, circuit breakers, the response cache
 * and duplicate-request coalescing, in two modes:
 *
 *  - "mongo" (default): state is shared by every backend instance through
 *    services/coordination/sharedState.js (atomic windows, owner-token leases,
 *    single-probe half-open, epoch-versioned cache, in-flight leases).
 *  - "memory" (COORDINATION_STORE=memory): the Phase 4 instance-local
 *    primitives, for a single-instance deployment and fake-clock unit tests.
 *
 * Failure policy: if the shared store is unreachable, callers receive
 * CoordinationUnavailableError and OmniRoute answers "unavailable" WITHOUT any
 * provider request — coordination failure never bypasses quotas or the
 * zero-cost policy (which is asserted independently before every fetch).
 */
import {
  coordinationMode, consumeWindow, refundWindow, acquireLease, releaseLease,
  SharedCircuitBreakers, workspaceEpoch, bumpWorkspaceEpoch, cacheGet, cacheSet,
  acquireInflight, releaseInflight, inflightActive, clearCoordinationState, hashKey,
} from "../coordination/sharedState.js";
import { CircuitBreakerRegistry, AiUsageLimiter, ScopedAiCache } from "./routingPrimitives.js";

const W = 60_000;
const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener?.("abort", () => { clearTimeout(t); resolve(); }, { once: true });
});

export class AiCoordinator {
  constructor({ now, cfg }) {
    this.now = now;
    this.local = {
      breakers: new CircuitBreakerRegistry({ failureThreshold: cfg.breakerThreshold, cooldownMs: cfg.breakerCooldownMs, now }),
      usage: new AiUsageLimiter({ now }),
      cache: new ScopedAiCache({ maxEntries: cfg.cacheMaxEntries, ttlMs: cfg.cacheTtlMs, now }),
    };
    this.inflight = new Map(); // key -> { promise, controller, participants }
    this.configure(cfg);
  }

  configure(cfg) {
    this.cfg = cfg;
    Object.assign(this.local.breakers, { failureThreshold: cfg.breakerThreshold, cooldownMs: cfg.breakerCooldownMs });
    Object.assign(this.local.cache, { ttlMs: cfg.cacheTtlMs, maxEntries: cfg.cacheMaxEntries });
    this.shared = new SharedCircuitBreakers({ failureThreshold: cfg.breakerThreshold, cooldownMs: cfg.breakerCooldownMs, probeTtlMs: Math.max(cfg.deadlineMs + 5_000, 30_000) });
  }

  get mode() { return coordinationMode(); }

  async reset() {
    this.local.breakers.reset();
    this.local.usage.reset();
    this.local.cache.clear();
    this.inflight.clear();
    await clearCoordinationState();
  }

  // ── Usage limits ───────────────────────────────────────────────────────────
  /** → { ok, release(), code?, retryAfterMs? } */
  async acquireUsage({ userId, teamId, expensive }) {
    const limits = this.cfg.limits;
    if (this.mode === "memory") {
      const r = this.local.usage.tryAcquire({ userId, teamId, expensive }, limits);
      return r.ok ? { ok: true, release: async () => r.lease.release() } : r;
    }
    const windows = [];
    if (userId) windows.push([`ai:u:${userId}`, limits.userPerMinute]);
    if (userId && expensive) windows.push([`ai:ux:${userId}`, limits.expensivePerMinute]);
    if (teamId) windows.push([`ai:w:${teamId}`, limits.workspacePerMinute]);
    const consumed = [];
    const rollback = async () => { for (const [k, id] of consumed) await refundWindow(k, id).catch(() => {}); };
    for (const [key, max] of windows) {
      const r = await consumeWindow(key, { windowMs: W, max });
      if (!r.allowed) { await rollback(); return { ok: false, code: "AI_RATE_LIMITED", retryAfterMs: r.retryAfterMs }; }
      consumed.push([key, r.id]);
    }
    // Concurrency leases: bounded by the request deadline (+ margin) so a crashed
    // process frees its slots automatically.
    const ttlMs = this.cfg.deadlineMs + 10_000;
    const leases = [];
    const slots = [];
    if (userId) slots.push([`ai:cu:${userId}`, limits.userConcurrent]);
    if (teamId) slots.push([`ai:cw:${teamId}`, limits.workspaceConcurrent]);
    for (const [key, max] of slots) {
      const token = await acquireLease(key, { max, ttlMs });
      if (!token) {
        for (const [k, t] of leases) await releaseLease(k, t).catch(() => {});
        await rollback();
        return { ok: false, code: "AI_CONCURRENCY_LIMIT", retryAfterMs: null };
      }
      leases.push([key, token]);
    }
    let released = false;
    return {
      ok: true,
      release: async () => {
        if (released) return;
        released = true;
        for (const [k, t] of leases) await releaseLease(k, t).catch(() => {});
      },
    };
  }

  // ── Circuit breakers ───────────────────────────────────────────────────────
  async breakerAcquire(key) {
    if (this.mode === "memory") return this.local.breakers.acquire(key);
    return this.shared.acquire(key);
  }
  async breakerSuccess(key) {
    if (this.mode === "memory") return this.local.breakers.success(key);
    return this.shared.success(key);
  }
  async breakerFailure(key, err) {
    if (this.mode === "memory") return this.local.breakers.failure(key, err);
    return this.shared.failure(key, err);
  }
  async breakerRelease(key, gate) {
    if (this.mode === "memory") return this.local.breakers.release(key);
    return this.shared.release(key, gate?.token);
  }
  async breakerSnapshot(keys = []) {
    if (this.mode === "memory") return this.local.breakers.snapshot();
    return this.shared.snapshot(keys);
  }

  // ── Cache ──────────────────────────────────────────────────────────────────
  async cacheKey(parts) {
    if (this.mode === "memory") return this.local.cache.key(parts);
    const epoch = await workspaceEpoch(parts.teamId);
    return hashKey(JSON.stringify([String(parts.teamId ?? "-"), epoch, String(parts.projectId ?? "-"), String(parts.scopeUser ?? "-"),
      parts.operation, parts.templateVersion, parts.contextRevision ?? null, parts.modelConfig ?? null, parts.input]));
  }
  async cacheGet(key) {
    if (this.mode === "memory") return this.local.cache.get(key);
    return cacheGet(key);
  }
  async cacheSet(key, value, teamId, ownerToken) {
    if (this.mode === "memory") return this.local.cache.set(key, value, teamId);
    return cacheSet(key, value, { teamId, ttlMs: this.cfg.cacheTtlMs, ownerToken });
  }
  async invalidateWorkspace(teamId) {
    this.local.cache.invalidateWorkspace(teamId);
    if (this.mode === "mongo") await bumpWorkspaceEpoch(teamId);
  }

  /**
   * coalesce(key, { signal, deadlineAt, teamId }, work)
   *
   * Equivalent concurrent requests share ONE provider operation:
   *  - in-process: callers join a shared promise. The shared work runs with its
   *    own AbortController that aborts only when EVERY participant has canceled,
   *    so one caller canceling never kills work other callers still need
   *    (fixes a Phase 4 defect where the first caller's signal was used).
   *  - across instances (mongo): the in-process leader takes an in-flight lease;
   *    other instances poll the shared cache until the result appears, the lease
   *    is released/expired (then they take over), or their own deadline passes.
   * `work(signal, ownerToken)` must return the provider result; successful
   * results are stored by the coordinator (only while the lease is still held).
   * → { shared: boolean, result }
   */
  async coalesce(key, { signal, deadlineAt, teamId }, work) {
    let entry = this.inflight.get(key);
    const joined = Boolean(entry);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, participants: 0 };
      entry.promise = (async () => {
        try {
          return await this._distributed(key, { signal: controller.signal, deadlineAt, teamId }, work);
        } finally {
          this.inflight.delete(key);
        }
      })();
      this.inflight.set(key, entry);
    }
    entry.participants += 1;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      entry.participants -= 1;
      if (entry.participants <= 0) entry.controller.abort(new DOMException("all callers canceled", "AbortError"));
    };
    if (signal?.aborted) { leave(); return { shared: joined, result: canceledResult() }; }
    const onAbort = () => leave();
    signal?.addEventListener?.("abort", onAbort, { once: true });
    try {
      const own = signal ? new Promise((resolve) => signal.addEventListener("abort", () => resolve({ canceled: true }), { once: true })) : null;
      const out = await (own ? Promise.race([entry.promise, own]) : entry.promise);
      if (out?.canceled) return { shared: joined, result: canceledResult() };
      return { shared: joined || out.shared, result: out.result };
    } finally {
      signal?.removeEventListener?.("abort", onAbort);
      left = true;
    }
  }

  async _distributed(key, { signal, deadlineAt, teamId }, work) {
    if (this.mode === "memory") {
      const result = await work(signal, null);
      if (result?.content) await this.cacheSet(key, stripMeta(result), teamId);
      return { shared: false, result };
    }
    const leaseMs = Math.max(1_000, deadlineAt - this.now()) + 5_000;
    for (;;) {
      if (signal.aborted) return { shared: false, result: canceledResult() };
      const token = await acquireInflight(key, leaseMs);
      if (token) {
        try {
          const result = await work(signal, token);
          if (result?.content) await this.cacheSet(key, stripMeta(result), teamId, token).catch(() => false);
          return { shared: false, result };
        } finally {
          await releaseInflight(key, token).catch(() => {});
        }
      }
      // Another instance owns the operation: wait (bounded by our own deadline).
      while (this.now() < deadlineAt - 300) {
        await sleep(150, signal);
        if (signal.aborted) return { shared: true, result: canceledResult() };
        const hit = await cacheGet(key);
        if (hit) return { shared: true, result: { ...hit, cached: true } };
        if (!(await inflightActive(key))) break; // owner finished without a cacheable result, or crashed
      }
      if (this.now() >= deadlineAt - 300) {
        return { shared: true, result: { content: null, provider: "none", model: "none", cost: "$0.00", tier: "tier_ai_unavailable", available: false, status: "deadline", message: "The AI request timed out. Please try again." } };
      }
    }
  }
}

function stripMeta(r) {
  const { meta, ...rest } = r;
  return rest;
}
function canceledResult() {
  return { content: null, provider: "none", model: "none", cost: "$0.00", tier: "tier_ai_unavailable", available: false, status: "canceled", message: "The AI request was canceled." };
}
