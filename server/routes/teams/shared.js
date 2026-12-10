/**
 * routes/teams/shared.js — NEXUSFLOW Phase 5 modularisation of routes/teams.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */
import Task from "../../models/Task.js";
import User from "../../models/User.js";
import Invitation from "../../models/Invitation.js";
import Notification from "../../models/Notification.js";
import { recomputeDependencyMetrics } from "../../services/taskGraphService.js";
import { UNTRUSTED_CONTENT_RULES } from "../../services/ai/contextGuard.js";
import { buildGraph, topologicalSort as topoSortGraph } from "../../algorithms/graphTraversal.js";
import { mapCategoryOrTitleToWaterfallPhase } from "../../algorithms/projectDecomposer.js";
import { authorizeTeamAccess } from "../../services/accessControlService.js";
import { getAuthUserId, idEquals, isValidId } from "../../utils/identity.js";

/**
 * resolveAuthUser — Safely resolve the authenticated request user to their
 * real MongoDB _id (ObjectId).
 *
 * JWT payload stores { id, email, name } where `id` is the MongoDB _id string.
 * However, legacy tokens may have stored an email as `id`. This helper:
 *   1. Returns the parsed ObjectId if req.user.id is a valid ObjectId string.
 *   2. Falls back to a User.findOne({ email }) lookup for legacy email-id tokens.
 *   3. Returns null if the user cannot be resolved.
 *
 * Use this in any route that writes ObjectId references to Invitation/Notification
 * to prevent "Cast to ObjectId failed" 500 errors.
 */
export async function resolveAuthUser(reqUser) {
  // Phase 1 (D-5): identity is the verified token id only — no email fallback.
  const userId = getAuthUserId(reqUser);
  if (!userId) return null;
  const user = await User.findById(userId).select("_id name email avatar").lean();
  return user || null;
}

/**
 * Backward-compatible wrapper around the centralized access-control service.
 * Membership is decided by immutable user id only (no display-name / email
 * matching, no owner-less "legacy" bypass). Returns { team } or { error, status }.
 */
export async function verifyTeamAccess(teamId, user, { permission = "team:read" } = {}) {
  const result = await authorizeTeamAccess(teamId, user, { permission });
  if (result.error) return { error: result.error, status: result.status, code: result.code };
  return { team: result.team, membership: result.membership, userId: result.userId };
}

/** Assignee must be empty or a member (real or placeholder) of the team. */
export function isAssignableMember(team, assigneeId) {
  if (assigneeId === null || assigneeId === "" ) return true;
  if (!isValidId(assigneeId)) return false;
  return (team?.members || []).some((m) => idEquals(m.userId, assigneeId)) || idEquals(team?.ownerId, assigneeId);
}

export const tierFromScore = (s) => (s >= 80 ? "critical" : s >= 55 ? "high" : s >= 30 ? "medium" : "low");

// ── OmniRoute helper: call with timeout and structured JSON response ───────────
// Phase 4: one bounded deadline (no separate unenforced timer), scope and
// client-disconnect cancellation come from the request context; output is
// parsed with the strict structured-output parser (no repair by guessing).
/** `outcome` (optional object) receives { reason } when no usable AI answer came back. */
export async function callOmniRouteStructured(systemPrompt, userMessage, timeoutMs = 20_000, outcome = null) {
  try {
    const { omniRouteGenerate } = await import("../../services/omniRoute.js");
    const { parseModelJson } = await import("../../services/ai/structuredOutput.js");
    const result = await omniRouteGenerate({
      systemPrompt: `${systemPrompt}

${UNTRUSTED_CONTENT_RULES}`,
      prompt: userMessage,
      responseFormat: "json_object",
      temperature: 0.3,
      maxTokens: 1200,
      deadlineMs: timeoutMs,
      operation: "task_advisor",
    });
    if (!result || !result.content) { if (outcome) outcome.reason = result?.reason || "provider_unavailable"; return null; }
    try {
      return parseModelJson(result.content);
    } catch {
      if (outcome) outcome.reason = "invalid_output";
      return null;
    }
  } catch {
    if (outcome) outcome.reason = "provider_unavailable";
    return null;
  }
}

// ── Input helpers ─────────────────────────────────────────────────────────────

export const SKILL_KEYS = ["frontend", "backend", "devops", "design", "ml", "testing"];

// Clamp a skill object to valid 0–10 ints; missing keys default to 5 (neutral).
export function normalizeSkills(skills) {
  const out = {};
  for (const key of SKILL_KEYS) {
    const v = Number(skills?.[key]);
    out[key] = Number.isFinite(v) ? Math.min(10, Math.max(0, Math.round(v))) : 5;
  }
  return out;
}

// Topological order of task ids. Delegates to the CANONICAL Kahn's sort in
// graphTraversal.js so this route returns ordering identical to the
// /dependency-graph API and the socket recompute. (No stale local copy.)
export function topologicalSort(tasks) {
  const { adjList, inDegree } = buildGraph(tasks);
  return topoSortGraph(adjList, inDegree).order;
}

