/**
 * Release review: how passwords and reset tokens are actually stored, using
 * synthetic users on an isolated in-memory database. Never prints a hash.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { startTestEnvironment } from "../helpers/testEnv.js";

let env;
before(async () => {
  env = await startTestEnvironment();
  (await import("../../utils/mailer.js")).setMailTransportForTests({ sendMail: async () => ({}) }); // synthetic transport; nothing is sent
});
after(async () => env?.stop());

const PW = "Synthetic-pass-42";
async function call(method, path, { body, token } = {}) {
  const res = await fetch(env.baseUrl + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}
const users = () => mongoose.connection.db.collection("users");

test("signup stores a bcrypt hash (cost 10), never the plaintext; e-mail normalised and unique", async () => {
  const r = await call("POST", "/api/auth/signup", { body: { name: "Storage One", email: "  Storage.One@Example.TEST ", password: PW, confirmPassword: PW } });
  assert.ok(r.status < 300, r.text);
  const doc = await users().findOne({ email: "storage.one@example.test" });
  assert.ok(doc, "e-mail stored trimmed and lower-cased");
  assert.ok(doc._id instanceof mongoose.Types.ObjectId);
  assert.notEqual(doc.password, PW);
  assert.match(doc.password, /^\$2[aby]\$10\$[./A-Za-z0-9]{53}$/, "bcrypt, cost 10");
  assert.equal(JSON.stringify(doc).includes(PW), false, "plaintext nowhere in the stored document");
  const dup = await call("POST", "/api/auth/signup", { body: { name: "Dup", email: "STORAGE.ONE@example.test", password: PW, confirmPassword: PW } });
  assert.ok(dup.status >= 400 && dup.status < 500, `duplicate e-mail refused (${dup.status})`);
  assert.equal(await users().countDocuments({ email: "storage.one@example.test" }), 1);
});

test("signup, login and /api/me responses never contain the password or its hash", async () => {
  const doc = await users().findOne({ email: "storage.one@example.test" });
  const login = await call("POST", "/api/auth/login", { body: { email: "storage.one@example.test", password: PW } });
  assert.equal(login.status, 200, login.text);
  const me = await call("GET", "/api/me", { token: login.body.token });
  assert.equal(me.status, 200, me.text);
  for (const r of [login, me]) {
    assert.equal(r.text.includes(doc.password), false, "hash not in response");
    assert.equal(r.text.includes(PW), false, "plaintext not in response");
    assert.equal(/"password"\s*:/.test(r.text), false, "no password field");
  }
});

test("login compares against the hash: wrong password refused, right one accepted", async () => {
  assert.equal((await call("POST", "/api/auth/login", { body: { email: "storage.one@example.test", password: "Wrong-pass-42" } })).status, 401);
  assert.equal((await call("POST", "/api/auth/login", { body: { email: "STORAGE.ONE@example.test", password: PW } })).status, 200);
});

test("profile updates cannot set the password", async () => {
  const login = await call("POST", "/api/auth/login", { body: { email: "storage.one@example.test", password: PW } });
  const before = (await users().findOne({ email: "storage.one@example.test" })).password;
  await call("PATCH", "/api/me", { token: login.body.token, body: { password: "Hijack-pass-42", bio: "x" } });
  assert.equal((await users().findOne({ email: "storage.one@example.test" })).password, before);
});

test("password-reset tokens are stored only as SHA-256 hashes", async () => {
  const r = await call("POST", "/api/auth/forgot-password", { body: { email: "storage.one@example.test" } });
  assert.ok(r.status < 300, r.text);
  // the token is created after the (uniform, enumeration-safe) response is sent
  let resets = [];
  for (let i = 0; i < 50 && resets.length === 0; i++) {
    resets = await mongoose.connection.db.collection("passwordresets").find({}).toArray();
    if (!resets.length) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(resets.length >= 1);
  for (const d of resets) {
    assert.match(d.tokenHash, /^[a-f0-9]{64}$/, "hex SHA-256");
    assert.equal(Object.keys(d).some((k) => /^(token|rawToken|plainToken)$/.test(k)), false, "no raw token field");
  }
});

test("a password longer than 72 bytes is refused at signup (bcrypt would ignore the tail)", async () => {
  const long = "a1".repeat(36) + "tail";
  const r = await call("POST", "/api/auth/signup", { body: { name: "Long", email: "long@example.test", password: long, confirmPassword: long } });
  assert.equal(r.status, 400, r.text);
  assert.equal(await users().countDocuments({ email: "long@example.test" }), 0);
});

test("requesting a reset does not sign the owner out (only completing it does)", async () => {
  const ORIGIN = "http://localhost:8081";
  const res = await fetch(env.baseUrl + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN, "X-NexusFlow-CSRF": "1" }, body: JSON.stringify({ email: "storage.one@example.test", password: PW, session: "cookie" }) });
  assert.equal(res.status, 200);
  const cookie = (res.headers.getSetCookie() || []).find((c) => c.startsWith("nf_rt=")).split(";")[0];
  await call("POST", "/api/auth/forgot-password", { body: { email: "storage.one@example.test" } });
  await new Promise((r) => setTimeout(r, 500)); // let the post-response work finish
  const refresh = await fetch(env.baseUrl + "/api/auth/refresh", { method: "POST", headers: { Origin: ORIGIN, "X-NexusFlow-CSRF": "1", Cookie: cookie } });
  assert.equal(refresh.status, 200, "a third party's reset request must not revoke the session");
});
