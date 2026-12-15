/**
 * Final release hardening (2026-12-15): login must not reveal account existence
 * through response time, and repeated failures must leave a structured,
 * secret-free security event. Synthetic users, isolated in-memory database.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { startTestEnvironment } from "../helpers/testEnv.js";

let env;
before(async () => { env = await startTestEnvironment(); });
after(async () => env?.stop());

const PW = "Synthetic-pass-42";
async function post(path, body) {
  const t0 = performance.now();
  const res = await fetch(env.baseUrl + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await res.text();
  return { status: res.status, ms: performance.now() - t0 };
}
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

test("unknown-account and wrong-password logins take comparable time (no enumeration oracle)", async () => {
  assert.ok((await post("/api/auth/signup", { name: "Timing One", email: "timing.one@example.test", password: PW, confirmPassword: PW })).status < 300);
  const known = [], unknown = [];
  for (let round = 0; round < 2; round++) {
    // ≤ 4 failures per account per round stays under the 5-failure lockout; success resets it.
    for (let i = 0; i < 4; i++) {
      const k = await post("/api/auth/login", { email: "timing.one@example.test", password: "Wrong-pass-42" });
      assert.equal(k.status, 401); known.push(k.ms);
      const u = await post("/api/auth/login", { email: `nobody.${round}.${i}@example.test`, password: "Wrong-pass-42" });
      assert.equal(u.status, 401); unknown.push(u.ms);
    }
    assert.equal((await post("/api/auth/login", { email: "timing.one@example.test", password: PW })).status, 200);
  }
  const mk = median(known), mu = median(unknown);
  // Before the fix: unknown ≈ 1–5 ms vs known ≈ 100+ ms (ratio < 0.1).
  assert.ok(mu >= 0.5 * mk, `unknown median ${mu.toFixed(1)} ms vs known ${mk.toFixed(1)} ms`);
});

test("lockout emits security:login_locked with a keyed account key, never the address", async () => {
  const email = "locked.user@example.test";
  const lines = [];
  const orig = console.warn;
  console.warn = (l) => { lines.push(String(l)); };
  let last;
  try {
    for (let i = 0; i < 6; i++) last = await post("/api/auth/login", { email, password: "Wrong-pass-42" });
  } finally { console.warn = orig; }
  assert.equal(last.status, 429);
  const ev = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.message === "security:login_locked");
  assert.ok(ev, "event emitted");
  assert.match(ev.accountKey, /^[0-9a-f]{16}$/);
  assert.notEqual(ev.accountKey, createHash("sha256").update(email).digest("hex").slice(0, 16), "keyed HMAC, not a plain (confirmable) hash");
  const all = lines.join("\n");
  assert.equal(all.includes(email), false, "address not logged");
  assert.equal(all.includes("Wrong-pass-42"), false, "password not logged");
});
