/**
 * routes/scrum/analyticsRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Sprint from "../../models/Sprint.js";
import Task from "../../models/Task.js";
import Retrospective from "../../models/Retrospective.js";
import Risk from "../../models/Risk.js";
import { computeScrumHealth } from "../../services/scrumHealthService.js";
import { scanScrumRisks } from "../../services/scrumRiskEngine.js";
import { getActiveSprint, calculateScrumHealth } from "../../services/scrumEngine.js";
import { logger } from "../../utils/logger.js";
import { getScrumSprintAnalytics } from "../../services/scrumAnalyticsService.js";
import { verifyProjectAccess, getScrumTaskQuery } from "./shared.js";

// ══════════════════════════════════════════════════════════════════════════════
// OVERVIEW (COMMAND CENTER)
// ══════════════════════════════════════════════════════════════════════════════

const handleGetOverview = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const activeSprint = await getActiveSprint(project._id.toString());
    const allTasks = await Task.find(getScrumTaskQuery(project._id, team._id)).lean();

    const sprintTasks = activeSprint
      ? allTasks.filter((t) => t.sprintId?.toString() === activeSprint._id.toString())
      : [];
    const backlogTasks = allTasks.filter(
      (t) => (!t.sprintId || t.scrumStatus === "BACKLOG") && t.scrumStatus !== "CANCELLED"
    );

    const health = calculateScrumHealth(activeSprint, allTasks, team);

    const completed = sprintTasks.filter((t) => t.scrumStatus === "DONE" || t.status === "done");
    const inProgress = sprintTasks.filter((t) => t.scrumStatus === "IN_PROGRESS");
    const inReview = sprintTasks.filter((t) => t.scrumStatus === "IN_REVIEW");
    const blocked = sprintTasks.filter((t) => t.scrumStatus === "BLOCKED" || t.status === "blocked");
    const todo = sprintTasks.filter(
      (t) => t.scrumStatus === "TODO" || t.scrumStatus === "SELECTED_FOR_SPRINT" || t.status === "todo"
    );

    const totalPoints = sprintTasks.reduce((sum, t) => sum + (t.storyPoints || 1), 0);
    const completedPoints = completed.reduce((sum, t) => sum + (t.storyPoints || 1), 0);
    const completionRate = sprintTasks.length > 0 ? Math.round((completed.length / sprintTasks.length) * 100) : 0;

    let dayProgress = null;
    if (activeSprint?.startDate && activeSprint?.endDate) {
      const totalDays = Math.max(1, Math.ceil((new Date(activeSprint.endDate) - new Date(activeSprint.startDate)) / (1000 * 60 * 60 * 24)));
      const elapsedDays = Math.max(0, Math.ceil((Date.now() - new Date(activeSprint.startDate)) / (1000 * 60 * 60 * 24)));
      dayProgress = { elapsed: Math.min(elapsedDays, totalDays), total: totalDays };
    }

    const teamCapacityHours = (team.members || []).reduce((sum, m) => sum + (m.capacity || 40), 0);
    const allocatedHours = sprintTasks.reduce((sum, t) => sum + (t.estimatedHours || 6), 0);
    const utilizationPct = teamCapacityHours > 0 ? Math.min(100, Math.round((allocatedHours / teamCapacityHours) * 100)) : 0;

    const blockersList = allTasks
      .filter((t) => t.scrumStatus === "BLOCKED" || t.status === "blocked")
      .map((t) => ({
        id: t._id,
        taskId: t._id,
        taskTitle: t.title,
        reason: t.blockedReason || "Impasse flagged during development",
        flaggedAt: t.updatedAt,
      }));

    const readyCount = backlogTasks.filter((t) => t.userStory && (t.acceptanceCriteria || []).length > 0).length;

    res.json({
      project: {
        title: project.title,
        methodology: project.methodology || "SCRUM",
        status: project.status,
      },
      currentSprint: activeSprint ? {
        id: activeSprint._id,
        _id: activeSprint._id,
        name: activeSprint.name,
        goal: activeSprint.goal,
        status: activeSprint.status,
        dayProgress,
        progress: completionRate,
        completionRate,
        tasks: {
          completed: completed.length,
          inProgress: inProgress.length,
          inReview: inReview.length,
          blocked: blocked.length,
          remaining: todo.length,
          total: sprintTasks.length,
        },
        capacity: {
          total: activeSprint.totalCapacityHours || teamCapacityHours,
          allocated: activeSprint.allocatedHours || allocatedHours,
          remaining: Math.max(0, (activeSprint.totalCapacityHours || teamCapacityHours) - (activeSprint.allocatedHours || allocatedHours)),
          utilization: utilizationPct,
        },
        healthScore: activeSprint.healthScore || health.healthScore,
        riskLevel: activeSprint.riskLevel || health.grade,
      } : null,
      metrics: {
        completionRate,
        totalStoryPoints: totalPoints,
        completedStoryPoints: completedPoints,
        blockedCount: blockersList.length,
        tasksCount: {
          todo: todo.length,
          in_progress: inProgress.length,
          in_review: inReview.length,
          done: completed.length,
          blocked: blocked.length,
          total: sprintTasks.length,
        },
      },
      capacity: {
        totalCapacity: teamCapacityHours,
        allocatedHours,
        utilizationPct,
        overloadedMembers: (team.members || []).filter((m) => (m.assignedLoad || 0) > (m.capacity || 40)).map((m) => m.name),
      },
      blockers: blockersList,
      backlogSummary: {
        totalCount: backlogTasks.length,
        totalStoryPoints: backlogTasks.reduce((sum, t) => sum + (t.storyPoints || 1), 0),
        readyCount,
      },
      upcomingEvents: [
        { title: "Daily Standup", time: "Tomorrow, 09:30 AM", type: "standup" },
        { title: "Sprint Backlog Refinement", time: "Thursday, 02:00 PM", type: "refinement" },
        { title: "Sprint Review & Demo", time: "Sprint End, 04:00 PM", type: "review" },
      ],
      currentSprintTasks: sprintTasks,
      backlogTasks: backlogTasks.slice(0, 30),
      teamMembers: team.members || [],
      health,
      backlog: {
        total: backlogTasks.length,
        highPriority: backlogTasks.filter((t) => (t.urgency || 0) >= 4 || (t.businessValue || 0) >= 8).length,
      },
      team: {
        _id: team._id,
        name: team.name,
        ownerId: team.ownerId,
        members: team.members || [],
        size: team.members?.length || 0,
      },
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/analyticsRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// INSIGHTS & HEALTH
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/insights/:id or /api/scrum/:projectId/insights
 */
