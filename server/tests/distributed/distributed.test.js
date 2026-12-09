/**
 * NEXUSFLOW Phase 5 — Tasks 4–7: two independent backend PROCESSES sharing one
 * isolated in-memory MongoDB replica set.
 *
 * Each instance (tests/distributed/instance.mjs) runs the real app.js with the
 * shared coordination store (COORDINATION_STORE=mongo) and the MongoDB Socket.IO
 * adapter (SOCKET_ADAPTER=mongo). AI providers are MOCKED inside each instance;
 * every mocked call is recorded in the test database so calls can be counted
 * across processes. No production database, no network, no real keys.
 */
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import net from "node:net";
import { fork } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { io as ioClient } from "socket.io-client";
import { assertSafeTestUri } from "../helpers/dbTargetGuard.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const prodUri = (() => { try { return dotenv.parse(fs.readFileSync(path.join(here, "..", "..", ".env"))).MONGO_URI || ""; } catch { return ""; } })();

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
process.env.MONGO_URI = "";
process.env.COORDINATION_STORE = "mongo";

let rs, uri, fixtures, S, Team;
const nodes = {};

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function startNode(name, extraEnv = {}) {
  const port = await freePort();
  const child = fork(path.join(here, "instance.mjs"), [], {
    env: {
      ...process.env, PORT: String(port), NF_INSTANCE: name, NF_TEST_MONGO_URI: uri, NF_PROD_URI: prodUri,
      COORDINATION_STORE: "mongo", SOCKET_ADAPTER: "mongo", GEMINI_API_KEY: "mock-gemini-key",
      GROQ_API_KEY: "", OPENROUTER_API_KEY: "", FRONTEND_URL: "http://localhost:8081",
      AI_USER_REQUESTS_PER_MINUTE: "3", AI_WORKSPACE_REQUESTS_PER_MINUTE: "100", AI_USER_CONCURRENT_REQUESTS: "1",
      GRAPH_RECONCILE_INTERVAL_MS: "1000", GRAPH_LEASE_MS: "3000",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let log = "";
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${name} did not start: ${log.slice(-800)}`)), 60_000);
    child.stdout.on("data", (d) => { log += d; if (String(d).includes(`READY ${name}`)) { clearTimeout(t); resolve(); } });
    child.stderr.on("data", (d) => { log += d; });
    child.on("exit", (c) => { clearTimeout(t); reject(new Error(`${name} exited ${c}: ${log.slice(-800)}`)); });
  });
  child.removeAllListeners("exit");
  nodes[name] = { child, port, url: `http://127.0.0.1:${port}` };
  return nodes[name];
}
async function stopNode(name) {
  const n = nodes[name];
  if (!n) return;
  await new Promise((resolve) => { n.child.once("exit", resolve); n.child.send("stop"); setTimeout(() => { n.child.kill("SIGKILL"); }, 5_000).unref(); });
  delete nodes[name];
}
async function call(node, method, p, { token, body } = {}) {
  const res = await fetch(nodes[node].url + p, {
    method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const providerCalls = () => mongoose.connection.db.collection("test_provider_calls").countDocuments();

before(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  uri = rs.getUri("nexusflow_distributed_test");
  assertSafeTestUri(uri, { productionUri: prodUri });
  await mongoose.connect(uri);
  fixtures = await import("../helpers/fixtures.js");
  S = await import("../../services/coordination/sharedState.js");
  Team = (await import("../../models/Team.js")).default;
  await Promise.all([startNode("A"), startNode("B")]);
});
after(async () => {
  for (const n of Object.keys(nodes)) await stopNode(n);
  await mongoose.disconnect();
  await rs?.stop();
});
beforeEach(async () => {
  await S.clearCoordinationState();
  await mongoose.connection.db.collection("test_provider_calls").deleteMany({});
});

describe("Task 4 — distributed authentication limits", () => {
  test("failed-login limit is shared by both instances", async () => {
    const u = await fixtures.createUser("Dist Login");
    for (let i = 0; i < 5; i++) {
      const r = await call(i % 2 ? "B" : "A", "POST", "/api/auth/login", { body: { email: u.user.email, password: "wrong-pass-1" } });
      assert.equal(r.status, 401);
    }
    assert.equal((await call("A", "POST", "/api/auth/login", { body: { email: u.user.email, password: "test-password-123" } })).status, 429);
    assert.equal((await call("B", "POST", "/api/auth/login", { body: { email: u.user.email, password: "test-password-123" } })).status, 429);
  });

  test("concurrent guesses across instances cannot exceed the quota", async () => {
    const u = await fixtures.createUser("Dist Race");
    const results = await Promise.all(Array.from({ length: 16 }, (_, i) =>
      call(i % 2 ? "B" : "A", "POST", "/api/auth/login", { body: { email: u.user.email, password: `wrong-${i}-pass` } })));
    const counts = results.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] || 0) + 1 }), {});
    assert.equal(counts[401], 5, JSON.stringify(counts));
    assert.equal(counts[429], 11, JSON.stringify(counts));
  });

  test("legitimate login works and clears the shared counter", async () => {
    const u = await fixtures.createUser("Dist Legit");
    for (let i = 0; i < 4; i++) await call("A", "POST", "/api/auth/login", { body: { email: u.user.email, password: "bad-password-9" } });
    const ok = await call("B", "POST", "/api/auth/login", { body: { email: u.user.email, password: "test-password-123" } });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.token);
    for (let i = 0; i < 4; i++) assert.equal((await call("A", "POST", "/api/auth/login", { body: { email: u.user.email, password: "bad-password-9" } })).status, 401);
  });

  test("per-IP signup limit is shared across instances", async () => {
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await call(i % 2 ? "B" : "A", "POST", "/api/auth/signup", { body: { name: "S", email: `dsu${Date.now()}${i}@test.local`, password: "Valid1234" } })).status);
    }
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
  });

  test("limits survive a process restart", async () => {
    const u = await fixtures.createUser("Dist Restart");
    for (let i = 0; i < 5; i++) await call("A", "POST", "/api/auth/login", { body: { email: u.user.email, password: "wrong-pass-1" } });
    await stopNode("A");
    await startNode("A");
    assert.equal((await call("A", "POST", "/api/auth/login", { body: { email: u.user.email, password: "test-password-123" } })).status, 429);
  });

  test("windows expire using query-time checks (no reliance on TTL deletion)", async () => {
    const opts = { windowMs: 400, max: 2 };
    assert.equal((await S.consumeWindow("t:exp", opts)).allowed, true);
    assert.equal((await S.consumeWindow("t:exp", opts)).allowed, true);
    const blocked = await S.consumeWindow("t:exp", opts);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterMs > 0 && blocked.retryAfterMs <= 400);
    await new Promise((r) => setTimeout(r, 450));
    assert.equal((await S.consumeWindow("t:exp", opts)).allowed, true);
  });

  test("limiter records hold no raw identifiers and are bounded", async () => {
    const email = `bounded.${Date.now()}@test.local`;
    for (let i = 0; i < 12; i++) await call("A", "POST", "/api/auth/login", { body: { email, password: "wrong-pass-1" } });
    const docs = await mongoose.connection.db.collection("coord_windows").find({}).toArray();
    const raw = JSON.stringify(docs);
    assert.ok(!raw.includes(email) && !raw.includes("127.0.0.1"), "keys are hashed");
    assert.ok(docs.every((d) => d.hits.length <= 30 && d.expiresAt instanceof Date));
  });
});

