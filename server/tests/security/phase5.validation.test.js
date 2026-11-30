/**
 * NEXUSFLOW Phase 5 — Task 12 (audit D-34): central input validation and safe
 * error responses. Isolated in-memory MongoDB; no network.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { startTestEnvironment, makeClient } from "../helpers/testEnv.js";
import { createSecurityWorld } from "../helpers/fixtures.js";
import { findUnsafeInput, safeErrorResponses, LARGE_BODY_ROUTES } from "../../utils/httpSafety.js";

let env, req, W;
before(async () => {
  env = await startTestEnvironment();
  req = makeClient(env.baseUrl);
  W = await createSecurityWorld();
});
after(async () => env?.stop());

async function raw(method, path, { token, body, rawBody, headers = {} } = {}) {
  const res = await fetch(env.baseUrl + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text };
}

describe("structural input checks", () => {
  test("findUnsafeInput flags operators, pollution keys and deep nesting; accepts normal data", () => {
    assert.equal(findUnsafeInput({ title: "ok", tags: ["a", "$b"], nested: { a: [1, { b: 2 }] } }), null, "values may contain $");
    assert.match(findUnsafeInput({ email: { $ne: null } }), /operator/);
    assert.match(findUnsafeInput(JSON.parse('{"__proto__": {"admin": true}}')), /__proto__/);
    assert.match(findUnsafeInput({ a: { constructor: { prototype: {} } } }), /constructor/);
    let deep = {}; const root = deep;
    for (let i = 0; i < 20; i++) { deep.n = {}; deep = deep.n; }
    assert.match(findUnsafeInput(root), /deep/);
  });

  test("operator injection in a login body is rejected before any query (400, not 401/500)", async () => {
    const r = await raw("POST", "/api/auth/login", { body: { email: { $ne: null }, password: { $ne: null } } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "VALIDATION_FAILED");
  });

  test("operator keys in query strings are rejected", async () => {
    const r = await raw("GET", `/api/teams?filter[$where]=1`, { token: W.ownerA.token });
    assert.equal(r.status, 400);
  });

  test("prototype-pollution payloads are rejected and do not pollute", async () => {
    const r = await raw("PATCH", `/api/teams/${W.A.teamId}`, { token: W.ownerA.token, rawBody: '{"name":"x","__proto__":{"isAdmin":true}}' });
    assert.equal(r.status, 400);
    assert.equal({}.isAdmin, undefined);
  });

  test("unauthorized role fields are not mass-assigned through profile update", async () => {
    const r = await raw("PATCH", "/api/me", { token: W.memberA.token, body: { name: "Member A", tokenVersion: 99, email: "evil@test.local", _id: "x" } });
    assert.ok([200, 400].includes(r.status));
    const me = await raw("GET", "/api/me", { token: W.memberA.token });
    assert.equal(me.status, 200, "token still valid (tokenVersion untouched)");
    assert.notEqual(me.body.email, "evil@test.local");
  });
});

describe("identifiers, sizes and malformed requests", () => {
  test("malformed ObjectIds → 400 VALIDATION_FAILED on team and project routes", async () => {
    for (const p of ["/api/teams/not-an-id", "/api/teams/123/tasks", "/api/projects/zzz", "/projects/zzz/requirements"]) {
      const r = await raw("GET", p, { token: W.ownerA.token });
      assert.equal(r.status, 400, `${p} → ${r.status}`);
      assert.equal(r.body.code, "VALIDATION_FAILED");
    }
  });

  test("valid but foreign ids are still refused by authorization (not by validation)", async () => {
    const r = await raw("GET", `/api/teams/${W.B.teamId}`, { token: W.ownerA.token });
    assert.ok([403, 404].includes(r.status));
  });

  test("malformed JSON → 400 INVALID_JSON", async () => {
    const r = await raw("POST", "/api/auth/login", { rawBody: '{"email": "a@b.c", ' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "INVALID_JSON");
  });

  test("oversized body on a normal route → 413; avatar-sized payload accepted", async () => {
    const big = "x".repeat(3 * 1024 * 1024);
    const r = await raw("PATCH", `/api/teams/${W.A.teamId}`, { token: W.ownerA.token, body: { description: big } });
    assert.equal(r.status, 413);
    assert.equal(r.body.code, "PAYLOAD_TOO_LARGE");
    const avatar = `data:image/png;base64,${"A".repeat(300 * 1024)}`;
    const ok = await raw("PATCH", "/api/me", { token: W.memberA.token, body: { avatar } });
    assert.equal(ok.status, 200, "a 256 px avatar (~300 KB) still fits");
  });

  test("large-payload routes keep their higher limit", () => {
    assert.ok(LARGE_BODY_ROUTES.some((re) => re.test(`/api/projects/${W.A.projectId}/attachments`)));
    assert.ok(!LARGE_BODY_ROUTES.some((re) => re.test(`/api/teams/${W.A.teamId}`)));
  });
});

describe("safe error responses", () => {
  async function harness(handler) {
    const app = express();
    app.use((rq, _rs, next) => { rq.requestId = "req-test"; next(); });
    app.use(safeErrorResponses);
    app.get("/x", handler);
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const res = await fetch(`http://127.0.0.1:${server.address().port}/x`);
    const out = { status: res.status, body: await res.json() };
    server.close();
    return out;
  }

  test("uncoded 5xx with raw exception text is replaced by a safe message + requestId", async () => {
    const r = await harness((_q, res) => res.status(500).json({ error: "TypeError: Cannot read properties of undefined (reading 'x') at /srv/app/routes/x.js:12:4" }));
    assert.equal(r.status, 500);
    assert.deepEqual(Object.keys(r.body).sort(), ["code", "error", "requestId"]);
    assert.equal(r.body.error, "Internal server error.");
    assert.equal(r.body.requestId, "req-test");
  });

  test("driver / duplicate-key / cast text is mapped to meaningful statuses without details", async () => {
    const dup = await harness((_q, res) => res.status(500).json({ error: "E11000 duplicate key error collection: nexusflow.users index: email_1 dup key: { email: \"a@b.c\" }" }));
    assert.equal(dup.status, 409);
    assert.ok(!JSON.stringify(dup.body).includes("nexusflow.users"));
    const cast = await harness((_q, res) => res.status(500).json({ error: 'Cast to ObjectId failed for value "x" (type string) at path "_id" for model "Team"' }));
    assert.equal(cast.status, 400);
    assert.ok(!JSON.stringify(cast.body).includes("Team"));
    const db = await harness((_q, res) => res.status(500).json({ error: "MongoServerSelectionError: connect ECONNREFUSED mongodb+srv://user:pw@cluster0.example.net" }));
    assert.equal(db.status, 503);
    assert.ok(!JSON.stringify(db.body).includes("mongodb"));
  });

  test("4xx application messages and coded 5xx messages are preserved", async () => {
    const v = await harness((_q, res) => res.status(400).json({ error: "Title is required." }));
    assert.equal(v.body.error, "Title is required.");
    const c = await harness((_q, res) => res.status(503).json({ error: "AI services are not configured.", code: "AI_NOT_CONFIGURED" }));
    assert.equal(c.body.error, "AI services are not configured.");
  });

  test("4xx bodies that leak secrets or stack frames are sanitised too", async () => {
    const r = await harness((_q, res) => res.status(400).json({ error: "Bad request", details: "apiKey=sk-live-123" }));
    assert.ok(!JSON.stringify(r.body).includes("sk-live"));
  });

  test("a real route that throws internally returns no internal details", async () => {
    // Unknown task in an authorized workspace exercises the DB path; whatever the outcome,
    // no stack trace / driver text / file path may be returned.
    const r = await raw("PATCH", `/api/teams/${W.A.teamId}/tasks/${"f".repeat(24)}`, { token: W.ownerA.token, body: { status: "done" } });
    assert.ok(r.status >= 400);
    assert.ok(!/at .*\.js:\d+|Mongo|E11000|Cast to/i.test(r.text), r.text);
  });
});

describe("socket payloads", () => {
  test("operator / pollution payloads are dropped with a VALIDATION_FAILED ack", async () => {
    const { io: ioClient } = await import("socket.io-client");
    const s = ioClient(env.baseUrl, { auth: { token: W.ownerA.token }, transports: ["websocket"], reconnection: false, forceNew: true });
    await new Promise((res, rej) => { s.once("connect", res); s.once("connect_error", rej); });
    try {
      const bad = await new Promise((resolve) => s.emit("task:create", { teamId: W.A.teamId, title: { $gt: "" } }, resolve));
      assert.equal(bad.code, "VALIDATION_FAILED");
      const good = await new Promise((resolve) => s.emit("room:join", { teamId: W.A.teamId }, resolve));
      assert.equal(good.ok, true);
    } finally { s.close(); }
  });
});

describe("Phase 5.1 — malformed URLs on the API", () => {
  test("invalid percent-encoding in paths and queries → bounded 4xx without internal details", async () => {
    for (const p of ["/api/teams/%E0%A4%A", "/api/teams/%", "/api/projects/%ZZ/requirements", `/api/teams/${"%".repeat(2000)}`, "/api/teams?x=%E0%A4%A"]) {
      const t0 = Date.now();
      const r = await raw("GET", p, { token: W.ownerA.token });
      // Unused query params with bad encoding are kept raw by the parser (200 on a list route is fine);
      // malformed path params must be rejected.
      if (p.includes("?")) assert.ok(r.status < 500, p);
      else assert.ok(r.status >= 400 && r.status < 500, `${p.slice(0, 40)} → ${r.status}`);
      assert.ok(Date.now() - t0 < 2000, "answered promptly");
      assert.ok(!/URIError|at .*\.js:\d+|node_modules|Mongo/i.test(r.text), r.text.slice(0, 200));
    }
  });
});
