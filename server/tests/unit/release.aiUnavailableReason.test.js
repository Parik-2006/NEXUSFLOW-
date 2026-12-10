/**
 * Release: every AI-unavailable result carries a stable, user-facing reason
 * (quota, rate limit, provider down, no eligible free model, configuration
 * missing, timeout) and never a provider's raw error text. Providers mocked.
 */
process.env.COORDINATION_STORE = "memory";
import { test, describe, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

process.env.GEMINI_API_KEY = "test-gemini-key";
process.env.GROQ_API_KEY = "test-groq-key";
delete process.env.OPENROUTER_API_KEY;

const R = await import("../../services/omniRoute.js");
const { setRegistryForTests, routableModels, inventory } = await import("../../services/ai/modelRegistry.js");
const realFetch = R.aiDeps.fetch;
const resp = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
const SECRET_TEXT = "internal-host-10.0.0.7 key=sk-should-never-leak";

beforeEach(async () => { R.aiDeps.now = () => Date.now(); R.aiDeps.verifyScope = async () => true; await R.resetAiRoutingState({ env: { AI_REQUEST_DEADLINE_MS: "25000" } }); });
after(() => { R.aiDeps.fetch = realFetch; R.stopAiBackground(); setRegistryForTests(); });

const run = (status, text = SECRET_TEXT) => { R.aiDeps.fetch = async () => resp(status, { error: { message: text } }); return R.omniRouteGenerate({ prompt: "hi" }); };
const noLeak = (r) => { const s = JSON.stringify({ message: r.message, reason: r.reason, status: r.status }); assert.ok(!s.includes("10.0.0.7") && !s.includes("sk-should")); };

describe("unavailable reasons", () => {
  test("quota exhausted", async () => { const r = await run(429, "Quota exceeded: per day " + SECRET_TEXT); assert.equal(r.reason, "quota_exhausted"); assert.equal(r.meta.reason, "quota_exhausted"); noLeak(r); });
  test("rate limited", async () => { const r = await run(429, "slow down " + SECRET_TEXT); assert.equal(r.reason, "rate_limited"); assert.match(r.message, /rate limit/i); noLeak(r); });
  test("provider unavailable", async () => { const r = await run(503); assert.equal(r.reason, "provider_unavailable"); noLeak(r); });
  test("configuration rejected by provider", async () => { const r = await run(401); assert.equal(r.reason, "configuration_missing"); noLeak(r); });
  test("timeout", async () => {
    R.aiDeps.fetch = (_u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason), { once: true }));
    const r = await R.omniRouteGenerate({ prompt: "hi", deadlineMs: 1000 });
    assert.equal(r.reason, "timeout"); noLeak(r);
  });
  test("no provider key configured", async () => {
    const saved = { g: process.env.GEMINI_API_KEY, q: process.env.GROQ_API_KEY };
    delete process.env.GEMINI_API_KEY; delete process.env.GROQ_API_KEY;
    try { const r = await R.omniRouteGenerate({ prompt: "hi" }); assert.equal(r.reason, "configuration_missing"); }
    finally { process.env.GEMINI_API_KEY = saved.g; process.env.GROQ_API_KEY = saved.q; }
  });
  test("no eligible free model: no network call", async () => {
    let calls = 0; R.aiDeps.fetch = async () => { calls++; return resp(200, {}); };
    setRegistryForTests({ AI_DISABLED_MODELS: inventory().map((e) => e.model).join(",") });
    try {
      assert.equal(routableModels("chat").length, 0);
      const r = await R.omniRouteGenerate({ prompt: "hi" });
      assert.equal(r.reason, "no_eligible_model"); assert.equal(calls, 0); assert.equal(r.available, false); assert.equal(r.content, null);
    } finally { setRegistryForTests(); }
  });
  test("one free provider fails, the next free provider answers", async () => {
    R.aiDeps.fetch = async (url) => (url.includes("generativelanguage") ? resp(503, {}) : resp(200, { choices: [{ message: { content: "ok" } }] }));
    const r = await R.omniRouteGenerate({ prompt: "hi" });
    assert.equal(r.provider, "groq"); assert.equal(r.content, "ok"); assert.equal(r.reason, undefined);
  });
});

describe("structured helper used by Decision / Guidance", () => {
  test("reports why the optional AI layer gave no answer", async () => {
    const { callOmniRouteStructured } = await import("../../routes/teams/shared.js");
    R.aiDeps.fetch = async () => resp(429, { error: { message: "Quota exceeded: per day" } });
    const out = {};
    assert.equal(await callOmniRouteStructured("sys", "user", 5000, out), null);
    assert.equal(out.reason, "quota_exhausted");
    R.aiDeps.fetch = async (url) => resp(200, url.includes("generativelanguage") ? { candidates: [{ content: { parts: [{ text: "not json" }] } }] } : { choices: [{ message: { content: "not json" } }] });
    const out2 = {};
    assert.equal(await callOmniRouteStructured("sys", "user", 5000, out2), null);
    assert.ok(["invalid_output", "provider_unavailable"].includes(out2.reason), out2.reason);
  });
});
