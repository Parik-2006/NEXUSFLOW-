/**
 * benchmarks/httpWorkload.js — final release (2026-12-15).
 *
 * SYNTHETIC, ISOLATED, BOUNDED: in-memory MongoDB replica set + the real
 * Express app in-process on 127.0.0.1 (startTestEnvironment: external network
 * blocked, production URI refused). Never run against hosted services.
 * Results describe this machine only — they are NOT production performance.
 *
 * For each workspace size N (default 100, 500, 1000, 5000 tasks; seeded random
 * DAG, ≤ 3 prerequisites per task) it measures median / p95 HTTP latency of the
 * DAA-backed endpoints, plus in-process timings of priority ranking, BMH search
 * and the graph reconciliation recompute, and process RSS.
 *
 *   node benchmarks/httpWorkload.js [--sizes=100,500,1000,5000] [--reps=20] [--out=file.json]
 */
import fs from "node:fs";
import mongoose from "mongoose";
import { startTestEnvironment } from "../tests/helpers/testEnv.js";
import { mulberry32 } from "../tests/helpers/seededRandom.js";

const argv = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || "").split("=")[1] || d;
const SIZES = argv("sizes", "100,500,1000,5000").split(",").map(Number).filter((n) => n > 0 && n <= 20000);
const REPS = Math.min(50, Number(argv("reps", 20)));
const OUT = argv("out", "");

const env = await startTestEnvironment();
const Task = (await import("../models/Task.js")).default;
const Team = (await import("../models/Team.js")).default;
const Project = (await import("../models/Project.js")).default;
const { rankTasks } = await import("../algorithms/taskPriorityEngine.js");
const { horspoolAllMatches, normalizeForSearch } = await import("../algorithms/stringSearch.js");
const { reconcileRecompute } = await import("../services/taskGraphService.js");

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const r1 = (x) => Math.round(x * 10) / 10;
const stats = (a) => ({ median: r1(pct(a, 50)), p95: r1(pct(a, 95)), n: a.length });

async function call(method, path, token, body) {
  const t0 = performance.now();
  const res = await fetch(env.baseUrl + path, {
    method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { ms: performance.now() - t0, status: res.status, bytes: text.length };
}

const PW = "Synthetic-pass-42";
const signup = await fetch(env.baseUrl + "/api/auth/signup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Bench Owner", email: "bench.owner@example.test", password: PW, confirmPassword: PW }) }).then((r) => r.json());
const token = signup.token;
const userId = new mongoose.Types.ObjectId(String(signup.user?._id || signup.user?.id));

const rnd = mulberry32(20261215);
const out = { generatedAt: new Date().toISOString(), node: process.version, platform: `${process.platform}/${process.arch}`, reps: REPS, note: "synthetic in-memory stack on one machine; not production performance", sizes: [] };

for (const N of SIZES) {
  const team = await Team.create({ name: `Bench ${N}`, ownerId: userId, methodology: "CLASSIC", members: [{ userId, name: "Bench Owner", role: "leader" }] });
  const project = await Project.create({ teamId: team._id, title: `Bench ${N}`, methodology: "CLASSIC", createdBy: userId, owner: userId }).catch(() => null);
  const ids = Array.from({ length: N }, () => new mongoose.Types.ObjectId());
  const docs = ids.map((id, i) => ({
    _id: id, teamId: team._id, projectId: project?._id, title: `Task ${i} ${["api", "ui", "db", "auth", "deploy"][i % 5]} ✓ ಕನ್ನಡ`,
    status: rnd() < 0.3 ? "done" : rnd() < 0.5 ? "in-progress" : "todo",
    estimatedHours: Math.round((0.5 + rnd() * 7.5) * 2) / 2, businessValue: 1 + Math.floor(rnd() * 10),
    urgency: 1 + Math.floor(rnd() * 5), impact: 1 + Math.floor(rnd() * 5),
    dependencies: i === 0 ? [] : Array.from({ length: Math.floor(rnd() * 4) }, () => ids[Math.floor(rnd() * i)]),
    createdAt: new Date(), updatedAt: new Date(),
  }));
  for (let k = 0; k < docs.length; k += 1000) await Task.collection.insertMany(docs.slice(k, k + 1000));

  const row = { tasks: N, edges: docs.reduce((s, d) => s + d.dependencies.length, 0), http: {}, inProcess: {} };
  // graph reconciliation recompute (counts + priority scores), timed once cold, once warm
  const g0 = performance.now(); await reconcileRecompute(team._id); const g1 = performance.now(); await reconcileRecompute(team._id);
  row.inProcess.graphReconcileMs = { cold: r1(g1 - g0), warm: r1(performance.now() - g1) };

  const T = String(team._id);
  const endpoints = [
    ["GET tasks", "GET", `/api/teams/${T}/tasks`],
    ["GET dependency-graph", "GET", `/api/teams/${T}/dependency-graph`],
    ["GET execution-order", "GET", `/api/teams/${T}/tasks/execution-order`],
    ["GET tasks/analytics", "GET", `/api/teams/${T}/tasks/analytics`],
    ["POST sprint-optimize 80h", "POST", `/api/teams/${T}/sprint-optimize`, { sprintHours: 80 }],
    ["GET dashboard/summary", "GET", "/api/dashboard/summary"],
  ];
  for (const [label, method, path, body] of endpoints) {
    const times = []; let status = 0, bytes = 0;
    for (let r = 0; r < REPS + 2; r++) {
      const x = await call(method, path, token, body);
      status = x.status; bytes = x.bytes;
      if (r >= 2) times.push(x.ms);
    }
    row.http[label] = { ...stats(times), status, responseKB: r1(bytes / 1024) };
  }
  const plain = await Task.find({ teamId: team._id }).lean();
  const rk = []; for (let r = 0; r < 5; r++) { const t0 = performance.now(); rankTasks(plain, {}); rk.push(performance.now() - t0); }
  row.inProcess.priorityRankMs = stats(rk);
  const corpus = normalizeForSearch(plain.map((t) => t.title).join("\n"));
  const sr = []; for (let r = 0; r < 20; r++) { const t0 = performance.now(); horspoolAllMatches(corpus, normalizeForSearch("deploy")); sr.push(performance.now() - t0); }
  row.inProcess.bmhSearchAllTitlesMs = stats(sr);
  row.rssMB = Math.round(process.memoryUsage().rss / 1048576);
  out.sizes.push(row);
  console.log(JSON.stringify(row));
}

await env.stop();
if (OUT) fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
process.exit(0);
