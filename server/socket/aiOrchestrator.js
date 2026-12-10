import Task from "../models/Task.js";
import Team from "../models/Team.js";
import { assignTasksToMembers } from "../algorithms/branchAndBound.js";
import { computeRecommendation, boyerMooreSearch } from "../algorithms/taskOptimiser.js";
import { solveKnapsack } from "../algorithms/knapsack.js";
import { decomposeProject } from "../algorithms/projectDecomposer.js";
import { recomputeAndBroadcast } from "./taskHandlers.js";
import { verifyTeamAccess } from "../routes/teams.js";
import { assertTasksInTeam } from "../services/accessControlService.js";

// Phase 1 (D-4): upper bound for Boyer–Moore search patterns.
const MAX_SEARCH_QUERY_LENGTH = 200;

// Map existing schema fields → the {value, effort, priority} shape the
// recommendation engine expects.
//
// PERSISTENCE RATIONALE (Task 7 review):
//   businessValue / estimatedHours / storyPoints / priorityScore ALREADY exist
//   on the Task schema (all optional, migration-safe defaults). We therefore
//   keep value/effort *derived at request time* rather than adding redundant
//   columns — the source fields are the single source of truth, and deriving
//   avoids a migration + keeps older documents fully compatible.
//
// Field resolution (derive sensible defaults so heuristic mode rarely fires):
//   value  : businessValue → priorityScore → urgency×impact → 1
//   effort : estimatedHours → storyPoints → priority-tier estimate → 3
// A task is only flagged "heuristic" when NO real signal exists at all
// (no value AND a zero priorityScore, or no effort/points), so the banner
// stays quiet whenever the greedy scheduler has already scored the task.
function normalizeForOptimiser(t) {
  const hasValue  = Number.isFinite(t.businessValue) && t.businessValue > 0;
  const hasEffort = Number.isFinite(t.estimatedHours) && t.estimatedHours > 0;
  const hasPoints = Number.isFinite(t.storyPoints) && t.storyPoints > 0;

  const priorityScore = Number.isFinite(t.priorityScore) ? t.priorityScore : 0;
  const urgency = Number.isFinite(t.urgency) ? t.urgency : 1;
  const impact  = Number.isFinite(t.impact)  ? t.impact  : 1;

  // Derive value: prefer real businessValue; else use the greedy priorityScore
  // (already a meaningful 0–100 signal); else fall back to urgency×impact.
  const derivedValue = priorityScore > 0 ? priorityScore : Math.max(1, urgency * impact);
  // Derive effort: prefer real hours; else story points; else a priority-tier
  // estimate (higher-priority work tends to be chunkier) bounded to 1–8h.
  const derivedEffort = hasPoints ? t.storyPoints : Math.min(8, Math.max(1, Math.round(priorityScore / 20) || 3));

  return {
    _id         : t._id,
    title       : t.title,
    status      : t.status,
    dependencies: t.dependencies ?? [],
    priority    : priorityScore,
    value       : hasValue  ? t.businessValue  : derivedValue,
    effort      : hasEffort ? t.estimatedHours : derivedEffort,
    // "Real signal" = an explicit value, OR a non-zero greedy score we can trust.
    _valueIsReal : hasValue || priorityScore > 0,
    _effortIsReal: hasEffort || hasPoints,
  };
}

import { omniRouteGenerate } from "../services/omniRoute.js";
import { logger } from "../utils/logger.js";

const URGENCY_KEYWORDS = ["fix", "bug", "block", "critical", "asap", "urgent", "broken", "hotfix", "incident"];
const IMPACT_KEYWORDS  = ["release", "deploy", "ship", "launch", "production", "customer", "demo", "revenue"];

function estimatePriority(title) {
  const lower      = title.toLowerCase();
  const isUrgent   = URGENCY_KEYWORDS.some((kw) => lower.includes(kw));
  const isImpactful = IMPACT_KEYWORDS.some((kw) => lower.includes(kw));
  if (isUrgent && isImpactful) return { urgency: 5, impact: 5 };
  if (isUrgent)   return { urgency: 4, impact: 2 };
  if (isImpactful) return { urgency: 2, impact: 4 };
  return { urgency: 2, impact: 2 };
}

