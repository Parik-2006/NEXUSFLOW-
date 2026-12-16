import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import { takeWebAuthCode } from "../utils/webOAuthCode";
import { Platform } from "react-native";
import { getItem, setItem, deleteItem } from "../utils/storage";
import { API_BASE_URL } from "../utils/api";
import { disconnectSocket } from "../services/socket";
import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import { parseNativeCallback, base64UrlFromBytes, base64ToBase64Url, NATIVE_CALLBACK_PATH } from "../utils/googleNativeAuth";
import type { User } from "../types/domain";
import { readJson, apiErrorMessage, parseUser, parseAuthSession, isRecord } from "../types/api";
import {
  IS_WEB, sessionRequestInit, purgeLegacyWebCredentials, refreshWebSession, logoutWebSession,
  msUntilExpiry, tokenLifetimeMs,
} from "../utils/webSession";

export type { User } from "../types/domain";

const NATIVE_SCHEME = "nexusflow"; // app.json "scheme"; must match GOOGLE_NATIVE_REDIRECT_SCHEME

const API = API_BASE_URL;
const TOKEN_KEY = "nf_jwt"; // native SecureStore only — never persisted on web (Phase 5.1)

/** Native: persist in SecureStore. Web: the access token lives in memory only. */
async function persistNativeToken(token: string) {
  if (!IS_WEB) await setItem(TOKEN_KEY, token);
}
const GOOGLE_VERIFIER_KEY = "nf_google_verifier";

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type AuthState = {
  token: string | null;
  user: User | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string, confirmPassword?: string) => Promise<void>;
  signOut: () => Promise<void>;
  updateProfile: (data: Partial<User>) => Promise<User>;
  refreshProfile: () => Promise<void>;
  /** Starts Google sign-in (web): stores a one-time verifier and navigates to the server. */
  startGoogleSignIn: (redirectPath?: string) => Promise<void>;
  /** Completes Google sign-in by exchanging the one-time code (never a JWT in the URL). */
  completeGoogleSignIn: (code: string) => Promise<string>;
  /** Web: where to go after a Google sign-in completed during initialisation (validated relative path). */
  postLoginPath: string | null;
  /** Web: error code of a Google sign-in that failed during initialisation (shown by the login screen). */
  authError: string | null;
  clearAuthError: () => void;
  forgotPassword: (email: string) => Promise<void>;
  resetPassword: (token: string, password: string, confirmPassword: string) => Promise<void>;
};

