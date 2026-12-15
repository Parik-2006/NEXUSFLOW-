#!/usr/bin/env node
/**
 * server/scripts/ops/releasePreflight.js — READ-ONLY release preflight.
 *
 * Never deploys, migrates, writes to any database, changes Git refs or prints a
 * secret value (only variable NAMES, lengths/format verdicts and host names).
 *
 *   node scripts/ops/releasePreflight.js [--candidate <sha>] [--env-file <file>]
 *        [--stage pre-cutover|post-cutover] [--backup-dir <dir>] [--offline] [--json]
 *        [--production-db-read]   (also needs PREFLIGHT_ALLOW_PRODUCTION_READ=1 and
 *                                  PREFLIGHT_MONGO_URI; read-only metadata + index plan)
 *
 * --env-file: a dotenv file the operator prepared with the INTENDED Render values.
 * It is checked as a file; it is not proof of what the Render dashboard holds, so
 * dashboard-only facts are always reported as MANUAL VERIFICATION REQUIRED.
 *
 * Exit 1 if any check FAILs; MANUAL / WARN / SKIP do not fail the run.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import mongooseGlobal from "mongoose";

// This tool never builds indexes or creates collections (models are imported for inventory).
mongooseGlobal.set("autoIndex", false);
mongooseGlobal.set("autoCreate", false);

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(here, "..", "..");
const ROOT = path.resolve(SERVER, "..");

export const EXPECTED = {
  repo: "Parik-2006/NEXUSFLOW-",
  candidateBranch: "branch5.1",
  productionBranch: "main",
  preserveBranch: "preserve/main-before-release",
  frontend: "https://nexusflow-eta.vercel.app",
  backend: "https://nexusflow-nxeg.onrender.com",
  googleCallback: {
    "pre-cutover": "https://nexusflow-nxeg.onrender.com/api/auth/google/callback",
    "post-cutover": "https://nexusflow-eta.vercel.app/api/auth/google/callback",
  },
  githubCallback: "https://nexusflow-nxeg.onrender.com/api/github/auth/callback",
  productionDbName: "nexusflow",
  workflows: ["CI", "Security", "Release validation"],
};

const REQUIRED_SERVER_VARS = [
  "NODE_ENV", "MONGO_URI", "JWT_SECRET", "FRONTEND_URL", "TRUST_PROXY", "MONGO_AUTO_INDEX",
  "SCRUM_PRODUCTION_ENABLED", "GITHUB_TOKEN_ENCRYPTION_KEY", "GITHUB_TOKEN_ENCRYPTION_KEY_ID",
  "GITHUB_TOKEN_LEGACY_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI",
  "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GITHUB_REDIRECT_URI",
];
const MUST_BE_UNSET = [
  "NEXUSFLOW_LOCAL_DEV", "ALLOW_REMOTE_DB_IN_DEV", "ENABLE_EXPERIMENTAL_METHODOLOGIES",
  "EMAIL_TRANSPORT", "BREVO_API_KEY", "RESEND_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS",
];

// ── result collection ────────────────────────────────────────────────────────
export const results = [];
const add = (area, check, status, detail = "") => results.push({ area, check, status, detail });
const PASS = "PASS", FAIL = "FAIL", WARN = "WARN", MANUAL = "MANUAL VERIFICATION REQUIRED", SKIP = "SKIP";

function parseArgs(argv) {
  const a = { stage: "pre-cutover" };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--candidate") a.candidate = argv[++i];
    else if (k === "--env-file") a.envFile = argv[++i];
    else if (k === "--stage") a.stage = argv[++i];
    else if (k === "--backup-dir") a.backupDir = argv[++i];
    else if (k === "--offline") a.offline = true;
    else if (k === "--json") a.json = true;
    else if (k === "--production-db-read") a.prodRead = true;
    else if (k === "--help" || k === "-h") a.help = true;
    else throw new Error(`Unknown argument ${k}`);
  }
  if (!EXPECTED.googleCallback[a.stage]) throw new Error("--stage must be pre-cutover or post-cutover");
  return a;
}

export function isInside(root, p) {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const gitOk = (...args) => spawnSync("git", args, { cwd: ROOT, stdio: "ignore" }).status === 0;

// ── 1. Repository ────────────────────────────────────────────────────────────
function checkGit(args) {
  const A = "git";
  const remote = git("remote", "get-url", "origin");
  add(A, "origin repository", remote.includes(`github.com/${EXPECTED.repo}`) ? PASS : FAIL, remote.replace(/\/\/[^@/]*@/, "//"));
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  add(A, "current branch", branch === EXPECTED.candidateBranch ? PASS : WARN, branch);
  const head = git("rev-parse", "HEAD");
  const cand = args.candidate ? git("rev-parse", `${args.candidate}^{commit}`) : head;
  add(A, "candidate SHA", PASS, cand);
  add(A, "candidate is checked out", cand === head ? PASS : WARN, cand === head ? "HEAD" : `HEAD is ${head.slice(0, 7)}`);
  const dirty = git("status", "--porcelain");
  add(A, "working tree clean", dirty ? WARN : PASS, dirty ? `${dirty.split("\n").length} changed path(s)` : "");

  let live = null;
  if (!args.offline) {
    const r = spawnSync("git", ["ls-remote", "origin", `refs/heads/${EXPECTED.candidateBranch}`, `refs/heads/${EXPECTED.productionBranch}`, `refs/heads/${EXPECTED.preserveBranch}`], { cwd: ROOT, encoding: "utf8", timeout: 20000 });
    if (r.status === 0) {
      live = Object.fromEntries(r.stdout.trim().split("\n").filter(Boolean).map((l) => { const [sha, ref] = l.split(/\s+/); return [ref.replace("refs/heads/", ""), sha]; }));
    }
  }
  if (!live) add(A, "remote reachable", WARN, "origin not reachable (or --offline): using cached remote-tracking refs");
  const ref = (b) => live ? live[b] : (gitOk("rev-parse", "--verify", "-q", `origin/${b}`) ? git("rev-parse", `origin/${b}`) : undefined);
  const remoteCand = ref(EXPECTED.candidateBranch);
  add(A, `candidate pushed (origin/${EXPECTED.candidateBranch})`, remoteCand === cand ? PASS : (remoteCand && gitOk("merge-base", "--is-ancestor", cand, remoteCand) ? WARN : FAIL),
    remoteCand ? `origin/${EXPECTED.candidateBranch} = ${remoteCand.slice(0, 7)}` : "branch not found");
  const main = ref(EXPECTED.productionBranch);
  if (!main) add(A, "origin/main", FAIL, "not found");
  else if (!gitOk("cat-file", "-e", `${main}^{commit}`)) add(A, "origin/main ancestry", WARN, `origin/main ${main.slice(0, 7)} not present locally — git fetch first`);
  else {
    const ff = gitOk("merge-base", "--is-ancestor", main, cand);
    add(A, "origin/main is an ancestor of the candidate (fast-forward, no force)", ff ? PASS : FAIL, `origin/main = ${main.slice(0, 7)}`);
  }
  const preserve = ref(EXPECTED.preserveBranch);
  add(A, `preservation branch ${EXPECTED.preserveBranch}`, preserve ? (preserve === main ? PASS : WARN) : MANUAL,
    preserve ? `exists at ${preserve.slice(0, 7)}${preserve === main ? " (= origin/main)" : " (≠ origin/main — do not overwrite)"}` : "not created yet (runbook step 6; create, never overwrite)");
  return cand;
}

// ── 2. Workflow evidence (public GitHub API, read-only, no token) ────────────
async function checkWorkflows(sha, args) {
  const A = "workflows";
  if (args.offline) { for (const w of EXPECTED.workflows) add(A, w, SKIP, "--offline"); return; }
  let runs;
  try {
    const res = await fetch(`https://api.github.com/repos/${EXPECTED.repo}/actions/runs?head_sha=${sha}&per_page=100`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "release-preflight" }, signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    runs = (await res.json()).workflow_runs || [];
  } catch (e) {
    for (const w of EXPECTED.workflows) add(A, w, MANUAL, `GitHub API unreachable (${e.message}); check Actions for ${sha.slice(0, 7)}`);
    return;
  }
  for (const w of EXPECTED.workflows) {
    const mine = runs.filter((r) => r.name === w).sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
    const latest = mine[0];
    if (!latest) add(A, w, w === "Release validation" ? MANUAL : FAIL, `no run for ${sha.slice(0, 7)}${w === "Release validation" ? " — push tag rv-<sha7>" : ""}`);
    else if (latest.status !== "completed") add(A, w, WARN, `run ${latest.id} ${latest.status}`);
    else add(A, w, latest.conclusion === "success" ? PASS : FAIL, `run ${latest.id} ${latest.conclusion}`);
  }
}

// ── 3. Runtime ───────────────────────────────────────────────────────────────
function checkRuntime() {
  const pkg = JSON.parse(fs.readFileSync(path.join(SERVER, "package.json"), "utf8"));
  const want = pkg.engines?.node || "";
  const major = Number(process.versions.node.split(".")[0]);
  add("runtime", "server engines.node pinned", /^\d+\.x$/.test(want) ? PASS : WARN, want || "unset");
  add("runtime", "local Node matches engines", want === `${major}.x` ? PASS : WARN, `local ${process.version}, engines ${want}`);
  add("runtime", "Render Node version", MANUAL, `Render dashboard → Settings / Events: build log shows Node ${want}`);
}

// ── 4. Server configuration (names and formats only) ────────────────────────
export function decodeKeyLength(raw) {
  const v = String(raw || "").trim();
  if (/^[0-9a-fA-F]{64}$/.test(v)) return 32;
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64").length;
  return -1;
}

export function parseMongoTarget(uri) {
  const m = /^mongodb(\+srv)?:\/\/(?:[^@/?]*@)?([^/?]+)(?:\/([^?]*))?/.exec(String(uri || "").trim());
  if (!m) return null;
  const hosts = m[2].split(",").map((h) => h.replace(/:\d+$/, "").toLowerCase());
  let db = "test";
  try { db = decodeURIComponent(m[3] || "") || "test"; } catch { return null; }
  return { srv: Boolean(m[1]), hosts, db, local: hosts.every((h) => /^(localhost|127\.0\.0\.1|\[?::1\]?)$/.test(h)) };
}

export function checkServerEnv(env, { stage = "pre-cutover", source = "env file" } = {}) {
  const A = `server config (${source})`;
  const has = (k) => typeof env[k] === "string" && env[k].trim() !== "";
  const missing = REQUIRED_SERVER_VARS.filter((k) => !has(k));
  add(A, "required variable names present", missing.length ? FAIL : PASS, missing.length ? `missing: ${missing.join(", ")}` : `${REQUIRED_SERVER_VARS.length} names`);
  const set = MUST_BE_UNSET.filter(has);
  add(A, "local-only / experimental / e-mail variables unset", set.length ? FAIL : PASS, set.length ? `set: ${set.join(", ")}` : "e-mail intentionally unconfigured");
  add(A, "NODE_ENV=production", env.NODE_ENV === "production" ? PASS : FAIL);
  add(A, "SCRUM_PRODUCTION_ENABLED=true", String(env.SCRUM_PRODUCTION_ENABLED || "").trim().toLowerCase() === "true" ? PASS : FAIL);
  const ch = String(env.METHODOLOGY_RELEASE_CHANNEL || "").trim().toLowerCase();
  add(A, "METHODOLOGY_RELEASE_CHANNEL unset or production", ch === "" || ch === "production" || ch === "prod" ? PASS : FAIL, ch || "unset");
  add(A, "MONGO_AUTO_INDEX=false", String(env.MONGO_AUTO_INDEX || "").trim().toLowerCase() === "false" ? PASS : FAIL);
  add(A, "TRUST_PROXY=1", String(env.TRUST_PROXY || "").trim() === "1" ? PASS : FAIL, env.TRUST_PROXY ? "" : "unset");
  add(A, "FRONTEND_URL exact web origin", String(env.FRONTEND_URL || "").replace(/\/+$/, "") === EXPECTED.frontend ? PASS : FAIL);
  const jwtLen = Buffer.byteLength(String(env.JWT_SECRET || ""));
  add(A, "JWT_SECRET ≥ 32 bytes", jwtLen >= 32 ? PASS : FAIL, `${jwtLen} bytes`);
  add(A, "GITHUB_TOKEN_ENCRYPTION_KEY decodes to 32 bytes", decodeKeyLength(env.GITHUB_TOKEN_ENCRYPTION_KEY) === 32 ? PASS : FAIL);
  add(A, "GITHUB_TOKEN_ENCRYPTION_KEY_ID format", /^[A-Za-z0-9_-]{1,16}$/.test(String(env.GITHUB_TOKEN_ENCRYPTION_KEY_ID || "")) ? PASS : FAIL);
  if (has("GITHUB_TOKEN_LEGACY_KEY") && has("GITHUB_TOKEN_ENCRYPTION_KEY")) {
    add(A, "new GCM key differs from the legacy key", env.GITHUB_TOKEN_LEGACY_KEY.trim() !== env.GITHUB_TOKEN_ENCRYPTION_KEY.trim() ? PASS : FAIL, "the AES-GCM key must be newly generated");
  }
  if (has("ENCRYPTION_KEY") && has("GITHUB_TOKEN_LEGACY_KEY")) {
    add(A, "GITHUB_TOKEN_LEGACY_KEY equals the current ENCRYPTION_KEY", env.ENCRYPTION_KEY.trim() === env.GITHUB_TOKEN_LEGACY_KEY.trim() ? PASS : WARN, "needed to read existing CBC tokens during the migration window");
  }
  add(A, `GOOGLE_REDIRECT_URI (${stage})`, env.GOOGLE_REDIRECT_URI === EXPECTED.googleCallback[stage] ? PASS : FAIL, `expected ${EXPECTED.googleCallback[stage]}`);
  add(A, "GITHUB_REDIRECT_URI", env.GITHUB_REDIRECT_URI === EXPECTED.githubCallback ? PASS : FAIL);
  const ai = ["GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY"].filter(has);
  add(A, "free-tier AI keys present (optional)", ai.length ? PASS : WARN, ai.length ? ai.join(", ") : "none — AI reports unavailable; DAA unaffected");
  const or = String(env.OPENROUTER_FREE_MODELS || "").split(",").map((s) => s.trim()).filter(Boolean);
  add(A, "OPENROUTER_FREE_MODELS only :free ids", or.every((m) => m.endsWith(":free")) ? PASS : FAIL, or.length ? or.join(", ") : "unset (registry defaults)");
  const t = parseMongoTarget(env.MONGO_URI);
  if (!t) add(A, "MONGO_URI parses", FAIL);
  else {
    add(A, "MONGO_URI is remote (not local)", t.local ? FAIL : PASS, t.hosts.map((h) => h.replace(/^[^.]+/, "*")).join(","));
    add(A, `MONGO_URI database = ${EXPECTED.productionDbName}`, t.db === EXPECTED.productionDbName ? PASS : FAIL, t.db);
  }
}

// ── 5. Methodology gates evaluated by the real code under the target env ─────
function checkMethodologies(env) {
  const A = "methodologies";
  const childEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  for (const k of ["NODE_ENV", "SCRUM_PRODUCTION_ENABLED", "METHODOLOGY_RELEASE_CHANNEL", "ENABLE_EXPERIMENTAL_METHODOLOGIES"]) if (env[k] !== undefined) childEnv[k] = env[k];
  const code = "import {getMethodologyRegistry} from './config/methodologyAvailability.js'; const r=getMethodologyRegistry(); console.log(JSON.stringify(Object.fromEntries(Object.values(r).map(m=>[m.id,!!m.allowNewProjects]))));";
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: SERVER, env: childEnv, encoding: "utf8" });
  if (r.status !== 0) { add(A, "registry evaluation", FAIL, (r.stderr || "").split("\n")[0]); return; }
  const allowed = JSON.parse(r.stdout.trim());
  for (const id of ["CLASSIC", "WATERFALL", "SCRUM"]) add(A, `${id} enabled`, allowed[id] ? PASS : FAIL);
  for (const id of ["KANBAN", "HYBRID"]) if (id in allowed) add(A, `${id} disabled`, allowed[id] ? FAIL : PASS);
}

// ── 6. Local vs production database separation ──────────────────────────────
async function checkDevIsolation(prodEnv) {
  const A = "dev isolation";
  const { resolveDatabaseUri, isLocalUri } = await import("../../utils/devDatabaseGuard.js");
  const local = dotenv.parse(fs.existsSync(path.join(SERVER, ".env")) ? fs.readFileSync(path.join(SERVER, ".env")) : "");
  const quiet = { info() {}, warn() {}, log() {}, error() {} };
  let resolved;
  try { resolved = resolveDatabaseUri({ ...local, NEXUSFLOW_LOCAL_DEV: "1", ALLOW_REMOTE_DB_IN_DEV: "" }, quiet); } catch (e) { add(A, "local launcher target", FAIL, e.message); return; }
  const uri = typeof resolved === "string" ? resolved : resolved?.uri;
  add(A, "local launcher (NEXUSFLOW_LOCAL_DEV=1) resolves to a local database", uri && isLocalUri(uri) ? PASS : FAIL, uri ? parseMongoTarget(uri)?.db : "");
  if (prodEnv?.MONGO_URI && uri) add(A, "production and local targets differ", parseMongoTarget(prodEnv.MONGO_URI)?.local === false && isLocalUri(uri) ? PASS : FAIL);
}

// ── 7. Frontend configuration (repository files) ─────────────────────────────
function checkFrontend() {
  const A = "frontend";
  const vj = JSON.parse(fs.readFileSync(path.join(ROOT, "client", "vercel.json"), "utf8"));
  const api = (vj.rewrites || []).find((r) => r.source === "/api/:path*");
  add(A, "vercel.json /api rewrite → backend", api?.destination === `${EXPECTED.backend}/api/:path*` ? PASS : FAIL, api?.destination || "missing");
  add(A, "vercel.json SPA fallback", (vj.rewrites || []).some((r) => r.destination === "/index.html") ? PASS : FAIL);
  const csp = (vj.headers || []).flatMap((h) => h.headers || []).find((h) => h.key === "Content-Security-Policy")?.value || "";
  const host = new URL(EXPECTED.backend).host;
  add(A, "CSP connect-src allows backend https + wss", csp.includes(`https://${host}`) && csp.includes(`wss://${host}`) ? PASS : FAIL);
  add(A, "CSP script-src 'self' (no unsafe-inline scripts)", /script-src 'self'(;|$)/.test(csp) ? PASS : FAIL);
  const ex = fs.readFileSync(path.join(ROOT, "client", ".env.example"), "utf8");
  const pub = [...ex.matchAll(/^\s*#?\s*(EXPO_PUBLIC_[A-Z0-9_]+)/gm)].map((m) => m[1]);
  const risky = pub.filter((n) => /SECRET|PASSWORD|PRIVATE|API_KEY|MONGO|JWT/.test(n));
  add(A, "no secret-like EXPO_PUBLIC_* names", risky.length ? FAIL : PASS, risky.join(", "));
  add(A, `Vercel EXPO_PUBLIC_API_URL = ${EXPECTED.frontend}`, MANUAL, "Vercel → Settings → Environment Variables (Production)");
  add(A, `Vercel EXPO_PUBLIC_SOCKET_URL = ${EXPECTED.backend}`, MANUAL, "Vercel → Settings → Environment Variables (Production)");
}

// ── 8. Index inventory (static, from the models) ─────────────────────────────
async function checkIndexInventory() {
  const A = "indexes";
  const { loadModels } = await import("../migrations/phase5IndexMigration.js");
  const models = await loadModels();
  let total = 0, unique = 0, ttl = 0;
  for (const m of models) for (const [, o] of m.schema.indexes()) { total++; if (o?.unique) unique++; if (o?.expireAfterSeconds !== undefined) ttl++; }
  add(A, "declared model indexes", total > 0 ? PASS : FAIL, `${models.length} models, ${total} indexes (${unique} unique, ${ttl} TTL) + coordination TTL indexes`);
  return { models: models.length, total, unique, ttl };
}

// ── 9. Production database (explicitly authorised, read-only) ────────────────
async function checkProductionDb(args) {
  const A = "production db";
  if (!args.prodRead) { add(A, "metadata + index plan", MANUAL, "authorised read-only run: --production-db-read with PREFLIGHT_ALLOW_PRODUCTION_READ=1 and PREFLIGHT_MONGO_URI"); return; }
  if (process.env.PREFLIGHT_ALLOW_PRODUCTION_READ !== "1" || !process.env.PREFLIGHT_MONGO_URI) { add(A, "authorisation guard", FAIL, "PREFLIGHT_ALLOW_PRODUCTION_READ=1 and PREFLIGHT_MONGO_URI are both required"); return; }
  const t = parseMongoTarget(process.env.PREFLIGHT_MONGO_URI);
  if (!t || t.local || t.db !== EXPECTED.productionDbName) { add(A, "target guard", FAIL, `expected remote database ${EXPECTED.productionDbName}`); return; }
  await readProductionDb(process.env.PREFLIGHT_MONGO_URI);
}

/**
 * Read-only metadata + index plan. Exported for the no-write test (in-memory
 * database); the guards above are the only production entry point.
 */
