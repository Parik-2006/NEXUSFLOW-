/**
 * routes/scrum/backlogRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Task from "../../models/Task.js";
import { rankBacklog } from "../../services/scrumPriorityEngine.js";
import { handleScrumMutation } from "../../services/scrumReactiveEngine.js";
import { recordProjectEvent } from "../../services/eventService.js";
import { assertTasksInTeam } from "../../services/accessControlService.js";
import { idEquals } from "../../utils/identity.js";
import { verifyProjectAccess, getScrumTaskQuery } from "./shared.js";
import { logger } from "../../utils/logger.js";

// ══════════════════════════════════════════════════════════════════════════════
// PRODUCT BACKLOG
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/backlog/:id or /api/scrum/:projectId/backlog
 */
const handleGetBacklog = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const tasks = await Task.find(getScrumTaskQuery(project._id, team._id))
      .sort({ priorityScore: -1 })
      .lean();

    const teamSkills = [];
    team.members?.forEach((m) => {
      Object.entries(m.skills || {})
        .filter(([, v]) => (v || 0) >= 5)
        .forEach(([k]) => teamSkills.push(k));
    });

    const ranked = rankBacklog(tasks, { teamSkills });

    res.json({
      backlog: ranked,
      items: ranked,
      total: ranked.length,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/backlogRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/backlog/:id or /api/scrum/:projectId/backlog
 */
const handleCreateBacklogItem = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const userId = req.user?._id?.toString() || req.user?.id?.toString();

    // Phase 1 (D-3): dependency edges may only point inside this workspace.
    if (req.body.dependencies !== undefined) {
      if (!Array.isArray(req.body.dependencies) || !(await assertTasksInTeam(req.body.dependencies, team._id))) {
        return res.status(400).json({ error: "Dependencies must reference tasks in this workspace." });
      }
    }

    const task = await Task.create({
      teamId: team._id,
      projectId: project._id,
      title: req.body.title || "New Story",
      description: req.body.description || req.body.want || "",
      userStory: req.body.userStory || (req.body.want ? `As a ${req.body.role || "user"}, I want ${req.body.want}, so that ${req.body.benefit || "it helps the project"}` : ""),
      acceptanceCriteria: Array.isArray(req.body.acceptanceCriteria) ? req.body.acceptanceCriteria : (req.body.acceptanceCriteria ? [String(req.body.acceptanceCriteria)] : []),
      estimatedHours: req.body.estimatedHours ? Number(req.body.estimatedHours) : 6,
      storyPoints: req.body.storyPoints ? Number(req.body.storyPoints) : 3,
      businessValue: req.body.businessValue ? Number(req.body.businessValue) : 50,
      urgency: req.body.urgency ? Number(req.body.urgency) : 2,
      impact: req.body.impact ? Number(req.body.impact) : 2,
      scrumStatus: "BACKLOG",
      status: "todo",
      requiredSkills: req.body.requiredSkills || [],
      teacherImportance: req.body.teacherImportance || null,
      milestoneImportance: req.body.milestoneImportance || null,
      technicalUncertainty: req.body.technicalUncertainty || null,
      expectedValue: req.body.expectedValue || null,
      dependencies: req.body.dependencies || [],
      source: req.body.source || "manual",
      createdBy: userId,
    });

    await recordProjectEvent({
      projectId: project._id.toString(),
      teamId: team._id.toString(),
      actorId: userId,
      actorName: req.user?.name || "User",
      eventType: "BACKLOG_ITEM_CREATED",
      entityType: "backlog_item",
      entityId: task._id.toString(),
      title: `Backlog item created: "${task.title}"`,
      newValue: { title: task.title, storyPoints: task.storyPoints },
      source: "user",
    });

    res.json({ task, item: task, success: true });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/backlogRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * PUT /api/scrum/backlog/task/:taskId or /api/scrum/:projectId/backlog/:itemId
 */
const handleUpdateBacklogItem = async (req, res) => {
  try {
    const taskId = req.params.taskId || req.params.itemId;
    const task = await Task.findById(taskId);
    if (!task) return res.status(404).json({ error: "Item not found" });

    const access = await verifyProjectAccess(req, res, (task.projectId || task.teamId).toString());
    if (!access) return;
    if (!idEquals(task.teamId, access.team._id)) {
      return res.status(403).json({ error: "Forbidden: task does not belong to this workspace.", code: "SCOPE_MISMATCH" });
    }

    if (task.scrumStatus === "DONE") {
      return res.status(400).json({ error: "Cannot modify completed items — historical truth" });
    }

    const allowedFields = [
      "title", "description", "userStory", "acceptanceCriteria",
      "estimatedHours", "storyPoints", "businessValue", "urgency", "impact",
      "requiredSkills", "teacherImportance", "milestoneImportance",
      "technicalUncertainty", "expectedValue", "priorityLabel", "dependencies",
    ];

    // Phase 1 (D-3): dependency edges may only point inside this workspace.
    if (req.body.dependencies !== undefined) {
      if (!Array.isArray(req.body.dependencies) || !(await assertTasksInTeam(req.body.dependencies, access.team._id))) {
        return res.status(400).json({ error: "Dependencies must reference tasks in this workspace." });
      }
    }

    const previousValues = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        previousValues[field] = task[field];
        task[field] = req.body[field];
      }
    }

    await task.save();

    if (task.sprintId) {
      const estimateChanged = previousValues.estimatedHours !== undefined;
      if (estimateChanged) {
        await handleScrumMutation({
          projectId: (task.projectId || access.project._id).toString(),
          teamId: access.team._id,
          actorId: req.user?._id?.toString() || req.user?.id?.toString(),
          actorName: req.user?.name || "User",
          mutationType: "TASK_ESTIMATE_CHANGED",
          entityId: task._id.toString(),
          payload: {
            taskId: task._id.toString(),
            previousEstimate: previousValues.estimatedHours,
            newEstimate: task.estimatedHours,
          },
        });
      }
    }

    res.json({ task, item: task, success: true });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/backlogRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * DELETE /api/scrum/backlog/task/:taskId or /api/scrum/:projectId/backlog/:itemId
 */
const handleDeleteBacklogItem = async (req, res) => {
  try {
    const taskId = req.params.taskId || req.params.itemId;
    const task = await Task.findById(taskId);
    if (!task) return res.status(404).json({ error: "Item not found" });

    const access = await verifyProjectAccess(req, res, (task.projectId || task.teamId).toString());
    if (!access) return;
    if (!idEquals(task.teamId, access.team._id)) {
      return res.status(403).json({ error: "Forbidden: task does not belong to this workspace.", code: "SCOPE_MISMATCH" });
    }

    if (task.scrumStatus === "DONE") {
      return res.status(400).json({ error: "Cannot delete completed items" });
    }

    await Task.findByIdAndDelete(taskId);
    res.json({ success: true, message: "Backlog item deleted" });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/backlogRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/backlog/task/:taskId/decompose
 * Decompose an approved user story into subtasks
 */
const handleDecomposeStory = async (req, res) => {
  try {
    const taskId = req.params.taskId;
    const parentStory = await Task.findById(taskId);
    if (!parentStory) return res.status(404).json({ error: "Story not found" });

    const access = await verifyProjectAccess(req, res, (parentStory.projectId || parentStory.teamId).toString());
    if (!access) return;
    if (!idEquals(parentStory.teamId, access.team._id)) {
      return res.status(403).json({ error: "Forbidden: story does not belong to this workspace.", code: "SCOPE_MISMATCH" });
    }

    const subtasks = req.body.subtasks || [
      { title: `Design & Schema: ${parentStory.title}`, estimatedHours: 4 },
      { title: `Implement Logic: ${parentStory.title}`, estimatedHours: 6 },
      { title: `Unit & Integration Tests: ${parentStory.title}`, estimatedHours: 4 },
    ];

    const createdTasks = [];
    for (const st of subtasks) {
      const subtask = await Task.create({
        teamId: access.team._id,
        projectId: parentStory.projectId,
        title: st.title || `Subtask of ${parentStory.title}`,
        description: `Subtask created from parent story: ${parentStory.title}`,
        parentStoryId: parentStory._id,
        sprintId: parentStory.sprintId,
        estimatedHours: Number(st.estimatedHours) || 4,
        storyPoints: 1,
        scrumStatus: parentStory.sprintId ? "TODO" : "BACKLOG",
        status: "todo",
        source: "manual",
        category: parentStory.category || "General",
        createdBy: req.user?._id || req.user?.id,
      });
      createdTasks.push(subtask);
    }

    res.status(201).json({ success: true, parentStoryId: parentStory._id, subtasks: createdTasks });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/backlogRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/** Registers 10 Scrum API route(s) on `router` (original relative order). */
export function register(router) {
  router.get("/backlog/:id([0-9a-fA-F]{24})", handleGetBacklog);

  router.get("/:projectId([0-9a-fA-F]{24})/backlog", handleGetBacklog);

  router.post("/backlog/:id([0-9a-fA-F]{24})", handleCreateBacklogItem);

  router.post("/:projectId([0-9a-fA-F]{24})/backlog", handleCreateBacklogItem);

  router.put("/backlog/task/:taskId([0-9a-fA-F]{24})", handleUpdateBacklogItem);

  router.put("/:projectId([0-9a-fA-F]{24})/backlog/:itemId", handleUpdateBacklogItem);

  router.delete("/backlog/task/:taskId([0-9a-fA-F]{24})", handleDeleteBacklogItem);

  router.delete("/:projectId([0-9a-fA-F]{24})/backlog/:itemId", handleDeleteBacklogItem);

  router.post("/backlog/task/:taskId([0-9a-fA-F]{24})/decompose", handleDecomposeStory);

  router.post("/:projectId([0-9a-fA-F]{24})/backlog/:taskId([0-9a-fA-F]{24})/decompose", handleDecomposeStory);
}
