/**
 * routes/kanban/blockerRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/kanban.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Task from "../../models/Task.js";
import { addBlockerToTask, updateTaskBlocker, aggregateProjectBlockers } from "../../services/kanbanBlockerService.js";
import { handleKanbanMutation } from "../../services/kanbanReactiveEngine.js";
import { logger } from "../../utils/logger.js";
import { verifyProjectAccess, loadScopedTask } from "./shared.js";

// ── 7. BLOCKER ENDPOINTS ────────────────────────────────────────────────────
async function handleGetBlockers(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const tasks = await Task.find({ $or: [{ projectId: auth.project._id }, { teamId: auth.team._id }] });
    const blockers = aggregateProjectBlockers(tasks);
    res.json({ success: true, ...blockers });
  } catch (err) {
    logger.error(`[Kanban Get Blockers Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

async function handleCreateBlocker(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const { taskId, title, description, category, severity } = req.body;
    if (!taskId || !title) {
      return res.status(400).json({ error: "taskId and title are required to report a blocker." });
    }

    const task = await loadScopedTask(auth, taskId);
    if (!task) return res.status(404).json({ error: "Task not found." });

    const newBlocker = addBlockerToTask(task, { title, description, category, severity }, req.user);
    await task.save();

    const io = req.app.get("io");
    await handleKanbanMutation({
      eventType: "ITEM_BLOCKED",
      projectId: auth.project._id,
      teamId: auth.team._id,
      actor: req.user,
      taskId: task._id,
      taskTitle: task.title,
      fromState: task.workflowColumn,
      toState: "BLOCKED",
      metadata: { blocker: newBlocker },
      io,
    });

    res.status(201).json({ success: true, blocker: newBlocker, task });
  } catch (err) {
    logger.error(`[Kanban Create Blocker Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

async function handleUpdateBlocker(req, res) {
  try {
    const auth = await verifyProjectAccess(req, res);
    if (!auth) return;

    const blockerId = req.params.blockerId;
    const { taskId, status, resolutionNotes, severity, category } = req.body;

    // Find task containing this blocker
    let task = null;
    if (taskId) {
      task = await loadScopedTask(auth, taskId);
    } else {
      task = await Task.findOne({ "blockers.blockerId": blockerId, teamId: auth.team._id, projectId: auth.project._id });
    }

    if (!task) return res.status(404).json({ error: "Task with specified blocker not found." });

    const updated = updateTaskBlocker(task, blockerId, { status, resolutionNotes, severity, category }, req.user);
    await task.save();

    const io = req.app.get("io");
    if (status === "RESOLVED") {
      await handleKanbanMutation({
        eventType: "ITEM_UNBLOCKED",
        projectId: auth.project._id,
        teamId: auth.team._id,
        actor: req.user,
        taskId: task._id,
        taskTitle: task.title,
        fromState: "BLOCKED",
        toState: task.workflowColumn,
        metadata: { blockerId, resolutionNotes },
        io,
      });
    }

    res.json({ success: true, blocker: updated, task });
  } catch (err) {
    logger.error(`[Kanban Update Blocker Error]: ${err.message}`);
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
}

/** 6 Kanban API route registration(s), tagged with their original position (index.js registers all modules' routes in that exact order). */
export const registrations = [
  [55, (router) => {
    router.get("/blockers/:id", handleGetBlockers);
  }],
  [56, (router) => {
    router.get("/:projectId/blockers", handleGetBlockers);
  }],
  [58, (router) => {
    router.post("/blockers", handleCreateBlocker);
  }],
  [59, (router) => {
    router.post("/:projectId/blockers", handleCreateBlocker);
  }],
  [61, (router) => {
    router.patch("/blockers/:blockerId", handleUpdateBlocker);
  }],
  [62, (router) => {
    router.patch("/:projectId/blockers/:blockerId", handleUpdateBlocker);
  }],
];