describe("Task 5 — shared AI quotas, leases and circuit breakers", () => {
  test("per-user AI quota is enforced across instances (3/min)", async () => {
    const owner = await fixtures.createUser("Dist AI Quota");
    const W = await fixtures.createWorkspace("DQ", { owner });
    const sources = [];
    for (let i = 0; i < 4; i++) {
      const r = await call(i % 2 ? "B" : "A", "POST", `/api/projects/${W.projectId}/context/query`, { token: owner.token, body: { query: `distinct question number ${i}` } });
      assert.equal(r.status, 200);
      sources.push(r.body.source === "provider" ? "provider" : r.body.status);
    }
    assert.deepEqual(sources, ["provider", "provider", "provider", "rate_limited"]);
    assert.equal(await providerCalls(), 3);
  });

  test("concurrency leases: one slot per user across instances; owner tokens prevent foreign release", async () => {
    const t1 = await S.acquireLease("lease:test", { max: 1, ttlMs: 5_000 });
    assert.ok(t1);
    assert.equal(await S.acquireLease("lease:test", { max: 1, ttlMs: 5_000 }), null, "second slot refused");
    assert.equal(await S.releaseLease("lease:test", "not-the-owner"), false, "stale owner cannot release");
    assert.equal(await S.activeLeaseCount("lease:test"), 1);
    assert.equal(await S.releaseLease("lease:test", t1), true);
    assert.equal(await S.releaseLease("lease:test", t1), false, "no duplicate release");
  });

  test("abandoned leases (crashed process) are reclaimed after expiry", async () => {
    assert.ok(await S.acquireLease("lease:crash", { max: 1, ttlMs: 300 }));
    assert.equal(await S.acquireLease("lease:crash", { max: 1, ttlMs: 300 }), null);
    await new Promise((r) => setTimeout(r, 350));
    assert.ok(await S.acquireLease("lease:crash", { max: 1, ttlMs: 300 }), "expired slot reclaimed");
  });

  test("circuit state is shared and exactly one half-open probe is granted across instances", async () => {
    const b1 = new S.SharedCircuitBreakers({ failureThreshold: 2, cooldownMs: 300, probeTtlMs: 5_000 });
    const b2 = new S.SharedCircuitBreakers({ failureThreshold: 2, cooldownMs: 300, probeTtlMs: 5_000 });
    await b1.failure("m:gemini:x", { kind: "TRANSIENT" });
    await b2.failure("m:gemini:x", { kind: "TRANSIENT" });
    assert.equal((await b1.acquire("m:gemini:x")).allowed, false, "open on instance 1 after failures recorded by both");
    assert.equal((await b2.acquire("m:gemini:x")).allowed, false, "and on instance 2");
    await new Promise((r) => setTimeout(r, 350));
    const gates = await Promise.all([...Array(6)].map((_, i) => (i % 2 ? b1 : b2).acquire("m:gemini:x")));
    assert.equal(gates.filter((g) => g.allowed).length, 1, "single probe");
    const probe = gates.find((g) => g.allowed);
    await b1.release("m:gemini:x", "someone-else");
    assert.equal((await b2.acquire("m:gemini:x")).allowed, false, "foreign token cannot release the probe");
    await b2.success("m:gemini:x");
    assert.equal((await b1.acquire("m:gemini:x")).allowed, true, "healthy after probe success");
    assert.ok(probe.token);
  });

  test("a crashed half-open probe expires and another instance may probe", async () => {
    const b = new S.SharedCircuitBreakers({ failureThreshold: 1, cooldownMs: 200, probeTtlMs: 300 });
    await b.failure("p:groq", { kind: "TRANSIENT" });
    await new Promise((r) => setTimeout(r, 250));
    assert.equal((await b.acquire("p:groq")).allowed, true);
    assert.equal((await b.acquire("p:groq")).allowed, false);
    await new Promise((r) => setTimeout(r, 350));
    assert.equal((await b.acquire("p:groq")).allowed, true, "probe lease expired");
  });

  test("provider failures on instance A open the breaker for instance B (no extra provider calls)", async () => {
    await startNode("F1", { NF_MOCK_STATUS: "503", AI_CIRCUIT_FAILURE_THRESHOLD: "1", AI_USER_REQUESTS_PER_MINUTE: "50" });
    await startNode("F2", { NF_MOCK_STATUS: "503", AI_CIRCUIT_FAILURE_THRESHOLD: "1", AI_USER_REQUESTS_PER_MINUTE: "50" });
    try {
      const owner = await fixtures.createUser("Dist Breaker");
      const W = await fixtures.createWorkspace("DB", { owner });
      const first = await call("F1", "POST", `/api/projects/${W.projectId}/context/query`, { token: owner.token, body: { query: "breaker one" } });
      assert.equal(first.body.source, "deterministic");
      const afterA = await providerCalls();
      assert.ok(afterA >= 1);
      const second = await call("F2", "POST", `/api/projects/${W.projectId}/context/query`, { token: owner.token, body: { query: "breaker two" } });
      assert.equal(second.body.source, "deterministic");
      assert.equal(await providerCalls(), afterA, "instance B skipped the open circuits");
    } finally {
      await stopNode("F1");
      await stopNode("F2");
    }
  });
});