export async function readProductionDb(uri) {
  const A = "production db";
  const mongoose = (await import("mongoose")).default;
  // Never build indexes or create collections, whatever a schema says (models are imported).
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false, readPreference: "primaryPreferred", serverSelectionTimeoutMS: 15000 });
  try {
    const db = mongoose.connection.db;
    const info = await db.admin().command({ buildInfo: 1 });
    const hello = await db.admin().command({ hello: 1 });
    add(A, "server version ≥ 4.4", Number(info.version.split(".")[0]) > 4 || info.version.startsWith("4.4") ? PASS : FAIL, info.version);
    add(A, "replica set (transactions, change streams)", hello.setName ? PASS : FAIL, hello.setName ? `${(hello.hosts || []).length} members` : "standalone");
    const cols = await db.listCollections({}, { nameOnly: true }).toArray();
    let docs = 0; for (const c of cols) docs += await db.collection(c.name).estimatedDocumentCount();
    add(A, "collections / documents (estimated)", PASS, `${cols.length} / ${docs}`);
    for (const c of ["githubcredentials", "githubintegrations"]) {
      const n = cols.some((x) => x.name === c) ? await db.collection(c).countDocuments() : 0;
      add(A, `${c} count`, PASS, String(n));
    }
    const { planIndexMigration } = await import("../migrations/phase5IndexMigration.js");
    const plan = await planIndexMigration(db);
    add(A, "index plan (read-only)", plan.conflicts.length ? FAIL : PASS, `create ${plan.create.length}, drop-candidates ${plan.drop.length} (not dropped), extra ${plan.extra.length}, conflicts ${plan.conflicts.length}`);
  } finally { await mongoose.disconnect(); }
}

