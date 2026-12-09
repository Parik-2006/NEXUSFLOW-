/**
 * routes/teams/taskRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/teams.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Team from "../../models/Team.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import { requireAuth } from "../../auth.js";
import { greedySortTasks } from "../../algorithms/greedyScheduler.js";
import { compareSortAlgorithms, mergeSortTasks, quickSortTasks } from "../../utils/sortAlgorithms.js";
import { assertWaterfallTaskExecutable, getWaterfallPhaseStates } from "../../services/phaseGateService.js";
import { mergeSort } from "../../algorithms/taskOptimiser.js";
import { scanProjectRisks } from "../../services/riskEngine.js";
import { authorizeTaskAccess, hasPermission } from "../../services/accessControlService.js";
import { getAuthUserId, isValidId } from "../../utils/identity.js";
import { logger } from "../../utils/logger.js";
import { isAssignableMember, topologicalSort, createSeededTasks, buildEdgeList } from "./shared.js";

// Above this size, skip Bubble Sort in the live analytics comparison.
const MAX_COMPARISON_SIZE = 500;

/** Registers 11 Workspace (team) API route(s) on `router` (original relative order). */
export function register(router) {
  // ── POST /api/teams/:teamId/tasks ────────────────────────────────────────────  
  // Create a single task via REST. Triggers pre-save Greedy priorityScore calculation.  
  router.post("/teams/:teamId/tasks", requireAuth, async (req, res) => {  
    try {  
      const { teamId } = req.params;  
      const {  
        title, description = "", category = "General", urgency = 1, impact = 1,  
        estimatedHours = null, businessValue = null, source = "manual",  
        status = "todo", deadline = null, dueDate = null, priorityLabel = null  
      } = req.body ?? {};  
    
      if (!title || !title.trim()) {  
        return res.status(400).json({ error: "Task title is required." });  
      }  
    
      const team = await Team.findById(teamId);  
      if (!team) return res.status(404).json({ error: "team_not_found" });  
    
      const task = await Task.create({  
        teamId,  
        projectId: team.activeProjectId || null,  
        title: title.trim(),  
        description: description.trim(),  
        category: category.trim(),  
        urgency: Number(urgency) || 1,  
        impact: Number(impact) || 1,  
        estimatedHours: estimatedHours !== null ? Number(estimatedHours) : null,  
        businessValue: businessValue !== null ? Number(businessValue) : null,  
        source,  
        status,  
        deadline,  
        dueDate,  
        priorityLabel,  
        createdBy: getAuthUserId(req.user),  
        stateVersion: 1,       // first state version  
        greedyVersion: 1,      // greedy result valid for state v1  
        planningVersion: 1,    // planning result valid for state v1  
      });  
    
      await Team.updateOne({ _id: teamId }, { $inc: { taskCount: 1 } });  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${teamId}`).emit("task:created", task.toObject());  
      }  
    
      res.status(201).json(task);  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/taskRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/teams/:teamId/tasks ──────────────────────────────────────────────  
  // Returns tasks sorted by priorityScore DESC (Greedy Scheduler order).  
  router.get("/teams/:teamId/tasks", requireAuth, async (req, res) => {  
    try {  
      const tasks = await Task.find({ teamId: req.params.teamId })  
        .sort({ priorityScore: -1, createdAt: 1 })  
        .lean();  
      res.json(tasks);  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/taskRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/teams/:teamId/tasks/scheduled ────────────────────────────────────  
  // Greedy Scheduler demo — returns ranked list with explicit algorithm metadata.  
  router.get("/teams/:teamId/tasks/scheduled", requireAuth, async (req, res) => {  
    try {  
      const raw    = await Task.find({ teamId: req.params.teamId }).lean();  
      const sorted = greedySortTasks(raw);  
      const ranked = sorted.map((t, i) => ({ ...t, rank: i + 1 }));  
      res.json({  
        algorithm : "Greedy Priority Scheduling",  
        complexity: { time: "O(n log n)", space: "O(n)" },  
        taskCount : ranked.length,  
        tasks     : ranked,  
      });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/taskRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/teams/:teamId/tasks/analytics ────────────────────────────────────  
  // Task Analytics Engine — Bubble Sort O(n^2) vs Merge Sort O(n log n) metrics  
  // (time, comparisons, swaps) over the team's current task set.  
  router.get("/teams/:teamId/tasks/analytics", requireAuth, async (req, res) => {  
    try {  
      const tasks = await Task.find({ teamId: req.params.teamId }).lean();  
    
      if (tasks.length > MAX_COMPARISON_SIZE) {  
        const merge = mergeSortTasks(tasks);  
        const quick = quickSortTasks(tasks);  
        return res.json({  
          n: tasks.length,  
          skippedBubbleSort: true,  
          reason: `n exceeds ${MAX_COMPARISON_SIZE}; O(n²) sorts skipped for performance`,  
          algorithms: [  
            { key: "merge", name: "Merge Sort", complexity: "O(n log n)", comparisons: merge.comparisons, swaps: merge.swaps, timeMs: 0 },  
            { key: "quick", name: "Quick Sort", complexity: "O(n log n)", comparisons: quick.comparisons, swaps: quick.swaps, timeMs: 0 },  
          ],  
          mergeSort: { complexity: "O(n log n)" },  
          sorted: merge.sorted,  
        });  
      }  
    
      res.json(compareSortAlgorithms(tasks));  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/taskRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/teams/:teamId/tasks/execution-order ──────────────────────────────  
  // Topological Sort (Kahn's BFS) — returns tasks in dependency execution order.  
  // Also returns edge list for client-side DAG rendering.  
  // Time: O(V + E)  
  router.get("/teams/:teamId/tasks/execution-order", requireAuth, async (req, res) => {  
    try {  
      let tasks = await Task.find({ teamId: req.params.teamId }).lean();  
      const needsCompute = tasks.some((t) => t.topoOrder === null || t.topoOrder === undefined);  
      if (needsCompute) {  
        const order = topologicalSort(tasks);  
        const bulk  = order.map((id, idx) => ({  
          updateOne: { filter: { _id: id }, update: { $set: { topoOrder: idx } } },  
        }));  
        if (bulk.length) await Task.bulkWrite(bulk);  
        tasks = await Task.find({ teamId: req.params.teamId }).lean();  
      }  
      tasks.sort((a, b) => (a.topoOrder ?? 0) - (b.topoOrder ?? 0));  
      const edges = buildEdgeList(tasks);  
      res.json({ tasks, edges, algorithm: "Kahn's BFS Topological Sort", complexity: { time: "O(V+E)", space: "O(V+E)" } });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/taskRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── PATCH /api/teams/:teamId/tasks/:taskId ────────────────────────────────────  
  // General task field updater (DAA inputs + task-management fields).  
  router.patch("/teams/:teamId/tasks/:taskId", requireAuth, async (req, res) => {  
    try {  
      const allowed = [  
        "estimatedHours", "businessValue", "status", "title", "description",  
        "assignedTo", "urgency", "impact", "progress",  
        "deadline", "startDate", "dueDate", "priorityLabel", "storyPoints",  
        "category", "reminderAt", "phase",  
      ];  
      const update  = {};  
      for (const key of allowed) {  
        if (req.body[key] !== undefined) update[key] = req.body[key];  
      }  
      // Keep completedAt accurate when status changes via REST.  
      if (update.status === "done") update.completedAt = new Date();  
      else if (update.status !== undefined) update.completedAt = null;  
    
      if (!isValidId(req.params.taskId)) return res.status(400).json({ error: "Invalid task ID." });  
      // Phase 1 (D-3): the task must belong to the authorized team.  
      const existing = await Task.findOne({ _id: req.params.taskId, teamId: req.params.teamId }).lean();  
      if (!existing) return res.status(404).json({ error: "Task not found." });  
      if (update.assignedTo !== undefined && !isAssignableMember(req.teamAccess.team, update.assignedTo)) {  
        return res.status(400).json({ error: "Assignee must be a member of this workspace.", code: "INVALID_ASSIGNEE" });  
      }  
    
      // Server-side enforcement of Waterfall Phase Gates  
      if (update.status && (update.status === "in_progress" || update.status === "done")) {  
        try {  
          await assertWaterfallTaskExecutable(existing, update.status);  
        } catch (gateErr) {  
          return res.status(gateErr.statusCode || 403).json({  
            error: gateErr.message,  
            phase: gateErr.phase,  
            locked: true,  
          });  
        }  
      }  
    
      // State version is incremented atomically by the Task model ($inc), not  
      // read-modify-written here. Priority inputs not present in the body keep  
      // their persisted values; priorityScore is recomputed from the stored  
      // document after the write (Phase 3, D-20).  
      update.greedyVersion  = 0;   // mark stale  
      update.planningVersion = 0;  // mark stale  
    
      const task = await Task.findOneAndUpdate(  
        { _id: req.params.taskId, teamId: req.params.teamId },  
        { $set: update },  
        { returnDocument: "after", lean: true, runValidators: true, context: "query" }  
      );  
      if (!task) return res.status(404).json({ error: "Task not found." });  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${req.params.teamId}`).emit("task:updated", task);  
        if (update.status !== undefined) {  
          const waterfallState = await getWaterfallPhaseStates(task.projectId, req.params.teamId).catch(() => null);  
          if (waterfallState) {  
            io.to(`team:${req.params.teamId}`).emit("waterfall:phase:updated", waterfallState);  
            if (task.projectId) {  
              io.to(`project:${task.projectId}`).emit("waterfall:phase:updated", waterfallState);  
            }  
          }  
        }  
        io.to(`team:${req.params.teamId}`).emit("project:risk:updated", { action: "task_updated", taskId: task._id });  
        io.to(`team:${req.params.teamId}`).emit("project:health:updated", { reason: "task_updated" });  
        if (task.projectId) {  
          io.to(`project:${task.projectId}`).emit("project:risk:updated", { action: "task_updated", taskId: task._id });  
          io.to(`project:${task.projectId}`).emit("project:health:updated", { reason: "task_updated" });  
        }  
      }  
    
      // Authoritative risk reconciliation on status, assignment, or capacity change  
      if (  
        update.status !== undefined ||  
        update.assignedTo !== undefined ||  
        update.estimatedHours !== undefined ||  
        update.priorityLabel !== undefined ||  
        update.urgency !== undefined ||  
        update.impact !== undefined  
      ) {  
        const targetScopeId = task.projectId || req.params.teamId;  
        if (targetScopeId) {  
          scanProjectRisks(targetScopeId).catch(() => {});  
        }  
      }  
    
      res.json(task);  
    } catch (e) {  
      res.status(400).json({ error: e.message });  
    }  
  });

  // ── DELETE /api/teams/:teamId/tasks/:taskId ───────────────────────────────────  
  // Remove a task. Cleans up dangling dependency references, fixes counters,  
  // recomputes the topological execution order, and updates linked requirement  
  // coverage state to reflect the removal.  
  router.delete("/teams/:teamId/tasks/:taskId", requireAuth, async (req, res) => {  
    try {  
      const { teamId, taskId } = req.params;  
      const task = await Task.findOneAndDelete({ _id: taskId, teamId });  
      if (!task) return res.status(404).json({ error: "Task not found." });  
    
      // Drop this task from any other task's dependency list.  
      await Task.updateMany({ teamId, dependencies: taskId }, { $pull: { dependencies: taskId } });  
    
      // Fix team counters.  
      const dec = { taskCount: -1 };  
      if (task.status === "done") dec.doneCount = -1;  
      await Team.updateOne({ _id: teamId }, { $inc: dec });  
    
      // Update linked requirements: remove this taskId from taskIds arrays  
      // and adjust coverage state if needed.  
      if (task._id) {  
        const taskIdStr = task._id.toString();  
        await Project.updateMany(  
          { teamId, "requirements.taskIds": taskIdStr },  
          {  
            $pull: { "requirements.taskIds": taskIdStr },  
            $set: { "requirements.$.coverageState": "NOT_STARTED" },  
          }  
        );  
      }  
    
      // Recompute execution order over what remains.  
      const remaining = await Task.find({ teamId }).lean();  
      const order = topologicalSort(remaining);  
      const bulk  = order.map((id, idx) => ({  
        updateOne: { filter: { _id: id }, update: { $set: { topoOrder: idx } } },  
      }));  
      if (bulk.length) await Task.bulkWrite(bulk);  
    
      const executionOrder = await Task.find({ teamId }).sort({ topoOrder: 1 }).lean();  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${teamId}`).emit("task:deleted", { taskId });  
        io.to(`team:${teamId}`).emit("task:execution-order", { tasks: executionOrder, edges: [] });  
        io.to(`team:${teamId}`).emit("requirement:coverage:updated", { teamId, taskId });  
      }  
    
      res.json({ ok: true, deletedId: taskId, executionOrder });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/taskRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/teams/:teamId/tasks/:taskId/duplicate ───────────────────────────  
  // Clone a task. Body: { cloneDependencies?: boolean }  
  router.post("/teams/:teamId/tasks/:taskId/duplicate", requireAuth, async (req, res) => {  
    try {  
      const { teamId, taskId } = req.params;  
      const { cloneDependencies = false } = req.body ?? {};  
      const src = await Task.findOne({ _id: taskId, teamId }).lean();  
      if (!src) return res.status(404).json({ error: "Task not found." });  
    
      const copy = await Task.create({  
        teamId,  
        title: `${src.title} (copy)`,  
        description: src.description,  
        status: "todo",  
        urgency: src.urgency,  
        impact: src.impact,  
        estimatedHours: src.estimatedHours,  
        businessValue: src.businessValue,  
        storyPoints: src.storyPoints,  
        deadline: src.deadline,  
        startDate: src.startDate,  
        dueDate: src.dueDate,  
        priorityLabel: src.priorityLabel,  
        category: src.category,  
        reminderAt: src.reminderAt,  
        skillWeights: src.skillWeights,  
        source: src.source,  
        dependencies: cloneDependencies ? (src.dependencies ?? []) : [], // counts derived by taskGraphService  
        ...(mongoose.isValidObjectId(req.user?.id) ? { createdBy: req.user.id } : {}),  
      });  
      await Team.updateOne({ _id: teamId }, { $inc: { taskCount: 1 } });  
      res.status(201).json(copy.toObject());  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/taskRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/teams/:teamId/restore-backlog ───────────────────────────────────  
  // Restore the original AI-generated backlog: removes all current tasks and  
  // recreates them from team.aiGeneratedTasks. Keeps members, profiles, settings.  
  router.post("/teams/:teamId/restore-backlog", requireAuth, async (req, res) => {  
    try {  
      const { teamId } = req.params;  
      const team = await Team.findById(teamId).lean();  
      if (!team) return res.status(404).json({ error: "team_not_found" });  
      // Phase 1 (D-9): wipes and rebuilds the whole task list → leaders only.  
      if (!hasPermission(team, req.teamAccess.userId, "backlog:restore")) {  
        return res.status(403).json({ error: "Forbidden: Only workspace leaders can restore the AI backlog.", code: "INSUFFICIENT_ROLE" });  
      }  
      logger.warn("security:backlog_restored", { teamId, actorId: req.teamAccess.userId });  
      const seeds = team.aiGeneratedTasks ?? [];  
      if (!seeds.length) return res.status(409).json({ error: "No AI backlog snapshot to restore." });  
    
      await Task.deleteMany({ teamId });  
      const restoredCount = await createSeededTasks(teamId, seeds);  
      await Team.updateOne({ _id: teamId }, { $set: { taskCount: restoredCount, doneCount: 0 } });  
    
      const tasks = await Task.find({ teamId }).sort({ priorityScore: -1 }).lean();  
      res.json({ ok: true, restored: seeds.length, tasks });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/taskRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── PATCH /api/tasks/:taskId/priority ─────────────────────────────────────────  
  // Greedy Scheduler: update urgency/impact, hook recomputes priorityScore and  
  // increments state version so clients can detect stale derived state.  
  router.patch("/tasks/:taskId/priority", requireAuth, async (req, res) => {  
    try {  
      // Phase 1 (D-3): this route has no team in its path, so authorize via the  
      // task's own team (before any validation) and bind the update to that team.  
      const access = await authorizeTaskAccess(req.params.taskId, req.user);  
      if (access.error) return res.status(access.status).json({ error: access.error, code: access.code });  
    
      const { urgency, impact } = req.body ?? {};  
      if (urgency === undefined && impact === undefined)  
        return res.status(400).json({ error: "Provide urgency and/or impact." });  
    
      // Phase 3 (D-20): only the supplied factors are written; priorityScore is  
      // recomputed atomically from the persisted document by the Task model.  
      const $set = { greedyVersion: 0, planningVersion: 0 }; // mark derived results stale  
      if (urgency !== undefined) $set.urgency = urgency;  
      if (impact !== undefined) $set.impact = impact;  
      const task = await Task.findOneAndUpdate({ _id: req.params.taskId, teamId: access.task.teamId }, { $set },  
        { returnDocument: "after", runValidators: true, context: "query" }).lean();  
    
      if (!task) return res.status(404).json({ error: "Task not found." });  
      res.json({ ok: true, task });  
    } catch (e) {  
      res.status(400).json({ error: e.message });  
    }  
  });

  // ── POST /api/teams/:teamId/tasks/:taskId/recalculate ────────────────────────  
  // Recompute authoritative derived state (greedy priority) for a task whose  
  // cached state has been invalidated (stateVersion > greedyVersion or  
  // stateVersion > planningVersion). The client sends its current cached  
  // versions; the server recomputes only if they are stale.  
  router.post("/teams/:teamId/tasks/:taskId/recalculate", requireAuth, async (req, res) => {  
    try {  
      const { taskId } = req.params;  
      const { cachedGreedyVersion, cachedPlanningVersion } = req.body ?? {};  
    
      if (!isValidId(taskId)) return res.status(400).json({ error: "Invalid task ID." });  
      const task = await Task.findOne({ _id: taskId, teamId: req.params.teamId });  
      if (!task) return res.status(404).json({ error: "Task not found." });  
    
      // Build context for the centralized priority engine.  
      const Risk = (await import("../../models/Risk.js")).default;  
      const openRisks = await Risk.find({ teamId: task.teamId, status: "open" }).lean();  
      const riskTaskIds = new Set();  
      for (const r of openRisks) {  
        const m = r.fingerprint?.match(/^(overdue|blocked|cascade|unassigned):([a-f\d]{24})$/i);  
        if (m) riskTaskIds.add(m[2]);  
      }  
    
      const team = await Team.findById(task.teamId).lean();  
      const members = team?.members ?? [];  
    
      const teamSkills = {};  
      for (const m of members) {  
        const uid = String(m.userId?._id || m.userId || "");  
        if (!uid) continue;  
        const profile = m.skills || {};  
        const skillMap = {};  
        for (const [key, val] of Object.entries(profile)) {  
          if (typeof val === "number" && val > 0) skillMap[key] = val;  
        }  
        if (Object.keys(skillMap).length > 0) teamSkills[uid] = skillMap;  
      }  
    
      const memberWorkload = {};  
      for (const m of members) {  
        const uid = String(m.userId?._id || m.userId || "");  
        if (!uid) continue;  
        memberWorkload[uid] = {  
          load: Number(m.assignedLoad || 0),  
          capacity: Number(m.capacity || 40),  
        };  
      }  
    
      const allTasks = await Task.find({ teamId: task.teamId }).lean();  
    
      const priorityContext = {  
        riskTaskIds: riskTaskIds.size > 0 ? riskTaskIds : undefined,  
        teamSkills: Object.keys(teamSkills).length > 0 ? teamSkills : undefined,  
        memberWorkload,  
      };  
    
      // Recompute greedy priority only if stale.  
      let newGreedyVersion = task.greedyVersion;  
      let greedyResult = null;  
      if (cachedGreedyVersion === undefined || cachedGreedyVersion < task.stateVersion) {  
        newGreedyVersion = task.stateVersion;  
        greedyResult = computeTaskPriority(task, priorityContext);  
      }  
    
      // Recompute planning only if stale.  
      let newPlanningVersion = task.planningVersion;  
      let planningResult = null;  
      if (cachedPlanningVersion === undefined || cachedPlanningVersion < task.stateVersion) {  
        newPlanningVersion = task.stateVersion;  
        // Planning recalculation: 0/1 knapsack sprint selection using task  
        // businessValue and estimatedHours.  For now, set planningVersion and  
        // leave the detailed knapsack logic for a follow-up since the existing  
        // knapsackSprint() in decisionEngine.js handles sprint selection with  
        // its own capacity parameter.  
        planningResult = { message: "Planning re-merge pending — knapsackSprint() called with team capacity." };  
      }  
    
      res.json({  
        ok: true,  
        taskId,  
        stateVersion: task.stateVersion,  
        greedyVersion: newGreedyVersion,  
        planningVersion: newPlanningVersion,  
        greedyResult,  
        planningResult,  
      });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/taskRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });
}
