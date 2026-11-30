/**
 * NEXUSFLOW Phase 5.1 — Task 3: browser session hardening.
 * HttpOnly rotating refresh cookie + short-lived in-memory access token for web;
 * CSRF/origin guard; replay detection with a multi-tab grace window;
 * revocation on logout and password reset. Isolated in-memory database.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { startTestEnvironment } from "../helpers/testEnv.js";
import { createUser } from "../helpers/fixtures.js";

process.env.REFRESH_REUSE_GRACE_MS = "1500";
const ORIGIN = "http://localhost:8081";
let env;
before(async () => { env = await startTestEnvironment(); });
after(async () => env?.stop());

async function post(path, { body, headers = {}, cookie } = {}) {
  const res = await fetch(env.baseUrl + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookies = res.headers.getSetCookie?.() || [];
  return { status: res.status, body: await res.json().catch(() => null), setCookies };
}
const web = { Origin: ORIGIN, "X-NexusFlow-CSRF": "1" };
const cookieFrom = (setCookies) => {
  const c = setCookies.find((s) => s.startsWith("nf_rt="));
  return c ? c.split(";")[0] : null;
};
const login = (u, headers = web) => post("/api/auth/login", { body: { email: u.user.email, password: "test-password-123", session: "cookie" }, headers });

describe("cookie session issuance", () => {
  test("web login sets an HttpOnly, path-scoped refresh cookie and returns a short-lived access token", async () => {
    const u = await createUser("Session Web");
    const r = await login(u);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const raw = r.setCookies.find((s) => s.startsWith("nf_rt="));
    assert.ok(raw, "refresh cookie set");
    assert.match(raw, /HttpOnly/);
    assert.match(raw, /Path=\/api\/auth/);
    assert.match(raw, /SameSite=Lax/);
    assert.match(raw, /Max-Age=\d+/);
    assert.equal(r.body.sessionMode, "cookie");
    const claims = jwt.decode(r.body.token);
    assert.ok(claims.exp - claims.iat <= 900, "access token lives <= 15 min");
    assert.equal(typeof claims.tv, "number", "tokenVersion claim preserved");
    assert.ok(!JSON.stringify(r.body).includes(cookieFrom(r.setCookies).split("=")[1]), "refresh token never in the body");
  });

  test("native/legacy clients (no session flag) keep the Bearer token and get no cookie", async () => {
    const u = await createUser("Session Native");
    const r = await post("/api/auth/login", { body: { email: u.user.email, password: "test-password-123" } });
    assert.equal(r.status, 200);
    assert.equal(cookieFrom(r.setCookies), null);
    const claims = jwt.decode(r.body.token);
    assert.ok(claims.exp - claims.iat >= 86_400, "native token unchanged (7 days)");
  });
});

describe("CSRF and origin protection", () => {
  test("cookie login without the custom header, with a foreign origin, or without Origin is rejected before credentials are checked", async () => {
    const u = await createUser("Session Csrf");
    for (const headers of [{ Origin: ORIGIN }, { "X-NexusFlow-CSRF": "1", Origin: "https://evil.example" }, { "X-NexusFlow-CSRF": "1" }]) {
      const r = await login(u, headers);
      assert.equal(r.status, 403, JSON.stringify(headers));
      assert.equal(r.body.code, "CSRF_REJECTED");
      assert.equal(cookieFrom(r.setCookies), null);
    }
  });

  test("refresh and logout require the header and an allowed origin", async () => {
    const u = await createUser("Session Csrf2");
    const cookie = cookieFrom((await login(u)).setCookies);
    assert.equal((await post("/api/auth/refresh", { cookie, headers: { Origin: ORIGIN } })).status, 403);
    assert.equal((await post("/api/auth/refresh", { cookie, headers: { "X-NexusFlow-CSRF": "1", Origin: "http://localhost:9999" } })).status, 403);
    assert.equal((await post("/api/auth/logout", { cookie, headers: { Origin: ORIGIN } })).status, 403);
    assert.equal((await post("/api/auth/refresh", { cookie, headers: web })).status, 200, "still valid after rejected attempts");
  });
});

describe("rotation, grace window and replay", () => {
  test("refresh rotates the cookie; the new access token authenticates /api/me", async () => {
    const u = await createUser("Session Rotate");
    const c1 = cookieFrom((await login(u)).setCookies);
    const r = await post("/api/auth/refresh", { cookie: c1, headers: web });
    assert.equal(r.status, 200);
    const c2 = cookieFrom(r.setCookies);
    assert.ok(c2 && c2 !== c1, "rotated");
    const me = await fetch(env.baseUrl + "/api/me", { headers: { Authorization: `Bearer ${r.body.token}` } });
    assert.equal(me.status, 200);
  });

  test("two tabs refreshing with the same cookie concurrently both succeed (grace) without revoking the family", async () => {
    const u = await createUser("Session Tabs");
    const c1 = cookieFrom((await login(u)).setCookies);
    const [a, b] = await Promise.all([post("/api/auth/refresh", { cookie: c1, headers: web }), post("/api/auth/refresh", { cookie: c1, headers: web })]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const winner = cookieFrom(a.setCookies) || cookieFrom(b.setCookies);
    assert.ok(winner, "exactly the rotation winner sets a new cookie");
    assert.equal(Boolean(cookieFrom(a.setCookies)) + Boolean(cookieFrom(b.setCookies)), 1);
    assert.equal((await post("/api/auth/refresh", { cookie: winner, headers: web })).status, 200, "family still valid");
  });

  test("replaying a rotated token after the grace window revokes the whole family", async () => {
    const u = await createUser("Session Replay");
    const c1 = cookieFrom((await login(u)).setCookies);
    const c2 = cookieFrom((await post("/api/auth/refresh", { cookie: c1, headers: web })).setCookies);
    await new Promise((r) => setTimeout(r, 1700));
    const replay = await post("/api/auth/refresh", { cookie: c1, headers: web });
    assert.equal(replay.status, 401);
    assert.equal(replay.body.code, "SESSION_EXPIRED");
    assert.equal((await post("/api/auth/refresh", { cookie: c2, headers: web })).status, 401, "legitimate successor revoked too");
  });

  test("garbage and oversized cookies are refused; no cookie = nothing to restore (204)", async () => {
    assert.equal((await post("/api/auth/refresh", { headers: web })).status, 204);
    assert.equal((await post("/api/auth/refresh", { cookie: "nf_rt=not-a-token", headers: web })).status, 401);
    assert.equal((await post("/api/auth/refresh", { cookie: `nf_rt=${"a".repeat(5000)}`, headers: web })).status, 401);
  });
});

describe("revocation", () => {
  test("logout revokes the refresh family and clears the cookie", async () => {
    const u = await createUser("Session Logout");
    const c1 = cookieFrom((await login(u)).setCookies);
    const out = await post("/api/auth/logout", { cookie: c1, headers: web });
    assert.equal(out.status, 200);
    assert.ok(out.setCookies.some((s) => s.startsWith("nf_rt=;") && /Max-Age=0/.test(s)));
    assert.equal((await post("/api/auth/refresh", { cookie: c1, headers: web })).status, 401);
  });

  test("password reset revokes every web session and the live access token", async () => {
    const u = await createUser("Session Reset");
    const r = await login(u);
    const cookie = cookieFrom(r.setCookies);
    const PasswordReset = (await import("../../models/PasswordReset.js")).default;
    const { randomToken, sha256hex } = await import("../../services/googleOAuth.js");
    const tok = randomToken(32);
    await PasswordReset.create({ userId: u.user._id, tokenHash: sha256hex(tok), expiresAt: new Date(Date.now() + 600_000) });
    const reset = await post("/api/auth/reset-password", { body: { token: tok, password: "NewValid12345", confirmPassword: "NewValid12345" } });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    assert.equal((await post("/api/auth/refresh", { cookie, headers: web })).status, 401, "refresh revoked");
    const me = await fetch(env.baseUrl + "/api/me", { headers: { Authorization: `Bearer ${r.body.token}` } });
    assert.equal(me.status, 401, "in-memory access token revoked by tokenVersion");
  });
});

describe("headers and socket origin", () => {
  test("API responses carry security headers and no X-Powered-By", async () => {
    const res = await fetch(env.baseUrl + "/health/live");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.equal(res.headers.get("x-powered-by"), null);
  });

  test("socket handshake from a foreign browser origin is rejected; allowed origin and native (no Origin) connect", async () => {
    const { io: ioClient } = await import("socket.io-client");
    const u = await createUser("Session Socket");
    const tryConnect = (extraHeaders) => new Promise((resolve) => {
      const s = ioClient(env.baseUrl, { auth: { token: u.token }, transports: ["websocket"], reconnection: false, forceNew: true, extraHeaders });
      s.once("connect", () => { s.close(); resolve("connected"); });
      s.once("connect_error", (e) => { s.close(); resolve(e.message); });
    });
    assert.equal(await tryConnect({ Origin: "https://evil.example" }), "ORIGIN_REJECTED");
    assert.equal(await tryConnect({ Origin: ORIGIN }), "connected");
    assert.equal(await tryConnect(undefined), "connected");
  });
});
