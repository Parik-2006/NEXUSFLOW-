/**
 * Opt-in e-mail transport check for the configured transport (Brevo / Resend /
 * SMTP) — never run automatically.
 *
 *   node scripts/ops/mailCheck.js                                   → shows which transport is configured (nothing sent)
 *   MAIL_TEST_TO=<operator-owned address> node scripts/ops/mailCheck.js --send   → sends ONE synthetic message
 *
 * "accepted" means the provider accepted the message; arrival in the inbox (and
 * not in spam) must be confirmed by the operator. Prints no keys or provider text.
 */
import dotenv from "dotenv";
dotenv.config();
const { activeTransport, mailerStatus, sendMail } = await import("../../utils/mailer.js");
const t = activeTransport();
console.log(`transport: ${t || "none"}; status: ${JSON.stringify(mailerStatus())}`);
if (!t) process.exit(2);
if (process.argv.includes("--send")) {
  if (!process.env.MAIL_TEST_TO) { console.log("Set MAIL_TEST_TO to an address you own."); process.exit(2); }
  const r = await sendMail({ to: process.env.MAIL_TEST_TO, subject: "NEXUSFLOW e-mail check", text: "Synthetic e-mail check from NEXUSFLOW. No action needed.", html: "<p>Synthetic e-mail check from NEXUSFLOW. No action needed.</p>" });
  console.log(r.delivered ? `accepted by ${r.transport}; confirm arrival in the inbox` : `NOT sent: ${r.reason}`);
  process.exit(r.delivered ? 0 : 1);
}