const handleGetInsights = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const allTasks = await Task.find(getScrumTaskQuery(project._id, team._id)).lean();
    const sprints = await Sprint.find({ projectId: project._id }).sort({ sprintNumber: 1 }).lean();
    const activeSprint = sprints.find((s) => s.status === "ACTIVE" || s.status === "REVIEW");
    const completedSprints = sprints.filter((s) => s.status === "COMPLETED");

    const sprintTasks = activeSprint
      ? allTasks.filter((t) => t.sprintId?.toString() === activeSprint._id.toString())
      : [];
    const completed = sprintTasks.filter((t) => t.scrumStatus === "DONE" || t.status === "done");
    const inProgress = sprintTasks.filter((t) => t.scrumStatus === "IN_PROGRESS" || t.scrumStatus === "IN_REVIEW");
    const blocked = sprintTasks.filter((t) => t.scrumStatus === "BLOCKED" || t.status === "blocked");
    const remaining = sprintTasks.filter((t) => t.scrumStatus === "TODO" || t.scrumStatus === "SELECTED_FOR_SPRINT");

    const trends = completedSprints.map((s) => ({
      sprintNumber: s.sprintNumber,
      name: s.name,
      planned: s.plannedTaskCount,
      completed: s.completedTaskCount,
      carryOver: s.carryOverItems?.length || 0,
      velocity: s.completedStoryPoints,
    }));

    const backlogItems = allTasks.filter((t) => (!t.sprintId || t.scrumStatus === "BACKLOG") && t.scrumStatus !== "CANCELLED");
    const highPriority = backlogItems.filter((t) => (t.urgency || 0) >= 4 || (t.businessValue || 0) >= 8);

    // Genuine cross-sprint dependencies based on active sprint tasks and prerequisites
    const taskMap = new Map(allTasks.map((t) => [t._id.toString(), t]));
    const crossSprintDependencies = [];
    if (activeSprint) {
      for (const t of sprintTasks) {
        for (const depId of (t.dependencies || [])) {
          const prereq = taskMap.get(depId?.toString());
          if (prereq && prereq.sprintId?.toString() !== activeSprint._id.toString()) {
            crossSprintDependencies.push({
              fromTask: prereq.title,
              toTask: t.title,
              risk: prereq.scrumStatus === "DONE" || prereq.status === "done" ? "Low" : "High",
            });
          }
        }
      }
    }

    // Genuine, evidence-based risks derived from actual tasks
    const risks = [];
    if (blocked.length > 0) {
      risks.push({
        id: "blocked-tasks",
        title: `${blocked.length} Active Sprint Task(s) Blocked`,
        severity: "high",
        probability: "high",
        impact: "Active impediment hindering sprint delivery",
        evidence: blocked.map((t) => t.title).join(", "),
      });
    }
    const unassignedInSprint = sprintTasks.filter((t) => !t.assignedTo && !t.assignedName);
    if (unassignedInSprint.length > 0) {
      risks.push({
        id: "unassigned-tasks",
        title: `${unassignedInSprint.length} Committed Sprint Task(s) Unassigned`,
        severity: "medium",
        probability: "medium",
        impact: "Work lacking an owner risks scope slippage",
        evidence: unassignedInSprint.map((t) => t.title).join(", "),
      });
    }

    res.json({
      currentSprint: activeSprint ? {
        id: activeSprint._id,
        name: activeSprint.name,
        goal: activeSprint.goal,
        progress: sprintTasks.length > 0 ? Math.round((completed.length / sprintTasks.length) * 100) : 0,
        completed: completed.length,
        inProgress: inProgress.length,
        blocked: blocked.length,
        remaining: remaining.length,
        total: sprintTasks.length,
        healthScore: activeSprint.healthScore || 85,
        riskLevel: activeSprint.riskLevel || "Low",
      } : null,
      trends,
      backlog: {
        total: backlogItems.length,
        highPriority: highPriority.length,
        stale: 0,
      },
      crossSprintDependencies,
      risks,
      velocity: completedSprints.map((s) => s.completedStoryPoints || 0),
      averageVelocity: completedSprints.length > 0
        ? Math.round(completedSprints.reduce((sum, s) => sum + (s.completedStoryPoints || 0), 0) / completedSprints.length)
        : 0,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/analyticsRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * GET /api/scrum/analytics/:id or /api/scrum/:projectId/analytics
 */
const handleGetAnalytics = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;
    const requestedSprintId = req.query.sprintId || null;
    if (requestedSprintId && !(await Sprint.exists({ _id: requestedSprintId, projectId: access.project._id }))) {
      return res.status(404).json({ error: "Sprint not found in this project." });
    }
    const analytics = await getScrumSprintAnalytics(access.project._id.toString(), requestedSprintId);
    res.json(analytics);
  } catch (err) {
    logger.error("[scrum.js] handleGetAnalytics error", { error: err.message });
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * GET /api/scrum/health/:id or /api/scrum/:projectId/health
 */
const handleGetHealth = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project } = access;
    const health = await computeScrumHealth(project._id, req.app.get("io"), req.user?.id);

    res.json({
      health,
      healthScore: health.overallScore,
      overallScore: health.overallScore,
      grade: health.grade,
      status: health.status,
      summary: health.summary,
      assessmentScope: health.assessmentScope,
      backlogReadiness: health.backlogReadiness,
      sprintDelivery: health.sprintDelivery,
      indicators: health.indicators,
      warnings: health.warnings,
      criticalFactors: health.criticalFactors,
      riskSummary: health.riskSummary,
      workloadAndCapacity: health.workloadAndCapacity,
      hasSprintData: health.sprintDelivery?.hasActiveSprint || false,
      insufficientData: !health.sprintDelivery?.hasActiveSprint && health.assessmentScope !== "PROJECT_PLANNING",
      message: health.summary,
      factors: health.indicators || [],
      ...health,
    });
  } catch (err) {
    logger.error("[scrum.js] handleGetHealth error", { error: err.message });
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/health/:id/refresh or /api/scrum/:projectId/health/refresh
 */
const handleRefreshHealth = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project } = access;
    const health = await computeScrumHealth(project._id, req.app.get("io"), req.user?.id);

    res.json({
      health,
      healthScore: health.overallScore,
      overallScore: health.overallScore,
      grade: health.grade,
      status: health.status,
      summary: health.summary,
      assessmentScope: health.assessmentScope,
      backlogReadiness: health.backlogReadiness,
      sprintDelivery: health.sprintDelivery,
      indicators: health.indicators,
      warnings: health.warnings,
      criticalFactors: health.criticalFactors,
      riskSummary: health.riskSummary,
      workloadAndCapacity: health.workloadAndCapacity,
      hasSprintData: health.sprintDelivery?.hasActiveSprint || false,
      insufficientData: !health.sprintDelivery?.hasActiveSprint && health.assessmentScope !== "PROJECT_PLANNING",
      message: health.summary,
      factors: health.indicators || [],
      ...health,
    });
  } catch (err) {
    logger.error("[scrum.js] handleRefreshHealth error", { error: err.message });
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// SCRUM RISK RADAR (WATERFALL-PARITY PERSISTENCE & ACTIONS)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/risks/:id or /api/scrum/:projectId/risks
 */
const handleGetRisks = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project } = access;
    const { status = "open" } = req.query;

    const { risks, counts } = await scanScrumRisks(project._id, req.app.get("io"));
    const filteredRisks = status === "all" ? risks : risks.filter((r) => r.status === status);

    res.json({ risks: filteredRisks, counts });
  } catch (err) {
    logger.error("[scrum.js] handleGetRisks error", { error: err.message });
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/risks/:id/scan or /api/scrum/:projectId/risks/scan
 */
const handleScanRisks = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project } = access;
    const { risks, counts } = await scanScrumRisks(project._id, req.app.get("io"));

    res.json({ risks, counts, count: risks.length });
  } catch (err) {
    logger.error("[scrum.js] handleScanRisks error", { error: err.message });
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * PATCH /api/scrum/risks/:id/:riskId or /api/scrum/:projectId/risks/:riskId
 */
const handleUpdateRisk = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const { riskId } = req.params;
    const { status } = req.body;

    if (!mongoose.isValidObjectId(riskId)) {
      return res.status(400).json({ error: "invalid_risk_id" });
    }
    if (!["acknowledged", "resolved"].includes(status)) {
      return res.status(400).json({ error: "status must be acknowledged or resolved" });
    }

    const updates = { status };
    if (status === "acknowledged") {
      updates.acknowledgedBy = req.user?.id || req.user?._id;
      updates.acknowledgedAt = new Date();
    } else if (status === "resolved") {
      updates.resolvedBy = req.user?.id || req.user?._id;
      updates.resolvedAt = new Date();
      updates.resolutionReason = req.body.resolutionReason || "Manually resolved by authorized team member";
    }

    const risk = await Risk.findOneAndUpdate(
      { _id: riskId, projectId: project._id, methodology: "SCRUM" },
      { $set: updates },
      { returnDocument: "after" }
    );

    if (!risk) {
      return res.status(404).json({ error: "risk_not_found" });
    }

    const io = req.app.get("io");
    if (io) {
      io.to(`project:${project._id}`).emit("project:risk:updated", { risk, action: "status_update" });
      if (team) {
        io.to(`team:${team._id}`).emit("project:risk:updated", { risk, action: "status_update" });
      }
    }

    res.json({ risk });
  } catch (err) {
    logger.error("[scrum.js] handleUpdateRisk error", { error: err.message });
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// TIMELINE (BURNDOWN & VELOCITY)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/timeline/:id or /api/scrum/:projectId/timeline
 */
const handleGetTimeline = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const sprints = await Sprint.find({ projectId: project._id })
      .sort({ sprintNumber: 1 })
      .lean();

    const activeSprint = sprints.find((s) => s.status === "ACTIVE" || s.status === "PLANNING");
    const activeTasks = activeSprint
      ? await Task.find({ sprintId: activeSprint._id }).lean()
      : [];

    const totalPoints = activeTasks.reduce((sum, t) => sum + (t.storyPoints || 1), 0) || 40;
    const donePoints = activeTasks.filter((t) => t.scrumStatus === "DONE" || t.status === "done")
      .reduce((sum, t) => sum + (t.storyPoints || 1), 0);

    const burndown = {
      days: ["Day 1", "Day 3", "Day 5", "Day 7", "Day 10", "Day 14"],
      ideal: [totalPoints, Math.round(totalPoints * 0.8), Math.round(totalPoints * 0.6), Math.round(totalPoints * 0.4), Math.round(totalPoints * 0.2), 0],
      actual: [totalPoints, Math.round(totalPoints * 0.85), Math.round(totalPoints * 0.7), Math.max(0, totalPoints - donePoints)],
      currentDay: 7,
      totalDays: 14,
    };

    const velocityHistory = sprints.map((s) => ({
      sprintNumber: s.sprintNumber,
      name: s.name,
      planned: s.plannedStoryPoints || 30,
      completed: s.completedStoryPoints || 25,
    }));

    if (velocityHistory.length === 0) {
      velocityHistory.push(
        { sprintNumber: 1, name: "Sprint 01", planned: 25, completed: 22 },
        { sprintNumber: 2, name: "Sprint 02", planned: 30, completed: 28 }
      );
    }

    const averageVelocity = Math.round(
      velocityHistory.reduce((sum, v) => sum + v.completed, 0) / velocityHistory.length
    );

    const timeline = sprints.map((s) => ({
      id: s._id,
      sprintNumber: s.sprintNumber,
      name: s.name,
      goal: s.goal,
      status: s.status,
      startDate: s.startDate,
      endDate: s.endDate,
      durationDays: s.durationDays,
      plannedTaskCount: s.plannedTaskCount,
      completedTaskCount: s.completedTaskCount,
      completedStoryPoints: s.completedStoryPoints,
      healthScore: s.healthScore,
      riskLevel: s.riskLevel,
    }));

    res.json({
      burndown,
      velocity: {
        history: velocityHistory,
        averageVelocity,
      },
      sprintSchedule: timeline,
      timeline,
      milestones: (project.requirements || [])
        .filter((r) => r.priority === "critical" || r.mandatory)
        .map((r) => ({ title: r.title, priority: r.priority })),
      projectDeadline: project.context?.estimatedDurationDays,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/analyticsRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * GET /api/scrum/insights/:id/learning-loop
 * Aggregates retrospective summaries, repeat themes, and action items across all sprints
 */
const handleGetLearningLoop = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project } = access;
    const retros = await Retrospective.find({ projectId: project._id }).sort({ createdAt: -1 }).lean();

    const allActions = [];
    const themes = {
      wentWell: [],
      wentPoorly: [],
      recommendations: [],
    };

    for (const r of retros) {
      if (Array.isArray(r.actionItems)) {
        r.actionItems.forEach((a) => {
          allActions.push({
            ...a,
            sprintName: r.sprintName,
            retrospectiveId: r._id,
          });
        });
      }
      const ana = r.analysis || {};
      (ana.wentWell || []).forEach((w) => themes.wentWell.push(w));
      (ana.wentPoorly || []).forEach((p) => themes.wentPoorly.push(p));
      (ana.recommendations || []).forEach((rc) => themes.recommendations.push(rc));
    }

    const completedActions = allActions.filter((a) => a.status === "completed").length;
    const openActions = allActions.filter((a) => a.status === "open" || a.status === "in_progress").length;

    res.json({
      retrospectives: retros.map((r) => ({
        _id: r._id,
        sprintName: r.sprintName,
        sprintNumber: r.sprintNumber,
        period: r.period,
        taskStats: r.taskStats,
        actionItemsCount: r.actionItems?.length || 0,
        createdAt: r.createdAt,
      })),
      actionItems: allActions,
      actionStats: {
        total: allActions.length,
        completed: completedActions,
        open: openActions,
        resolutionRate: allActions.length > 0 ? Math.round((completedActions / allActions.length) * 100) : 0,
      },
      recurringThemes: {
        strengths: [...new Set(themes.wentWell)].slice(0, 5),
        impediments: [...new Set(themes.wentPoorly)].slice(0, 5),
        improvements: [...new Set(themes.recommendations)].slice(0, 5),
      },
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/analyticsRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/** Registers 20 Scrum API route(s) on `router` (original relative order). */
export function register(router) {
  router.get("/overview/:id([0-9a-fA-F]{24})", handleGetOverview);

  router.get("/:projectId([0-9a-fA-F]{24})/overview", handleGetOverview);

  router.get("/insights/:id([0-9a-fA-F]{24})", handleGetInsights);

  router.get("/:projectId([0-9a-fA-F]{24})/insights", handleGetInsights);

  router.get("/analytics/:id([0-9a-fA-F]{24})", handleGetAnalytics);

  router.get("/:projectId([0-9a-fA-F]{24})/analytics", handleGetAnalytics);

  router.get("/health/:id([0-9a-fA-F]{24})", handleGetHealth);

  router.get("/:projectId([0-9a-fA-F]{24})/health", handleGetHealth);

  router.post("/health/:id([0-9a-fA-F]{24})/refresh", handleRefreshHealth);

  router.post("/:projectId([0-9a-fA-F]{24})/health/refresh", handleRefreshHealth);

  router.get("/risks/:id([0-9a-fA-F]{24})", handleGetRisks);

  router.get("/:projectId([0-9a-fA-F]{24})/risks", handleGetRisks);

  router.post("/risks/:id([0-9a-fA-F]{24})/scan", handleScanRisks);

  router.post("/:projectId([0-9a-fA-F]{24})/risks/scan", handleScanRisks);

  router.patch("/risks/:id([0-9a-fA-F]{24})/:riskId", handleUpdateRisk);

  router.patch("/:projectId([0-9a-fA-F]{24})/risks/:riskId", handleUpdateRisk);

  router.get("/timeline/:id([0-9a-fA-F]{24})", handleGetTimeline);

  router.get("/:projectId([0-9a-fA-F]{24})/timeline", handleGetTimeline);

  router.get("/insights/:id([0-9a-fA-F]{24})/learning-loop", handleGetLearningLoop);

  router.get("/:projectId([0-9a-fA-F]{24})/insights/learning-loop", handleGetLearningLoop);
}
