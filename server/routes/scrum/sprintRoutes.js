/**
 * routes/scrum/sprintRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Sprint from "../../models/Sprint.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import Team from "../../models/Team.js";
import Retrospective from "../../models/Retrospective.js";
import ProjectMemory from "../../models/ProjectMemory.js";
import { computeScrumHealth } from "../../services/scrumHealthService.js";
import { scanScrumRisks } from "../../services/scrumRiskEngine.js";
import { createSprint, startSprint, completeSprint, cancelSprint, addToSprint, removeFromSprint, updateTaskStatus, getProjectSprints } from "../../services/scrumEngine.js";
import { handleScrumMutation } from "../../services/scrumReactiveEngine.js";
import { recordProjectEvent } from "../../services/eventService.js";
import { logger } from "../../utils/logger.js";
import { getMembership, hasPermission, roleRank } from "../../services/accessControlService.js";
import { getAuthUserId, idEquals } from "../../utils/identity.js";
import { verifyProjectAccess, getScrumTaskQuery, handlePlanningCandidates, authorizeSprintTaskOperation, handleGetCapacity, handleGetRetrospective } from "./shared.js";

// ══════════════════════════════════════════════════════════════════════════════
// SPRINTS (LIFECYCLE)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/sprints/:id or /api/scrum/:projectId/sprints
 */
