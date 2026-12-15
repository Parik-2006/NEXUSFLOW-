/**
 * server/services/sessionService.js — NEXUSFLOW Phase 5.1 (Task 3)
 *
 * Browser session model (web clients only; native apps keep the 7-day Bearer
 * token in SecureStore):
 *  - refresh token: 32 random bytes in an HttpOnly cookie `nf_rt`
 *    (Path=/api/auth, SameSite from SESSION_COOKIE_SAMESITE, Secure in
 *    production), stored server-side only as a SHA-256 hash (RefreshSession);
 *  - access token: the existing JWT (same claims incl. `tv`) with a short
 *    lifetime (WEB_ACCESS_TOKEN_TTL, default 15 min), returned in the JSON body
 *    and held ONLY in memory by the client — never persisted.
 * Rotation is a single atomic compare-and-swap, so two instances cannot both
 * rotate one token. A token re-presented within REFRESH_REUSE_GRACE_MS of its
 * rotation (two tabs refreshing together) gets a fresh access token without a
 * new cookie; reuse after that is treated as replay and revokes the family.
 * Password reset and logout revoke families in MongoDB (cross-instance).
 */
import crypto from "node:crypto";
import RefreshSession from "../models/RefreshSession.js";
import User from "../models/User.js";
import { sign, formatUser } from "../auth.js";
import { logger } from "../utils/logger.js";

export const REFRESH_COOKIE = "nf_rt";
export const REFRESH_COOKIE_PATH = "/api/auth";
export const CSRF_HEADER = "x-nexusflow-csrf";