describe("Task 6 — distributed cache and request deduplication", () => {
  test("cross-instance cache hit", async () => {
    const owner = await fixtures.createUser("Dist Cache");
    const member = await fixtures.createUser("Dist Cache Member");
    const W = await fixtures.createWorkspace("DC", { owner, members: [[member, "member"]] });
    const q = { query: "What is the architecture?" };
    const a = await call("A", "POST", `/api/projects/${W.projectId}/context/query`, { token: owner.token, body: q });
    assert.equal(a.body.source, "provider");
    const b = await call("B", "POST", `/api/projects/${W.projectId}/context/query`, { token: member.token, body: q });
    assert.equal(b.body.cache, "hit");
    assert.equal(await providerCalls(), 1);
  });

  test("simultaneous identical requests on both instances make ONE provider call", async () => {
    await startNode("S1", { NF_MOCK_DELAY_MS: "800", AI_USER_CONCURRENT_REQUESTS: "5", AI_WORKSPACE_CONCURRENT_REQUESTS: "10", AI_USER_REQUESTS_PER_MINUTE: "50" });
    await startNode("S2", { NF_MOCK_DELAY_MS: "800", AI_USER_CONCURRENT_REQUESTS: "5", AI_WORKSPACE_CONCURRENT_REQUESTS: "10", AI_USER_REQUESTS_PER_MINUTE: "50" });
    try {
      const users = await Promise.all([0, 1, 2, 3].map((i) => fixtures.createUser(`Dist Dup ${i}`)));
      const W = await fixtures.createWorkspace("DD", { owner: users[0], members: users.slice(1).map((u) => [u, "member"]) });
      const results = await Promise.all(users.map((u, i) => call(i % 2 ? "S2" : "S1", "POST", `/api/projects/${W.projectId}/context/query`, { token: u.token, body: { query: "shared question" } })));
      assert.ok(results.every((r) => r.body.source === "provider"), JSON.stringify(results.map((r) => r.body.status)));
      assert.equal(await providerCalls(), 1, "coalesced across processes");
    } finally {
      await stopNode("S1");
      await stopNode("S2");
    }
  });

  test("different workspaces never share entries; removed member is rejected before any cache read", async () => {
    const o1 = await fixtures.createUser("Dist Iso 1");
    const o2 = await fixtures.createUser("Dist Iso 2");
    const m = await fixtures.createUser("Dist Iso Member");
    const W1 = await fixtures.createWorkspace("I1", { owner: o1, members: [[m, "member"]] });
    const W2 = await fixtures.createWorkspace("I2", { owner: o2 });
    const q = { query: "same words" };
    await call("A", "POST", `/api/projects/${W1.projectId}/context/query`, { token: o1.token, body: q });
    const other = await call("B", "POST", `/api/projects/${W2.projectId}/context/query`, { token: o2.token, body: q });
    assert.notEqual(other.body.cache, "hit");
    // Removal is a write on the test process; both instances must refuse the member.
    await Team.updateOne({ _id: W1.teamId }, { $pull: { members: { userId: m.user._id } } });
    for (const n of ["A", "B"]) {
      const r = await call(n, "POST", `/api/projects/${W1.projectId}/context/query`, { token: m.token, body: q });
      assert.ok([403, 404].includes(r.status), `${n}: ${r.status}`);
    }
  });

  test("membership change on one instance invalidates cached output on the other (epoch)", async () => {
    const owner = await fixtures.createUser("Dist Epoch");
    const m = await fixtures.createUser("Dist Epoch Member");
    const W = await fixtures.createWorkspace("DE", { owner, members: [[m, "member"]] });
    const q = { query: "epoch question" };
    assert.equal((await call("A", "POST", `/api/projects/${W.projectId}/context/query`, { token: owner.token, body: q })).body.source, "provider");
    assert.equal((await call("B", "POST", `/api/projects/${W.projectId}/context/query`, { token: owner.token, body: q })).body.cache, "hit");
    const removed = await call("A", "DELETE", `/api/teams/${W.teamId}/members/${m.user._id}`, { token: owner.token });
    assert.ok([200, 204].includes(removed.status), JSON.stringify(removed.body));
    const after = await call("B", "POST", `/api/projects/${W.projectId}/context/query`, { token: owner.token, body: q });
    assert.equal(after.body.cache, "miss", "epoch bump on A made B's entry unreachable");
  });

  test("cache values are bounded; prompts are never persisted", async () => {
    const big = { content: "x".repeat(S.CACHE_MAX_VALUE_BYTES + 10) };
    assert.equal(await S.cacheSet("k:big", big, { teamId: "t", ttlMs: 1000 }), false);
    const owner = await fixtures.createUser("Dist NoPrompt");
    const W = await fixtures.createWorkspace("NP", { owner });
    await call("A", "POST", `/api/projects/${W.projectId}/context/query`, { token: owner.token, body: { query: "secret-marker-question" } });
    const raw = JSON.stringify(await mongoose.connection.db.collection("coord_ai_cache").find({}).toArray());
    assert.ok(!raw.includes("secret-marker-question"), "question/prompt text is not stored");
  });

  test("expired cache entries are not served (query-time expiry)", async () => {
    await S.cacheSet("k:exp", { content: "v" }, { teamId: "t", ttlMs: 200 });
    assert.ok(await S.cacheGet("k:exp"));
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(await S.cacheGet("k:exp"), null);
  });

  test("a stale in-flight owner cannot overwrite the result after its lease was taken over", async () => {
    const stale = await S.acquireInflight("k:stale", 200);
    assert.ok(stale);
    assert.equal(await S.acquireInflight("k:stale", 200), null, "live owner blocks takeover");
    await new Promise((r) => setTimeout(r, 250));
    const fresh = await S.acquireInflight("k:stale", 5_000);
    assert.ok(fresh, "expired owner (worker failure) is taken over");
    assert.equal(await S.cacheSet("k:stale", { content: "old" }, { teamId: "t", ttlMs: 5_000, ownerToken: stale }), false);
    assert.equal(await S.cacheSet("k:stale", { content: "new" }, { teamId: "t", ttlMs: 5_000, ownerToken: fresh }), true);
    assert.equal((await S.cacheGet("k:stale")).content, "new");
  });

  test("one caller canceling does not cancel the shared operation for the others", async () => {
    const { AiCoordinator } = await import("../../services/ai/aiCoordinator.js");
    const c = new AiCoordinator({ now: () => Date.now(), cfg: { breakerThreshold: 3, breakerCooldownMs: 60_000, cacheMaxEntries: 10, cacheTtlMs: 60_000, deadlineMs: 5_000, limits: {} } });
    let workSignal;
    let runs = 0;
    const work = async (signal) => { runs++; workSignal = signal; await new Promise((r) => setTimeout(r, 300)); return { content: signal.aborted ? null : "done", status: "ok" }; };
    const ctl = new AbortController();
    const p1 = c.coalesce("k:cancel", { signal: ctl.signal, deadlineAt: Date.now() + 5_000, teamId: "t" }, work);
    const p2 = c.coalesce("k:cancel", { signal: undefined, deadlineAt: Date.now() + 5_000, teamId: "t" }, work);
    setTimeout(() => ctl.abort(), 50);
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.result.status, "canceled");
    assert.equal(r2.result.content, "done");
    assert.equal(workSignal.aborted, false);
    assert.equal(runs, 1);
  });
});

