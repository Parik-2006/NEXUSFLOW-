/**
 * server/utils/passwordPolicy.js
 * NEXUSFLOW Phase 2 — single password policy for signup and reset.
 * 8–128 characters with at least one letter and one digit, and at most 72 bytes
 * of UTF-8: bcrypt ignores everything after byte 72, so a longer password would
 * be silently weakened (Release review 2026-12-10). Existing longer passwords
 * still sign in — login compares with the same truncation.
 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const PASSWORD_MAX_BYTES = 72;

export function validatePassword(password) {
  if (typeof password !== "string" || password.length === 0) return "Password is required.";
  if (password.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters long.`;
  if (password.length > PASSWORD_MAX) return `Password must be at most ${PASSWORD_MAX} characters long.`;
  if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) return `Password is too long: at most ${PASSWORD_MAX_BYTES} bytes (72 plain letters or digits; fewer with accented letters or emoji).`;
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return "Password must contain at least one letter and one number.";
  return null;
}