const AuthContext = createContext<AuthState | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [postLoginPath, setPostLoginPath] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const clearAuthError = useCallback(() => setAuthError(null), []);
  // Initialisation runs once per page load (also under a double-invoked effect).
  const initRef = useRef<Promise<void> | null>(null);

  // Restore authenticated session on app launch / page reload
  const restoreSession = useCallback(async () => {
    try {
      if (IS_WEB) {
        purgeLegacyWebCredentials(); // earlier versions kept a 7-day JWT in localStorage
        // Google sign-in landing (/?auth_code=…): redeem the one-time code HERE,
        // while `loading` is still true, so no route guard can navigate away
        // before the session exists (2026-12-16 production fix).
        const code = typeof window !== "undefined" ? takeWebAuthCode(window.location, window.history) : null;
        if (code) {
          try {
            const next = await completeGoogleSignIn(code);
            setPostLoginPath(next && next !== "/" ? next : null);
          } catch {
            setAuthError("exchange_failed");
          }
          return;
        }
        const session = await refreshWebSession();
        if (session) {
          setToken(session.token);
          setUser(session.user);
        }
        return;
      }
      const savedToken = await getItem(TOKEN_KEY);
      if (savedToken) {
        const res = await fetch(`${API}/api/me`, {
          headers: { Authorization: `Bearer ${savedToken}` },
        });
        const userData = res.ok ? parseUser(await readJson(res)) : null;
        if (userData) {
          setToken(savedToken);
          setUser(userData);
        } else {
          // Token expired or invalid
          await deleteItem(TOKEN_KEY);
          setToken(null);
          setUser(null);
        }
      }
    } catch (e) {
      console.warn("[Auth] Failed to restore session:", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    initRef.current ??= restoreSession();
  }, [restoreSession]);

  // Phase 5.1 (web): renew the short-lived access token at ~60 % of its lifetime
  // and whenever the tab becomes visible/focused close to expiry (background
  // tabs throttle timers). A failed refresh ends the session locally.
  useEffect(() => {
    if (!IS_WEB || !token) return undefined;
    let cancelled = false;
    const renew = async () => {
      try {
        const session = await refreshWebSession();
        if (cancelled) return;
        if (session) {
          setToken(session.token);
          setUser(session.user);
        } else {
          disconnectSocket();
          setToken(null);
          setUser(null);
        }
      } catch {
        /* transient network error: retry on the next focus / timer */
      }
    };
    const lifetime = tokenLifetimeMs(token) || 15 * 60_000;
    const delay = Math.max(5_000, msUntilExpiry(token) - lifetime * 0.4);
    const timer = setTimeout(renew, delay);
    const onWake = () => {
      if (document.visibilityState === "visible" && msUntilExpiry(token) < lifetime * 0.4) renew();
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, [token]);

  const signIn = useCallback(async (email: string, password: string) => {
    const body = { email: email.trim().toLowerCase(), password };
    const res = await fetch(`${API}/api/auth/login`, IS_WEB
      ? sessionRequestInit({ ...body, session: "cookie" })
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await readJson(res);
    if (!res.ok) throw new Error(apiErrorMessage(data, "Login failed. Please check your credentials."));
    const session = parseAuthSession(data);
    if (!session) throw new Error("Unexpected response from the server. Please try again.");
    await persistNativeToken(session.token);
    setToken(session.token);
    setUser(session.user);
  }, []);

  const signUp = useCallback(async (name: string, email: string, password: string, confirmPassword?: string) => {
    const body = { name: name.trim(), email: email.trim().toLowerCase(), password, confirmPassword };
    const res = await fetch(`${API}/api/auth/signup`, IS_WEB
      ? sessionRequestInit({ ...body, session: "cookie" })
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await readJson(res);
    if (!res.ok) throw new Error(apiErrorMessage(data, "Registration failed. Please check the form."));
    const session = parseAuthSession(data);
    if (!session) throw new Error("Unexpected response from the server. Please try again.");
    await persistNativeToken(session.token);
    setToken(session.token);
    setUser(session.user);
  }, []);

  const signOut = useCallback(async () => {
    disconnectSocket(); // never let the next user reuse this session's socket
    if (IS_WEB) await logoutWebSession(); // revokes the refresh family + clears the HttpOnly cookie
    else await deleteItem(TOKEN_KEY);
    setToken(null);
    setUser(null);
  }, []);

  const updateProfile = useCallback(async (data: Partial<User>): Promise<User> => {
    if (!token) throw new Error("Not authenticated");
    const res = await fetch(`${API}/api/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(data),
    });
    const result = await readJson(res);
    if (!res.ok) throw new Error(apiErrorMessage(result, "Failed to update profile"));
    const updated = parseUser(isRecord(result) && isRecord(result.user) ? result.user : result);
    if (!updated) throw new Error("Unexpected response from the server.");
    setUser(updated);
    return updated;
  }, [token]);

  const refreshProfile = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API}/api/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const userData = res.ok ? parseUser(await readJson(res)) : null;
      if (userData) setUser(userData);
    } catch (e) {
      console.warn("[Auth] Failed to refresh profile:", e);
    }
  }, [token]);

  // ── Google sign-in (Phase 2): PKCE-style verifier + one-time exchange code ──
  const startGoogleSignIn = useCallback(async (redirectPath: string = "/") => {
    if (Platform.OS !== "web") {
      // Phase 4 native flow (iOS / Android development or production builds):
      // CSPRNG verifier (expo-crypto) kept in SecureStore; auth session returns
      // only to <scheme>://auth/callback; the code is redeemed with the verifier.
      const verifier = base64UrlFromBytes(Crypto.getRandomBytes(32));
      const challenge = base64ToBase64Url(
        await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 })
      );
      await setItem(GOOGLE_VERIFIER_KEY, verifier);
      const q = new URLSearchParams({ client_challenge: challenge, redirect: redirectPath, platform: "native" });
      const result = await WebBrowser.openAuthSessionAsync(`${API}/api/auth/google?${q.toString()}`, `${NATIVE_SCHEME}://${NATIVE_CALLBACK_PATH}`);
      if (result.type !== "success") {
        await deleteItem(GOOGLE_VERIFIER_KEY);
        throw new Error("Google sign-in was cancelled.");
      }
      const parsed = parseNativeCallback(result.url, NATIVE_SCHEME);
      if (parsed.kind === "code") {
        await completeGoogleSignIn(parsed.code);
        return;
      }
      await deleteItem(GOOGLE_VERIFIER_KEY);
      throw new Error(parsed.kind === "error" ? `Google sign-in failed (${parsed.error}).` : "Google sign-in returned an unexpected response.");
    }
    const webCrypto: Crypto | undefined = globalThis.crypto;
    const subtle = webCrypto?.subtle;
    if (!webCrypto || !subtle || typeof window === "undefined") {
      throw new Error("Google sign-in is not supported in this browser.");
    }
    const bytes = new Uint8Array(32);
    webCrypto.getRandomValues(bytes);
    const verifier = base64Url(bytes);
    const digest = new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    await setItem(GOOGLE_VERIFIER_KEY, verifier);
    const q = new URLSearchParams({ client_challenge: base64Url(digest), redirect: redirectPath });
    window.location.href = `${API}/api/auth/google?${q.toString()}`;
  }, []);

  const completeGoogleSignIn = useCallback(async (code: string): Promise<string> => {
    const verifier = await getItem(GOOGLE_VERIFIER_KEY);
    await deleteItem(GOOGLE_VERIFIER_KEY);
    if (!verifier) throw new Error("This sign-in did not start in this browser. Please try again.");
    const res = await fetch(`${API}/api/auth/exchange`, IS_WEB
      ? sessionRequestInit({ code, verifier, session: "cookie" })
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, verifier }) });
    const data = await readJson(res);
    if (!res.ok) throw new Error(apiErrorMessage(data, "Google sign-in failed. Please try again."));
    const session = parseAuthSession(data);
    if (!session) throw new Error("Google sign-in failed. Please try again.");
    await persistNativeToken(session.token);
    setToken(session.token);
    setUser(session.user);
    return session.redirectPath || "/";
  }, []);

  const forgotPassword = useCallback(async (email: string) => {
    const res = await fetch(`${API}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim().toLowerCase() }),
    });
    if (!res.ok) throw new Error(apiErrorMessage(await readJson(res), "Failed to send reset link."));
  }, []);

  const resetPassword = useCallback(async (token: string, password: string, confirmPassword: string) => {
    const res = await fetch(`${API}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password, confirmPassword }),
    });
    if (!res.ok) throw new Error(apiErrorMessage(await readJson(res), "Failed to reset password."));
    // Phase 2: a reset revokes every session; the user signs in again.
  }, []);

  return (
    <AuthContext.Provider value={{ token, user, loading, signIn, signUp, signOut, updateProfile, refreshProfile, startGoogleSignIn, completeGoogleSignIn, postLoginPath, authError, clearAuthError, forgotPassword, resetPassword }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

