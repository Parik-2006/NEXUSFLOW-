/**
 * client/utils/webSession.ts — NEXUSFLOW Phase 5.1 (Task 3)
 *
 * Browser session model: the server keeps a rotating refresh token in an
 * HttpOnly cookie (`nf_rt`, Path=/api/auth) that JavaScript cannot read; the
 * client holds only a short-lived access token IN MEMORY (React state). Nothing
 * authentication-related is written to localStorage / sessionStorage /
 * IndexedDB on web. Native apps keep their SecureStore token (unchanged).
 */
import { Platform } from "react-native";
import { API_BASE_URL } from "./api";
import { readJson, apiErrorMessage, parseAuthSession, type AuthSession } from "../types/api";

export const IS_WEB = Platform.OS === "web";
export const CSRF_HEADER = "X-NexusFlow-CSRF";
/** Credentials written by earlier versions; removed on web startup (forces one re-login). */
const LEGACY_WEB_AUTH_KEYS = ["nf_jwt"];

/** fetch() options for every request that sets or reads the refresh cookie. */
export function sessionRequestInit(body?: unknown): RequestInit {
  return {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", [CSRF_HEADER]: "1" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

export function purgeLegacyWebCredentials(): void {
  if (!IS_WEB) return;
  try {
    for (const k of LEGACY_WEB_AUTH_KEYS) {
      globalThis.localStorage?.removeItem(k);
      globalThis.sessionStorage?.removeItem(k);
    }
  } catch {
    /* storage unavailable (private mode) — nothing to purge */
  }
}

/** Remaining lifetime of a JWT in ms (0 when unparsable / expired). */
export function msUntilExpiry(token: string | null, now = Date.now()): number {
  if (!token) return 0;
  try {
    const part = token.split(".")[1];
    if (!part || typeof atob !== "function") return 0;
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof json.exp === "number" ? Math.max(0, json.exp * 1000 - now) : 0;
  } catch {
    return 0;
  }
}

/** Total lifetime (exp − iat) in ms, used to schedule refresh at ~60 %. */
export function tokenLifetimeMs(token: string | null): number {
  if (!token) return 0;
  try {
    const json = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof json.exp === "number" && typeof json.iat === "number" ? (json.exp - json.iat) * 1000 : 0;
  } catch {
    return 0;
  }
}

type LockManager = { request: (name: string, cb: () => Promise<unknown>) => Promise<unknown> };
let inFlight: Promise<AuthSession | null> | null = null;

/**
 * Exchange the HttpOnly refresh cookie for a fresh access token. Single-flight
 * inside the tab, and serialised across tabs with the Web Locks API when
 * available (tabs share one cookie jar; serialising avoids rotation races).
 * Resolves null when there is no valid session.
 */
export function refreshWebSession(): Promise<AuthSession | null> {
  if (inFlight) return inFlight;
  const run = async (): Promise<AuthSession | null> => {
    const res = await fetch(`${API_BASE_URL}/api/auth/refresh`, sessionRequestInit());
    if (res.status === 204 || res.status === 401 || res.status === 403) return null; // 204 = no session cookie
    const data = await readJson(res);
    if (!res.ok) throw new Error(apiErrorMessage(data, "Could not restore your session."));
    return parseAuthSession(data);
  };
  const locks = (globalThis.navigator as unknown as { locks?: LockManager } | undefined)?.locks;
  inFlight = (locks ? (locks.request("nf-session-refresh", run) as Promise<AuthSession | null>) : run()).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export async function logoutWebSession(): Promise<void> {
  try {
    await fetch(`${API_BASE_URL}/api/auth/logout`, sessionRequestInit());
  } catch {
    /* offline: the cookie expires on its own; local state is cleared anyway */
  }
}
