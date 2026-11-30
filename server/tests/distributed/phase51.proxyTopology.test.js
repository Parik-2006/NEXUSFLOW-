/**
 * NEXUSFLOW Phase 5.1 — Task 13: local simulation of the production web
 * topology. A same-origin reverse proxy (stand-in for the Vercel /api rewrite)
 * forwards /api/* round-robin to TWO independent backend processes sharing one
 * isolated in-memory replica set; Socket.IO connects directly to a backend with
 * the web Origin. Exercises the cookie session as a browser would: the cookie
 * is issued by one instance and rotated/revoked by the other.
 *
 * Not a substitute for a live Vercel/Render check (TLS, Secure cookies, Vercel
 * header handling and Render proxy hops are not reproduced).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import { fork } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { io as ioClient } from "socket.io-client";
import { assertSafeTestUri } from "../helpers/dbTargetGuard.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const prodUri = (() => { try { return dotenv.parse(fs.readFileSync(path.join(here, "..", "..", ".env"))).MONGO_URI || ""; } catch { return ""; } })();
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");

let rs, uri, proxy, proxyOrigin;
const nodes = {};
const hits = { A: 0, B: 0 };
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function startNode(name, webOrigin) {
  const port = await freePort();
  const child = fork(path.join(here, "instance.mjs"), [], {
    env: { ...process.env, PORT: String(port), NF_INSTANCE: name, NF_TEST_MONGO_URI: uri, NF_PROD_URI: prodUri,
      COORDINATION_STORE: "mongo", SOCKET_ADAPTER: "mongo", GEMINI_API_KEY: "", GROQ_API_KEY: "", OPENROUTER_API_KEY: "",
      FRONTEND_URL: webOrigin, TRUST_PROXY: "1", REFRESH_REUSE_GRACE_MS: "500" },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let log = "";
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${name} did not start: ${log.slice(-600)}`)), 60_000);
    child.stdout.on("data", (d) => { log += d; if (String(d).includes(`READY ${name}`)) { clearTimeout(t); resolve(); } });
    child.stderr.on("data", (d) => { log += d; });
    child.on("exit", (c) => { clearTimeout(t); reject(new Error(`${name} exited ${c}: ${log.slice(-600)}`)); });
  });
  child.removeAllListeners("exit");
  nodes[name] = { child, port, url: `http://127.0.0.1:${port}` };
}

before(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  uri = rs.getUri("nexusflow_proxy_topology_test");
  assertSafeTestUri(uri, { productionUri: prodUri });
  const proxyPort = await freePort();
  proxyOrigin = `http://localhost:${proxyPort}`;
  await startNode("A", proxyOrigin);
  await startNode("B", proxyOrigin);
  // Same-origin proxy: /api/* round-robin to A/B (headers passed through, like a rewrite); everything else = SPA shell.
  let rr = 0;
  proxy = http.createServer((req, res) => {
    if (!req.url.startsWith("/api/")) { res.writeHead(200, { "Content-Type": "text/html" }); return res.end("<!doctype html><title>NEXUSFLOW</title>"); }
    const name = rr++ % 2 === 0 ? "A" : "B";
    hits[name]++;
    const up = http.request({ host: "127.0.0.1", port: nodes[name].port, method: req.method, path: req.url,
      headers: { ...req.headers, host: `127.0.0.1:${nodes[name].port}`, "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "http" } },
    (ur) => { res.writeHead(ur.statusCode, ur.headers); ur.pipe(res); });
    up.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  }).listen(proxyPort, "127.0.0.1");
});
after(async () => {
  proxy?.close();
  for (const n of Object.values(nodes)) await new Promise((r) => { n.child.once("exit", r); n.child.send("stop"); setTimeout(() => n.child.kill("SIGKILL"), 5_000).unref(); });
  await rs?.stop();
});

/** Minimal browser: one cookie jar for the proxy origin, Origin + CSRF headers on every call. */
function browser(origin = proxyOrigin) {
  let jar = null;
  return {
    get cookie() { return jar; },
    set cookie(v) { jar = v; },
    async post(p, body) {
      const res = await fetch(proxyOrigin.replace("localhost", "127.0.0.1") + p, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, "X-NexusFlow-CSRF": "1", ...(jar ? { Cookie: jar } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = (res.headers.getSetCookie?.() || []).find((s) => s.startsWith("nf_rt="));
      if (set) jar = /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(set) ? null : set.split(";")[0];
      return { status: res.status, body: await res.json().catch(() => null), set };
    },
  };
}
async function get(p, token) {
  const res = await fetch(proxyOrigin.replace("localhost", "127.0.0.1") + p, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json().catch(() => null) };
}

let email, access;
test("sign-up through the proxy issues a path-scoped HttpOnly cookie for the web origin", async () => {
  const b = browser();
  email = `proxy.${crypto.randomUUID().slice(0, 8)}@test.local`;
  const r = await b.post("/api/auth/signup", { name: "Proxy User", email, password: "proxy-password-123", session: "cookie" });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  assert.match(r.set, /HttpOnly/);
  assert.match(r.set, /Path=\/api\/auth/);
  assert.ok(r.body.token);
  access = r.body.token;
});

test("cookie issued by one instance rotates on the other; every rotation is accepted across instances", async () => {
  const b = browser();
  const login = await b.post("/api/auth/login", { email, password: "proxy-password-123", session: "cookie" });
  assert.equal(login.status, 200);
  const seen = new Set([b.cookie]);
  for (let i = 0; i < 6; i++) {
    const r = await b.post("/api/auth/refresh");
    assert.equal(r.status, 200, `refresh ${i}: ${JSON.stringify(r.body)}`);
    assert.ok(r.body.token);
    assert.ok(!seen.has(b.cookie), "cookie rotated");
    seen.add(b.cookie);
    assert.equal((await get("/api/teams", r.body.token)).status, 200, "rotated access token works on either instance");
  }
  assert.ok(hits.A > 0 && hits.B > 0, `both instances served requests (A=${hits.A}, B=${hits.B})`);
});

test("replay of a rotated cookie after the grace window revokes the family on every instance", async () => {
  const b = browser();
  await b.post("/api/auth/login", { email, password: "proxy-password-123", session: "cookie" });
  const stolen = b.cookie;
  assert.equal((await b.post("/api/auth/refresh")).status, 200);
  await new Promise((r) => setTimeout(r, 800)); // > REFRESH_REUSE_GRACE_MS
  const attacker = browser(); attacker.cookie = stolen;
  assert.equal((await attacker.post("/api/auth/refresh")).status, 401, "replay refused");
  const legit1 = await b.post("/api/auth/refresh");
  assert.equal(legit1.status, 401, "family revoked for the legitimate holder too (served by either instance)");
});

test("logout on one instance ends the session on the other", async () => {
  const b = browser();
  await b.post("/api/auth/login", { email, password: "proxy-password-123", session: "cookie" });
  const cookie = b.cookie;
  const out = await b.post("/api/auth/logout");
  assert.ok([200, 204].includes(out.status));
  // Present the revoked cookie once per instance (round-robin proxy => both A and B answer).
  for (let i = 0; i < 2; i++) {
    const again = browser(); again.cookie = cookie;
    assert.equal((await again.post("/api/auth/refresh")).status, 401, `attempt ${i}`);
  }
});

test("a foreign Origin cannot use the cookie through the proxy (CSRF)", async () => {
  const b = browser();
  await b.post("/api/auth/login", { email, password: "proxy-password-123", session: "cookie" });
  const evil = browser("https://evil.example"); evil.cookie = b.cookie;
  const r = await evil.post("/api/auth/refresh");
  assert.equal(r.status, 403);
  assert.equal((await b.post("/api/auth/refresh")).status, 200, "legitimate session unaffected");
});

test("Socket.IO connects directly to a backend with the web Origin and the in-memory access token; foreign Origin refused", async () => {
  const connect = (origin) => new Promise((resolve) => {
    const s = ioClient(nodes.B.url, { transports: ["websocket"], auth: { token: access }, extraHeaders: { Origin: origin }, reconnection: false, timeout: 5000 });
    s.on("connect", () => { s.close(); resolve("connected"); });
    s.on("connect_error", (e) => { s.close(); resolve(`error:${e.message}`); });
  });
  assert.equal(await connect(proxyOrigin), "connected");
  assert.match(await connect("https://evil.example"), /^error:/);
});
