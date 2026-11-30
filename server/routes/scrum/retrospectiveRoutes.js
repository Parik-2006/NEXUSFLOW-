/**
 * routes/scrum/retrospectiveRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Sprint from "../../models/Sprint.js";
import Task from "../../models/Task.js";
import Team from "../../models/Team.js";
import Retrospective from "../../models/Retrospective.js";
import { getActiveSprint } from "../../services/scrumEngine.js";
import { generateRetrospective } from "../../services/retrospectiveService.js";
import { verifyProjectAccess, handleGetRetrospective } from "./shared.js";
import { logger } from "../../utils/logger.js";

/**
 * GET & POST /api/scrum/sprints/:sprintId/review
 */
const handleGetReview = async (req, res) => {
  try {
    const sprint = await Sprint.findById(req.params.sprintId).lean();
    if (!sprint) return res.status(404).json({ error: "Sprint not found" });

    const access = await verifyProjectAccess(req, res, sprint.projectId.toString());
    if (!access) return;

    const tasks = await Task.find({ sprintId: sprint._id }).lean();
    const completed = tasks.filter((t) => t.scrumStatus === "DONE" || t.status === "done");
    const incomplete = tasks.filter((t) => t.scrumStatus !== "DONE" && t.status !== "done" && t.scrumStatus !== "CANCELLED");

    const completionRate = tasks.length > 0 ? Math.round((completed.length / tasks.length) * 100) : 0;

    res.json({
      review: {
        sprint: {
          id: sprint._id,
          name: sprint.name,
          goal: sprint.goal,
          status: sprint.status,
          startDate: sprint.startDate,
          endDate: sprint.endDate,
        },
        goalStatus: completionRate >= 90 ? "FULLY_ACHIEVED" : completionRate >= 50 ? "PARTIALLY_ACHIEVED" : "NOT_ACHIEVED",
        completionRate,
        completed: completed.map((t) => ({
          id: t._id, title: t.title, storyPoints: t.storyPoints,
          acceptanceCriteria: t.acceptanceCriteria,
        })),
        incomplete: incomplete.map((t) => ({
          id: t._id, title: t.title, status: t.scrumStatus || t.status,
          reason: t.blockedReason || "Incomplete",
        })),
        savedReview: sprint.review,
        metrics: {
          plannedTasks: sprint.plannedTaskCount,
          completedTasks: completed.length,
          plannedPoints: sprint.plannedStoryPoints,
          completedPoints: sprint.completedStoryPoints,
          plannedHours: sprint.plannedHours,
          actualHours: sprint.actualHours,
        },
      },
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/retrospectiveRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

const handlePostReview = async (req, res) => {
  try {
    const sprint = await Sprint.findById(req.params.sprintId);
    if (!sprint) return res.status(404).json({ error: "Sprint not found" });

    const access = await verifyProjectAccess(req, res, sprint.projectId.toString());
    if (!access) return;

    const userId = req.user?._id?.toString() || req.user?.id?.toString();

    sprint.review = {
      ...sprint.review,
      ...req.body,
      reviewedBy: userId,
      reviewedAt: new Date(),
    };

    if (sprint.status === "ACTIVE") {
      sprint.status = "REVIEW";
      sprint.history.push({
        action: "REVIEWED",
        actorId: userId,
        actorName: req.user?.name || "User",
        reason: "Sprint Review submitted",
        timestamp: new Date(),
      });
    }

    await sprint.save();
    res.json({ sprint });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/retrospectiveRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/retrospective/:id (GENERATE FRESH ANALYSIS VIA OMNIROUTE)
 */
const handlePostRetrospective = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    let targetSprint = null;
    const reqSprintId = req.body?.sprintId || req.query?.sprintId;

    if (reqSprintId && mongoose.isValidObjectId(reqSprintId)) {
      targetSprint = await Sprint.findOne({ _id: reqSprintId, projectId: project._id });
    }
    if (!targetSprint) {
      targetSprint = await getActiveSprint(project._id.toString());
    }
    if (!targetSprint) {
      targetSprint = await Sprint.findOne({ projectId: project._id }).sort({ sprintNumber: -1 });
    }

    if (!targetSprint) {
      return res.status(400).json({ error: "Cannot generate retrospective without an eligible sprint." });
    }

    const retro = await generateRetrospective({
      projectId: project._id.toString(),
      teamId: team._id,
      sprint: targetSprint,
      sprintName: targetSprint.name,
      sprintId: targetSprint._id,
      sprintNumber: targetSprint.sprintNumber,
      period: {
        start: targetSprint.startDate || new Date(Date.now() - 14 * 24 * 3600 * 1000),
        end: targetSprint.endDate || new Date(),
      },
    });

    const tasks = await Task.find({ sprintId: targetSprint._id }).lean();
    const completed = tasks.filter((t) => t.scrumStatus === "DONE" || t.status === "done");
    const blocked = tasks.filter((t) => t.scrumStatus === "BLOCKED" || t.status === "blocked");
    const inProgress = tasks.filter((t) => t.scrumStatus === "IN_PROGRESS" || t.status === "in_progress");
    const incomplete = tasks.filter((t) => t.scrumStatus !== "DONE" && t.status !== "done");

    const totalPoints = tasks.reduce((sum, t) => sum + (t.storyPoints || 0), 0);
    const completedPoints = completed.reduce((sum, t) => sum + (t.storyPoints || 0), 0);

    res.json({
      success: true,
      retrospective: retro,
      sprint: {
        _id: targetSprint._id,
        name: targetSprint.name,
        sprintNumber: targetSprint.sprintNumber,
        status: targetSprint.status,
        goal: targetSprint.goal,
      },
      metrics: {
        completionRate: tasks.length > 0 ? Math.round((completed.length / tasks.length) * 100) : 0,
        velocityPoints: completedPoints,
        totalStoryPoints: totalPoints,
        completedStoryPoints: completedPoints,
        blockedTasksCount: blocked.length,
        carryingOverCount: incomplete.length,
        totalTasks: tasks.length,
        completedTasks: completed.length,
        inProgressTasks: inProgress.length,
      },
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/retrospectiveRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// RETROSPECTIVE IMPROVEMENT ACTIONS & LEARNING LOOP
// ══════════════════════════════════════════════════════════════════════════════

/**
 * POST /api/scrum/retrospective/:id/actions
 * Add improvement action item to specific sprint retrospective
 */
const handleAddRetroAction = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const { action, owner = "", ownerId = null, dueDate = null } = req.body;

    if (!action || !action.trim()) {
      return res.status(400).json({ error: "Action description is required" });
    }

    const reqSprintId = req.body?.sprintId || req.query?.sprintId;
    let targetSprint = null;

    if (reqSprintId && mongoose.isValidObjectId(reqSprintId)) {
      targetSprint = await Sprint.findOne({ _id: reqSprintId, projectId: project._id });
    }
    if (!targetSprint && req.body.retrospectiveId && mongoose.isValidObjectId(req.body.retrospectiveId)) {
      const existingRetro = await Retrospective.findById(req.body.retrospectiveId);
      if (existingRetro?.sprintId) {
        targetSprint = await Sprint.findOne({ _id: existingRetro.sprintId, projectId: project._id });
      }
    }
    if (!targetSprint) {
      targetSprint = await getActiveSprint(project._id.toString());
    }
    if (!targetSprint) {
      targetSprint = await Sprint.findOne({ projectId: project._id }).sort({ sprintNumber: -1 });
    }

    let retro = null;
    if (targetSprint) {
      retro = await Retrospective.findOne({ projectId: project._id, sprintId: targetSprint._id });
      if (!retro) {
        retro = await Retrospective.create({
          projectId: project._id,
          teamId: team._id,
          sprintId: targetSprint._id,
          sprintNumber: targetSprint.sprintNumber,
          sprintName: targetSprint.name,
          period: {
            start: targetSprint.startDate || new Date(),
            end: targetSprint.endDate || new Date(),
          },
          taskStats: { total: 0, completed: 0, inProgress: 0, blocked: 0, completionRate: 0 },
          analysis: { whatWentWell: [], whatNeedsAttention: [], rootCauses: [], recommendations: [] },
          actionItems: [],
          generatedBy: "deterministic",
        });
      }
    } else {
      retro = await Retrospective.findOne({ projectId: project._id }).sort({ createdAt: -1 });
      if (!retro) {
        retro = await Retrospective.create({
          projectId: project._id,
          teamId: team._id,
          sprintName: "General Retrospective",
          taskStats: { total: 0, completed: 0, inProgress: 0, blocked: 0, completionRate: 0 },
          analysis: { whatWentWell: [], whatNeedsAttention: [], rootCauses: [], recommendations: [] },
          actionItems: [],
          generatedBy: "deterministic",
        });
      }
    }

    const userId = req.user?._id || req.user?.id;
    const newAction = {
      action: action.trim(),
      description: (req.body.description || "").trim(),
      owner: owner.trim(),
      ownerId: ownerId && mongoose.isValidObjectId(ownerId) ? ownerId : (userId ? new mongoose.Types.ObjectId(userId) : null),
      dueDate: dueDate ? new Date(dueDate) : null,
      status: req.body.status || "OPEN",
      priority: req.body.priority || "MEDIUM",
      relatedFinding: (req.body.relatedFinding || "").trim(),
      sourceRationale: (req.body.sourceRationale || "").trim(),
      createdBy: userId ? new mongoose.Types.ObjectId(userId) : null,
      createdByName: req.user?.name || "Team Member",
      evidence: (req.body.evidence || "").trim(),
      verificationNote: (req.body.verificationNote || "").trim(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    retro.actionItems = retro.actionItems || [];
    retro.actionItems.push(newAction);
    await retro.save();

    res.status(201).json({
      success: true,
      action: retro.actionItems[retro.actionItems.length - 1],
      retrospective: retro,
      actionItems: retro.actionItems,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/retrospectiveRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * PUT /api/scrum/retrospective/:id/actions/:actionId
 * Update action status or evidence
 */
const handleUpdateRetroAction = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project } = access;
    const actionId = req.params.actionId;

    const retro = await Retrospective.findOne({
      projectId: project._id,
      "actionItems._id": actionId,
    });

    if (!retro) {
      return res.status(404).json({ error: "Retrospective or action item not found" });
    }

    const item = retro.actionItems.id(actionId);
    if (!item) return res.status(404).json({ error: "Action item not found" });

    if (req.body.status !== undefined) item.status = req.body.status;
    if (req.body.evidence !== undefined) item.evidence = req.body.evidence;
    if (req.body.owner !== undefined) item.owner = req.body.owner;
    if (req.body.dueDate !== undefined) item.dueDate = req.body.dueDate ? new Date(req.body.dueDate) : null;
    if (req.body.priority !== undefined) item.priority = req.body.priority;
    if (req.body.verificationNote !== undefined) item.verificationNote = req.body.verificationNote;
    item.updatedAt = new Date();

    await retro.save();
    res.json({
      success: true,
      action: item,
      retrospective: retro,
      actionItems: retro.actionItems,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/retrospectiveRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/** Registers 12 Scrum API route(s) on `router` (original relative order). */
export function register(router) {
  router.get("/sprints/:sprintId([0-9a-fA-F]{24})/review", handleGetReview);

  router.get("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/review", handleGetReview);

  router.post("/sprints/:sprintId([0-9a-fA-F]{24})/review", handlePostReview);

  router.post("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/review", handlePostReview);

  router.get("/retrospective/:id([0-9a-fA-F]{24})", handleGetRetrospective);

  router.get("/:projectId([0-9a-fA-F]{24})/retrospective", handleGetRetrospective);

  router.post("/retrospective/:id([0-9a-fA-F]{24})", handlePostRetrospective);

  router.post("/:projectId([0-9a-fA-F]{24})/retrospective", handlePostRetrospective);

  router.post("/retrospective/:id([0-9a-fA-F]{24})/actions", handleAddRetroAction);

  router.post("/:projectId([0-9a-fA-F]{24})/retrospective/actions", handleAddRetroAction);

  router.put("/retrospective/:id([0-9a-fA-F]{24})/actions/:actionId", handleUpdateRetroAction);

  router.put("/:projectId([0-9a-fA-F]{24})/retrospective/actions/:actionId", handleUpdateRetroAction);
}
