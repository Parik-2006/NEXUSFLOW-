/**
 * Phase 5.1: refresh-cookie attributes. No database: exercises setRefreshCookie
 * on a stub response under different environments.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { setRefreshCookie, clearRefreshCookie } from "../../services/sessionService.js";

function capture(fn) {
  const headers = [];
  fn({ append: (name, value) => { assert.equal(name, "Set-Cookie"); headers.push(value); } });
  return headers[0];
}
function withEnv(env, fn) {
  const keys = ["NODE_ENV", "SESSION_COOKIE_SECURE", "SESSION_COOKIE_SAMESITE", "SESSION_COOKIE_PARTITIONED"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, env);
    return fn();
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

test("production refresh cookie is HttpOnly, Secure, SameSite=Lax and scoped to /api/auth", () => {
  const c = withEnv({ NODE_ENV: "production" }, () => capture((res) => setRefreshCookie(res, "tok", 14 * 86_400_000)));
  assert.match(c, /^nf_rt=tok; /);
  for (const part of ["Path=/api/auth", "HttpOnly", "SameSite=Lax", "Secure", "Max-Age=1209600"]) assert.ok(c.split("; ").includes(part), `${part} in ${c}`);
});

test("SESSION_COOKIE_SECURE=false cannot remove Secure in production", () => {
  const c = withEnv({ NODE_ENV: "production", SESSION_COOKIE_SECURE: "false" }, () => capture((res) => setRefreshCookie(res, "tok", 60_000)));
  assert.ok(c.split("; ").includes("Secure"), c);
});

test("local development over http omits Secure unless explicitly enabled", () => {
  const dev = withEnv({ NODE_ENV: "development" }, () => capture((res) => setRefreshCookie(res, "tok", 60_000)));
  assert.ok(!dev.split("; ").includes("Secure"), dev);
  const staging = withEnv({ NODE_ENV: "development", SESSION_COOKIE_SECURE: "true" }, () => capture((res) => setRefreshCookie(res, "tok", 60_000)));
  assert.ok(staging.split("; ").includes("Secure"), staging);
});

test("SameSite=None always carries Secure; clearing expires the cookie on the same path", () => {
  const none = withEnv({ NODE_ENV: "development", SESSION_COOKIE_SAMESITE: "none" }, () => capture((res) => setRefreshCookie(res, "tok", 60_000)));
  assert.ok(none.split("; ").includes("SameSite=None") && none.split("; ").includes("Secure"), none);
  const cleared = withEnv({ NODE_ENV: "production" }, () => capture((res) => clearRefreshCookie(res)));
  assert.ok(cleared.startsWith("nf_rt=; ") && cleared.includes("Max-Age=0") && cleared.includes("Path=/api/auth"), cleared);
});
