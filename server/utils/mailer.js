/**
 * server/utils/mailer.js — e-mail transport abstraction (password recovery).
 *
 * Transports (EMAIL_TRANSPORT selects one explicitly; otherwise the first
 * configured one in this order is used):
 *   brevo   HTTPS API (port 443) — BREVO_API_KEY. Free plan: 300 e-mails/day,
 *           no card, after Brevo approves the account; sender must be verified.
 *   resend  HTTPS API (port 443) — RESEND_API_KEY. Free plan: 100/day,
 *           3,000/month; arbitrary recipients only from a VERIFIED DOMAIN.
 *   smtp    nodemailer — SMTP_HOST/PORT/SECURE/USER/PASS. Not usable on
 *           Render free web services (outbound 25/465/587 are blocked).
 * Sender: MAIL_FROM ("Name <address>"), falling back to SMTP_FROM.
 *
 * sendMail() never throws and never claims delivery it did not get:
 *   { delivered:true, transport } only when the provider ACCEPTED the message
 *   (inbox delivery is not observable here), otherwise
 *   { delivered:false, reason } with reason ∈ not_configured | quota_exhausted |
 *   rate_limited | rejected | unavailable. Provider responses, keys and
 *   message bodies are never logged or returned.
 * After quota exhaustion the mailer reports itself unavailable until the next
 * UTC midnight (daily quotas), so the API can say recovery is unavailable
 * instead of pretending a link was sent. Tests inject a transport with
 * setMailTransportForTests().
 */
import nodemailer from "nodemailer";
import { logger } from "./logger.js";

let injectedTransport = null;
let cachedSmtp = null;
let cachedKey = "";
let unavailableUntil = 0;
let unavailableReason = null;

export const mailDeps = { fetch: (...a) => globalThis.fetch(...a), now: () => Date.now() };

export function setMailTransportForTests(transport) {
  injectedTransport = transport;
  unavailableUntil = 0;
  unavailableReason = null;
}

const env = () => process.env;
const sender = () => env().MAIL_FROM || env().SMTP_FROM || "";

function parseSender(raw) {
  const m = String(raw).match(/^\s*"?([^"<]*?)"?\s*<\s*([^>\s]+@[^>\s]+)\s*>\s*$/);
  if (m) return { name: m[1].trim() || "NexusFlow", email: m[2] };
  const plain = String(raw).trim();
  return /^[^\s@<>]+@[^\s@<>]+$/.test(plain) ? { name: "NexusFlow", email: plain } : null;
}

const CONFIGURED = {
  brevo: () => Boolean(env().BREVO_API_KEY && parseSender(sender())),
  resend: () => Boolean(env().RESEND_API_KEY && parseSender(sender())),
  smtp: () => Boolean(env().SMTP_HOST && env().SMTP_USER && env().SMTP_PASS && env().SMTP_FROM),
};

/** The transport that would be used, or null. */
export function activeTransport() {
  if (injectedTransport) return "test";
  const wanted = String(env().EMAIL_TRANSPORT || "").toLowerCase().trim();
  if (wanted) return CONFIGURED[wanted]?.() ? wanted : null;
  return ["brevo", "resend", "smtp"].find((t) => CONFIGURED[t]()) || null;
}

export function isMailerConfigured() {
  return activeTransport() !== null;
}

/** Public status for the UI: no provider names, keys or error text. */
export function mailerStatus() {
  if (!isMailerConfigured()) return { available: false, reason: "not_configured" };
  if (unavailableUntil > mailDeps.now()) return { available: false, reason: unavailableReason, retryAfterMs: unavailableUntil - mailDeps.now() };
  return { available: true };
}

