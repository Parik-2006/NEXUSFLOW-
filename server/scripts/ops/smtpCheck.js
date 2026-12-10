/**
 * Opt-in SMTP check (never run automatically). SMTP only — Render free web
 * services block outbound SMTP; production uses an HTTPS API (scripts/ops/mailCheck.js).
 *
 *   node scripts/ops/smtpCheck.js                         → connection + authentication only (no e-mail sent)
 *   SMTP_TEST_TO=<operator-owned address> node scripts/ops/smtpCheck.js --send   → also sends ONE test message
 *
 * Reads SMTP_HOST / SMTP_PORT / SMTP_SECURE / SMTP_USER / SMTP_PASS / SMTP_FROM.
 * Prints only host, port and the result — never the user name or password.
 * A passing --send proves the SMTP server ACCEPTED the message; delivery to the
 * inbox (and spam placement) must be confirmed by the operator.
 */
import dotenv from "dotenv";
import nodemailer from "nodemailer";
dotenv.config();
const { SMTP_HOST, SMTP_PORT = "587", SMTP_SECURE = "false", SMTP_USER, SMTP_PASS, SMTP_FROM, SMTP_TEST_TO } = process.env;
const missing = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"].filter((k) => !process.env[k]);
if (missing.length) { console.log(`SMTP not configured; missing: ${missing.join(", ")}`); process.exit(2); }
const t = nodemailer.createTransport({ host: SMTP_HOST, port: Number(SMTP_PORT), secure: SMTP_SECURE === "true", auth: { user: SMTP_USER, pass: SMTP_PASS } });
try {
  await t.verify();
  console.log(`SMTP ${SMTP_HOST}:${SMTP_PORT} — connection and authentication OK`);
} catch (e) { console.log(`SMTP ${SMTP_HOST}:${SMTP_PORT} — FAILED: ${e.code || "error"} (${String(e.responseCode || "")})`); process.exit(1); }
if (process.argv.includes("--send")) {
  if (!SMTP_TEST_TO) { console.log("Set SMTP_TEST_TO to an address you own."); process.exit(2); }
  const r = await t.sendMail({ from: SMTP_FROM, to: SMTP_TEST_TO, subject: "NEXUSFLOW SMTP check", text: "Synthetic SMTP check from NEXUSFLOW. No action needed." });
  console.log(`Accepted by SMTP server: ${r.accepted.length} recipient(s), rejected: ${r.rejected.length}. Confirm arrival in the inbox.`);
}
