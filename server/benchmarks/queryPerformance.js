/**
 * benchmarks/queryPerformance.js — NEXUSFLOW Phase 5 (Task 13 + Section G)
 *
 * SYNTHETIC, ISOLATED measurements (in-memory MongoDB replica set; never a real
 * database). Results describe this machine and dataset only — not production.
 *
 *  1. Seeds a deterministic dataset (workspaces, members, projects, sprints,
 *     tasks, notifications, invitations, chat).
 *  2. For each index VARIANT, drops the relevant collections' indexes, builds
 *     that variant's index set, then records for every hot query: the winning
 *     plan, totalKeysExamined, totalDocsExamined, nReturned and median latency;
 *     plus insert throughput (index maintenance cost).
 *        baseline  = the branch4 schema indexes (listed below, verbatim)
 *        optimized = the current schema indexes (Model.createIndexes())
 *  3. Dashboard summary: query count and median latency for one user.
 *  4. Coordination overhead: shared (MongoDB) vs local limiter / lease / breaker.
 *
 * Usage: node benchmarks/queryPerformance.js [--teams=100] [--tasks=5000] [--out=file.json]
 */
import fs from "node:fs";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { assertSafeTestUri } from "../tests/helpers/dbTargetGuard.js";
import { mulberry32 } from "../tests/helpers/seededRandom.js";

const arg = (k, d) => Number((process.argv.find((a) => a.startsWith(`--${k}=`)) || "").split("=")[1]) || d;
const OUT = (process.argv.find((a) => a.startsWith("--out=")) || "").split("=")[1];
const TEAMS = arg("teams", 100), TASKS = arg("tasks", 5000), USERS = arg("users", 300);
process.env.JWT_SECRET ||= "x".repeat(64);
process.env.COORDINATION_STORE = "mongo";

const rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
const uri = rs.getUri("nexusflow_benchmark_test");
assertSafeTestUri(uri, { productionUri: "" });
await mongoose.connect(uri);

const load = async (n) => (await import(`../models/${n}.js`)).default;
const [User, Team, Project, Task, Sprint, Notification, Invitation, ChatMessage] =
  await Promise.all(["User", "Team", "Project", "Task", "Sprint", "Notification", "Invitation", "ChatMessage"].map(load));
const { buildDashboardSummary } = await import("../services/taskStatsService.js");