// Create starter tasks AND wire inter-phase dependencies (phase N depends on the
// first task of phase N-1) so the dependency graph is connected and the
// topological roadmap is meaningful. Recomputes topoOrder afterwards.
export async function createSeededTasks(teamId, seeds, projectId = null) {
  const created = [];
  for (const d of seeds) {
    const { phaseIndex = 0, ...fields } = d;
    const taskPhase = fields.phase || mapCategoryOrTitleToWaterfallPhase(fields.category, fields.title);
    const t = await Task.create({
      teamId,
      projectId: projectId || null,
      source: "ai",
      ...fields,
      phase: taskPhase,
    });
    created.push({ id: t._id, phaseIndex });
  }

  const byPhase = new Map();
  for (const c of created) {
    if (!byPhase.has(c.phaseIndex)) byPhase.set(c.phaseIndex, []);
    byPhase.get(c.phaseIndex).push(c.id);
  }

  const depBulk = [];
  for (const c of created) {
    if (c.phaseIndex > 0 && byPhase.has(c.phaseIndex - 1)) {
      const prev = byPhase.get(c.phaseIndex - 1)[0];
      depBulk.push({ updateOne: { filter: { _id: c.id }, update: { $set: { dependencies: [prev] } } } });
    }
  }
  if (depBulk.length) {
    await Task.bulkWrite(depBulk, { ordered: false });
    await recomputeDependencyMetrics(teamId); // bulkWrite bypasses model hooks
  }

  const all = await Task.find({ teamId }).lean();
  const order = topologicalSort(all);
  const topoBulk = order.map((id, idx) => ({ updateOne: { filter: { _id: id }, update: { $set: { topoOrder: idx } } } }));
  if (topoBulk.length) await Task.bulkWrite(topoBulk, { ordered: false });

  return created.length;
}

// ── Workspace Health Score ────────────────────────────────────────────────────
// Deterministic 0–100 score from five weighted factors. Pure function so the
// same task set always yields the same score (safe for tests + UI parity).
export function computeHealthScore(tasks, members = []) {
  const total = tasks.length;
  if (total === 0) {
    return { score: 100, grade: "A+", total: 0, factors: [], counts: {}, summary: "No tasks yet — start by generating a backlog." };
  }

  const doneTasks = tasks.filter((t) => t.status === "done");
  const doneIds   = new Set(doneTasks.map((t) => t._id.toString()));
  const active    = tasks.filter((t) => t.status !== "done");
  const inProg    = tasks.filter((t) => t.status === "in_progress").length;
  const done      = doneTasks.length;
  const now       = Date.now();

  // 1. Completion Rate.
  const completionRate = done / total;

  // 2. Deadline Performance = completed-before-deadline / completed.
  //    (updatedAt is the completion proxy; a completed task with no due date
  //     can't be late, so it counts as on-time.)
  let onTimeDone = 0;
  for (const t of doneTasks) {
    const due = t.dueDate ?? t.deadline;
    if (!due) { onTimeDone++; continue; }
    // Prefer the accurate completedAt timestamp; fall back to updatedAt for legacy docs.
    const finishedAt = t.completedAt ? new Date(t.completedAt).getTime()
      : t.updatedAt ? new Date(t.updatedAt).getTime() : now;
    if (finishedAt <= new Date(due).getTime()) onTimeDone++;
  }
  const deadlinePerformance = done ? onTimeDone / done : 1;

  // 3. Dependency Completion = completed dependency edges / total edges.
  let depEdges = 0, depSatisfied = 0;
  for (const t of tasks) {
    for (const dep of t.dependencies ?? []) {
      depEdges++;
      if (doneIds.has(dep.toString())) depSatisfied++;
    }
  }
  const dependencyCompletion = depEdges ? depSatisfied / depEdges : 1;

  // 4. Assignment Coverage = assigned tasks / total tasks.
  const assigned = tasks.filter((t) => t.assignedTo).length;
  const assignmentCoverage = assigned / total;

  // 5. Sprint Utilization = planned active hours / team capacity (real values).
  const sprintCapacity = members.reduce((s, m) => s + (Number(m.capacity) || 40), 0) || 40;
  const plannedHours   = active.reduce((s, t) => s + (Number(t.estimatedHours) || 0), 0);
  const sprintUtilization = Math.min(1, plannedHours / sprintCapacity);

  const overdue = active.filter((t) => { const d = t.dueDate ?? t.deadline; return d && new Date(d).getTime() < now; }).length;

  const parts = [
    { key: "completion",  weight: 30, value: completionRate,        label: "Completion Rate" },
    { key: "deadline",    weight: 20, value: deadlinePerformance,   label: "Deadline Success" },
    { key: "dependency",  weight: 20, value: dependencyCompletion,  label: "Dependencies" },
    { key: "assignment",  weight: 15, value: assignmentCoverage,    label: "Assignments" },
    { key: "utilization", weight: 15, value: sprintUtilization,     label: "Sprint Utilization" },
  ];

  const score = Math.round(parts.reduce((s, p) => s + p.weight * p.value, 0));
  const grade = score >= 90 ? "A+" : score >= 80 ? "A" : score >= 70 ? "B" : score >= 60 ? "C" : "D";

  return {
    score,
    grade,
    total,
    counts: {
      done, inProgress: inProg, overdue, assigned, active: active.length,
      depTotal: depEdges, depDone: depSatisfied,
      plannedHours, sprintCapacity,
    },
    factors: parts.map((p) => ({ key: p.key, label: p.label, weight: p.weight, pct: Math.round(p.value * 100) })),
    summary: `Health ${score}/100 (grade ${grade}). ${done}/${total} done · ${onTimeDone}/${done} on-time · ${depSatisfied}/${depEdges} deps · ${assigned}/${total} assigned · ${plannedHours}/${sprintCapacity}h.`,
  };
}

export function buildEdgeList(tasks) {
  const edges = [];
  for (const t of tasks) {
    for (const depId of t.dependencies ?? []) {
      edges.push({ from: depId.toString(), to: t._id.toString() });
    }
  }
  return edges;
}
