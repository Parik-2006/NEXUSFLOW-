/**
 * client/types/api.ts — NEXUSFLOW Phase 5 (Task 11)
 * Untrusted-input helpers for HTTP responses. Server JSON is `unknown` until a
 * guard narrows it; security-sensitive contracts (auth) are validated at runtime.
 */
import type { User } from "./domain";

/** Error body shape produced by the server (Phase 4/5 sanitised errors). */
export type ApiErrorBody = {
  error?: string;
  message?: string;
  code?: string;
  requestId?: string;
  retryAfterSeconds?: number;
  retryAfterMs?: number;
};

/** Stable error categories returned by the API (utils/httpSafety.js). */
export type ApiErrorCode =
  | "AUTHENTICATION_REQUIRED" | "FORBIDDEN" | "NOT_FOUND" | "VALIDATION_FAILED" | "INVALID_JSON"
  | "PAYLOAD_TOO_LARGE" | "CONFLICT" | "RATE_LIMITED" | "SERVICE_UNAVAILABLE" | "DATABASE_UNAVAILABLE"
  | "SHUTTING_DOWN" | "INTERNAL_ERROR";

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Parse a response body as JSON without throwing; returns `unknown`. */
export async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** User-facing message from an error body (falls back when absent / not a string). */
export function apiErrorMessage(body: unknown, fallback: string): string {
  if (isRecord(body)) {
    if (typeof body.error === "string" && body.error) return body.error;
    if (typeof body.message === "string" && body.message) return body.message;
  }
  return fallback;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly requestId?: string;
  constructor(status: number, body: unknown, fallback: string) {
    super(apiErrorMessage(body, fallback));
    this.name = "ApiError";
    this.status = status;
    if (isRecord(body)) {
      if (typeof body.code === "string") this.code = body.code;
      if (typeof body.requestId === "string") this.requestId = body.requestId;
    }
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** Runtime-validated user record (id + email are mandatory; everything else optional). */
export function parseUser(v: unknown): User | null {
  if (!isRecord(v)) return null;
  const id = str(v.id) ?? str(v._id);
  const email = str(v.email);
  if (!id || !email) return null;
  return {
    id,
    _id: str(v._id),
    email,
    name: str(v.name) ?? "",
    avatar: str(v.avatar),
    bio: str(v.bio),
    role: str(v.role),
    experience: str(v.experience),
    skills: Array.isArray(v.skills) ? v.skills.filter((s): s is string => typeof s === "string") : undefined,
    createdAt: str(v.createdAt),
    updatedAt: str(v.updatedAt),
  };
}

export type AuthSession = { token: string; user: User; redirectPath?: string };

/** Login / signup / OAuth exchange responses must carry a token AND a valid user. */
export function parseAuthSession(v: unknown): AuthSession | null {
  if (!isRecord(v) || typeof v.token !== "string" || v.token.split(".").length !== 3) return null;
  const user = parseUser(v.user);
  if (!user) return null;
  const redirectPath = str(v.redirectPath);
  // Only same-app relative paths are honoured (no open redirect).
  return { token: v.token, user, redirectPath: redirectPath && redirectPath.startsWith("/") && !redirectPath.startsWith("//") ? redirectPath : undefined };
}

/** Message of a caught value (catch variables are `unknown`). */
export function errorMessage(err: unknown, fallback = "Something went wrong."): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  if (isRecord(err) && typeof err.message === "string" && err.message) return err.message;
  return fallback;
}
/** `name` of a caught value (e.g. "AbortError"), if any. */
export function errorName(err: unknown): string | undefined {
  return err instanceof Error ? err.name : isRecord(err) && typeof err.name === "string" ? err.name : undefined;
}
