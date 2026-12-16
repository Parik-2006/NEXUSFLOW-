/**
 * Release 2026-12-16: Google sign-in in the real two-domain deployment.
 *
 *   browser ── web origin (Vercel: static app + /api/* rewrite) ──► API origin (Render)
 *
 * Here "localhost:<proxy>" plays the Vercel origin (a reverse proxy for /api/*)
 * and "127.0.0.1:<api>" plays Render. The browser is modelled by a cookie jar
 * keyed by host name (browsers ignore ports for cookies), so a cookie set on
 * one host is never sent to the other, just like vercel.app vs onrender.com.
 *
 * Production incident: the flow started on the web origin (nf_oauth_bind set
 * there) while GOOGLE_REDIRECT_URI still pointed at the API origin. The
 * callback arrived without the binding cookie, so login failed with
 * state_mismatch ("This sign-in was started in a different browser"). The
 * binding check is correct and stays; the callback must use the web origin.
 * Google is mocked (local JWKS / token endpoint); no external calls.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import jwt from "jsonwebtoken";
import { startTestEnvironment } from "../helpers/testEnv.js";

let env, google, limits, proxy, WEB, API;
const CLIENT_ID = "two-domain-client.apps.googleusercontent.com";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "two-domain-kid";
let nextIdToken = null;

/** Vercel-style rewrite: /api/* on the web origin → API origin (Set-Cookie passed through unchanged). */
function startRewriteProxy(target) {
  const t = new URL(target);
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith("/api/")) { res.writeHead(404).end(); return; }
    const { host, ...headers } = req.headers;
    const up = http.request({ hostname: t.hostname, port: t.port, method: req.method, path: req.url, headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on("error", () => res.writeHead(502).end());
    req.pipe(up);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** Minimal browser cookie jar: host-only cookies keyed by host name, path-prefix matching, Max-Age=0 deletes. */
function browser() {
  const jar = new Map(); // `${host}|${name}` → { value, path }
  return {
    store(url, res) {
      const host = new URL(url).hostname;
      for (const c of res.headers.getSetCookie()) {
        const [pair, ...attrs] = c.split(";").map((s) => s.trim());
        const [name, ...v] = pair.split("=");
        const path = (attrs.find((a) => /^path=/i.test(a)) || "path=/").slice(5);
        const expired = attrs.some((a) => /^max-age=0$/i.test(a) || (/^expires=/i.test(a) && new Date(a.slice(8)) <= new Date()));
        if (expired) jar.delete(`${host}|${name}`);
        else jar.set(`${host}|${name}`, { value: v.join("="), path });
      }
    },
    header(url) {
      const u = new URL(url);
      return [...jar].filter(([k, c]) => k.startsWith(`${u.hostname}|`) && u.pathname.startsWith(c.path)).map(([k, c]) => `${k.split("|")[1]}=${c.value}`).join("; ");
    },
    async go(url, init = {}) {
      const cookie = this.header(url);
      const res = await fetch(url, { redirect: "manual", ...init, headers: { ...(init.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
      this.store(url, res);
      return res;
    },
  };
}

before(async () => {
  env = await startTestEnvironment();
  proxy = await startRewriteProxy(env.baseUrl);
  WEB = `http://localhost:${proxy.address().port}`; // plays https://nexusflow-eta.vercel.app
  API = env.baseUrl; // plays https://nexusflow-nxeg.onrender.com
  process.env.FRONTEND_URL = WEB;
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_CLIENT_SECRET = "test-secret";
  google = await import("../../services/googleOAuth.js");
  limits = await import("../../utils/rateLimiter.js");
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };
  google.googleDeps.fetch = async (url) => {
    if (String(url).startsWith(google.GOOGLE_JWKS_URL)) return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    if (String(url).startsWith(google.GOOGLE_TOKEN_URL)) return new Response(JSON.stringify({ id_token: nextIdToken }), { status: 200 });
    throw new Error("unexpected external call " + url);
  };
});
after(async () => { await new Promise((r) => proxy?.close(r)); await env?.stop(); });
beforeEach(() => limits.resetAllRateLimiters());

const idToken = (nonce, email) => {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({ iss: "https://accounts.google.com", aud: CLIENT_ID, iat: now, exp: now + 600, email_verified: true, sub: `sub-${email}`, email, name: "Two Domain", nonce }, privateKey, { algorithm: "RS256", keyid: KID });
};

/** The web app's flow: start on the web origin, Google returns to redirect_uri, then exchange on the web origin. */
async function webGoogleSignIn(b, email) {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const start = await b.go(`${WEB}/api/auth/google?client_challenge=${challenge}`);
  assert.equal(start.status, 302);
  const g = new URL(start.headers.get("location"));
  nextIdToken = idToken(g.searchParams.get("nonce"), email);
  // Google redirects the browser (top-level GET) to the registered redirect_uri.
  const cb = await b.go(`${g.searchParams.get("redirect_uri")}?code=google-code&state=${encodeURIComponent(g.searchParams.get("state"))}`);
  assert.equal(cb.status, 302);
  return { verifier, redirectUri: g.searchParams.get("redirect_uri"), landing: new URL(cb.headers.get("location")) };
}

test("web-origin callback (production configuration): binding cookie, state, PKCE and cookie session all succeed", async () => {
  process.env.GOOGLE_REDIRECT_URI = `${WEB}/api/auth/google/callback`;
  const b = browser();
  const { verifier, landing } = await webGoogleSignIn(b, "two-domain-ok@test.local");
  assert.equal(landing.origin, WEB);
  const code = landing.searchParams.get("auth_code");
  assert.ok(code, `landed with ${landing.search}`);

  const web = { Origin: WEB, "X-NexusFlow-CSRF": "1", "Content-Type": "application/json" };
  const noCsrf = await b.go(`${WEB}/api/auth/exchange`, { method: "POST", headers: { Origin: WEB, "Content-Type": "application/json" }, body: JSON.stringify({ code, verifier, session: "cookie" }) });
  assert.equal(noCsrf.status, 403, "CSRF guard still applies to the exchange");

  const ex = await b.go(`${WEB}/api/auth/exchange`, { method: "POST", headers: web, body: JSON.stringify({ code, verifier, session: "cookie" }) });
  assert.equal(ex.status, 200);
  assert.ok((await ex.json()).token);
  assert.match(b.header(`${WEB}/api/auth/refresh`), /nf_rt=/, "refresh cookie stored for the web origin");
  assert.doesNotMatch(b.header(`${API}/api/auth/refresh`), /nf_rt=/, "never for the API origin");

  const refresh = await b.go(`${WEB}/api/auth/refresh`, { method: "POST", headers: web });
  assert.equal(refresh.status, 200, "reload restores the session");
  assert.equal((await b.go(`${WEB}/api/auth/logout`, { method: "POST", headers: web })).status, 200);
  const after = await b.go(`${WEB}/api/auth/refresh`, { method: "POST", headers: web });
  assert.ok(after.status !== 200 || !(await after.json()).token, "logged out");
});

test("API-origin callback (the 2026-12-16 misconfiguration) is refused as state_mismatch: the binding check holds", async () => {
  process.env.GOOGLE_REDIRECT_URI = `${API}/api/auth/google/callback`;
  const b = browser();
  const { landing } = await webGoogleSignIn(b, "two-domain-misconfigured@test.local");
  assert.ok(!landing.searchParams.get("auth_code"), "no exchange code issued");
  assert.match(landing.toString(), /state_mismatch/);
});

test("the binding cookie is host-only and scoped to the Google path on the web origin", async () => {
  process.env.GOOGLE_REDIRECT_URI = `${WEB}/api/auth/google/callback`;
  const res = await fetch(`${WEB}/api/auth/google?client_challenge=${"A".repeat(43)}`, { redirect: "manual" });
  const c = res.headers.getSetCookie().find((x) => x.startsWith("nf_oauth_bind="));
  assert.ok(c);
  assert.match(c, /Path=\/api\/auth\/google/);
  assert.match(c, /HttpOnly/);
  assert.match(c, /SameSite=Lax/i, "Lax: sent on Google's top-level redirect back");
  assert.doesNotMatch(c, /Domain=/i);
});
