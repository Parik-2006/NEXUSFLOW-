// HTTPS e-mail transports (Brevo / Resend): selection, request shape,
// sanitized failure reasons, quota handling. fetch is mocked — nothing is sent.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

const KEYS = ["EMAIL_TRANSPORT", "BREVO_API_KEY", "RESEND_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM", "MAIL_FROM"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const M = await import("../../utils/mailer.js");
let calls;
const reply = (status, body = {}) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
beforeEach(() => { for (const k of KEYS) delete process.env[k]; calls = []; M.setMailTransportForTests(null); M.mailDeps.now = () => Date.now(); });
after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
const mock = (status, body) => { M.mailDeps.fetch = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return reply(status, body); }; };

test("nothing configured → not_configured, recovery unavailable", async () => {
  assert.equal(M.activeTransport(), null);
  assert.deepEqual(M.mailerStatus(), { available: false, reason: "not_configured" });
  assert.deepEqual(await M.sendMail({ to: "a@test.local", subject: "s", text: "t", html: "h" }), { delivered: false, reason: "not_configured" });
});
test("Brevo over HTTPS: api-key header, verified sender, 201 = accepted", async () => {
  process.env.BREVO_API_KEY = "xkeysib-test"; process.env.MAIL_FROM = "NexusFlow <owner@example.test>";
  mock(201, { messageId: "<x@relay>" });
  const r = await M.sendMail({ to: "user@test.local", subject: "Reset", text: "t", html: "<p>h</p>" });
  assert.deepEqual(r, { delivered: true, transport: "brevo" });
  assert.equal(calls[0].url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(calls[0].init.headers["api-key"], "xkeysib-test");
  assert.deepEqual(calls[0].body.sender, { name: "NexusFlow", email: "owner@example.test" });
  assert.deepEqual(calls[0].body.to, [{ email: "user@test.local" }]);
});
test("Resend over HTTPS: bearer key", async () => {
  process.env.RESEND_API_KEY = "re_test"; process.env.MAIL_FROM = "no-reply@example.test";
  mock(200, { id: "1" });
  assert.equal((await M.sendMail({ to: "u@test.local", subject: "s", text: "t", html: "h" })).delivered, true);
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.equal(calls[0].init.headers.Authorization, "Bearer re_test");
});
test("explicit EMAIL_TRANSPORT wins; missing sender = not configured", () => {
  process.env.BREVO_API_KEY = "k"; process.env.RESEND_API_KEY = "k2"; process.env.MAIL_FROM = "x@example.test";
  process.env.EMAIL_TRANSPORT = "resend";
  assert.equal(M.activeTransport(), "resend");
  delete process.env.MAIL_FROM;
  assert.equal(M.activeTransport(), null);
});
test("failures are classified and never leak provider text", async () => {
  process.env.BREVO_API_KEY = "k"; process.env.MAIL_FROM = "x@example.test";
  const cases = [[401, { message: "Key not found SECRET-DETAIL" }, "rejected"], [400, { code: "unauthorized" }, "rejected"], [429, { message: "Too many requests" }, "rate_limited"], [500, {}, "unavailable"]];
  for (const [status, body, reason] of cases) {
    mock(status, body);
    const r = await M.sendMail({ to: "u@test.local", subject: "s", text: "t", html: "h" });
    assert.deepEqual(r, { delivered: false, reason }, `${status}`);
    assert.ok(!JSON.stringify(r).includes("SECRET"));
  }
  M.mailDeps.fetch = async () => { throw new Error("ECONNRESET internal"); };
  assert.deepEqual(await M.sendMail({ to: "u@test.local", subject: "s", text: "t", html: "h" }), { delivered: false, reason: "unavailable" });
});
test("quota exhausted → recovery unavailable until next UTC midnight, no further provider calls", async () => {
  process.env.RESEND_API_KEY = "k"; process.env.MAIL_FROM = "x@example.test";
  const t0 = Date.UTC(2026, 11, 10, 15, 0, 0);
  M.mailDeps.now = () => t0;
  mock(429, { name: "daily_quota_exceeded", message: "You have exceeded your daily email sending quota." });
  assert.deepEqual(await M.sendMail({ to: "u@test.local", subject: "s", text: "t", html: "h" }), { delivered: false, reason: "quota_exhausted" });
  const st = M.mailerStatus();
  assert.equal(st.available, false); assert.equal(st.reason, "quota_exhausted"); assert.equal(st.retryAfterMs, 9 * 3600 * 1000);
  const n = calls.length;
  assert.equal((await M.sendMail({ to: "u@test.local", subject: "s", text: "t", html: "h" })).reason, "quota_exhausted");
  assert.equal(calls.length, n, "no provider call while exhausted");
  M.mailDeps.now = () => t0 + 9 * 3600 * 1000 + 1;
  assert.equal(M.mailerStatus().available, true, "available again after UTC midnight");
});
test("Brevo out of credits (400 not_enough_credits) counts as quota", () => {
  assert.equal(M.classifyMailHttp(400, '{"code":"not_enough_credits"}'), "quota_exhausted");
  assert.equal(M.classifyMailHttp(402, ""), "quota_exhausted");
});
