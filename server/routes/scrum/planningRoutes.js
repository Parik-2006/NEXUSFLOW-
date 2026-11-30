/**
 * routes/scrum/planningRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Sprint from "../../models/Sprint.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import Team from "../../models/Team.js";
import { createSprint, addToSprint } from "../../services/scrumEngine.js";
import { analyzeScrumProject, generateScrumStorySuggestions, approveScrumSuggestion, rejectScrumSuggestion, updateDraftSuggestion, bulkApproveScrumSuggestions, calculateScrumPlanReadiness, finalizeScrumPlan, resolveScrumConflict } from "../../services/scrumPlanningService.js";
import { verifyProjectAccess, getScrumTaskQuery, handlePlanningCandidates } from "./shared.js";
import { logger } from "../../utils/logger.js";

/**
 * POST /api/scrum/planning/commit/:id
 */
const handleCommitPlanning = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const sprintId = req.body.sprintId;
    const name = req.body.name;
    const goal = req.body.goal || req.body.sprintGoal;
    const duration = Number(req.body.duration || req.body.durationDays) || 14;
    const startDate = req.body.startDate;
    const endDate = req.body.endDate;
    const selectedTaskIds = req.body.committedTaskIds || req.body.selectedTaskIds || req.body.taskIds || [];
    const userId = req.user?._id?.toString() || req.user?.id?.toString();

    if (!Array.isArray(selectedTaskIds) || selectedTaskIds.length === 0) {
      return res.status(400).json({
        error: "NO_STORIES_SELECTED",
        message: "Please select at least one eligible Product Backlog story to commit to the sprint.",
      });
    }

    let sprint = null;
    if (sprintId && mongoose.isValidObjectId(sprintId)) {
      sprint = await Sprint.findById(sprintId);
      if (sprint) {
        if (sprint.projectId.toString() !== project._id.toString()) {
          return res.status(403).json({ error: "Sprint does not belong to this project" });
        }
        if (sprint.status !== "PLANNING" && sprint.status !== "ACTIVE") {
          return res.status(400).json({ error: `Cannot commit stories to sprint in ${sprint.status} state` });
        }
        if (name && name.trim()) sprint.name = name.trim();
        if (goal && goal.trim()) sprint.goal = goal.trim();
        if (startDate) sprint.startDate = new Date(startDate);
        if (endDate) sprint.endDate = new Date(endDate);
        if (duration) sprint.durationDays = duration;
        await sprint.save();
      }
    }

    if (!sprint) {
      const existingSprintCount = (await Sprint.countDocuments({ projectId: project._id })) || 0;
      sprint = await createSprint({
        projectId: project._id.toString(),
        teamId: team._id,
        name: name || `Sprint ${String(existingSprintCount + 1).padStart(2, "0")}`,
        goal: goal || "Sprint execution goal",
        startDate: startDate ? new Date(startDate) : undefined,
        endDate: endDate ? new Date(endDate) : undefined,
        durationDays: duration,
        actorId: userId,
        actorName: req.user?.name || "User",
      });
    }

    // Commit each selected story to the sprint
    let committedCount = 0;
    for (const tId of selectedTaskIds) {
      const task = await Task.findOne({
        _id: tId,
        $or: [{ projectId: project._id }, { teamId: team._id }],
      });
      if (!task) continue;

      await addToSprint({
        sprintId: sprint._id.toString(),
        taskId: tId,
        actorId: userId,
        actorName: req.user?.name || "User",
      });
      committedCount++;
    }

    // Refresh sprint metrics
    const sprintTasks = await Task.find({ sprintId: sprint._id }).lean();
    sprint.plannedTaskCount = sprintTasks.length;
    sprint.plannedStoryPoints = sprintTasks.reduce((acc, t) => acc + (t.storyPoints || 0), 0);
    sprint.plannedHours = sprintTasks.reduce((acc, t) => acc + (t.estimatedHours || 0), 0);
    sprint.allocatedHours = sprint.plannedHours;
    sprint.remainingCapacityHours = Math.max(0, (sprint.totalCapacityHours || 0) - sprint.allocatedHours);
    await sprint.save();

    // Ensure team task count is refreshed
    const scrumQuery = getScrumTaskQuery(project._id, team._id);
    const totalCount = await Task.countDocuments(scrumQuery);
    await Team.findByIdAndUpdate(team._id, { taskCount: totalCount });
    await Project.findByIdAndUpdate(project._id, { taskCount: totalCount });

    const io = req.app?.get("io");
    if (io) {
      io.to(`team:${team._id}`).emit("scrum:sprint_committed", {
        teamId: team._id.toString(),
        projectId: project._id.toString(),
        sprintId: sprint._id.toString(),
        committedCount,
      });
    }

    res.json({
      success: true,
      sprint,
      committedTaskCount: committedCount,
      message: `Successfully committed ${committedCount} story/stories to ${sprint.name}!`,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/planningRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// V4 SCRUM AI PLANNING, SUGGESTIONS & REVIEW ENGINE
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/plan/:id or /api/scrum/:projectId/plan
 * Returns full planning workspace state: artifacts, AI analysis, suggestions, backlog, sprints
 */
const handleGetPlan = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const backlog = await Task.find({
      $or: [{ projectId: project._id }, { teamId: team._id }],
      scrumStatus: "BACKLOG",
    }).sort({ priorityScore: -1, createdAt: -1 }).lean();

    const sprints = await Sprint.find({
      $or: [{ projectId: project._id }, { teamId: team._id }],
    }).sort({ sprintNumber: -1 }).lean();

    const activeSprint = sprints.find((s) => s.status === "ACTIVE" || s.status === "PLANNING") || null;

    const readiness = calculateScrumPlanReadiness(project, backlog, req.user);
    const conflicts = project.scrumPlanLifecycle?.conflicts || [];

    res.json({
      project: {
        _id: project._id,
        title: project.title,
        description: project.description,
        methodology: project.methodology,
        scrumConfig: project.scrumConfig,
      },
      artifacts: project.artifacts || [],
      planLifecycle: project.scrumPlanLifecycle || {
        status: "SETUP_PENDING",
        analysisRevision: 0,
        suggestionsRevision: 0,
        analysis: {},
        suggestions: [],
        conflicts: [],
      },
      analysis: project.scrumPlanLifecycle?.analysis || null,
      suggestions: project.scrumPlanLifecycle?.suggestions || [],
      conflicts,
      readiness,
      backlog,
      sprints,
      activeSprint,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/planningRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * GET /api/scrum/plan/readiness/:id or /api/scrum/:projectId/plan/readiness
 * Evaluates initial Scrum plan readiness gate against authoritative policy
 */
const handleGetPlanReadiness = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const backlog = await Task.find({
      $or: [{ projectId: project._id }, { teamId: team._id }],
      scrumStatus: "BACKLOG",
    }).sort({ priorityScore: -1, createdAt: -1 }).lean();

    const readiness = calculateScrumPlanReadiness(project, backlog, req.user);
    res.json({ success: true, readiness });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/planningRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/plan/finalize/:id or /api/scrum/:projectId/plan/finalize
 * Finalize Scrum Plan & Enable Workspace Operational Features (Fix 5 Gate)
 */
const handleFinalizePlan = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const io = req.app.get("io");

    const result = await finalizeScrumPlan({
      project,
      team,
      user: req.user,
      io,
    });

    res.json(result);
  } catch (err) {
    const statusCode = err.statusCode || (err.message?.includes("Cannot finalize") ? 400 : 500);
    res.status(statusCode).json({
      error: err.message,
      blockers: err.blockers || [err.message],
      readiness: err.readiness || null,
    });
  }
};

/**
 * PATCH /api/scrum/plan/conflicts/:id/:conflictId or /api/scrum/:projectId/plan/conflicts/:conflictId
 * Resolve material scope contradiction
 */
const handleResolveConflict = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project } = access;
    const { conflictId } = req.params;
    const { resolution, note = "", resolutionType = "custom_rationale" } = req.body || {};

    const result = await resolveScrumConflict({
      project,
      conflictId,
      resolution,
      note,
      resolutionType,
      user: req.user,
    });

    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

/**
 * POST /api/scrum/plan/analyze/:id or /api/scrum/:projectId/plan/analyze
 * Analyzes project artifacts and context using zero-cost OmniRoute AI
 */
const handleAnalyzePlan = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project } = access;
    const analysis = await analyzeScrumProject(project, req.user);

    res.json({
      success: true,
      analysis,
      planLifecycle: project.scrumPlanLifecycle,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/planningRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/plan/generate/:id or /api/scrum/:projectId/plan/generate
 * Generates INVEST user story suggestions stored as separate draft records
 */
const handleGeneratePlan = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project } = access;
    const result = await generateScrumStorySuggestions(project, req.user);

    const suggestionsList = Array.isArray(result) ? result : (result.suggestions || []);
    const count = result.newCount !== undefined ? result.newCount : (result.count !== undefined ? result.count : suggestionsList.length);
    const message = result.message || (count > 0 ? `Generated ${count} user story suggestions!` : "No additional unique stories were found. Your current backlog already covers the analyzed requirements.");

    res.json({
      success: true,
      suggestions: suggestionsList,
      count,
      newCount: count,
      message,
      planLifecycle: project.scrumPlanLifecycle,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/planningRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/plan/suggestions/:id/approve or /api/scrum/:projectId/plan/suggestions/:suggestionId/approve
 * Server-side validated human approval creating official Product Backlog item idempotently
 */
const handleApproveSuggestion = async (req, res) => {
  try {
    const id = req.params.id || req.params.projectId;
    const suggestionId = req.params.suggestionId || req.body.suggestionId;

    const access = await verifyProjectAccess(req, res, id);
    if (!access) return;

    const { project, team } = access;

    const result = await approveScrumSuggestion({
      projectId: project._id,
      teamId: team._id,
      suggestionId,
      user: req.user,
      editedPayload: req.body.editedStory || req.body,
    });

    res.status(result.idempotent ? 200 : 201).json(result);
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ error: err.message || "Failed to approve story suggestion" });
  }
};

/**
 * POST /api/scrum/plan/suggestions/:id/bulk-approve or /api/scrum/:projectId/plan/suggestions/bulk-approve
 * Bulk approval of eligible story suggestions with transactional safety and duplicate prevention
 */
const handleBulkApproveSuggestions = async (req, res) => {
  try {
    const id = req.params.id || req.params.projectId;
    const access = await verifyProjectAccess(req, res, id);
    if (!access) return;

    const { project, team } = access;
    const result = await bulkApproveScrumSuggestions({
      projectId: project._id,
      teamId: team._id,
      suggestionIds: req.body.suggestionIds || null,
      user: req.user,
    });

    res.json(result);
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ error: err.message || "Failed to bulk approve suggestions" });
  }
};

