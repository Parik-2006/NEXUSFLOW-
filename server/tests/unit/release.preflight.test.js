/**
 * Release preflight (read-only) — configuration validation with SYNTHETIC values.
 * No secret is real; nothing connects anywhere.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { checkServerEnv, decodeKeyLength, parseMongoTarget, results } from "../../scripts/ops/releasePreflight.js";

const good = () => ({
  NODE_ENV: "production", MONGO_URI: "mongodb+srv://u:p@cluster0.example.mongodb.net/nexusflow?retryWrites=true",
  JWT_SECRET: crypto.randomBytes(48).toString("base64"), FRONTEND_URL: "https://nexusflow-eta.vercel.app",
  TRUST_PROXY: "1", MONGO_AUTO_INDEX: "false", SCRUM_PRODUCTION_ENABLED: "true",
  GITHUB_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"), GITHUB_TOKEN_ENCRYPTION_KEY_ID: "k1",
  GITHUB_TOKEN_LEGACY_KEY: "synthetic-legacy-key-0123456789abcdef", GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "x",
  GOOGLE_REDIRECT_URI: "https://nexusflow-nxeg.onrender.com/api/auth/google/callback",
  GITHUB_CLIENT_ID: "x", GITHUB_CLIENT_SECRET: "x", GITHUB_REDIRECT_URI: "https://nexusflow-nxeg.onrender.com/api/github/auth/callback",
  GEMINI_API_KEY: "x", OPENROUTER_FREE_MODELS: "google/gemma-4-26b-a4b-it:free",
});
const fails = () => results.filter((r) => r.status === "FAIL").map((r) => r.check);
beforeEach(() => { results.length = 0; });

test("intended production configuration passes (pre-cutover)", () => {
  checkServerEnv(good());
  assert.deepEqual(fails(), []);
});

test("post-cutover stage requires the Vercel Google callback", () => {
  checkServerEnv(good(), { stage: "post-cutover" });
  assert.deepEqual(fails(), ["GOOGLE_REDIRECT_URI (post-cutover)"]);
});

test("each production rule fails closed", () => {
  const bad = {
    ...good(), NODE_ENV: "development", SCRUM_PRODUCTION_ENABLED: "yes", METHODOLOGY_RELEASE_CHANNEL: "development",
    MONGO_AUTO_INDEX: "true", TRUST_PROXY: "", FRONTEND_URL: "http://localhost:8081", JWT_SECRET: "short",
    GITHUB_TOKEN_ENCRYPTION_KEY: "not-32-bytes", GITHUB_TOKEN_ENCRYPTION_KEY_ID: "bad id!", BREVO_API_KEY: "x",
    NEXUSFLOW_LOCAL_DEV: "1", OPENROUTER_FREE_MODELS: "openai/gpt-5", MONGO_URI: "mongodb://127.0.0.1:27017/nexusflow_dev",
  };
  checkServerEnv(bad);
  const f = fails();
  for (const c of ["NODE_ENV=production", "SCRUM_PRODUCTION_ENABLED=true", "METHODOLOGY_RELEASE_CHANNEL unset or production",
    "MONGO_AUTO_INDEX=false", "TRUST_PROXY=1", "FRONTEND_URL exact web origin", "JWT_SECRET ≥ 32 bytes",
    "GITHUB_TOKEN_ENCRYPTION_KEY decodes to 32 bytes", "GITHUB_TOKEN_ENCRYPTION_KEY_ID format",
    "local-only / experimental / e-mail variables unset", "OPENROUTER_FREE_MODELS only :free ids",
    "MONGO_URI is remote (not local)", "MONGO_URI database = nexusflow", "required variable names present"]) {
    assert.ok(f.includes(c), `expected FAIL: ${c}`);
  }
});

test("re-using the legacy key as the new AES-GCM key is refused", () => {
  const e = good(); e.GITHUB_TOKEN_LEGACY_KEY = e.GITHUB_TOKEN_ENCRYPTION_KEY;
  checkServerEnv(e);
  assert.deepEqual(fails(), ["new GCM key differs from the legacy key"]);
});

test("no secret value appears in any result detail", () => {
  const e = good(); checkServerEnv(e);
  const text = JSON.stringify(results);
  for (const k of ["JWT_SECRET", "GITHUB_TOKEN_ENCRYPTION_KEY", "GITHUB_TOKEN_LEGACY_KEY"]) assert.equal(text.includes(e[k]), false, k);
  assert.equal(text.includes("u:p@"), false, "no URI credentials");
  assert.equal(text.includes("cluster0"), false, "cluster host masked");
});

test("key and URI helpers", () => {
  assert.equal(decodeKeyLength(crypto.randomBytes(32).toString("hex")), 32);
  assert.equal(decodeKeyLength(crypto.randomBytes(32).toString("base64url")), 32);
  assert.equal(decodeKeyLength(crypto.randomBytes(16).toString("base64")), 16);
  assert.deepEqual(parseMongoTarget("mongodb://127.0.0.1:27017,localhost:27018/x?replicaSet=r"), { srv: false, hosts: ["127.0.0.1", "localhost"], db: "x", local: true });
  assert.equal(parseMongoTarget("mongodb+srv://a:b@c.d.net/nexusflow").local, false);
});

test("inside-repository detection works across drives", async () => {
  const { isInside } = await import("../../scripts/ops/releasePreflight.js");
  const path = await import("node:path");
  const root = path.resolve("repo-root-x");
  assert.equal(isInside(root, path.join(root, "a", "b")), true);
  assert.equal(isInside(root, root), true);
  assert.equal(isInside(root, path.resolve(root, "..", "elsewhere")), false);
  if (process.platform === "win32") assert.equal(isInside("P:\\repo", "C:\\backup"), false);
});