const handleGetSprints = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const userId = getAuthUserId(req.user);
    // UI flag: can this user manage sprints/planning (manager rank or above)?
    const isLeader = roleRank(getMembership(access.team, userId).accessRole) >= roleRank("manager");

    const sprints = await getProjectSprints(access.project._id.toString());
    res.json({
      sprints,
      isLeader,
      team: {
        _id: access.team._id,
        name: access.team.name,
        ownerId: access.team.ownerId,
        members: access.team.members || [],
      },
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/sprintRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/sprints/:id or /api/scrum/:projectId/sprints
 */
const handleCreateSprint = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const userId = req.user?._id?.toString() || req.user?.id?.toString();
    const sprint = await createSprint({
      projectId: access.project._id.toString(),
      teamId: access.team._id,
      name: req.body.name,
      goal: req.body.goal,
      startDate: req.body.startDate,
      endDate: req.body.endDate,
      durationDays: req.body.durationDays || access.project.scrumConfig?.sprintDuration || 14,
      actorId: userId,
      actorName: req.user?.name || "User",
    });

    res.json({ sprint, success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

/**
 * PUT /api/scrum/sprints/:sprintId
 */
const handleUpdateSprint = async (req, res) => {
  try {
    const sprint = await Sprint.findById(req.params.sprintId);
    if (!sprint) return res.status(404).json({ error: "Sprint not found" });

    const access = await verifyProjectAccess(req, res, sprint.projectId.toString());
    if (!access) return;

    if (sprint.status === "COMPLETED" || sprint.status === "CANCELLED") {
      return res.status(400).json({ error: "Cannot modify a completed or cancelled sprint" });
    }

    const allowedFields = ["name", "goal", "startDate", "endDate", "durationDays"];
    const updates = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    const userId = req.user?._id?.toString() || req.user?.id?.toString();

    if (Object.keys(updates).length > 0) {
      Object.assign(sprint, updates);
      sprint.history.push({
        action: "UPDATED",
        actorId: userId,
        actorName: req.user?.name || "User",
        reason: `Sprint updated: ${Object.keys(updates).join(", ")}`,
        previousValue: allowedFields.reduce((acc, f) => { if (req.body[f] !== undefined) acc[f] = sprint[f]; return acc; }, {}),
        newValue: updates,
        timestamp: new Date(),
      });
      await sprint.save();
    }

    res.json({ sprint });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/sprintRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/sprints/:sprintId/start
 */
const handleStartSprint = async (req, res) => {
  try {
    const sprint = await Sprint.findById(req.params.sprintId);
    if (!sprint) return res.status(404).json({ error: "Sprint not found" });

    const access = await verifyProjectAccess(req, res, sprint.projectId.toString());
    if (!access) return;

    const userId = req.user?._id?.toString() || req.user?.id?.toString();
    const updated = await startSprint({
      sprintId: req.params.sprintId,
      actorId: userId,
      actorName: req.user?.name || "User",
    });

    // Phase 2: notify authorized rooms after the state change (dashboard refresh).
    const io = req.app.get("io");
    if (io) {
      io.to(`team:${sprint.teamId}`).emit("sprint:started", { sprintId: String(sprint._id) });
      io.to(`project:${sprint.projectId}`).emit("sprint:started", { sprintId: String(sprint._id) });
    }
    res.json({ sprint: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

/**
 * POST /api/scrum/sprints/:sprintId/complete
 */
const handleCompleteSprint = async (req, res) => {
  try {
    const sprint = await Sprint.findById(req.params.sprintId);
    if (!sprint) return res.status(404).json({ error: "Sprint not found" });

    const access = await verifyProjectAccess(req, res, sprint.projectId.toString());
    if (!access) return;

    const { project, team } = access;
    const userId = getAuthUserId(req.user);

    // Phase 1 (D-15): central leader check (owner via team.ownerId, or a
    // leader-class role). Replaces checks on nonexistent team.leaderId /
    // project.ownerId fields and on untrusted token "role" claims.
    const isLeader = hasPermission(team, userId, "sprint:complete");

    if (!isLeader) {
      return res.status(403).json({
        error: "Forbidden: Only authorized team leaders can complete sprints.",
        code: "FORBIDDEN_LEADER_ONLY",
      });
    }

    const updated = await completeSprint({
      sprintId: req.params.sprintId,
      actorId: userId,
      actorName: req.user?.name || "Team Leader",
      reviewData: req.body.review || null,
      carryOverAction: req.body.carryOverAction || "BACKLOG",
    });

    await ProjectMemory.create({
      projectId: sprint.projectId,
      category: "SPRINT_REVIEW",
      title: `${updated.name} completed`,
      content: `Goal: ${updated.goal || "None"}. All ${updated.completedTaskCount} tasks reached canonical DONE state. Completed: ${updated.completedStoryPoints} pts.`,
      scope: "persistent",
      authorId: userId,
      authorName: req.user?.name || "Team Leader",
      confidence: 1.0,
      tags: ["sprint-completion", `sprint-${updated.sprintNumber || 1}`],
    });

    // Recompute health and scan risks following sprint completion
    try {
      const io = req.app.get("io");
      await computeScrumHealth(sprint.projectId, io, userId);
      await scanScrumRisks(sprint.projectId, io);
      if (io) {
        io.to(`project:${sprint.projectId}`).emit("sprint:completed", { sprintId: sprint._id, sprint: updated });
        io.to(`team:${sprint.teamId}`).emit("sprint:completed", { sprintId: sprint._id, sprint: updated });
      }
    } catch (e) {
      logger.warn("[scrum.js] Health recomputation after sprint completion notice", { error: e.message });
    }

    res.json({ sprint: updated });
  } catch (err) {
    if (err.code === "SPRINT_HAS_UNFINISHED_TASKS") {
      return res.status(409).json({
        error: err.message,
        code: "SPRINT_HAS_UNFINISHED_TASKS",
        totalTaskCount: err.totalTaskCount,
        doneCount: err.doneCount,
        incompleteCount: err.incompleteCount,
        breakdown: err.breakdown,
        incompleteTasks: err.incompleteTasks,
      });
    }
    res.status(err.statusCode || 400).json({ error: err.message, code: err.code });
  }
};

/**
 * POST /api/scrum/sprints/:sprintId/cancel
 */
const handleCancelSprint = async (req, res) => {
  try {
    const sprint = await Sprint.findById(req.params.sprintId);
    if (!sprint) return res.status(404).json({ error: "Sprint not found" });

    const access = await verifyProjectAccess(req, res, sprint.projectId.toString());
    if (!access) return;

    const userId = req.user?._id?.toString() || req.user?.id?.toString();
    const updated = await cancelSprint({
      sprintId: req.params.sprintId,
      reason: req.body.reason || "",
      actorId: userId,
      actorName: req.user?.name || "User",
    });

    res.json({ sprint: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

/**
 * DELETE /api/scrum/sprints/:sprintId or /api/scrum/:projectId/sprints/:sprintId
 * Team Leader-Only Delete Sprint Action
 */
const handleDeleteSprint = async (req, res) => {
  try {
    const sprintId = req.params.sprintId;
    if (!mongoose.isValidObjectId(sprintId)) {
      return res.status(400).json({ error: "Invalid Sprint ID" });
    }

    const sprint = await Sprint.findById(sprintId);
    if (!sprint) {
      return res.status(404).json({ error: "Sprint not found" });
    }

    if (req.params.projectId && req.params.projectId !== sprint.projectId.toString()) {
      return res.status(403).json({ error: "Forbidden: Sprint does not belong to specified project" });
    }

    const access = await verifyProjectAccess(req, res, sprint.projectId.toString());
    if (!access) return;

    const { project, team } = access;

    if (project.methodology !== "SCRUM") {
      return res.status(400).json({ error: "Sprint deletion is only valid for Scrum methodology projects" });
    }

    const userId = req.user?._id?.toString() || req.user?.id?.toString();

    // Verify authorized permissions (central matrix; manager rank or above)
    const isLeader = hasPermission(team, userId, "sprint:delete");

    if (!isLeader) {
      return res.status(403).json({
        error: "Forbidden: Only authorized team leaders can delete sprints.",
      });
    }

    // Lifecycle validation
    if (sprint.status === "ACTIVE") {
      return res.status(400).json({
        error: `Active sprint "${sprint.name}" cannot be hard-deleted. Sprints in active execution must be completed or cancelled through sprint review.`,
      });
    }

    if (sprint.status === "COMPLETED" || sprint.status === "REVIEW") {
      return res.status(400).json({
        error: `Historical sprint "${sprint.name}" (${sprint.status}) cannot be deleted. Retain completed sprint records for audit history and velocity metrics.`,
      });
    }

    // For PLANNING (or CANCELLED) sprints:
    // Safely uncommit associated tasks and restore them to eligible Unassigned Backlog
    const sprintTasks = await Task.find({ sprintId: sprint._id });
    const taskIds = sprintTasks.map((t) => t._id);

    if (taskIds.length > 0) {
      await Task.updateMany(
        { _id: { $in: taskIds } },
        {
          $set: {
            sprintId: null,
            scrumStatus: "BACKLOG",
            status: "todo",
          },
        }
      );
    }

    // Clean up draft retrospective records for this deleted sprint
    await Retrospective.deleteMany({ sprintId: sprint._id });

    // Clear currentSprintId on Project if it was pointing to this sprint
    if (project.currentSprintId && project.currentSprintId.toString() === sprint._id.toString()) {
      await Project.findByIdAndUpdate(project._id, { currentSprintId: null });
    }

    // Delete the sprint record
    await Sprint.findByIdAndDelete(sprint._id);

    // Refresh project & team metrics
    const scrumQuery = getScrumTaskQuery(project._id, team._id);
    const totalCount = await Task.countDocuments(scrumQuery);
    await Team.findByIdAndUpdate(team._id, { taskCount: totalCount });
    await Project.findByIdAndUpdate(project._id, { taskCount: totalCount });

    // Record auditable project event
    await recordProjectEvent({
      projectId: project._id,
      teamId: team._id,
      actorId: userId,
      actorName: req.user?.name || "Team Leader",
      eventType: "SPRINT_DELETED",
      entityType: "sprint",
      entityId: sprint._id.toString(),
      title: `Sprint ${sprint.name} deleted`,
      description: `Planning sprint ${sprint.name} deleted by authorized team leader. ${taskIds.length} stories safely returned to Unassigned Backlog.`,
      source: "scrum_engine",
    });

    const io = req.app?.get("io");
    if (io) {
      io.to(`team:${team._id}`).emit("scrum:sprint_deleted", {
        teamId: team._id.toString(),
        projectId: project._id.toString(),
        sprintId: sprint._id.toString(),
        uncommittedCount: taskIds.length,
      });
    }

    res.json({
      success: true,
      message: `Sprint "${sprint.name}" deleted successfully. ${taskIds.length} stories returned to unassigned backlog.`,
      deletedSprintId: sprint._id,
      uncommittedCount: taskIds.length,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/sprintRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/:projectId/sprints/:sprintId/items
 */
const handleAddItemToSprint = async (req, res) => {
  try {
    const scoped = await authorizeSprintTaskOperation(req, res, req.params.sprintId, req.body?.taskId);
    if (!scoped) return;
    const userId = scoped.userId;
    const result = await addToSprint({
      sprintId: req.params.sprintId,
      taskId: req.body.taskId,
      actorId: userId,
      actorName: req.user?.name || "User",
    });

    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

/**
 * DELETE /api/scrum/:projectId/sprints/:sprintId/items/:taskId
 */
const handleRemoveItemFromSprint = async (req, res) => {
  try {
    const scoped = await authorizeSprintTaskOperation(req, res, req.params.sprintId, req.params.taskId);
    if (!scoped) return;
    const userId = scoped.userId;
    const result = await removeFromSprint({
      sprintId: req.params.sprintId,
      taskId: req.params.taskId,
      actorId: userId,
      actorName: req.user?.name || "User",
    });

    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// TASK STATUS (SCRUM EXECUTION BOARD)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * PUT /api/scrum/task/:taskId/status or /api/scrum/:projectId/tasks/:taskId/status
 */
const handleUpdateTaskStatus = async (req, res) => {
  try {
    const taskId = req.params.taskId;
    const task = await Task.findById(taskId);
    if (!task) return res.status(404).json({ error: "Task not found" });

    const access = await verifyProjectAccess(req, res, (task.projectId || task.teamId).toString());
    if (!access) return;
    if (!idEquals(task.teamId, access.team._id)) {
      return res.status(403).json({ error: "Forbidden: task does not belong to this workspace.", code: "SCOPE_MISMATCH" });
    }

    const userId = req.user?._id?.toString() || req.user?.id?.toString();
    const updated = await updateTaskStatus({
      taskId,
      newStatus: req.body.status,
      reason: req.body.reason || "",
      actorId: userId,
      actorName: req.user?.name || "User",
    });

    if (req.body.status === "BLOCKED" || req.body.status === "blocked") {
      await handleScrumMutation({
        projectId: access.project._id.toString(),
        teamId: access.team._id,
        actorId: userId,
        actorName: req.user?.name || "User",
        mutationType: "TASK_BLOCKED",
        entityId: task._id.toString(),
        payload: { taskId: task._id.toString(), reason: req.body.reason },
      });
    }

    res.json({ task: updated, success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// DAILY SCRUM / STANDUP
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/sprints/:sprintId/standup
 */
const handleGetStandup = async (req, res) => {
  try {
    const sprint = await Sprint.findById(req.params.sprintId);
    if (!sprint) return res.status(404).json({ error: "Sprint not found" });

    const access = await verifyProjectAccess(req, res, sprint.projectId.toString());
    if (!access) return;

    res.json({
      sprintId: sprint._id,
      sprintName: sprint.name,
      checkins: sprint.dailyScrumCheckins || [],
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/sprintRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/sprints/:sprintId/standup
 */
const handlePostStandup = async (req, res) => {
  try {
    const sprint = await Sprint.findById(req.params.sprintId);
    if (!sprint) return res.status(404).json({ error: "Sprint not found" });

    const access = await verifyProjectAccess(req, res, sprint.projectId.toString());
    if (!access) return;

    const userId = req.user?._id || req.user?.id;
    const userName = req.user?.name || "Team Member";

    const checkin = {
      date: new Date(),
      userId,
      userName,
      goalProgress: req.body.goalProgress || "",
      yesterdayWork: req.body.yesterdayWork || "",
      todayPlan: req.body.todayPlan || "",
      blockers: req.body.blockers || "",
      timestamp: new Date(),
    };

    sprint.dailyScrumCheckins = sprint.dailyScrumCheckins || [];
    sprint.dailyScrumCheckins.unshift(checkin);
    await sprint.save();

    res.status(201).json({ success: true, checkin, sprintId: sprint._id });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/sprintRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/** Registers 27 Scrum API route(s) on `router` (original relative order). */
export function register(router) {
  router.get("/sprints/:id([0-9a-fA-F]{24})", handleGetSprints);

  router.get("/:projectId([0-9a-fA-F]{24})/sprints", handleGetSprints);

  router.post("/sprints/:id([0-9a-fA-F]{24})", handleCreateSprint);

  router.post("/:projectId([0-9a-fA-F]{24})/sprints", handleCreateSprint);

  router.put("/sprints/:sprintId([0-9a-fA-F]{24})", handleUpdateSprint);

  router.put("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})", handleUpdateSprint);

  router.post("/sprints/:sprintId([0-9a-fA-F]{24})/start", handleStartSprint);

  router.post("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/start", handleStartSprint);

  router.post("/sprints/:sprintId([0-9a-fA-F]{24})/complete", handleCompleteSprint);

  router.post("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/complete", handleCompleteSprint);

  router.post("/sprints/:sprintId([0-9a-fA-F]{24})/cancel", handleCancelSprint);

  router.post("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/cancel", handleCancelSprint);

  router.delete("/sprints/:sprintId([0-9a-fA-F]{24})", handleDeleteSprint);

  router.delete("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})", handleDeleteSprint);

  router.post("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/plan", handlePlanningCandidates);

  router.post("/sprints/:sprintId([0-9a-fA-F]{24})/items", handleAddItemToSprint);

  router.post("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/items", handleAddItemToSprint);

  router.delete("/sprints/:sprintId([0-9a-fA-F]{24})/items/:taskId([0-9a-fA-F]{24})", handleRemoveItemFromSprint);

  router.delete("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/items/:taskId([0-9a-fA-F]{24})", handleRemoveItemFromSprint);

  router.put("/task/:taskId([0-9a-fA-F]{24})/status", handleUpdateTaskStatus);

  router.put("/:projectId([0-9a-fA-F]{24})/tasks/:taskId([0-9a-fA-F]{24})/status", handleUpdateTaskStatus);

  router.get("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/capacity", handleGetCapacity);

  router.get("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/retrospective", handleGetRetrospective);

  router.get("/sprints/:sprintId([0-9a-fA-F]{24})/standup", handleGetStandup);

  router.get("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/standup", handleGetStandup);

  router.post("/sprints/:sprintId([0-9a-fA-F]{24})/standup", handlePostStandup);

  router.post("/:projectId([0-9a-fA-F]{24})/sprints/:sprintId([0-9a-fA-F]{24})/standup", handlePostStandup);
}