// ── 10. Backup evidence ──────────────────────────────────────────────────────
function checkBackup(args) {
  const A = "backup";
  if (!args.backupDir) { add(A, "production backup + restore check", MANUAL, "runbook steps 2–3 (--backup-dir <dir> to verify the manifest)"); return; }
  const dir = path.resolve(args.backupDir);
  if (isInside(ROOT, dir)) add(A, "backup stored outside the repository", FAIL, "inside the repository");
  else add(A, "backup stored outside the repository", PASS);
  const mf = path.join(dir, "manifest.json");
  if (!fs.existsSync(mf)) { add(A, "manifest.json", FAIL, "missing"); return; }
  const m = JSON.parse(fs.readFileSync(mf, "utf8"));
  add(A, "manifest consistent (no writes during dump)", m.consistent === true ? PASS : FAIL, `${(m.collections || []).length} collections`);
}

function manualOrdering() {
  const A = "deployment order";
  add(A, "Vercel production builds of main paused until frontend step", MANUAL, "Vercel → Settings → Git → Ignored Build Step");
  add(A, "Render Auto-Deploy value recorded; previous live deploy noted for rollback", MANUAL, "Render → Settings / Events");
  add(A, "Render variables match --env-file", MANUAL, "dashboard is authoritative; this tool cannot read it");
  add(A, "Render health check path /health/ready; single instance", MANUAL, "Render → Settings");
  add(A, "Atlas network access allows Render egress", MANUAL, "Atlas → Network Access");
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]); return 0; }
  const cand = checkGit(args);
  await checkWorkflows(cand, args);
  checkRuntime();
  let env = null;
  if (args.envFile) {
    const p = path.resolve(args.envFile);
    if (isInside(ROOT, p)) add("server config", "env file location", WARN, "inside the repository — keep production values outside it");
    env = dotenv.parse(fs.readFileSync(p));
    checkServerEnv(env, { stage: args.stage, source: "env file" });
    checkMethodologies(env);
  } else {
    add("server config", "Render variables (§6.5)", MANUAL, "pass --env-file <file outside the repo> with the intended values to validate names/formats");
    checkMethodologies({ NODE_ENV: "production", SCRUM_PRODUCTION_ENABLED: "true" });
  }
  await checkDevIsolation(env);
  checkFrontend();
  await checkIndexInventory();
  await checkProductionDb(args);
  checkBackup(args);
  manualOrdering();

  const counts = results.reduce((c, r) => ((c[r.status] = (c[r.status] || 0) + 1), c), {});
  if (args.json) console.log(JSON.stringify({ candidate: cand, results, counts }, null, 2));
  else {
    let area = "";
    for (const r of results) {
      if (r.area !== area) { area = r.area; console.log(`\n[${area}]`); }
      console.log(`  ${r.status.padEnd(6)} ${r.check}${r.detail ? ` — ${r.detail}` : ""}`);
    }
    console.log(`\nSummary: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
    console.log("Read-only: nothing was deployed, migrated or modified.");
  }
  return results.some((r) => r.status === FAIL) ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => { console.error(`preflight error: ${e.message}`); process.exit(2); });
}
