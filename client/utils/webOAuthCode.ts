/**
 * Web Google sign-in lands on `/?auth_code=…` (one-time code, never a token).
 * AuthProvider takes the code during session initialisation — before any route
 * guard decides where to go — and removes it from the address bar and history
 * before it is redeemed. Pure (no React Native) so it is unit-testable.
 */
export const AUTH_CODE_RE = /^[A-Za-z0-9_-]{20,128}$/;

type Loc = { search: string; pathname: string; hash?: string };
type Hist = { replaceState(data: unknown, unused: string, url?: string): void };

export function takeWebAuthCode(loc: Loc | undefined, history: Hist | undefined): string | null {
  if (!loc || !history) return null;
  const params = new URLSearchParams(loc.search);
  const code = params.get("auth_code");
  if (code === null) return null;
  params.delete("auth_code");
  const rest = params.toString();
  history.replaceState({}, "", `${loc.pathname}${rest ? `?${rest}` : ""}${loc.hash || ""}`);
  return AUTH_CODE_RE.test(code) ? code : null;
}
