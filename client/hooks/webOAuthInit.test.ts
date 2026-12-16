/**
 * Release fix 2026-12-16: web Google sign-in returned silently to /login.
 * Cause: the one-time `auth_code` was redeemed by the "/" route, but AuthGate
 * (session restore finished, token still null) replaced "/" with /login before
 * that route ever ran, so no exchange request was made. The code is now taken
 * and redeemed inside AuthProvider initialisation, while `loading` holds every
 * route guard. Browser-level verification: e2e/googleOAuthWeb.e2e.mjs.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { takeWebAuthCode, AUTH_CODE_RE } from "../utils/webOAuthCode";

const CODE = "A".repeat(43);
const hist = () => { const calls: string[] = []; return { calls, replaceState: (_d: unknown, _u: string, url?: string) => { calls.push(String(url)); } }; };

describe("takeWebAuthCode", () => {
  test("returns the code and removes it from the address bar before use", () => {
    const h = hist();
    assert.equal(takeWebAuthCode({ pathname: "/", search: `?auth_code=${CODE}` }, h), CODE);
    assert.deepEqual(h.calls, ["/"]);
  });
  test("keeps unrelated query parameters and the hash", () => {
    const h = hist();
    takeWebAuthCode({ pathname: "/", search: `?x=1&auth_code=${CODE}`, hash: "#h" }, h);
    assert.deepEqual(h.calls, ["/?x=1#h"]);
  });
  test("no code: nothing taken, history untouched", () => {
    const h = hist();
    assert.equal(takeWebAuthCode({ pathname: "/login", search: "?auth_error=cancelled" }, h), null);
    assert.equal(h.calls.length, 0);
  });
  test("malformed code is stripped but never redeemed", () => {
    const h = hist();
    assert.equal(takeWebAuthCode({ pathname: "/", search: "?auth_code=<script>" }, h), null);
    assert.deepEqual(h.calls, ["/"]);
    assert.ok(!AUTH_CODE_RE.test("short"));
  });
});

describe("initialisation order contract", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const ctx = fs.readFileSync(path.join(root, "context", "AuthContext.tsx"), "utf8");
  const index = fs.readFileSync(path.join(root, "app", "index.tsx"), "utf8");
  test("AuthProvider redeems the web code inside session initialisation, before the refresh fallback", () => {
    const restore = ctx.slice(ctx.indexOf("const restoreSession"), ctx.indexOf("setLoading(false)"));
    const take = restore.indexOf("takeWebAuthCode(");
    assert.ok(take > 0, "code taken during initialisation (loading still true)");
    assert.ok(take < restore.indexOf("completeGoogleSignIn(code)"));
    assert.ok(restore.indexOf("completeGoogleSignIn(code)") < restore.indexOf("refreshWebSession()"));
  });
  test("initialisation runs once per page load (no duplicate exchange)", () => {
    assert.match(ctx, /initRef\.current \?\?= restoreSession\(\)/);
  });
  test("the entry route no longer redeems codes (a guard could unmount it first)", () => {
    assert.doesNotMatch(index, /completeGoogleSignIn|auth_code"\)/);
  });
});
