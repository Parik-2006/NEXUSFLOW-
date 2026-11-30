/**
 * routes/kanban/policyRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/kanban.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Task from "../../models/Task.js";
import Team from "../../models/Team.js";
import { getKanbanOverview } from "../../services/kanbanEngine.js";
import { validateKanbanWorkflow } from "../../services/kanbanMethodologyService.js";
import { calculatePersonalWip } from "../../services/kanbanWipService.js";
import { rankBacklogCandidates } from "../../services/kanbanPriorityEngine.js";
import { handleKanbanMutation } from "../../services/kanbanReactiveEngine.js";
import { logger } from "../../utils/logger.js";
import { verifyProjectAccess } from "./shared.js";

// ── 8. TEAM INTELLIGENCE & PERSONAL WIP ─────────────────────────────────────
async function handleTeam(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const tasks = await Task.find({ $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] });
    const members = auth.team.members || [];
    const personalWip = calculatePersonalWip(tasks, members, auth.project.kanbanConfig.wipPolicy?.defaultPersonalWip || 3);

    res.json({
      success: true,
      teamMembersCount: members.length,
      personalWipEnabled: auth.project.kanbanConfig.wipPolicy?.personalWipEnabled || false,
      personalWip,
    });
  } catch (err) {
    logger.error(`[Kanban Team Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 9. POLICIES ENDPOINTS ───────────────────────────────────────────────────
async function handleGetPolicies(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    res.json({
      success: true,
      methodology: "KANBAN",
      policies: auth.project.kanbanConfig,
    });
  } catch (err) {
    logger.error(`[Kanban Get Policies Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

async function handleUpdatePolicies(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    // Leader permission check
    const isLeader = auth.isOwner || (auth.team.members || []).some(
      (m) => (m.userId?._id || m.userId)?.toString() === req.user?.id?.toString() && m.role === "leader"
    );

    if (!isLeader) {
      return res.status(403).json({ error: "Only team leaders or workspace owners can modify Kanban policies." });
    }

    const {
      workflowColumns,
      wipPolicy,
      pullPolicies,
      classesOfService,
      definitionOfReady,
      definitionOfDone,
      serviceLevelExpectation,
      agingThresholds,
    } = req.body;

    if (workflowColumns) {
      const v = validateKanbanWorkflow(workflowColumns);
      if (!v.valid) return res.status(400).json({ error: v.error });
      auth.project.kanbanConfig.workflowColumns = workflowColumns;
    }

    if (wipPolicy) auth.project.kanbanConfig.wipPolicy = { ...auth.project.kanbanConfig.wipPolicy, ...wipPolicy };
    if (pullPolicies) auth.project.kanbanConfig.pullPolicies = { ...auth.project.kanbanConfig.pullPolicies, ...pullPolicies };
    if (classesOfService) auth.project.kanbanConfig.classesOfService = classesOfService;
    if (definitionOfReady) auth.project.kanbanConfig.definitionOfReady = definitionOfReady;
    if (definitionOfDone) auth.project.kanbanConfig.definitionOfDone = definitionOfDone;
    if (serviceLevelExpectation) auth.project.kanbanConfig.serviceLevelExpectation = serviceLevelExpectation;
    if (agingThresholds) auth.project.kanbanConfig.agingThresholds = agingThresholds;

    auth.project.markModified("kanbanConfig");
    await auth.project.save();

    const io = req.app.get("io");
    await handleKanbanMutation({
      eventType: "POLICY_CHANGED",
      projectId: auth.project._id,
      teamId: auth.team._id,
      actor: req.user,
      description: "Kanban workflow and WIP policies updated by leader",
      io,
    });

    res.json({ success: true, policies: auth.project.kanbanConfig });
  } catch (err) {
    logger.error(`[Kanban Update Policies Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 14. COPILOT STRUCTURED CONTEXT ──────────────────────────────────────────
async function handleCopilotContext(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const overview = await getKanbanOverview(auth.project._id);
    const tasks = await Task.find({ $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] });
    const config = auth.project.kanbanConfig;

    res.json({
      success: true,
      projectTitle: auth.project.title,
      methodology: "KANBAN",
      domain: auth.project.domain || "General",
      kanbanFacts: {
        healthGrade: overview.health.grade,
        healthScore: overview.health.overall,
        activeWip: overview.flowMetrics.activeWipCount,
        throughputWeekly: overview.flowMetrics.throughput.averageWeekly,
        medianCycleTimeDays: overview.flowMetrics.cycleTime.medianDays,
        sleTargetDays: config.serviceLevelExpectation?.targetDays || 4,
        sleAttainmentRate: overview.flowMetrics.sle.attainmentRate,
        activeBlockers: overview.blockers.totalActive,
        isBottlenecked: overview.bottlenecks.isConstrained,
        wipPolicyMode: config.wipPolicy?.mode || "advisory",
      },
      topPriorities: rankBacklogCandidates(tasks).slice(0, 3).map((r) => ({
        title: r.task.title,
        score: r.score,
        tier: r.tier,
        explanation: r.explanation,
      })),
    });
  } catch (err) {
    logger.error(`[Kanban Copilot Context Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

/** 8 Kanban API route registration(s), tagged with their original position (index.js registers all modules' routes in that exact order). */
export const registrations = [
  [64, (router) => {
    router.get("/team/:id", handleTeam);
  }],
  [65, (router) => {
    router.get("/:projectId/team", handleTeam);
  }],
  [67, (router) => {
    router.get("/policies/:id", handleGetPolicies);
  }],
  [68, (router) => {
    router.get("/:projectId/policies", handleGetPolicies);
  }],
  [70, (router) => {
    router.put("/policies/:id", handleUpdatePolicies);
  }],
  [71, (router) => {
    router.put("/:projectId/policies", handleUpdatePolicies);
  }],
  [88, (router) => {
    router.get("/copilot-context/:id", handleCopilotContext);
  }],
  [89, (router) => {
    router.get("/:projectId/copilot-context", handleCopilotContext);
  }],
];