function nextUtcMidnight(t) {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** Maps an HTTP status + (never logged) body to a sanitized reason. */
export function classifyMailHttp(status, bodyText = "") {
  const b = String(bodyText).toLowerCase();
  if (status === 429) return /quota/.test(b) ? "quota_exhausted" : "rate_limited";
  if (status === 402 || /not_enough_credits|insufficient credits|quota/.test(b)) return "quota_exhausted";
  if (status === 401 || status === 403 || status === 400 || status === 422) return "rejected";
  return "unavailable";
}

async function postJson(url, headers, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  try {
    const res = await mailDeps.fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    if (res.ok) return { ok: true };
    const text = await res.text().catch(() => "");
    return { ok: false, reason: classifyMailHttp(res.status, text.slice(0, 2000)), status: res.status };
  } catch {
    return { ok: false, reason: "unavailable", status: null };
  } finally {
    clearTimeout(timer);
  }
}

const SENDERS = {
  async brevo({ to, subject, text, html }) {
    const from = parseSender(sender());
    return postJson("https://api.brevo.com/v3/smtp/email", { "api-key": env().BREVO_API_KEY },
      { sender: { name: from.name, email: from.email }, to: [{ email: to }], subject, htmlContent: html, textContent: text });
  },
  async resend({ to, subject, text, html }) {
    const from = parseSender(sender());
    return postJson("https://api.resend.com/emails", { Authorization: `Bearer ${env().RESEND_API_KEY}` },
      { from: `${from.name} <${from.email}>`, to: [to], subject, text, html });
  },
  async smtp({ to, subject, text, html }) {
    const port = Number(env().SMTP_PORT || 587);
    const key = `${env().SMTP_HOST}:${port}:${env().SMTP_USER}`;
    if (!cachedSmtp || cachedKey !== key) {
      cachedSmtp = nodemailer.createTransport({
        host: env().SMTP_HOST, port, secure: env().SMTP_SECURE === "true" || port === 465,
        auth: { user: env().SMTP_USER, pass: env().SMTP_PASS }, connectionTimeout: 10_000,
      });
      cachedKey = key;
    }
    try {
      await cachedSmtp.sendMail({ from: env().SMTP_FROM, to, subject, text, html });
      return { ok: true };
    } catch (err) {
      const code = Number(err?.responseCode);
      return { ok: false, reason: code === 452 || (code === 550 && /quota|limit/i.test(String(err?.response))) ? "quota_exhausted" : code >= 500 ? "rejected" : "unavailable", status: code || err?.code || null };
    }
  },
  async test(msg) {
    try {
      await injectedTransport.sendMail({ from: sender() || "NexusFlow <no-reply@localhost>", ...msg });
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err?.reason || "unavailable" };
    }
  },
};

/** @returns {Promise<{delivered:boolean, transport?:string, reason?:string}>} */
export async function sendMail({ to, subject, text, html }) {
  const transport = activeTransport();
  if (!transport) {
    logger.warn("mailer:not_configured", { purpose: subject });
    return { delivered: false, reason: "not_configured" };
  }
  if (unavailableUntil > mailDeps.now()) return { delivered: false, reason: unavailableReason };
  const r = await SENDERS[transport]({ to, subject, text, html });
  if (r.ok) return { delivered: true, transport };
  if (r.reason === "quota_exhausted") {
    unavailableUntil = nextUtcMidnight(mailDeps.now());
    unavailableReason = "quota_exhausted";
  }
  // Sanitized: transport, reason and HTTP status only — never credentials, provider text or the body.
  logger.error("mailer:delivery_failed", { purpose: subject, transport, reason: r.reason, status: r.status ?? null });
  return { delivered: false, reason: r.reason };
}

export function passwordResetBaseUrl() {
  const raw = process.env.PASSWORD_RESET_BASE_URL || process.env.FRONTEND_URL || "http://localhost:8081";
  return raw.replace(/\/+$/, "");
}

export async function sendPasswordResetEmail({ to, name, token, expiresMinutes }) {
  const link = `${passwordResetBaseUrl()}/reset-password?token=${encodeURIComponent(token)}`;
  const greeting = name ? `Hi ${name},` : "Hi,";
  const text = `${greeting}\n\nWe received a request to reset your NexusFlow password.\nOpen this link within ${expiresMinutes} minutes to choose a new password:\n\n${link}\n\nIf you did not request this, you can ignore this e-mail; your password will not change.`;
  const html = `<p>${greeting.replace(/[<>&]/g, "")}</p><p>We received a request to reset your NexusFlow password.</p><p><a href="${link}">Choose a new password</a> (valid for ${expiresMinutes} minutes).</p><p>If you did not request this, you can ignore this e-mail.</p>`;
  return sendMail({ to, subject: "Reset your NexusFlow password", text, html });
}
