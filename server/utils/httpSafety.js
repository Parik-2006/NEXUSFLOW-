/**
 * server/utils/httpSafety.js — NEXUSFLOW Phase 5 (Task 12, audit D-34)
 *
 * Central request validation and safe error responses for the whole API:
 *  - endpoint-aware JSON body limits (2 MB default; 8 MB only where large
 *    payloads are legitimate) instead of a global 15 MB;
 *  - rejection of MongoDB operator keys ("$..."), prototype-pollution keys and
 *    pathological nesting in bodies, query strings and Socket.IO payloads
 *    (route params are not populated at app level; they are covered by the
 *    ObjectId router.param validators below);
 *  - ObjectId route-param validation (router.param) → 400 instead of CastError 500s;
 *  - typed application errors (AppError) with stable codes;
 *  - a response guard: 5xx bodies and messages that look like internal details
 *    (driver errors, cast errors, duplicate-key text, stack frames, file paths)
 *    are replaced by a safe message + code + requestId. The original category
 *    is logged for operators (never the raw message, which may contain data).
 */
import express from "express";
import mongoose from "mongoose";
import { logger } from "./logger.js";

// ── Typed errors ─────────────────────────────────────────────────────────────
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.expose = true;
    if (details !== undefined) this.details = details;
  }
}
export const Errors = Object.freeze({
  authenticationRequired: (m = "Authentication required.") => new AppError(401, "AUTHENTICATION_REQUIRED", m),
  forbidden: (m = "You do not have permission to perform this action.") => new AppError(403, "FORBIDDEN", m),
  notFound: (m = "Resource not found.") => new AppError(404, "NOT_FOUND", m),
  validation: (m = "Validation failed.", details) => new AppError(400, "VALIDATION_FAILED", m, details),
  conflict: (m = "The request conflicts with the current state.") => new AppError(409, "CONFLICT", m),
  rateLimited: (m = "Too many requests.") => new AppError(429, "RATE_LIMITED", m),
  unavailable: (m = "Service temporarily unavailable.") => new AppError(503, "SERVICE_UNAVAILABLE", m),
  internal: () => new AppError(500, "INTERNAL_ERROR", "Internal server error."),
});

// ── Body limits ──────────────────────────────────────────────────────────────
export const BODY_LIMITS = Object.freeze({ default: "2mb", large: "8mb" });
/** Routes whose payloads legitimately exceed the default (file text, bulk imports, workspace + member images). */
export const LARGE_BODY_ROUTES = Object.freeze([
  /^\/(api\/)?projects\/[^/]+\/attachments\/?$/,
  /^\/(api\/)?projects\/[^/]+\/temporary-contexts\/?$/,
  /^\/(api\/)?projects\/[^/]+\/requirements(\/bulk[-\w]*|\/import)?\/?$/,
  /^\/api\/teams\/?$/,
]);
const normalJson = express.json({ limit: BODY_LIMITS.default });
const largeJson = express.json({ limit: BODY_LIMITS.large });
export function jsonBodyParser(req, res, next) {
  return (LARGE_BODY_ROUTES.some((r) => r.test(req.path)) ? largeJson : normalJson)(req, res, next);
}

// ── Structural input checks ──────────────────────────────────────────────────
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
export const MAX_INPUT_DEPTH = 12;
export const MAX_INPUT_KEYS = 100_000; // bulk imports on 8 MB routes stay well inside this; body size is the primary bound

/** → null when safe, else a short reason. Rejects "$" operators, pollution keys, deep / huge structures. */
export function findUnsafeInput(value, { maxDepth = MAX_INPUT_DEPTH, maxKeys = MAX_INPUT_KEYS } = {}) {
  let keys = 0;
  const stack = [[value, 0]];
  while (stack.length) {
    const [v, depth] = stack.pop();
    if (v === null || typeof v !== "object") continue;
    if (depth > maxDepth) return "nesting too deep";
    for (const k of Object.keys(v)) {
      if (++keys > maxKeys) return "too many fields";
      if (FORBIDDEN_KEYS.has(k)) return `forbidden key "${k}"`;
      if (!Array.isArray(v) && k.startsWith("$")) return "operator keys are not allowed";
      stack.push([v[k], depth + 1]);
    }
  }
  return null;
}

