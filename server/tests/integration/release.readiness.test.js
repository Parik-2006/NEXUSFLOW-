/**
 * Final release (2026-12-15): readiness follows the MANDATORY dependency (MongoDB)
 * after startup, recovers on reconnection, and never depends on AI providers.
 * Isolated in-memory replica set; no AI keys configured.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { startTestEnvironment, makeClient } from "../helpers/testEnv.js";

let env, req, L;
before(async () => {
  env = await startTestEnvironment(); // blanks real AI keys
  req = makeClient(env.baseUrl);
  L = await import("../../utils/appLifecycle.js");
});
after(async () => {
  if (mongoose.connection.readyState !== 1) await mongoose.connect(env.uri);
  await env?.stop();
});

test("ready 200 without any AI provider; 503 while MongoDB is down; 200 again after reconnect; live stays 200", async () => {
  L.markStartupComplete();
  for (const k of ["GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY"]) assert.ok(!process.env[k], `${k} must be unset in this test`);
  const up = await req("GET", "/health/ready");
  assert.equal(up.status, 200);
  assert.equal(up.body.checks.database, "connected");
  assert.equal(up.body.optional.ai, "not_configured");

  await mongoose.disconnect();
  const down = await req("GET", "/health/ready");
  assert.equal(down.status, 503);
  assert.notEqual(down.body.checks.database, "connected");
  assert.equal((await req("GET", "/health/live")).status, 200, "liveness has no dependencies");
  const api = await req("GET", "/api/dashboard/summary");
  assert.equal(api.status, 503);
  assert.equal(api.body.code, "DATABASE_UNAVAILABLE");
  assert.equal(JSON.stringify([down.body, api.body]).includes("mongodb://"), false, "no connection string leaked");

  await mongoose.connect(env.uri);
  const again = await req("GET", "/health/ready");
  assert.equal(again.status, 200);
});