const num = (v, d, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
export const sessionConfig = () => ({
  accessTtlSec: num(process.env.WEB_ACCESS_TOKEN_TTL_SECONDS, 900, 60, 3600),
  refreshTtlMs: num(process.env.WEB_REFRESH_TTL_DAYS, 14, 1, 60) * 86_400_000,
  graceMs: num(process.env.REFRESH_REUSE_GRACE_MS, 30_000, 0, 120_000),
  sameSite: ["strict", "lax", "none"].includes(String(process.env.SESSION_COOKIE_SAMESITE || "").toLowerCase())
    ? String(process.env.SESSION_COOKIE_SAMESITE).toLowerCase() : "lax",
  // Phase 5.1: always Secure in production (SESSION_COOKIE_SECURE can only turn it on
  // elsewhere, e.g. for HTTPS staging); previously "false" could disable it in production.
  secure: process.env.NODE_ENV === "production" || process.env.SESSION_COOKIE_SECURE === "true",
  partitioned: process.env.SESSION_COOKIE_PARTITIONED === "true",
});

const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");
const newRefreshToken = () => crypto.randomBytes(32).toString("base64url");

/** Short-lived access token (same claims as sign(); shorter expiry). */
export function signWebAccessToken(user) {
  return sign(user, { expiresIn: sessionConfig().accessTtlSec });
}

/** Minimal cookie parser (no dependency). */
export function readCookie(req, name) {
  const header = req.headers?.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

function cookieAttributes(maxAgeMs) {
  const c = sessionConfig();
  const sameSite = c.sameSite === "none" ? "None" : c.sameSite === "strict" ? "Strict" : "Lax";
  const secure = c.secure || sameSite === "None"; // browsers require Secure with SameSite=None
  return [
    `Path=${REFRESH_COOKIE_PATH}`,
    "HttpOnly",
    `SameSite=${sameSite}`,
    secure ? "Secure" : null,
    c.partitioned && secure ? "Partitioned" : null,
    maxAgeMs === 0 ? "Max-Age=0" : `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ].filter(Boolean).join("; ");
}
export function setRefreshCookie(res, token, maxAgeMs) {
  res.append("Set-Cookie", `${REFRESH_COOKIE}=${encodeURIComponent(token)}; ${cookieAttributes(maxAgeMs)}`);
}
export function clearRefreshCookie(res) {
  res.append("Set-Cookie", `${REFRESH_COOKIE}=; ${cookieAttributes(0)}`);
}

/** Start a web session after a successful login / signup / OAuth exchange. */
export async function issueWebSession(res, user) {
  const c = sessionConfig();
  const token = newRefreshToken();
  await RefreshSession.create({
    userId: user._id,
    familyId: crypto.randomUUID(),
    tokenHash: sha256(token),
    tokenVersion: Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0,
    expiresAt: new Date(Date.now() + c.refreshTtlMs),
  });
  setRefreshCookie(res, token, c.refreshTtlMs);
  return { token: signWebAccessToken(user), expiresIn: c.accessTtlSec, sessionMode: "cookie" };
}

/**
 * rotateWebSession(req, res) → { ok: true, token, user, expiresIn } | { ok: false, reason }
 */
export async function rotateWebSession(req, res) {
  const c = sessionConfig();
  const raw = readCookie(req, REFRESH_COOKIE);
  if (!raw || raw.length > 200) return { ok: false, reason: "missing" };
  const hash = sha256(raw);
  const now = new Date();
  const nextToken = newRefreshToken();
  const nextHash = sha256(nextToken);

  // Atomic CAS: only one caller (on any instance) can rotate a given token.
  const current = await RefreshSession.findOneAndUpdate(
    { tokenHash: hash, revokedAt: null, rotatedAt: null, expiresAt: { $gt: now } },
    { $set: { rotatedAt: now, replacedByHash: nextHash } },
    { returnDocument: "before" },
  ).lean();

  if (!current) {
    const seen = await RefreshSession.findOne({ tokenHash: hash }).lean();
    if (!seen || seen.revokedAt || seen.expiresAt <= now) return { ok: false, reason: "invalid" };
    if (seen.rotatedAt && now - seen.rotatedAt <= c.graceMs) {
      // Concurrent refresh from another tab: same family, keep the cookie the winner set.
      const user = await activeUser(seen);
      if (!user) return { ok: false, reason: "revoked" };
      return { ok: true, token: signWebAccessToken(user), user: formatUser(user), expiresIn: c.accessTtlSec, grace: true };
    }
    // Replay of a rotated token outside the grace window: revoke the whole family.
    await RefreshSession.updateMany({ familyId: seen.familyId, revokedAt: null }, { $set: { revokedAt: now, revokedReason: "replay" } });
    logger.warn("session:refresh_replay", { familyId: seen.familyId });
    return { ok: false, reason: "replay" };
  }

  const user = await activeUser(current);
  if (!user) {
    await RefreshSession.updateMany({ familyId: current.familyId, revokedAt: null }, { $set: { revokedAt: now, revokedReason: "user_revoked" } });
    return { ok: false, reason: "revoked" };
  }
  await RefreshSession.create({
    userId: current.userId, familyId: current.familyId, tokenHash: nextHash,
    tokenVersion: current.tokenVersion, expiresAt: new Date(Date.now() + c.refreshTtlMs),
  });
  setRefreshCookie(res, nextToken, c.refreshTtlMs);
  return { ok: true, token: signWebAccessToken(user), user: formatUser(user), expiresIn: c.accessTtlSec };
}

async function activeUser(session) {
  const user = await User.findById(session.userId);
  if (!user) return null;
  if ((user.tokenVersion ?? 0) !== (session.tokenVersion ?? 0)) return null; // password reset since issue
  return user;
}

export async function revokeWebSession(req, reason = "logout") {
  const raw = readCookie(req, REFRESH_COOKIE);
  if (!raw) return 0;
  const doc = await RefreshSession.findOne({ tokenHash: sha256(raw) }).lean();
  if (!doc) return 0;
  const r = await RefreshSession.updateMany({ familyId: doc.familyId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedReason: reason } });
  return r.modifiedCount;
}

export async function revokeAllWebSessions(userId, reason = "password_reset") {
  const r = await RefreshSession.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedReason: reason } });
  logger.info("security:sessions_revoked", { userId: String(userId), reason, count: r.modifiedCount });
  return r.modifiedCount;
}

// ── CSRF / origin guard for cookie-bearing endpoints ─────────────────────────
export function allowedOrigins() {
  const list = [process.env.FRONTEND_URL, ...String(process.env.SESSION_ALLOWED_ORIGINS || "").split(",")]
    .map((s) => String(s || "").trim().replace(/\/+$/, ""))
    .filter(Boolean);
  if (process.env.NODE_ENV !== "production") list.push("http://localhost:8081", "http://localhost:19006", "http://127.0.0.1:8081");
  return [...new Set(list)];
}
/**
 * Required for every endpoint that sets or reads the refresh cookie: a custom
 * header (cannot be sent cross-site without a CORS preflight) AND an exact
 * Origin allowlist match. A missing Origin is rejected.
 */
export function requireSessionCsrf(req, res, next) {
  const origin = req.headers.origin;
  if (req.headers[CSRF_HEADER] !== "1" || !origin || !allowedOrigins().includes(String(origin).replace(/\/+$/, ""))) {
    logger.warn("session:csrf_rejected", { requestId: req.requestId, hasHeader: req.headers[CSRF_HEADER] === "1", hasOrigin: Boolean(origin) });
    return res.status(403).json({ error: "Request blocked.", code: "CSRF_REJECTED", requestId: req.requestId });
  }
  next();
}
/** Web clients ask for cookie sessions explicitly; the CSRF guard then applies. */
export const wantsCookieSession = (req) => req.body?.session === "cookie";