export function rejectUnsafeInput(req, res, next) {
  for (const [where, value] of [["body", req.body], ["query", req.query], ["params", req.params]]) {
    const reason = findUnsafeInput(value);
    if (reason) {
      logger.warn("http:unsafe_input", { requestId: req.requestId, where, reason });
      return res.status(400).json({ error: `Invalid request ${where}: ${reason}.`, code: "VALIDATION_FAILED", requestId: req.requestId });
    }
  }
  next();
}

// ── Param validation ─────────────────────────────────────────────────────────
export const isObjectId = (v) => typeof v === "string" && /^[0-9a-fA-F]{24}$/.test(v) && mongoose.isValidObjectId(v);
/** router.param handler factory: malformed ids → 400 VALIDATION_FAILED (never reach a query). */
export function objectIdParam(label) {
  return function validateObjectIdParam(req, res, next, value) {
    if (isObjectId(value)) return next();
    return res.status(400).json({ error: `Invalid ${label} identifier.`, code: "VALIDATION_FAILED", requestId: req.requestId });
  };
}
export function registerIdParams(router, names) {
  for (const n of names) router.param(n, objectIdParam(n.replace(/Id$/, "")));
}

// ── Security headers (Phase 5.1) ─────────────────────────────────────────────
/**
 * API responses are JSON consumed by fetch / XHR; they are never meant to be
 * rendered or framed. HSTS only when running in production (HTTPS terminates
 * at the host's proxy).
 */
export function apiSecurityHeaders(req, res, next) {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  });
  if (process.env.NODE_ENV === "production") res.set("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  res.removeHeader("X-Powered-By");
  next();
}

// ── Response guard ───────────────────────────────────────────────────────────
const INTERNAL_PATTERNS = [
  [/E11000|duplicate key/i, 409, "CONFLICT", "A record with these details already exists."],
  [/Cast to \w+ failed|BSONError|input must be a 24 character hex string/i, 400, "VALIDATION_FAILED", "Invalid identifier or field value."],
  [/validation failed:|Path `[^`]+` is required|is not a valid enum value/i, 400, "VALIDATION_FAILED", "Validation failed."],
  [/Mongo\w*Error|MongoServerSelection|buffering timed out|topology|ECONNREFUSED|mongodb(\+srv)?:\/\//i, 503, "SERVICE_UNAVAILABLE", "Service temporarily unavailable. Please retry shortly."],
  [/\n\s+at |[A-Za-z]:\\|\/home\/|\/usr\/|node_modules|\.js:\d+/, 500, "INTERNAL_ERROR", "Internal server error."],
  [/(api[_-]?key|secret|password|token)\s*[:=]/i, 500, "INTERNAL_ERROR", "Internal server error."],
];
const MESSAGE_FIELDS = ["error", "message", "details", "detail", "reason"];

function classifyLeak(body) {
  for (const f of MESSAGE_FIELDS) {
    const v = body?.[f];
    const text = typeof v === "string" ? v : v && typeof v === "object" ? JSON.stringify(v).slice(0, 2000) : "";
    if (!text) continue;
    for (const [re, status, code, safe] of INTERNAL_PATTERNS) if (re.test(text)) return { status, code, safe };
  }
  return null;
}

/**
 * Wraps res.json once per request. 5xx responses never carry handler-provided
 * text; 4xx responses keep their (application) message unless it looks internal.
 */
export function safeErrorResponses(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    const status = res.statusCode;
    if (status >= 400 && body && typeof body === "object" && !Array.isArray(body)) {
      const leak = classifyLeak(body);
      const coded = typeof body.code === "string" && /^[A-Z][A-Z0-9_]+$/.test(body.code);
      // Coded responses are deliberate, user-facing messages; uncoded 5xx bodies
      // come from catch-all handlers that echo raw exception text.
      if (leak || (status >= 500 && !coded)) {
        const target = leak ? (status >= 500 && leak.status === 500 ? status : leak.status) : status;
        logger.warn("http:error_sanitized", { requestId: req.requestId, status, category: leak?.code || "INTERNAL_ERROR", route: req.route?.path });
        res.status(target);
        const safe = {
          error: leak?.safe || (target === 503 ? "Service temporarily unavailable. Please retry shortly." : "Internal server error."),
          code: leak?.code || (target === 503 ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR"),
          requestId: req.requestId,
        };
        // Keep simple structured fields some clients rely on.
        for (const k of ["success", "retryAfterSeconds", "retryAfterMs"]) if (k in body && typeof body[k] !== "object") safe[k] = body[k];
        return json(safe);
      }
      if (body.requestId === undefined && req.requestId) body = { ...body, requestId: req.requestId };
    }
    return json(body);
  };
  next();
}
