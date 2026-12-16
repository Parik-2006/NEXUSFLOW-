/**
 * Opt-in browser regression for web Google sign-in in the two-domain deployment
 * (release fix 2026-12-16). NOT run in CI (playwright-core is not a project dependency).
 *
 *   web origin  http://localhost:4610  = exported client + /api/* rewrite (Vercel stand-in)
 *   API origin  http://127.0.0.1:4611  = real server app.js + in-memory MongoDB (Render stand-in)
 *   Google      consent simulated in the rewrite proxy; token endpoint + JWKS mocked; every
 *               non-local browser request is aborted.
 *
 *   cd client && EXPO_PUBLIC_API_URL=http://localhost:4610 EXPO_PUBLIC_SOCKET_URL=http://127.0.0.1:4611 \
 *     npx expo export --platform web --output-dir <dir outside the repo>
 *   cd server && DIST=<that dir> PLAYWRIGHT_DIR=<folder with node_modules/playwright-core> \
 *     [API_DELAY_MS=600] node ../client/e2e/googleOAuthWeb.e2e.mjs
 * Uses the installed Google Chrome (channel "chrome").
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "server").replace(/\\/g, "/");
const DIST = process.env.DIST;
if (!DIST || !process.env.PLAYWRIGHT_DIR) { console.error("Set DIST and PLAYWRIGHT_DIR (see header)."); process.exit(2); }
const DELAY = Number(process.env.API_DELAY_MS || 0);
const sreq = createRequire(SERVER + "/package.json");
const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_DIR, "package.json"))("playwright-core");
const jwt = sreq("jsonwebtoken");
const mongoose = sreq("mongoose");
const { MongoMemoryReplSet } = sreq("mongodb-memory-server");
const u = (p) => "file:///" + SERVER + "/" + p;

const { prepareProcessEnv, blockExternalNetwork } = await import(u("tests/helpers/testEnv.js"));
prepareProcessEnv(); blockExternalNetwork();
const WEB = "http://localhost:4610", API = "http://127.0.0.1:4611";
Object.assign(process.env, { FRONTEND_URL: WEB, GOOGLE_CLIENT_ID: "pw-client.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "pw-secret", GOOGLE_REDIRECT_URI: `${WEB}/api/auth/google/callback` });
const rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await mongoose.connect(rs.getUri("nexusflow_pw"));
const { server } = await import(u("app.js"));
await new Promise((r) => server.listen(4611, "127.0.0.1", r));

const google = await import(u("services/googleOAuth.js"));
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "pw", alg: "RS256", use: "sig" };
let nextIdToken = null;
const signIdToken = (nonce) => jwt.sign({ iss: "https://accounts.google.com", aud: process.env.GOOGLE_CLIENT_ID, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600, email_verified: true, sub: "pw-sub-1", email: "pw.user@test.local", name: "PW User", nonce }, privateKey, { algorithm: "RS256", keyid: "pw" });
google.googleDeps.fetch = async (url) => {
  if (String(url).startsWith(google.GOOGLE_JWKS_URL)) return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  if (String(url).startsWith(google.GOOGLE_TOKEN_URL)) return new Response(JSON.stringify({ id_token: nextIdToken }), { status: 200 });
  throw new Error("unexpected " + url);
};

// Vercel stand-in: static dist, SPA fallback, /api/* rewrite with optional latency.
const types = { ".js": "application/javascript", ".html": "text/html", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".ttf": "font/ttf", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const web = http.createServer((req, res) => {
  if (req.url.startsWith("/api/")) {
    setTimeout(() => {
      const { host, ...headers } = req.headers;
      const up = http.request({ hostname: "127.0.0.1", port: 4611, method: req.method, path: req.url, headers }, (r) => {
        const loc = r.headers.location || "";
        if (loc.startsWith("https://accounts.google.com/")) { // simulated Google consent: straight back to redirect_uri
          const g = new URL(loc);
          nextIdToken = signIdToken(g.searchParams.get("nonce"));
          r.headers.location = `${g.searchParams.get("redirect_uri")}?code=pw-code&state=${encodeURIComponent(g.searchParams.get("state"))}`;
        }
        res.writeHead(r.statusCode, r.headers); r.pipe(res);
      });
      up.on("error", () => res.writeHead(502).end()); req.pipe(up);
    }, DELAY);
    return;
  }
  const p = decodeURIComponent(req.url.split("?")[0]);
  let f = path.join(DIST, p);
  if (!f.startsWith(path.resolve(DIST)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, "index.html");
  res.writeHead(200, { "Content-Type": types[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => web.listen(4610, "127.0.0.1", r));

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext();
const page = await ctx.newPage();
const log = [];
const t0 = Date.now(); const ts = () => String(Date.now() - t0).padStart(5);
page.on("framenavigated", (f) => { if (f === page.mainFrame()) log.push(`${ts()} NAV ${f.url().replace(/auth_code=[^&]+/, "auth_code=<c>").replace(/state=[^&]+/, "state=<s>").slice(0, 110)}`); });
page.on("request", (r) => { if (/\/api\/auth\//.test(r.url())) log.push(`${ts()} REQ ${r.method()} ${new URL(r.url()).pathname}`); });
page.on("response", (r) => { if (/\/api\/auth\//.test(r.url())) log.push(`${ts()} RES ${r.status()} ${new URL(r.url()).pathname}${r.headers()["set-cookie"] ? " set-cookie:" + r.headers()["set-cookie"].split("\n").map((c) => c.split("=")[0]).join(",") : ""}`); });
page.on("console", (m) => { if (/error|warn/i.test(m.type())) log.push(`${ts()} CONSOLE ${m.type()} ${m.text().slice(0, 140)}`); });
await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => { log.push(`${ts()} BLOCKED external ${new URL(r.request().url()).host}`); r.abort(); });

const out = [];
const rec = (name, ok, d = "") => out.push(`${ok ? "PASS" : "FAIL"}  ${name}${d ? " — " + d : ""}`);
const path_ = () => new URL(page.url()).pathname;
const settle = (ms = 6000) => page.waitForTimeout(ms + DELAY * 3);
try {
  // 1. Google sign-in → dashboard → reload → logout
  await page.goto(WEB + "/login"); await page.getByText("Continue with Google").click(); await settle();
  rec("Google sign-in lands on dashboard", path_().includes("dashboard"), path_());
  rec("refresh cookie issued for the web origin only", (await ctx.cookies()).some((c) => c.name === "nf_rt" && c.domain === "localhost" && c.httpOnly));
  rec("auth_code removed from the address bar", !page.url().includes("auth_code"));
  rec("no auth credentials in localStorage", !(await page.evaluate(() => Object.keys(localStorage).some((k) => /jwt|token|verifier/i.test(k)))));
  await page.reload(); await settle(); rec("session persists after reload", path_().includes("dashboard"), path_());
  await page.goto(WEB + "/profile"); await settle(4000);
  await page.getByText("Sign out", { exact: true }).first().click(); await page.waitForTimeout(800);
  const btns = page.getByText("Sign out", { exact: true }); if (await btns.count() > 1) await btns.last().click();
  await settle(4000); rec("logout returns to login", path_().includes("login"), path_());
  rec("refresh cookie cleared", !(await ctx.cookies()).some((c) => c.name === "nf_rt"));
  await page.reload(); await settle(4000); rec("still signed out after reload", path_().includes("login"), path_());

  // 2. Second Google sign-in for the same account (existing user)
  await page.getByText("Continue with Google").click(); await settle();
  rec("repeat Google sign-in (existing account)", path_().includes("dashboard"), path_());
  await ctx.clearCookies();

  // 3. Failed exchange (code tampered in transit) → visible error, no session
  await page.goto(WEB + "/?auth_code=" + "x".repeat(43)); await settle();
  const errShown = await page.getByText("Google sign-in expired. Please try again.").count();
  rec("failed exchange shows an error on login", path_().includes("login") && errShown > 0, `${path_()} errorVisible=${errShown > 0}`);

  // 4. Email/password registration and login unaffected
  await ctx.clearCookies(); await page.goto(WEB + "/signup"); await settle(3000);
  const email = `pw.${Date.now()}@test.local`, pass = "Passw0rd!Strong9";
  await page.getByPlaceholder("Alex Morgan").fill("PW Signup");
  await page.getByPlaceholder("you@company.com").fill(email);
  await page.getByPlaceholder("8+ characters, letters and numbers").fill(pass);
  await page.getByPlaceholder("Repeat your password").fill(pass);
  await page.getByText("Create Account").click(); await settle();
  rec("email registration lands on dashboard", path_().includes("dashboard"), path_());
  await ctx.clearCookies(); await page.goto(WEB + "/login"); await settle(3000);
  await page.getByPlaceholder("you@company.com").fill(email); await page.getByPlaceholder("••••••••").fill(pass);
  await page.getByText("Login", { exact: true }).click(); await settle();
  rec("email/password login lands on dashboard", path_().includes("dashboard"), path_());
} catch (e) { out.push("ERROR " + e.message.slice(0, 300)); }
const ex = log.filter((l) => /REQ POST \/api\/auth\/exchange/.test(l)).length;
out.push(`exchange requests: ${ex} (expected 3: two sign-ins + one tampered code)`);
console.log(out.join("\n")); console.log(`SUMMARY delay=${DELAY} pass=${out.filter((l) => l.startsWith("PASS")).length} fail=${out.filter((l) => /^(FAIL|ERROR)/.test(l)).length}`);
await browser.close(); web.close(); server.close(); await mongoose.disconnect(); await rs.stop(); process.exit(out.some((l) => /^(FAIL|ERROR)/.test(l)) ? 1 : 0);