// ── Feature 1: Actionable task-title normaliser ──────────────────────────────
// Converts requirement-style sentences ("The system continuously monitors soil
// moisture…") into short, Jira/Trello-style engineering tasks ("Implement Soil
// Moisture Monitoring Module"). Deterministic + dependency-free so it cleans
// BOTH the mock backlog and any sloppy lines that slip past the OpenAI prompt.
// Pure string work — does NOT touch the Greedy urgency/impact estimation.
const titleCase = (str) =>
  str.split(/\s+/).filter(Boolean)
    .map((w) => (/^[A-Z0-9]{2,}$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");

const VERB_TO_NOUN = {
  monitor: "Monitoring", monitors: "Monitoring", monitoring: "Monitoring",
  track: "Tracking", tracks: "Tracking", tracking: "Tracking",
  manage: "Management", manages: "Management", managing: "Management",
  store: "Storage", stores: "Storage", storing: "Storage",
  analyze: "Analytics", analyse: "Analytics", analyzing: "Analytics",
  report: "Reporting", reports: "Reporting", reporting: "Reporting",
  notify: "Notifications", notifies: "Notifications",
  schedule: "Scheduling", schedules: "Scheduling",
  search: "Search", searches: "Search",
  recommend: "Recommendations", recommends: "Recommendations",
  assign: "Assignment", assigns: "Assignment",
  visualize: "Visualization", visualise: "Visualization",
  authenticate: "Authentication", display: "Display", displays: "Display",
};

export function toActionableTitle(raw) {
  let s = String(raw || "").trim()
    .replace(/^[-*\d.)\s]+/, "")
    .replace(/["'`]/g, "")
    .replace(/[.!?]+$/, "")
    .trim();
  if (!s) return "";

  // Strip requirement-style subjects / modal prefixes.
  s = s
    .replace(/^the\s+system\s+(should|must|will|can|shall)?\s*(continuously|automatically|securely)?\s*/i, "")
    .replace(/^(users?|farmers?|admins?|members?|customers?|operators?|the user|the app|the platform)\s+(can|should|must|will|are able to|need to|shall)\s+/i, "")
    .replace(/^it\s+(should|must|will|can)\s+/i, "")
    .replace(/^(ability to|able to|support for|provides?|allows?|enables?)\s+/i, "")
    .replace(/^(continuously|automatically|securely|easily)\s+/i, "")
    .trim();

  // Keep only the first clause so titles stay short.
  s = s.split(/[,;:]| so that | which | in order to /i)[0].trim();
  s = s.split(/\s+/).filter(Boolean).slice(0, 8).join(" ");
  if (!s) return "";

  // Already action-oriented → just normalise casing.
  const ACTION = /^(implement|build|develop|create|design|add|integrate|set ?up|configure|write|test|deploy|refactor|fix|optimi[sz]e|enable|support|migrate|automate|define|plan|document|review|research|prepare|scope|setup)\b/i;
  if (ACTION.test(s)) return titleCase(s);

  // Leading verb → gerund noun phrase: "monitor soil moisture" →
  // "Implement Soil Moisture Monitoring Module".
  const parts = s.split(/\s+/);
  const noun  = VERB_TO_NOUN[parts[0].toLowerCase()];
  if (noun && parts.length > 1) {
    return `Implement ${titleCase(parts.slice(1).join(" "))} ${noun} Module`.replace(/\s+/g, " ").trim();
  }

  // Fallback: prepend a verb + domain suffix.
  let suffix = "Module", verb = "Implement";
  if (/dashboard|view|screen|interface/i.test(raw)) { suffix = "Dashboard"; verb = "Develop"; }
  else if (/report|analytic|chart/i.test(raw)) suffix = "Reporting";
  else if (/login|auth|sign|password|account/i.test(raw)) suffix = "Authentication";
  else if (/notif|alert|remind|email/i.test(raw)) suffix = "Notifications";
  const hasNoun = /module|feature|system|service|api|engine|pipeline/i.test(s);
  return `${verb} ${titleCase(s)}${hasNoun ? "" : " " + suffix}`.replace(/\s+/g, " ").trim();
}

export function registerAiOrchestrator(io, socket) {
  // Phase 4: cancel in-flight AI work for this socket when it disconnects.
  socket.data.aiAbort = new AbortController();
  socket.on("disconnect", () => socket.data.aiAbort?.abort(new DOMException("socket disconnected", "AbortError")));
  socket.on("chat:message", async (payload) => {
    const { teamId, text } = payload && typeof payload === "object" ? payload : {};
    if (!teamId || typeof text !== "string" || !text.trim() || text.length > 4000) return;
    const auth = await verifyTeamAccess(teamId, socket.data.user);
    if (auth.error) return;

    const human = {
      _id      : `m_${Date.now()}`,
      text,
      userId   : socket.data.user?.id   ?? "anon",
      name     : socket.data.user?.name ?? "Member",
      createdAt: new Date().toISOString(),
    };
    io.to(`team:${teamId}`).emit("chat:message", human);

    // FIX 1: Classic methodology strictly excludes AI project planning, AI story generation and LLM chat responses.
    const team = auth.team || await Team.findById(teamId).lean();
    if (team?.methodology === "CLASSIC") return;

    if (!/^\s*@ai\b/i.test(text)) return;
    const prompt = text.replace(/^\s*@ai\b/i, "").trim();

    // Sprint planning shortcut: @ai plan sprint <hours>
    const sprintMatch = /^plan sprint\s+([\d.]+)/i.exec(prompt);
    if (sprintMatch) {
      await handleSprintOptimize(io, socket, teamId, parseFloat(sprintMatch[1]));
      return;
    }

    let newTaskIds;
    try {
      newTaskIds = await streamFromOmniRoute(io, socket, teamId, prompt);
    } catch {
      newTaskIds = await streamMock(io, socket, teamId, prompt);
    }

    if (newTaskIds && newTaskIds.length > 0) {
      await runAutoAssignment(io, teamId, newTaskIds);
    }
  });

  // Manual assignment trigger from client.
  socket.on("tasks:assign", async (payload) => {
    const { teamId, taskIds } = payload && typeof payload === "object" ? payload : {};
    if (!teamId) return;
    const auth = await verifyTeamAccess(teamId, socket.data.user);
    if (auth.error) return;
    const ids = Array.isArray(taskIds) ? taskIds.map(String) : [];
    // All-or-nothing: every id must belong to this team.
    if (ids.length && !(await assertTasksInTeam(ids, auth.team._id))) return;
    await runAutoAssignment(io, String(auth.team._id), ids);
  });

  // ── DAA Recommendation Engine (BFS → Greedy → Knapsack → MergeSort → Topo) ──
  socket.on("recommend:request", async (payload, ack) => {
    try {
      const { teamId } = payload && typeof payload === "object" ? payload : {};
      let sprintCapacity = payload?.sprintCapacity ?? 20;
      if (!teamId) return ack?.({ ok: false, error: "teamId is required." });
      // Phase 3: bound the optimisation workload (Knapsack W = capacity × 100).
      sprintCapacity = Number(sprintCapacity);
      if (!Number.isFinite(sprintCapacity) || sprintCapacity <= 0) return ack?.({ ok: false, error: "sprintCapacity must be a positive number.", code: "INVALID_CAPACITY" });
      if (sprintCapacity > MAX_SPRINT_HOURS) sprintCapacity = MAX_SPRINT_HOURS;
      const auth = await verifyTeamAccess(teamId, socket.data.user);
      if (auth.error) return ack?.({ ok: false, error: auth.error });

      const raw = await Task.find({ teamId }).lean();
      if (raw.length === 0) {
        const empty = {
          recommendedTasks: [],
          sprintStats     : { capacity: sprintCapacity, effortUsed: 0, capacityLeft: sprintCapacity, totalValue: 0, utilizationPct: 0, taskCount: 0, candidateCount: 0 },
          algorithmSummary: {},
          hasCycle        : false,
          generatedAt     : new Date().toISOString(),
        };
        socket.emit("recommend:result", empty);
        return ack?.({ ok: true });
      }

      const normalized = raw.map(normalizeForOptimiser);

      // Heuristic detection: count tasks lacking real business value / effort.
      const considered    = normalized.filter((t) => t.status !== "done");
      const missingValue  = considered.filter((t) => !t._valueIsReal).length;
      const missingEffort = considered.filter((t) => !t._effortIsReal).length;

      const result = computeRecommendation(normalized, sprintCapacity);
      // Only flag heuristic when tasks have NO usable signal at all (neither an
      // explicit value/effort nor a non-zero greedy priorityScore).
      const usedFallback = missingValue > 0 || missingEffort > 0;
      result.heuristic = {
        usedFallback,
        missingValue,
        missingEffort,
        totalConsidered: considered.length,
        message: usedFallback
          ? `Heuristic mode: ${missingValue} task(s) have no value signal and `
            + `${missingEffort} have no effort estimate. Set businessValue / `
            + `estimatedHours (or assign a priority) for an optimal sprint plan.`
          : null,
      };

      // Persist computed topoOrder (best-effort, non-blocking).
      const ops = result.recommendedTasks
        .filter((t) => t.topoOrder != null)
        .map((t) => ({ updateOne: { filter: { _id: t.taskId }, update: { $set: { topoOrder: t.topoOrder } } } }));
      if (ops.length) Task.bulkWrite(ops, { ordered: false }).catch(() => {});

      socket.emit("recommend:result", result);
      ack?.({ ok: true });
    } catch (err) {
      console.error("[recommend:request] error:", err.message);
      // Phase 5.1: never send internal error text to the client (logged above).
      socket.emit("recommend:error", { message: "Recommendations are unavailable right now.", code: "INTERNAL_ERROR" });
      ack?.({ ok: false, error: "Request failed.", code: "INTERNAL_ERROR" });
    }
  });

  // ── Boyer-Moore-Horspool task title search ──────────────────────────────────
  socket.on("task:search", async (payload, ack) => {
    try {
      // Phase 1 (D-4): validate payload, require membership, bound the query.
      const { teamId, query } = payload && typeof payload === "object" ? payload : {};
      if (typeof query !== "string" || query.length > MAX_SEARCH_QUERY_LENGTH) {
        return ack?.({ ok: false, error: `query must be a string of at most ${MAX_SEARCH_QUERY_LENGTH} characters.`, code: "INVALID_QUERY" });
      }
      const auth = await verifyTeamAccess(teamId, socket.data.user);
      if (auth.error) return ack?.({ ok: false, error: "Forbidden", code: auth.code || "FORBIDDEN" });
      const allTasks = await Task.find({ teamId: auth.team._id }).lean();
      const matched  = boyerMooreSearch(allTasks, query);
      socket.emit("task:searchResult", {
        tasks       : matched,
        query,
        algorithm   : "Boyer-Moore-Horspool (Map shift table, NFC + lower-case)",
        complexity  : { time: "O(n·m) worst, ≈ n/m typical", space: "O(min(m, σ))" },
        totalScanned: allTasks.length,
        matchCount  : matched.length,
      });
      ack?.({ ok: true });
    } catch (err) {
      logger.error("http:handler_error", { at: "socket/aiOrchestrator.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
      ack?.({ ok: false, error: "Request failed.", code: "INTERNAL_ERROR" });
    }
  });
}

// Knapsack safety: cap sprint capacity so the DP table (W = hours × 10) stays
// bounded (mirrors MAX_SPRINT_HOURS in routes/teams.js).
const MAX_SPRINT_HOURS = 200;

// ── 0/1 Knapsack Sprint Optimizer ─────────────────────────────────────────────
async function handleSprintOptimize(io, socket, teamId, sprintHours) {
  try {
    if (sprintHours > MAX_SPRINT_HOURS) {
      io.to(`team:${teamId}`).emit("chat:stream", {
        id: `ai_sp_warn_${Date.now()}`,
        text: `⚠ Capacity capped at ${MAX_SPRINT_HOURS}h (requested ${sprintHours}h) for safe Knapsack sizing.`,
      });
      sprintHours = MAX_SPRINT_HOURS;
    }

    if (!Number.isFinite(sprintHours) || sprintHours <= 0) {
      io.to(`team:${teamId}`).emit("chat:stream", { id: `ai_sp_${Date.now()}`, text: "Sprint capacity must be a positive number of hours." });
      return;
    }
    const candidates = await Task.find({
      teamId,
      status        : "todo",
      estimatedHours: { $ne: null, $gt: 0 },
      businessValue : { $ne: null, $gt: 0 },
    }).lean();
    // Dependency readiness (Phase 3): only tasks whose prerequisites are done.
    const statusById = new Map((await Task.find({ teamId }).select("status").lean()).map((t) => [String(t._id), t.status]));
    const eligible = candidates.filter((t) => (t.dependencies ?? []).every((d) => String(d) === String(t._id) || !statusById.has(String(d)) || statusById.get(String(d)) === "done"));

    if (!eligible.length) {
      io.to(`team:${teamId}`).emit("chat:stream", {
        id: `ai_sp_${Date.now()}`, text: "No dependency-ready To-Do tasks with estimatedHours and businessValue set.",
      });
      return;
    }

    // Canonical exact 0/1 Knapsack (0.01 h units, never exceeds capacity).
    const knap = solveKnapsack(eligible.map((t) => ({ id: String(t._id), effort: t.estimatedHours, value: t.businessValue })), sprintHours);
    const picked = new Set(knap.selectedIds);
    const selectedTasks = eligible.filter((t) => picked.has(String(t._id)));
    const totalHours    = selectedTasks.reduce((sum, t) => sum + t.estimatedHours, 0);
    const totalValue    = knap.totalValue;
    const utilizationPct = Math.round((totalHours / sprintHours) * 100);

    io.to(`team:${teamId}`).emit("sprint:plan", {
      selectedTasks,
      totalValue,
      totalHours   : Math.round(totalHours * 100) / 100,
      sprintCapacity: sprintHours,
      utilizationPct,
      algorithm    : knap.meta.algorithm,
      exact        : knap.exact,
      complexity   : { time: "O(n * W)", space: "O(W) + O(n * W) bits", W: knap.capacityUnits },
    });

    // Summary in chat stream.
    io.to(`team:${teamId}`).emit("chat:stream", {
      id  : `ai_sp_${Date.now()}`,
      text: `Sprint plan: ${selectedTasks.length} tasks, ${totalHours}h / ${sprintHours}h (${utilizationPct}% utilisation, value=${totalValue}).`,
    });
  } catch (err) {
    console.error("[Knapsack] Sprint optimize failed:", err.message);
    io.to(`team:${teamId}`).emit("chat:stream", { id: `ai_sp_err_${Date.now()}`, text: "Sprint optimization failed." });
  }
}

// ── Branch and Bound auto-assignment ──────────────────────────────────────────
async function runAutoAssignment(io, teamId, taskIds) {
  try {
    const team = await Team.findById(teamId).lean();
    if (!team || !team.members?.length) {
      io.to(`team:${teamId}`).emit("assign:warning", {
        message: "Assignment engine requires team members. Add members to enable Branch & Bound.",
      });
      return;
    }

    // B&B needs differentiated skills. If every member is at the default (5),
    // the cost matrix is uniform and assignment is meaningless — warn visibly
    // instead of silently doing nothing.
    const hasSkillData = team.members.some((m) =>
      Object.values(m.skills ?? {}).some((v) => v !== 5)
    );
    if (!hasSkillData) {
      io.to(`team:${teamId}`).emit("assign:warning", {
        message: "Assignment engine requires skill profiles. Set member skills so Branch & Bound can compute a cost matrix.",
      });
      return;
    }

    const taskQuery = { teamId, status: { $ne: "done" } };
    if (taskIds.length > 0) taskQuery._id = { $in: taskIds };

    const tasks = await Task.find(taskQuery).lean();
    if (!tasks.length) return;

    const batchIds = new Set(tasks.map((t) => String(t._id)));
    const existingLoadHours = {};
    for (const t of await Task.find({ teamId, status: { $ne: "done" }, assignedTo: { $ne: null } }).select("assignedTo estimatedHours").lean()) {
      if (batchIds.has(String(t._id))) continue;
      const k = String(t.assignedTo);
      existingLoadHours[k] = (existingLoadHours[k] ?? 0) + (Number(t.estimatedHours) > 0 ? Number(t.estimatedHours) : 0);
    }
    const { assignments, unassigned = [], totalCost, meta } = assignTasksToMembers(team.members, tasks, { existingLoadHours });
    if (unassigned.length) {
      io.to(`team:${teamId}`).emit("assign:warning", {
        message: `${unassigned.length} task(s) could not be assigned within member capacity.`,
        unassigned,
      });
    }
    if (!assignments.length) return;

    await Task.bulkWrite(assignments.map(({ taskId, memberId, cost }) => ({
      updateOne: { filter: { _id: taskId, teamId }, update: { $set: { assignedTo: memberId, assignmentCost: cost } } },
    })));

    for (const { taskId, memberId, cost } of assignments) {
      io.to(`team:${teamId}`).emit("task:assigned", { taskId, memberId, cost, totalCost, meta });
    }
  } catch (err) {
    console.error("[B&B] Auto-assignment failed:", err.message);
    io.to(`team:${teamId}`).emit("assign:error", {
      message: "Auto-assignment encountered an error. Manual assignment is still available.",
    });
  }
}

// ── Mock streamer ──────────────────────────────────────────────────────────────
async function streamMock(io, socket, teamId, prompt) {
  // A reasonably detailed prompt is treated as a PROJECT DESCRIPTION and run
  // through the shared decomposer to produce a grouped, professional backlog
  // (Planning / Backend / Frontend / Testing / …). Short prompts fall back to a
  // generic feature breakdown. The description is never copied verbatim.
  const isDescription = prompt.trim().length >= 60;
  const seeds = isDescription
    ? decomposeProject("", prompt)
    : [
        { title: "Define project scope and acceptance criteria", category: "Planning", urgency: 4, impact: 3, estimatedHours: 4, businessValue: 6 },
        { title: "Implement core data service and API layer", category: "Backend", urgency: 4, impact: 5, estimatedHours: 6, businessValue: 10 },
        { title: "Develop primary user dashboard", category: "Frontend", urgency: 3, impact: 4, estimatedHours: 5, businessValue: 8 },
        { title: "Build automated test suite and CI pipeline", category: "Testing", urgency: 3, impact: 3, estimatedHours: 4, businessValue: 6 },
      ];

  // Provenance (Phase 4): this is the deterministic decomposer, never an LLM.
  io.to(`team:${teamId}`).emit("chat:stream", { id: `ai_${Date.now()}_0`, source: "deterministic", text: `[Deterministic planner] Decomposing project into ${seeds.length} tasks across ${new Set(seeds.map((s) => s.category)).size} phases…` });

  const newTaskIds = [];
  let lastCategory = "";
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    if (s.category !== lastCategory) {
      lastCategory = s.category;
      await delay(180);
      io.to(`team:${teamId}`).emit("chat:stream", { id: `ai_${Date.now()}_c${i}`, text: `\n${s.category}` });
    }
    await delay(120);
    io.to(`team:${teamId}`).emit("chat:stream", { id: `ai_${Date.now()}_t${i}`, text: `• ${s.title}` });
    const task = await Task.create({
      teamId, title: s.title, category: s.category,
      urgency: s.urgency, impact: s.impact,
      estimatedHours: s.estimatedHours, businessValue: s.businessValue,
      description: s.description ?? "", source: "deterministic",
    });
    await Team.updateOne({ _id: teamId }, { $inc: { taskCount: 1 } });
    io.to(`team:${teamId}`).emit("task:created", task.toObject());
    newTaskIds.push(task._id);
  }

  // Wire inter-phase dependencies (phase N depends on the first task of phase
  // N-1) so the dependency graph is connected and the topological roadmap is
  // meaningful. Reuses the canonical recompute (Kahn's) + broadcast.
  await wirePhaseDependencies(teamId, seeds, newTaskIds);
  if (seeds.some((s) => (s.phaseIndex ?? 0) > 0)) await recomputeAndBroadcast(io, teamId);

  return newTaskIds;
}

// Set each task's dependency to the first task of the previous phase.
async function wirePhaseDependencies(teamId, seeds, taskIds) {
  const byPhase = new Map();
  seeds.forEach((s, i) => {
    const p = s.phaseIndex ?? 0;
    if (!byPhase.has(p)) byPhase.set(p, []);
    byPhase.get(p).push(taskIds[i]);
  });
  const bulk = [];
  seeds.forEach((s, i) => {
    const p = s.phaseIndex ?? 0;
    if (p > 0 && byPhase.has(p - 1)) {
      const prev = byPhase.get(p - 1)[0];
      bulk.push({ updateOne: { filter: { _id: taskIds[i] }, update: { $set: { dependencies: [prev] } } } });
    }
  });
  if (bulk.length) {
    await Task.bulkWrite(bulk, { ordered: false });
    const { recomputeDependencyMetrics } = await import("../services/taskGraphService.js");
    await recomputeDependencyMetrics(teamId); // bulkWrite bypasses model hooks
  }
}

// ── OmniRoute $0 LLM generation ───────────────────────────────────────────────
async function streamFromOmniRoute(io, socket, teamId, prompt) {
  const systemPrompt =
    "You are a senior engineering lead breaking a project description into a backlog. " +
    "Output ONLY a plain list of short, action-oriented engineering task titles, one per line, no numbering or prose. " +
    "Each title MUST start with an imperative verb (Implement, Build, Develop, Design, Integrate, Configure, Set up, Test, Deploy) " +
    "and read like a Jira/Trello card (3–7 words). " +
    "Convert requirements into tasks: 'The system monitors soil moisture' -> 'Implement Soil Moisture Monitoring Module'; " +
    "'Farmers can view field conditions' -> 'Develop Field Conditions Dashboard'. " +
    "Never output a requirement sentence, user story, or acceptance criteria — only buildable engineering tasks.";

  const omniResult = await omniRouteGenerate({
    systemPrompt,
    messages: [{ role: "user", content: prompt }],
    temperature: 0.3,
    maxTokens: 1000,
    operation: "chat_task_decomposition",
    scope: { userId: socket.data.user?.id, teamId: String(teamId) },
    signal: socket.data.aiAbort?.signal,
  });

  if (!omniResult || !omniResult.content) {
    const status = omniResult?.status;
    // Truthful states (Phase 4); never fabricate an AI answer. Rate-limited,
    // canceled and policy-rejected requests create nothing.
    if (status === "rate_limited" || status === "canceled" || status === "policy_rejected") {
      if (status !== "canceled") {
        socket.emit("chat:stream", { id: `ai_status_${Date.now()}`, source: "system", status, reason: omniResult.reason ?? null, text: omniResult.message, retryAfterMs: omniResult.retryAfterMs ?? null });
      }
      return [];
    }
    io.to(`team:${teamId}`).emit("chat:stream", { id: `ai_status_${Date.now()}`, source: "system", status: status || "unavailable", text: omniResult?.message || "AI unavailable." });
    return streamMock(io, socket, teamId, prompt);
  }

  // Structured validation (Phase 4): bounded (25), de-duplicated, sanitised
  // titles; nothing is persisted when the output yields no valid task.
  const { validateTitleLines } = await import("../services/ai/structuredOutput.js");
  let titles = [];
  try { titles = validateTitleLines(omniResult.content).map((s) => toActionableTitle(s)).filter(Boolean); } catch { titles = []; }
  titles = [...new Set(titles)].slice(0, 25);
  if (!titles.length) {
    io.to(`team:${teamId}`).emit("chat:stream", { id: `ai_status_${Date.now()}`, source: "system", status: "invalid_output", text: "The AI response could not be turned into valid tasks; nothing was created." });
    return [];
  }
  for (const t of titles) {
    io.to(`team:${teamId}`).emit("chat:stream", { id: `ai_${Date.now()}`, source: "provider", provider: omniResult.provider, model: omniResult.model, text: t + "\n" });
  }

  const newTaskIds = [];
  for (const title of titles) {
    const { urgency, impact } = estimatePriority(title);
    const task = await Task.create({ teamId, title, urgency, impact, source: "ai" });
    await Team.updateOne({ _id: teamId }, { $inc: { taskCount: 1 } });
    io.to(`team:${teamId}`).emit("task:created", task.toObject());
    newTaskIds.push(task._id);
  }
  return newTaskIds;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
