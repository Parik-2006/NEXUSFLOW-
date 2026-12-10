/**
 * server/tests/helpers/runLegacyIsolated.js
 * Runs the legacy DB test scripts against a throw-away in-memory MongoDB via
 * MONGO_URI_TEST (enforced by scripts/_testDbGuard.js). AI/OAuth keys are
 * blanked so no external provider is contacted. Each script gets a fresh
 * database name. Prints a PASS/FAIL/TIMEOUT/BLOCKED line per script.
 *
 * Usage: node tests/helpers/runLegacyIsolated.js [concurrency] [script.js …] [--with-server]
 *
 * --with-server (Phase 2): also starts the real API (app.js) in-process on
 * :4000, connected to ONE shared in-memory test database, and runs scripts
 * sequentially with NEXUSFLOW_TEST_SERVER=1 so live-API scripts can execute.
 * The API process uses the .env JWT secret (so script-signed tokens verify)
 * but never MONGO_URI; AI/OAuth keys are blanked.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { assertSafeTestUri } from "./dbTargetGuard.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..", "..");
const scriptsDir = path.join(serverDir, "scripts");
const withServer = process.argv.includes("--with-server");
// Phase 4 (15.8 / 15.9) harness-only switches:
//   --mock-ai                    deterministic mocked AI provider (results are
//                                "PASS (mocked provider)", never live connectivity)
//   --experimental-methodologies enable Kanban/Hybrid in THIS isolated harness only
//                                (non-production channel; production gates untouched)
const mockAi = process.argv.includes("--mock-ai");
const experimental = process.argv.includes("--experimental-methodologies");
//   --strict                     exit 1 if any script FAILs or TIMEOUTs (BLOCKED is
//                                reported, not failed). Without it the runner only
//                                classifies and always exits 0.
const strict = process.argv.includes("--strict");
//   --production-methodologies   server uses the RELEASE methodology configuration
//                                (production channel + SCRUM_PRODUCTION_ENABLED=true:
//                                Classic/Waterfall/Scrum on, Kanban/Hybrid gated)
const productionMethodologies = process.argv.includes("--production-methodologies");
const MOCK_AI_PRELOAD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "mockAiProvider.mjs")).href;
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const concurrency = withServer ? 1 : Number(args[0] || 3);
const only = args.slice(1);

const scripts = fs
  .readdirSync(scriptsDir)
  .filter((f) => f.endsWith(".js") && fs.readFileSync(path.join(scriptsDir, f), "utf8").includes("_testDbGuard.js") && f !== "_testDbGuard.js")
  .filter((f) => !only.length || only.includes(f))
  .sort();

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
// Names from the developer server/.env, neutralised to "" so neither the
// in-process API nor the scripts' own dotenv picks up developer values.
const neutralDotenv = Object.fromEntries(
  (fs.existsSync(path.join(serverDir, ".env")) ? fs.readFileSync(path.join(serverDir, ".env"), "utf8").split(String.fromCharCode(10)) : [])
    .map((l) => (l.match(/^[ ]*(?:export[ ]+)?([A-Z0-9_]+)[ ]*=/) || [])[1]).filter(Boolean).map((k) => [k, ""])
);
const synthJwt = (await import("node:crypto")).randomBytes(48).toString("hex");
const blank = Object.fromEntries(
  ["GEMINI_API_KEY", "GEMINI_KEY", "GROQ_API_KEY", "GROQ_KEY", "OPENROUTER_API_KEY", "OPENROUTER_KEY", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "OPENAI_API_KEY"].map((k) => [k, ""])
);

let liveServer = null;
let liveUri = null;
if (withServer) {
  // Hermetic (release validation, 2026-12-10): the developer server/.env is NOT
  // loaded (it made local results differ from CI). Every variable it names is
  // passed as empty (see neutralDotenv) and a synthetic JWT secret is used.
  Object.assign(process.env, neutralDotenv, blank, { MONGO_URI: "", NODE_ENV: "test", JWT_SECRET: synthJwt });
  // Harness only: legacy scripts create many accounts from 127.0.0.1; lift the
  // per-IP auth limits (dedicated rate-limit tests cover the real defaults).
  for (const k of ["RATE_LIMIT_LOGIN_IP_MAX", "RATE_LIMIT_LOGIN_FAILURES_MAX", "RATE_LIMIT_SIGNUP_IP_MAX", "RATE_LIMIT_FORGOT_IP_MAX", "RATE_LIMIT_FORGOT_ACCOUNT_MAX", "RATE_LIMIT_RESET_IP_MAX", "RATE_LIMIT_OAUTH_IP_MAX"]) {
    process.env[k] = "100000";
  }
  // Harness-only: the isolated test server runs on the development channel so
  // experimental methodologies can be exercised; .env / production untouched.
  if (experimental) Object.assign(process.env, { ENABLE_EXPERIMENTAL_METHODOLOGIES: "true", METHODOLOGY_RELEASE_CHANNEL: "development" });
  if (productionMethodologies) Object.assign(process.env, { ENABLE_EXPERIMENTAL_METHODOLOGIES: "", METHODOLOGY_RELEASE_CHANNEL: "production", SCRUM_PRODUCTION_ENABLED: "true" });
  if (mockAi) await import(MOCK_AI_PRELOAD);
  liveUri = replSet.getUri("legacy_live_test");
  assertSafeTestUri(liveUri, { productionUri: "" });
  const mongoose = (await import("mongoose")).default;
  await mongoose.connect(liveUri);
  ({ server: liveServer } = await import("../../app.js"));
  await new Promise((resolve, reject) => { liveServer.once("error", reject); liveServer.listen(4000, "127.0.0.1", resolve); });
  console.log("[runner] in-process API on :4000 → isolated database legacy_live_test");
}

function run(file, idx) {
  const uri = withServer ? liveUri : replSet.getUri(`legacy_test_${idx}`);
  assertSafeTestUri(uri, { productionUri: "" });
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(scriptsDir, file)], {
      cwd: serverDir,
      env: {
        ...process.env, ...neutralDotenv, ...blank, JWT_SECRET: synthJwt, MONGO_URI_TEST: uri, NEXUSFLOW_TEST_SERVER: withServer ? "1" : "",
        ...(withServer ? { TEST_BASE: "http://localhost:4000" } : {}),
        ...(experimental ? { ENABLE_EXPERIMENTAL_METHODOLOGIES: "true", METHODOLOGY_RELEASE_CHANNEL: "development" } : {}),
        ...(mockAi ? { NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --import ${MOCK_AI_PRELOAD}`.trim() } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => child.kill(), 180000);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      const status = signal ? "TIMEOUT" : code === 0 ? "PASS" : code === 2 && out.includes("test-db-guard] BLOCKED") ? "BLOCKED" : "FAIL";
      const lines = out.trim().split(/\r?\n/);
      // Phase 3: always surface the failing check / assertion message (the
      // last-3-lines tail previously hid which assertion failed).
      const failing = lines.filter((l) => /✗|❌|\[FAIL\]|FAIL:|diagnostic]|AssertionError|message:|expected|actual/i.test(l));
      const tail = process.env.LEGACY_DETAIL === "2" ? lines.join("\n      ") : process.env.LEGACY_DETAIL === "1"
        ? failing.slice(0, 12).join("\n      ")
        : (failing.length ? failing.slice(0, 4).join(" | ") : lines.slice(-3).join(" | ")).slice(0, 500);
      // last non-log lines (crash stacks end with a bare brace and the Node version)
      const last = lines.filter((l) => l.trim() && !l.startsWith('{"ts"')).slice(-14).join(String.fromCharCode(10));
      resolve({ file, status, code, secs: Math.round((Date.now() - started) / 1000), tail, last });
    });
  });
}

const results = [];
let next = 0;
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < scripts.length) {
      const i = next++;
      // Server mode shares one database: start each script with clean AI
      // circuit-breaker state, as an independent run would (breakers opened by
      // the mock's deliberate 503s in one script must not leak into the next).
      if (withServer) await (await import("mongoose")).default.connection.db.collection("coord_breakers").deleteMany({});
      const r = await run(scripts[i], i);
      results.push(r);
      console.log(`${r.status.padEnd(8)} ${r.file} (${r.secs}s)${r.status === "PASS" ? "" : "  :: " + r.tail}`);
    }
  })
);
if (liveServer) await new Promise((r) => liveServer.close(() => r()));
await replSet.stop();
const count = (s) => results.filter((r) => r.status === s).length;
// In GitHub Actions, surface results as annotations (readable on the run page
// and through the public checks API, unlike raw job logs). Bounded output.
if (process.env.GITHUB_ACTIONS === "true") {
  const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A").slice(0, 2500);
  const bad = results.filter((r) => r.status === "FAIL" || r.status === "TIMEOUT");
  for (const r of bad.slice(0, 9)) console.log(`::${strict ? "error" : "warning"} title=Legacy ${r.status} ${r.file}::${esc(r.tail + " || last lines: " + (r.last || ""))}`);
  if (bad.length > 9) console.log(`::${strict ? "error" : "warning"} title=Legacy::${bad.length - 9} more failing scripts (see artifact)`);
  console.log(`::notice title=Legacy summary::${results.length} scripts, PASS ${count("PASS")}, FAIL ${count("FAIL")}, TIMEOUT ${count("TIMEOUT")}, BLOCKED ${count("BLOCKED")}${strict ? " (strict)" : ""}`);
}
console.log(`\nLEGACY SUMMARY: ${results.length} scripts — PASS ${count("PASS")}, FAIL ${count("FAIL")}, TIMEOUT ${count("TIMEOUT")}, BLOCKED ${count("BLOCKED")}`);
process.exit(strict && (count("FAIL") || count("TIMEOUT")) ? 1 : 0);
