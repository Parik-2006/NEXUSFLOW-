/**
 * routes/kanban/boardRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/kanban.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Task from "../../models/Task.js";
import Team from "../../models/Team.js";
import { getKanbanBoard, pullWorkItem, getKanbanOverview } from "../../services/kanbanEngine.js";
import { rankBacklogCandidates } from "../../services/kanbanPriorityEngine.js";
import { evaluateReplenishmentCandidates } from "../../services/kanbanReplenishmentService.js";
import { handleKanbanMutation } from "../../services/kanbanReactiveEngine.js";
import { logger } from "../../utils/logger.js";
import { verifyProjectAccess, loadScopedTask, validateTaskRefs } from "./shared.js";

// ── 1. OVERVIEW ENDPOINTS ───────────────────────────────────────────────────
async function handleOverview(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;
    const overview = await getKanbanOverview(auth.project._id);
    res.json({ success: true, overview });
  } catch (err) {
    logger.error(`[Kanban Overview Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 2. BOARD ENDPOINTS ──────────────────────────────────────────────────────
async function handleBoard(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;
    const board = await getKanbanBoard(auth.project._id);
    res.json({ success: true, board });
  } catch (err) {
    logger.error(`[Kanban Board Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 3. PULL / MOVE ENDPOINTS ────────────────────────────────────────────────
async function handlePull(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const { taskId, toColumn, hasOverride, overrideReason } = req.body;
    if (!taskId || !toColumn) {
      return res.status(400).json({ error: "taskId and toColumn are required." });
    }

    const io = req.app.get("io");
    const result = await pullWorkItem(auth.project._id, taskId, toColumn, req.user, {
      hasOverride,
      overrideReason,
      io,
    });

    if (!result.success) {
      return res.status(400).json(result);
    }

    res.json(result);
  } catch (err) {
    logger.error(`[Kanban Pull Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 4. BACKLOG & REPLENISHMENT ENDPOINTS ────────────────────────────────────
async function handleBacklog(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    // Phase 1: the previous literal had two "$or" keys — the second silently
    // replaced the tenant scope, returning every workspace's backlog.
    const tasks = await Task.find({
      $and: [
        { $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] },
        {
          $or: [
            { kanbanStatus: "BACKLOG" },
            { workflowColumn: "backlog" },
            { kanbanStatus: null, status: "todo", workflowColumn: null },
          ],
        },
      ],
    }).populate("assignedTo", "name email avatar");

    const ranked = rankBacklogCandidates(tasks);
    const readyCol = (auth.project.kanbanConfig.workflowColumns || []).find((c) => c.id === "ready");
    const activeReadyTasks = await Task.countDocuments({
      $and: [
        { $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] },
        { $or: [{ kanbanStatus: "READY" }, { workflowColumn: "ready" }] },
      ],
    });
    const readyLimit = readyCol?.wipLimit || 5;
    const availableReadySlots = Math.max(0, readyLimit - activeReadyTasks);

    const replenishment = evaluateReplenishmentCandidates(tasks, availableReadySlots, {
      definitionOfReady: auth.project.kanbanConfig.definitionOfReady,
    });

    res.json({
      success: true,
      backlogCount: tasks.length,
      availableReadySlots,
      rankedBacklog: ranked,
      replenishment,
    });
  } catch (err) {
    logger.error(`[Kanban Backlog Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// Batch pull items into Ready (Replenishment action)
async function handleBatchReplenish(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const { taskIds = [] } = req.body;
    if (!Array.isArray(taskIds) || taskIds.length === 0) {
      return res.status(400).json({ error: "taskIds array is required for replenishment." });
    }

    const io = req.app.get("io");
    const results = [];

    for (const tid of taskIds) {
      const pullRes = await pullWorkItem(auth.project._id, tid, "ready", req.user, { io });
      results.push({ taskId: tid, ...pullRes });
    }

    res.json({ success: true, results });
  } catch (err) {
    logger.error(`[Kanban Replenish Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

// ── 5. WORK ITEM MANAGEMENT (CRUD) ──────────────────────────────────────────
async function handleCreateTask(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const {
      title,
      description = "",
      userStory = "",
      acceptanceCriteria = [],
      classOfService = "standard",
      workflowColumn = "backlog",
      estimatedHours = null,
      storyPoints = 1,
      assignedTo = null,
      dependencies = [],
      priorityLabel = null,
      dueDate = null,
      teacherImportance = null,
      technicalUncertainty = null,
      requiredSkills = [],
    } = req.body;

    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: "Title is required for work items." });
    }

    const refError = await validateTaskRefs(auth, { dependencies, assignedTo: assignedTo || undefined });
    if (refError) return res.status(400).json({ error: refError });

    const now = new Date();
    const newTask = new Task({
      teamId: auth.team._id,
      projectId: auth.project._id,
      title: String(title).trim(),
      description,
      userStory,
      acceptanceCriteria: Array.isArray(acceptanceCriteria) ? acceptanceCriteria : [],
      classOfService,
      workflowColumn,
      kanbanStatus: workflowColumn.toUpperCase(),
      estimatedHours: estimatedHours ? Number(estimatedHours) : null,
      storyPoints: storyPoints ? Number(storyPoints) : 1,
      assignedTo: assignedTo && mongoose.isValidObjectId(assignedTo) ? assignedTo : null,
      dependencies: Array.isArray(dependencies) ? dependencies : [],
      priorityLabel,
      dueDate: dueDate ? new Date(dueDate) : null,
      teacherImportance: teacherImportance ? Number(teacherImportance) : null,
      technicalUncertainty: technicalUncertainty ? Number(technicalUncertainty) : null,
      requiredSkills: Array.isArray(requiredSkills) ? requiredSkills : [],
      createdBy: req.user?.id || req.user?._id,
      readyAt: workflowColumn === "ready" ? now : null,
      activeStartedAt: workflowColumn === "in_progress" ? now : null,
    });

    await newTask.save();

    // Increment team taskCount
    await Team.findByIdAndUpdate(auth.team._id, { $inc: { taskCount: 1 } });

    const io = req.app.get("io");
    await handleKanbanMutation({
      eventType: "ITEM_CREATED",
      projectId: auth.project._id,
      teamId: auth.team._id,
      actor: req.user,
      taskId: newTask._id,
      taskTitle: newTask.title,
      fromState: "NONE",
      toState: workflowColumn,
      io,
    });

    res.status(201).json({ success: true, task: newTask });
  } catch (err) {
    logger.error(`[Kanban Create Task Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

async function handleUpdateTask(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const taskId = req.params.taskId || req.body?.taskId;
    const task = await loadScopedTask(auth, taskId);
    if (!task) return res.status(404).json({ error: "Task not found." });
    const refError = await validateTaskRefs(auth, { dependencies: req.body?.dependencies, assignedTo: req.body?.assignedTo });
    if (refError) return res.status(400).json({ error: refError });

    const allowed = [
      "title",
      "description",
      "userStory",
      "acceptanceCriteria",
      "classOfService",
      "estimatedHours",
      "storyPoints",
      "assignedTo",
      "dependencies",
      "priorityLabel",
      "dueDate",
      "teacherImportance",
      "technicalUncertainty",
      "requiredSkills",
      "deliveryEvidence",
      "teacherFeedback",
    ];

    for (const key of allowed) {
      if (req.body[key] !== undefined) {
        task[key] = req.body[key];
      }
    }

    await task.save();

    const io = req.app.get("io");
    await handleKanbanMutation({
      eventType: "ITEM_UPDATED",
      projectId: auth.project._id,
      teamId: auth.team._id,
      actor: req.user,
      taskId: task._id,
      taskTitle: task.title,
      fromState: task.workflowColumn,
      toState: task.workflowColumn,
      io,
    });

    res.json({ success: true, task });
  } catch (err) {
    logger.error(`[Kanban Update Task Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

/** 16 Kanban API route registration(s), tagged with their original position (index.js registers all modules' routes in that exact order). */
export const registrations = [
  [27, (router) => {
    router.get("/overview/:id", handleOverview);
  }],
  [28, (router) => {
    router.get("/:projectId/overview", handleOverview);
  }],
  [30, (router) => {
    router.get("/board/:id", handleBoard);
  }],
  [31, (router) => {
    router.get("/:projectId/board", handleBoard);
  }],
  [33, (router) => {
    router.post("/pull", handlePull);
  }],
  [34, (router) => {
    router.post("/:projectId/pull", handlePull);
  }],
  [35, (router) => {
    router.post("/move", handlePull);
  }],
  [36, (router) => {
    router.post("/:projectId/move", handlePull);
  }],
  [38, (router) => {
    router.get("/backlog/:id", handleBacklog);
  }],
  [39, (router) => {
    router.get("/:projectId/backlog", handleBacklog);
  }],
  [41, (router) => {
    router.post("/backlog/replenish", handleBatchReplenish);
  }],
  [42, (router) => {
    router.post("/:projectId/backlog/replenish", handleBatchReplenish);
  }],
  [44, (router) => {
    router.post("/tasks", handleCreateTask);
  }],
  [45, (router) => {
    router.post("/:projectId/tasks", handleCreateTask);
  }],
  [47, (router) => {
    router.patch("/tasks/:taskId", handleUpdateTask);
  }],
  [48, (router) => {
    router.patch("/:projectId/tasks/:taskId", handleUpdateTask);
  }],
];
