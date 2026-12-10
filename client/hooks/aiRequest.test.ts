/** Phase 4 (Tasks 4 / 9): client AI request deadline, cancellation and truthful states. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { aiFetch, describeAiStatus, errorFromBody, newClientRequestId, parseAdvisorChatResponse } from "../utils/aiRequest";

const hang: typeof fetch = ((_: any, init: any) => new Promise((_r, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))))) as any;
const ok = (status: number, body: unknown): typeof fetch => (async () => ({ ok: status < 400, status, json: async () => body })) as any;

test("client deadline produces a timeout state (never an answer)", async () => {
  const r = await aiFetch("http://x", { token: "t", body: {}, timeoutMs: 30, fetchImpl: hang });
  assert.equal(r.status, "timeout");
  assert.match(describeAiStatus(r.status), /No answer was generated/);
});
test("user cancellation produces a canceled state", async () => {
  const ctl = new AbortController();
  const p = aiFetch("http://x", { token: "t", body: {}, signal: ctl.signal, fetchImpl: hang, timeoutMs: 5000 });
  ctl.abort();
  assert.equal((await p).status, "canceled");
});
test("HTTP errors and success are distinguished", async () => {
  assert.equal((await aiFetch("http://x", { token: "t", body: {}, fetchImpl: ok(429, { error: "limit" }) })).httpStatus, 429);
  const r = await aiFetch("http://x", { token: "t", body: {}, fetchImpl: ok(200, { success: true }) });
  assert.equal(r.status, "ok");
  assert.equal(r.data.success, true);
});
test("status descriptions are truthful and retry hints use real retry-after", () => {
  assert.match(describeAiStatus("rate_limited", 12_000), /about 12 s/);
  assert.match(describeAiStatus("unavailable"), /Project management features keep working/);
  assert.match(describeAiStatus("quota_exhausted"), /quota/);
});
test("client request ids are valid idempotency keys", () => {
  const id = newClientRequestId();
  assert.match(id, /^[A-Za-z0-9._:-]{8,64}$/);
  assert.notEqual(id, newClientRequestId());
});

test("advisor chat parser keeps provider answers and their provenance", () => {
  const r = parseAdvisorChatResponse({ conversationId: "c1", assistantMessage: { _id: "m1", content: "Hello", provider: "groq", model: "llama", status: "ok", feedback: { rating: "helpful" } } });
  assert.equal(r.conversationId, "c1");
  assert.deepEqual(r.assistantMessage, { _id: "m1", content: "Hello", provider: "groq", model: "llama", status: "ok", feedback: { rating: "helpful", comment: undefined } });
});

test("advisor chat parser never turns a malformed reply into an AI answer", () => {
  assert.equal(parseAdvisorChatResponse("not json").assistantMessage?.status, "invalid_output");
  assert.equal(parseAdvisorChatResponse({ assistantMessage: { provider: "gemini", status: "ok", content: { html: "<b>" } } }).assistantMessage?.status, "invalid_output");
  assert.equal(parseAdvisorChatResponse({ assistantMessage: "text" }).assistantMessage?.status, "invalid_output");
  assert.equal(parseAdvisorChatResponse({ assistantMessage: { provider: "none", content: "" } }).assistantMessage?.status, "unavailable");
  assert.equal(parseAdvisorChatResponse({ deduplicated: true }).assistantMessage, null);
  assert.equal(errorFromBody({ error: "Denied" }), "Denied");
  assert.equal(errorFromBody({ error: { secret: 1 } }), undefined);
});

test("AI unavailable reasons: each server reason has a specific message; unknown reasons fall back", () => {
  const cases: Record<string, RegExp> = {
    quota_exhausted: /quota exhausted/i, rate_limited: /rate limit/i, provider_unavailable: /temporarily unavailable/i,
    no_eligible_model: /no eligible free model/i, configuration_missing: /not configured/i, timeout: /timed out/i,
  };
  for (const [reason, re] of Object.entries(cases)) assert.match(describeAiStatus("unavailable", null, reason), re, reason);
  assert.equal(describeAiStatus("unavailable", null, "<script>"), describeAiStatus("unavailable"));
  const parsed = parseAdvisorChatResponse({ assistantMessage: { provider: "none", content: "x", status: "quota_exhausted", reason: "quota_exhausted" } }).assistantMessage;
  assert.equal(parsed?.reason, "quota_exhausted");
  assert.equal(parseAdvisorChatResponse({ assistantMessage: { provider: "groq", content: "hi", status: "ok", reason: "timeout" } }).assistantMessage?.reason, undefined);
});