/**
 * POST /api/scrum/plan/suggestions/:id/reject or /api/scrum/:projectId/plan/suggestions/:suggestionId/reject
 */
const handleRejectSuggestion = async (req, res) => {
  try {
    const id = req.params.id || req.params.projectId;
    const suggestionId = req.params.suggestionId || req.body.suggestionId;

    const access = await verifyProjectAccess(req, res, id);
    if (!access) return;

    const { project } = access;
    const result = await rejectScrumSuggestion({
      projectId: project._id,
      suggestionId,
      user: req.user,
      reason: req.body.reason,
    });

    res.json(result);
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ error: err.message || "Failed to reject suggestion" });
  }
};

/**
 * PUT /api/scrum/plan/suggestions/:id or /api/scrum/:projectId/plan/suggestions/:suggestionId
 * Update draft suggestion without altering official stories
 */
const handleUpdateDraft = async (req, res) => {
  try {
    const id = req.params.id || req.params.projectId;
    const suggestionId = req.params.suggestionId || req.body.suggestionId;

    const access = await verifyProjectAccess(req, res, id);
    if (!access) return;

    const { project } = access;
    const result = await updateDraftSuggestion({
      projectId: project._id,
      suggestionId,
      user: req.user,
      updates: req.body,
    });

    res.json(result);
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ error: err.message || "Failed to update draft suggestion" });
  }
};

