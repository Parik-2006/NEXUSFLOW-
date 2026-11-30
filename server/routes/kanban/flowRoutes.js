/**
 * routes/kanban/flowRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/kanban.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Task from "../../models/Task.js";
import ProjectEvent from "../../models/ProjectEvent.js";
import { calculateColumnWip, calculatePersonalWip } from "../../services/kanbanWipService.js";
import { calculateFlowMetrics } from "../../services/kanbanFlowMetricsService.js";
import { calculateFlowForecast } from "../../services/kanbanForecastService.js";
import { detectBottlenecks } from "../../services/kanbanBottleneckService.js";
import { aggregateProjectBlockers } from "../../services/kanbanBlockerService.js";
import { calculateKanbanHealth } from "../../services/kanbanHealthService.js";
import { assessKanbanChangeImpact } from "../../services/kanbanChangeImpactService.js";
import { analyzeKanbanDependencies } from "../../services/kanbanDependencyEngine.js";
import { logger } from "../../utils/logger.js";
import { verifyProjectAccess } from "./shared.js";

// ── 6. FLOW METRICS & FORECASTING ENDPOINTS ─────────────────────────────────
async function handleFlow(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const tasks = await Task.find({ $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] });
    const config = auth.project.kanbanConfig;
    const flowMetrics = calculateFlowMetrics(tasks, {
      sleTargetDays: config.serviceLevelExpectation?.targetDays || 4,
      agingWarningDays: config.agingThresholds?.warningDays || 3,
      agingCriticalDays: config.agingThresholds?.criticalDays || 6,
    });
    const forecast = calculateFlowForecast(tasks, {
      sleTargetDays: config.serviceLevelExpectation?.targetDays || 4,
    });

    res.json({ success: true, flowMetrics, forecast });
  } catch (err) {
    logger.error(`[Kanban Flow Metrics Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 10. HEALTH & CONTINUOUS IMPROVEMENT ──────────────────────────────────────
async function handleHealth(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const tasks = await Task.find({ $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] });
    const config = auth.project.kanbanConfig;
    const columns = config.workflowColumns || [];
    const columnWip = calculateColumnWip(tasks, columns);
    const blockers = aggregateProjectBlockers(tasks);
    const dependencies = analyzeKanbanDependencies(tasks);
    const flowMetrics = calculateFlowMetrics(tasks, { sleTargetDays: config.serviceLevelExpectation?.targetDays || 4 });
    const bottlenecks = detectBottlenecks(tasks, columns);
    const personalWip = calculatePersonalWip(tasks, auth.team.members || [], config.wipPolicy?.defaultPersonalWip || 3);

    const health = calculateKanbanHealth({
      flowMetrics,
      columnWip,
      bottlenecks,
      blockerData: blockers,
      dependencyData: dependencies,
      personalWip,
    });

    res.json({ success: true, health });
  } catch (err) {
    logger.error(`[Kanban Health Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// Continuous improvement insights
async function handleContinuousImprovement(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const tasks = await Task.find({ $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] });
    const config = auth.project.kanbanConfig;
    const columns = config.workflowColumns || [];
    const flowMetrics = calculateFlowMetrics(tasks, { sleTargetDays: config.serviceLevelExpectation?.targetDays || 4 });
    const bottlenecks = detectBottlenecks(tasks, columns);
    const blockers = aggregateProjectBlockers(tasks);

    // Formulate evidence-backed recommendations (Prompt 24)
    const recommendations = [];

    if (bottlenecks.isConstrained) {
      for (const b of bottlenecks.bottlenecks) {
        recommendations.push({
          category: "WIP_BOTTLENECK",
          stage: b.columnName,
          severity: b.severity,
          action: b.recommendation,
          evidence: b.evidenceFactors.join("; "),
        });
      }
    }

    if (blockers.totalActive > 0) {
      recommendations.push({
        category: "BLOCKER_SWARM",
        severity: blockers.active.some((b) => b.severity === "critical") ? "CRITICAL" : "HIGH",
        action: "Convene a team blocker swarm to unblock impeded in-flight work items.",
        evidence: `${blockers.totalActive} active impediment(s) logged on the board.`,
      });
    }

    if (flowMetrics.flowEfficiency.percentage < 60) {
      recommendations.push({
        category: "FLOW_EFFICIENCY",
        severity: "MEDIUM",
        action: "Investigate waiting handoffs between execution and review stages to improve flow efficiency.",
        evidence: `Flow efficiency is currently ${flowMetrics.flowEfficiency.percentage}% with ${flowMetrics.flowEfficiency.waitingHours}h waiting time.`,
      });
    }

    res.json({
      success: true,
      recommendations,
      bottlenecks,
      flowMetrics,
    });
  } catch (err) {
    logger.error(`[Kanban CI Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 11. CONTINUOUS DELIVERY REVIEW ──────────────────────────────────────────
async function handleContinuousDelivery(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const completed = await Task.find({
      $and: [
        { $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] },
        { $or: [{ kanbanStatus: "DONE" }, { workflowColumn: "done" }, { status: "done" }] },
      ],
    }).sort({ doneAt: -1, updatedAt: -1 });

    res.json({
      success: true,
      deliveredItemsCount: completed.length,
      deliveredItems: completed,
    });
  } catch (err) {
    logger.error(`[Kanban Delivery Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 12. CHANGE IMPACT SIMULATION ────────────────────────────────────────────
async function handleChangeImpact(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const tasks = await Task.find({ $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] });
    const { changeType, targetTaskId, targetRequirementId, addedEffortHours, shiftedDays } = req.body;

    const simulation = assessKanbanChangeImpact({
      changeType,
      targetTaskId,
      targetRequirementId,
      addedEffortHours,
      shiftedDays,
      tasks,
      kanbanConfig: auth.project.kanbanConfig,
    });

    res.json({ success: true, simulation });
  } catch (err) {
    logger.error(`[Kanban Change Impact Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 13. PROJECT EVENTS & AUDIT LOG ──────────────────────────────────────────
async function handleEvents(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const events = await ProjectEvent.find({
      $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }],
      eventType: { $regex: /^KANBAN_/ },
    })
      .sort({ timestamp: -1 })
      .limit(50);

    res.json({ success: true, events });
  } catch (err) {
    logger.error(`[Kanban Events Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

/** 14 Kanban API route registration(s), tagged with their original position (index.js registers all modules' routes in that exact order). */
export const registrations = [
  [50, (router) => {
    router.get("/flow-metrics/:id", handleFlow);
  }],
  [51, (router) => {
    router.get("/:projectId/flow-metrics", handleFlow);
  }],
  [52, (router) => {
    router.get("/flow/:id", handleFlow);
  }],
  [53, (router) => {
    router.get("/:projectId/flow", handleFlow);
  }],
  [73, (router) => {
    router.get("/health/:id", handleHealth);
  }],
  [74, (router) => {
    router.get("/:projectId/health", handleHealth);
  }],
  [76, (router) => {
    router.get("/continuous-improvement/:id", handleContinuousImprovement);
  }],
  [77, (router) => {
    router.get("/:projectId/continuous-improvement", handleContinuousImprovement);
  }],
  [79, (router) => {
    router.get("/continuous-delivery/:id", handleContinuousDelivery);
  }],
  [80, (router) => {
    router.get("/:projectId/continuous-delivery", handleContinuousDelivery);
  }],
  [82, (router) => {
    router.post("/change-impact/:id", handleChangeImpact);
  }],
  [83, (router) => {
    router.post("/:projectId/change-impact", handleChangeImpact);
  }],
  [85, (router) => {
    router.get("/events/:id", handleEvents);
  }],
  [86, (router) => {
    router.get("/:projectId/events", handleEvents);
  }],
];