// ── branch4 index definitions (from the Phase 5 index inventory) ─────────────
const BASELINE = {
  tasks: [{ teamId: 1 }, { projectId: 1 }, { project: 1 }, { priorityScore: 1 }, { sprintId: 1 }, { kanbanStatus: 1 }, { workflowColumn: 1 }, { classOfService: 1 }, { doneAt: 1 }, { isBlocked: 1 },
    { teamId: 1, priorityScore: -1 }, { teamId: 1, topoOrder: 1 }, { teamId: 1, kanbanStatus: 1 }, { projectId: 1, kanbanStatus: 1 }, { projectId: 1, workflowColumn: 1 },
    { projectId: 1, priorityScore: -1 }, { projectId: 1, topoOrder: 1 }, { teamId: 1, status: 1 }, { projectId: 1, status: 1 },
    { teamId: 1, priorityScore: -1, createdAt: 1 }, { projectId: 1, priorityScore: -1, createdAt: 1 }, { sprintId: 1, status: 1 }, { archivedAt: 1, purgeAfter: 1 }],
  notifications: [{ userId: 1 }],
  invitations: [{ teamId: 1 }, { invitedUserId: 1 }, { invitedEmail: 1 }, { status: 1 }, [{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
  sprints: [{ projectId: 1 }, { teamId: 1 }, { status: 1 }, { projectId: 1, sprintNumber: -1 }, { projectId: 1, status: 1 }, { teamId: 1, status: 1 }],
};
const MODELS = { tasks: Task, notifications: Notification, invitations: Invitation, sprints: Sprint };

// ── deterministic synthetic data ─────────────────────────────────────────────
const rnd = mulberry32(20261130);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const oid = () => new mongoose.Types.ObjectId();
const t0 = Date.now();
const users = Array.from({ length: USERS }, (_, i) => ({ _id: oid(), name: `User ${i}`, email: `bench.${i}@test.local`, password: "x".repeat(60) }));
await User.collection.insertMany(users);
const teams = [], projects = [], sprints = [];
for (let i = 0; i < TEAMS; i++) {
  const owner = users[i % USERS];
  const members = [owner, ...Array.from({ length: 4 }, () => pick(users))].map((u, k) => ({ userId: u._id, name: u.name, role: k ? "member" : "leader" }));
  const team = { _id: oid(), name: `Bench ${i}`, ownerId: owner._id, methodology: pick(["WATERFALL", "SCRUM", "CLASSIC"]), members, updatedAt: new Date(Date.now() - i * 1000), createdAt: new Date() };
  const project = { _id: oid(), teamId: team._id, title: `P${i}`, methodology: team.methodology, createdAt: new Date() };
  team.activeProjectId = project._id;
  teams.push(team); projects.push(project);
  for (let s = 0; s < 3; s++) sprints.push({ _id: oid(), projectId: project._id, teamId: team._id, name: `S${s}`, sprintNumber: s + 1, status: s === 2 ? "ACTIVE" : "COMPLETED", startDate: new Date(), endDate: new Date(), totalCapacityHours: 80 });
}
await Team.collection.insertMany(teams);
await Project.collection.insertMany(projects);
await Sprint.collection.insertMany(sprints);
const mkTasks = (n) => Array.from({ length: n }, (_, i) => {
  const ti = Math.floor(rnd() * TEAMS);
  return { _id: oid(), teamId: teams[ti]._id, projectId: projects[ti]._id, title: `Task ${i}`, status: pick(["todo", "in_progress", "done", "done"]),
    priorityScore: Math.round(rnd() * 1000) / 10, topoOrder: i, sprintId: rnd() < 0.5 ? sprints[ti * 3 + 2]._id : null, assignedTo: rnd() < 0.7 ? pick(teams[ti].members).userId : null,
    estimatedHours: 1 + Math.floor(rnd() * 8), createdAt: new Date(Date.now() - i * 60_000), updatedAt: new Date() };
});
await Task.collection.insertMany(mkTasks(TASKS));
await Notification.collection.insertMany(Array.from({ length: USERS * 300 }, (_, i) => ({ userId: users[i % USERS]._id, type: "info", message: `n${i}`, read: rnd() < 0.5, createdAt: new Date(Date.now() - i * 1000) })));
await Invitation.collection.insertMany(Array.from({ length: USERS * 5 }, (_, i) => ({ teamId: pick(teams)._id, invitedUserId: users[i % USERS]._id, invitedEmail: users[i % USERS].email, invitedBy: pick(users)._id, status: pick(["pending", "accepted", "rejected"]), createdAt: new Date(Date.now() - i * 1000) })));
await ChatMessage.collection.insertMany(Array.from({ length: TEAMS * 50 }, (_, i) => ({ teamId: teams[i % TEAMS]._id, senderId: pick(users)._id, senderName: "x", message: `m${i}`, type: "team", status: "sent", createdAt: new Date(Date.now() - i * 1000) })));
const seedMs = Date.now() - t0;

// ── measurement helpers ──────────────────────────────────────────────────────
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
async function timeIt(fn, n = 15) {
  const out = [];
  for (let i = 0; i < 3; i++) await fn();
  for (let i = 0; i < n; i++) { const s = process.hrtime.bigint(); await fn(); out.push(Number(process.hrtime.bigint() - s) / 1e6); }
  return Math.round(median(out) * 100) / 100;
}
function planSummary(exp) {
  const st = exp.executionStats || exp.stages?.[0]?.$cursor?.executionStats || {};
  const stages = [];
  const walk = (p) => { if (!p) return; stages.push(p.stage + (p.indexName ? `(${p.indexName})` : "")); walk(p.inputStage); (p.inputStages || []).forEach(walk); };
  walk((exp.queryPlanner || exp.stages?.[0]?.$cursor?.queryPlanner)?.winningPlan?.queryPlan || (exp.queryPlanner || exp.stages?.[0]?.$cursor?.queryPlanner)?.winningPlan);
  return { plan: stages.join(" <- "), keysExamined: st.totalKeysExamined, docsExamined: st.totalDocsExamined, nReturned: st.nReturned };
}

const someUser = users[7]._id;
const someTeam = teams[3]._id;
const someProject = projects[3]._id;
const userTeamIds = teams.filter((t) => t.members.some((m) => String(m.userId) === String(someUser)) || String(t.ownerId) === String(someUser)).map((t) => t._id);
const QUERIES = {
  "team list (owner or member, by updatedAt)": () => Team.find({ $or: [{ ownerId: someUser }, { "members.userId": someUser }] }).sort({ updatedAt: -1 }),
  "tasks by team, greedy order": () => Task.find({ teamId: someTeam }).sort({ priorityScore: -1, createdAt: 1 }),
  "tasks by project, status filter": () => Task.find({ projectId: someProject, status: "todo" }),
  "tasks by sprint": () => Task.find({ sprintId: sprints[3 * 3 + 2]._id }),
  "notifications (latest 50)": () => Notification.find({ userId: someUser }).sort({ createdAt: -1 }).limit(50),
  "pending invitations": () => Invitation.find({ invitedUserId: someUser, status: "pending" }).sort({ createdAt: -1 }),
  "chat history (latest 50)": () => ChatMessage.find({ teamId: someTeam }).sort({ createdAt: -1 }).limit(50),
  "active sprints for user's workspaces": () => Sprint.find({ teamId: { $in: userTeamIds }, status: "ACTIVE" }),
};

async function applyVariant(name) {
  for (const [col, model] of Object.entries(MODELS)) {
    await mongoose.connection.db.collection(col).dropIndexes().catch(() => {});
    if (name === "baseline") for (const k of BASELINE[col]) await (Array.isArray(k) ? mongoose.connection.db.collection(col).createIndex(k[0], k[1]) : mongoose.connection.db.collection(col).createIndex(k));
    else await model.createIndexes();
  }
}

async function runVariant(name) {
  await applyVariant(name);
  const indexes = {};
  for (const col of Object.keys(MODELS)) indexes[col] = (await mongoose.connection.db.collection(col).indexes()).length;
  const queries = {};
  for (const [label, q] of Object.entries(QUERIES)) {
    const exp = await q().explain("executionStats");
    queries[label] = { ...planSummary(exp), medianMs: await timeIt(() => q().lean()) };
  }
  // Index-maintenance cost: insert 2,000 tasks (same generator, fresh ids) and remove them.
  const runs = [];
  for (let r = 0; r < 5; r++) {
    const batch = mkTasks(2000);
    const s = process.hrtime.bigint();
    for (let i = 0; i < batch.length; i += 100) await Task.collection.insertMany(batch.slice(i, i + 100));
    runs.push(Number(process.hrtime.bigint() - s) / 1e6);
    await Task.collection.deleteMany({ _id: { $in: batch.map((b) => b._id) } });
  }
  return { indexes, queries, insert2000TasksMs: Math.round(median(runs)), insertRunsMs: runs.map(Math.round) };
}

const results = { generatedAt: new Date().toISOString(), environment: { node: process.version, mongo: "mongodb-memory-server (in-memory replica set)", synthetic: true }, dataset: { teams: TEAMS, users: USERS, tasks: TASKS, notifications: USERS * 300, invitations: USERS * 5, chatMessages: TEAMS * 50, seedMs } };
results.baseline = await runVariant("baseline");
results.optimized = await runVariant("optimized");

// ── dashboard: query count + latency (optimized indexes) ─────────────────────
let queryCount = 0;
mongoose.set("debug", () => { queryCount++; });
const userTeams = await Team.find({ $or: [{ ownerId: someUser }, { "members.userId": someUser }] }).lean();
queryCount = 0;
await buildDashboardSummary(userTeams);
const dashboardQueries = queryCount;
mongoose.set("debug", false);
results.dashboard = { workspaces: userTeams.length, queriesPerSummary: dashboardQueries + 1 /* team list */, medianMs: await timeIt(() => buildDashboardSummary(userTeams)) };

// ── coordination overhead ────────────────────────────────────────────────────
const S = await import("../services/coordination/sharedState.js");
const { SlidingWindowLimiter } = await import("../utils/rateLimiter.js");
await S.ensureCoordinationIndexes();
const local = new SlidingWindowLimiter({ windowMs: 60_000, max: 1e9 });
const br = new S.SharedCircuitBreakers();
let k = 0;
results.coordination = {
  localWindowConsumeMs: await timeIt(async () => { const key = `l${k++ % 50}`; if (!local.check(key)) local.hit(key); }, 200),
  sharedWindowConsumeMs: await timeIt(() => S.consumeWindow(`w${k++ % 50}`, { windowMs: 60_000, max: 1e6 }), 200),
  sharedLeaseAcquireReleaseMs: await timeIt(async () => { const t = await S.acquireLease("lease-bench", { max: 1000, ttlMs: 30_000 }); await S.releaseLease("lease-bench", t); }, 200),
  sharedBreakerAcquireSuccessMs: await timeIt(async () => { await br.acquire("p:bench"); await br.success("p:bench"); }, 200),
  sharedCacheGetMs: await timeIt(() => S.cacheGet("missing-key"), 200),
  note: "Per-request AI coordination ≈ 3 windows + 2 leases + 4 breaker ops + epoch + cache get + in-flight lease; measured on an in-memory replica set on the same host (no network latency). Expect higher latency against a remote database.",
};

await mongoose.disconnect();
await rs.stop();
const json = JSON.stringify(results, null, 2);
if (OUT) fs.writeFileSync(OUT, json);
console.log(json);
process.exit(0);