describe("Task 7 — multi-instance Socket.IO", () => {
  const connect = (node, token) => new Promise((resolve, reject) => {
    const s = ioClient(nodes[node].url, { auth: { token }, transports: ["websocket"], reconnection: false, forceNew: true });
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
  const ack = (s, ev, payload) => new Promise((resolve) => s.emit(ev, payload, resolve));
  const waitFor = (s, ev, ms = 3_000) => new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    s.once(ev, (p) => { clearTimeout(t); resolve(p); });
  });

  test("an event created on A reaches an authorized member on B exactly once; outsiders get nothing", async () => {
    const owner = await fixtures.createUser("Sock Owner");
    const member = await fixtures.createUser("Sock Member");
    const outsider = await fixtures.createUser("Sock Outsider");
    const W = await fixtures.createWorkspace("SK", { owner, members: [[member, "member"]] });
    const sa = await connect("A", owner.token);
    const sb = await connect("B", member.token);
    const so = await connect("B", outsider.token);
    try {
      assert.equal((await ack(sa, "room:join", { teamId: W.teamId })).ok, true);
      assert.equal((await ack(sb, "room:join", { teamId: W.teamId })).ok, true);
      const denied = await ack(so, "room:join", { teamId: W.teamId });
      assert.equal(denied.ok, false, "unauthorized subscription rejected");
      let count = 0;
      sb.on("task:created", () => { count++; });
      let leaked = false;
      so.on("task:created", () => { leaked = true; });
      const got = waitFor(sb, "task:created");
      const created = await ack(sa, "task:create", { teamId: W.teamId, title: "Cross-instance task" });
      assert.ok(created?.ok !== false, JSON.stringify(created));
      const payload = await got;
      assert.ok(payload, "member on B received the event");
      assert.equal(payload.title, "Cross-instance task");
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(count, 1, "no duplicate delivery");
      assert.equal(leaked, false, "outsider on B received nothing");
    } finally { sa.close(); sb.close(); so.close(); }
  });

  test("member removed via instance A loses the room on instance B", async () => {
    const owner = await fixtures.createUser("Sock Rev Owner");
    const member = await fixtures.createUser("Sock Rev Member");
    const W = await fixtures.createWorkspace("SR", { owner, members: [[member, "member"]] });
    const sa = await connect("A", owner.token);
    const sb = await connect("B", member.token);
    try {
      await ack(sa, "room:join", { teamId: W.teamId });
      await ack(sb, "room:join", { teamId: W.teamId });
      const removed = await call("A", "DELETE", `/api/teams/${W.teamId}/members/${member.user._id}`, { token: owner.token });
      assert.ok([200, 204].includes(removed.status), JSON.stringify(removed.body));
      await new Promise((r) => setTimeout(r, 600));
      let leaked = false;
      sb.on("task:created", () => { leaked = true; });
      await ack(sa, "task:create", { teamId: W.teamId, title: "After removal" });
      await new Promise((r) => setTimeout(r, 800));
      assert.equal(leaked, false, "revocation propagated across instances");
      assert.equal((await ack(sb, "room:join", { teamId: W.teamId })).ok, false, "re-join refused");
    } finally { sa.close(); sb.close(); }
  });

  test("password reset on A disconnects the user's sockets on B; reconnect with the old token is refused", async () => {
    const u = await fixtures.createUser("Sock Reset");
    const sb = await connect("B", u.token);
    const disconnected = new Promise((resolve) => sb.once("disconnect", resolve));
    const PasswordReset = (await import("../../models/PasswordReset.js")).default;
    const { randomToken, sha256hex } = await import("../../services/googleOAuth.js");
    const tok = randomToken(32);
    await PasswordReset.create({ userId: u.user._id, tokenHash: sha256hex(tok), expiresAt: new Date(Date.now() + 10 * 60_000) });
    const r = await call("A", "POST", "/api/auth/reset-password", { body: { token: tok, password: "NewValid12345", confirmPassword: "NewValid12345" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const reason = await Promise.race([disconnected, new Promise((res) => setTimeout(() => res(null), 3_000))]);
    assert.ok(reason, "socket on B disconnected");
    await assert.rejects(connect("B", u.token), "old token refused on reconnect");
  });
});

describe("Fail-closed when the shared store is unavailable", () => {
  test("primitives throw CoordinationUnavailable; the auth middleware answers 503, never 'unlimited'", async () => {
    const { createRateLimiter } = await import("../../utils/rateLimiter.js");
    await mongoose.disconnect();
    try {
      await assert.rejects(S.consumeWindow("x", { windowMs: 1000, max: 1 }), (e) => e.code === "COORDINATION_UNAVAILABLE");
      const mw = createRateLimiter({ keyPrefix: "t", max: 1, keyFn: () => "k" });
      let status = null, nextCalled = false;
      const res = { set() { return this; }, status(c) { status = c; return this; }, json() { return this; } };
      await mw({ ip: "1.1.1.1" }, res, () => { nextCalled = true; });
      assert.equal(status, 503);
      assert.equal(nextCalled, false);
    } finally {
      await mongoose.connect(uri);
    }
  });
});

describe("Phase 5.1 — cross-instance browser sessions", () => {
  const web = { "Content-Type": "application/json", Origin: "http://localhost:8081", "X-NexusFlow-CSRF": "1" };
  const cookieOf = (res) => (res.headers.getSetCookie?.() || []).find((c) => c.startsWith("nf_rt="))?.split(";")[0] || null;
  const post = (node, p, { body, cookie } = {}) => fetch(nodes[node].url + p, { method: "POST", headers: { ...web, ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });

  test("a session created on A refreshes on B; logout on B revokes it on A", async () => {
    const u = await fixtures.createUser("Dist Cookie");
    const login = await post("A", "/api/auth/login", { body: { email: u.user.email, password: "test-password-123", session: "cookie" } });
    assert.equal(login.status, 200);
    const c1 = cookieOf(login);
    const r = await post("B", "/api/auth/refresh", { cookie: c1 });
    assert.equal(r.status, 200, "rotation on another instance");
    const c2 = cookieOf(r);
    assert.equal((await post("B", "/api/auth/logout", { cookie: c2 })).status, 200);
    assert.equal((await post("A", "/api/auth/refresh", { cookie: c2 })).status, 401, "revoked for every instance");
  });

  test("concurrent refreshes of one cookie on both instances: exactly one rotation, both answered", async () => {
    const u = await fixtures.createUser("Dist Cookie Race");
    const c1 = cookieOf(await post("A", "/api/auth/login", { body: { email: u.user.email, password: "test-password-123", session: "cookie" } }));
    const [a, b] = await Promise.all([post("A", "/api/auth/refresh", { cookie: c1 }), post("B", "/api/auth/refresh", { cookie: c1 })]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(Boolean(cookieOf(a)) + Boolean(cookieOf(b)), 1, "single CAS winner across instances");
  });
});

describe("Phase 5.1 — durable task-graph reconciliation across instances", () => {
  const TaskModel = async () => (await import("../../models/Task.js")).default;
  async function expectedCounts(teamId) {
    const Task = await TaskModel();
    const tasks = await Task.collection.find({ teamId: new mongoose.Types.ObjectId(teamId), archivedAt: null }).toArray();
    const ids = new Set(tasks.map((t) => String(t._id)));
    const inDeg = new Map(), outDeg = new Map();
    for (const t of tasks) {
      const pre = new Set((t.dependencies || []).map(String).filter((d) => d !== String(t._id) && ids.has(d)));
      inDeg.set(String(t._id), pre.size);
      for (const d of pre) outDeg.set(d, (outDeg.get(d) || 0) + 1);
    }
    return tasks.map((t) => ({ id: String(t._id), expected: [inDeg.get(String(t._id)) || 0, outDeg.get(String(t._id)) || 0], actual: [t.dependencyCount ?? 0, t.dependentCount ?? 0] }));
  }
  const allExact = (rows) => rows.every((r) => r.expected[0] === r.actual[0] && r.expected[1] === r.actual[1]);
  async function waitExact(teamId, ms = 8000) {
    const end = Date.now() + ms;
    let rows;
    while (Date.now() < end) { rows = await expectedCounts(teamId); if (allExact(rows)) return rows; await new Promise((r) => setTimeout(r, 250)); }
    return rows;
  }
  // The reconciler writes task counts first and then advances reconciledRevision by CAS,
  // so counts can be exact a moment before the revision catches up (observed under memory
  // pressure, 2026-12-09). Wait (bounded) for that second write before asserting on it.
  async function waitReconciled(teamId, ms = 5000) {
    const end = Date.now() + ms;
    let st;
    while (Date.now() < end) {
      st = await mongoose.connection.db.collection("coord_graph_state").findOne({ _id: teamId });
      if (st && (st.reconciledRevision ?? 0) >= (st.revision ?? 0)) return st;
      await new Promise((r) => setTimeout(r, 100));
    }
    return st;
  }
  async function seed(label, n = 8) {
    const owner = await fixtures.createUser(`Graph ${label}`);
    const W = await fixtures.createWorkspace(`G${label}`, { owner });
    const Task = await TaskModel();
    const extra = await Task.create(Array.from({ length: n - 2 }, (_, i) => ({ teamId: W.teamId, projectId: W.projectId, title: `${label} t${i + 3}` })));
    return { owner, W, ids: [...W.taskIds, ...extra.map((t) => String(t._id))] };
  }

  test("concurrent dependency edits on both instances converge to exact counts", async () => {
    const { owner, W, ids } = await seed("Concurrent");
    const edges = [];
    for (let i = 1; i < ids.length; i++) for (let j = 0; j < i; j += 2) edges.push([ids[i], ids[j]]); // acyclic: later depends on earlier
    const results = await Promise.all(edges.map(([t, d], k) => call(k % 2 ? "B" : "A", "POST", `/api/teams/${W.teamId}/tasks/${t}/dependencies`, { token: owner.token, body: { dependsOn: d } })));
    assert.ok(results.every((r) => r.status < 300), JSON.stringify(results.map((r) => r.status)));
    const rows = await waitExact(W.teamId);
    assert.ok(allExact(rows), JSON.stringify(rows.filter((r) => String(r.expected) !== String(r.actual))));
    await waitReconciled(W.teamId);
    const g = await call("A", "GET", `/api/teams/${W.teamId}/dependency-graph`, { token: owner.token });
    assert.equal(g.body.graphConsistency.consistent, true);
  });

  test("crash gap: a committed mutation with NO recompute request is reconciled without any further mutation", async () => {
    const { W, ids } = await seed("Crash", 4);
    await waitExact(W.teamId);
    const Task = await TaskModel();
    // Simulate a process dying after commit and before its recompute: raw write, no hooks.
    await Task.collection.updateOne({ _id: new mongoose.Types.ObjectId(ids[3]) }, { $set: { dependencies: [new mongoose.Types.ObjectId(ids[0]), new mongoose.Types.ObjectId(ids[1])], updatedAt: new Date() } });
    assert.equal(allExact(await expectedCounts(W.teamId)), false, "stale right after the raw write");
    const rows = await waitExact(W.teamId, 10_000);
    assert.ok(allExact(rows), "reconciler repaired the counts");
  });

  test("an abandoned lease (crashed worker) on a dirty workspace is taken over after expiry", async () => {
    const { W, ids } = await seed("Lease", 4);
    await waitExact(W.teamId);
    const Task = await TaskModel();
    await Task.collection.updateOne({ _id: new mongoose.Types.ObjectId(ids[2]) }, { $set: { dependencies: [new mongoose.Types.ObjectId(ids[0])] } }); // no updatedAt bump
    await mongoose.connection.db.collection("coord_graph_state").updateOne(
      { _id: W.teamId }, { $inc: { revision: 1 }, $set: { leaseToken: "dead-worker", leaseUntil: new Date(Date.now() + 1500) } }, { upsert: true });
    const rows = await waitExact(W.teamId, 10_000);
    assert.ok(allExact(rows), "taken over after the dead lease expired");
    const st = await waitReconciled(W.teamId);
    assert.ok(st.reconciledRevision >= st.revision);
  });

  test("fencing: a worker that lost its lease does not write", async () => {
    const { reconcileRecompute } = await import("../../services/taskGraphService.js");
    const { W, ids } = await seed("Fence", 3);
    await waitExact(W.teamId);
    const Task = await TaskModel();
    await Task.collection.updateOne({ _id: new mongoose.Types.ObjectId(ids[1]) }, { $set: { dependencies: [new mongoose.Types.ObjectId(ids[0])] } });
    const r = await reconcileRecompute(W.teamId, { fence: async () => false });
    assert.equal(r.fenced, true);
    const t = await Task.collection.findOne({ _id: new mongoose.Types.ObjectId(ids[1]) });
    assert.equal(t.dependencyCount ?? 0, 0, "no write from the fenced worker");
  });
});