/** Registers 24 Scrum API route(s) on `router` (original relative order). */
export function register(router) {
  router.post("/planning/candidates/:id([0-9a-fA-F]{24})", handlePlanningCandidates);

  router.post("/:projectId([0-9a-fA-F]{24})/planning/candidates", handlePlanningCandidates);

  router.post("/planning/commit/:id([0-9a-fA-F]{24})", handleCommitPlanning);

  router.post("/:projectId([0-9a-fA-F]{24})/planning/commit", handleCommitPlanning);

  router.get("/plan/:id([0-9a-fA-F]{24})", handleGetPlan);

  router.get("/:projectId([0-9a-fA-F]{24})/plan", handleGetPlan);

  router.get("/plan/readiness/:id([0-9a-fA-F]{24})", handleGetPlanReadiness);

  router.get("/:projectId([0-9a-fA-F]{24})/plan/readiness", handleGetPlanReadiness);

  router.post("/plan/finalize/:id([0-9a-fA-F]{24})", handleFinalizePlan);

  router.post("/:projectId([0-9a-fA-F]{24})/plan/finalize", handleFinalizePlan);

  router.patch("/plan/conflicts/:id([0-9a-fA-F]{24})/:conflictId", handleResolveConflict);

  router.patch("/:projectId([0-9a-fA-F]{24})/plan/conflicts/:conflictId", handleResolveConflict);

  router.post("/plan/analyze/:id([0-9a-fA-F]{24})", handleAnalyzePlan);

  router.post("/:projectId([0-9a-fA-F]{24})/plan/analyze", handleAnalyzePlan);

  router.post("/plan/generate/:id([0-9a-fA-F]{24})", handleGeneratePlan);

  router.post("/:projectId([0-9a-fA-F]{24})/plan/generate", handleGeneratePlan);

  router.post("/plan/suggestions/:id([0-9a-fA-F]{24})/approve", handleApproveSuggestion);

  router.post("/:projectId([0-9a-fA-F]{24})/plan/suggestions/:suggestionId/approve", handleApproveSuggestion);

  router.post("/plan/suggestions/:id([0-9a-fA-F]{24})/bulk-approve", handleBulkApproveSuggestions);

  router.post("/:projectId([0-9a-fA-F]{24})/plan/suggestions/bulk-approve", handleBulkApproveSuggestions);

  router.post("/plan/suggestions/:id([0-9a-fA-F]{24})/reject", handleRejectSuggestion);

  router.post("/:projectId([0-9a-fA-F]{24})/plan/suggestions/:suggestionId/reject", handleRejectSuggestion);

  router.put("/plan/suggestions/:id([0-9a-fA-F]{24})", handleUpdateDraft);

  router.put("/:projectId([0-9a-fA-F]{24})/plan/suggestions/:suggestionId", handleUpdateDraft);
}
