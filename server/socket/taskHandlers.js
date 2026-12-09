import mongoose from "mongoose";
import Team from "../models/Team.js";
import Task from "../models/Task.js";
import { buildGraph, topologicalSort as topoSortGraph } from "../algorithms/graphTraversal.js";

import { verifyTeamAccess, isAssignableMember } from "../routes/teams.js";
import { assertTasksInTeam } from "../services/accessControlService.js";
import { isValidId } from "../utils/identity.js";
import { assertWaterfallTaskExecutable, getWaterfallPhaseStates } from "../services/phaseGateService.js";
import { scanProjectRisks } from "../services/riskEngine.js";
import { logger } from "../utils/logger.js";

// createdBy is an ObjectId ref. Dev auth uses email as the user id, so only set
// createdBy when it's actually a valid ObjectId — never crash Mongo validation.
const validCreator = (v) => (mongoose.isValidObjectId(v) ? v : undefined);

// Topological order of task ids — delegates to the CANONICAL Kahn's sort in
// graphTraversal.js so socket recompute matches the REST execution-order and
// dependency-graph APIs exactly. (No stale local copy.)
function topologicalSort(tasks) {
  const { adjList, inDegree } = buildGraph(tasks);
  return topoSortGraph(adjList, inDegree).order;
}

export async function recomputeAndBroadcast(io, teamId) {
  const tasks = await Task.find({ teamId }).lean();
  const order = topologicalSort(tasks);
  const bulk  = order.map((id, idx) => ({
    updateOne: { filter: { _id: id }, update: { $set: { topoOrder: idx } } },
  }));
  if (bulk.length) await Task.bulkWrite(bulk);
  const updated = await Task.find({ teamId }).sort({ topoOrder: 1 }).lean();
  const edges   = updated.flatMap((t) =>
    (t.dependencies ?? []).map((d) => ({ from: d.toString(), to: t._id.toString() }))
  );
  io.to(`team:${teamId}`).emit("task:execution-order", { tasks: updated, edges });
}

async function notifyHealthAndRiskChange(io, teamId) {
  try {
    if (!io || !teamId) return;
    const team = await Team.findById(teamId).select("activeProjectId").lean();
    const targetScopeId = team?.activeProjectId || teamId;
    if (targetScopeId) {
      await scanProjectRisks(targetScopeId).catch(() => {});
    }
    io.to(`team:${teamId}`).emit("project:health:updated", { teamId });
    io.to(`project:${teamId}`).emit("project:health:updated", { teamId });
    io.to(`team:${teamId}`).emit("project:risk:updated", { teamId });
    io.to(`project:${teamId}`).emit("project:risk:updated", { teamId });
    if (team?.activeProjectId) {
      io.to(`project:${team.activeProjectId}`).emit("project:health:updated", { projectId: team.activeProjectId, teamId });
      io.to(`project:${team.activeProjectId}`).emit("project:risk:updated", { projectId: team.activeProjectId, teamId });
    }
  } catch {}
}

export function registerTaskHandlers(io, socket) {
  socket.on("room:join", async (payload, ack) => {
    try {
      const { teamId } = payload && typeof payload === "object" ? payload : {};
      if (!teamId) {
        ack?.({ ok: false, error: "Team ID is required." });
        return;
      }
      const access = await verifyTeamAccess(teamId, socket.data.user);
      if (access.error) {
        ack?.({ ok: false, error: access.error });
        return;
      }
      socket.join(`team:${teamId}`);
      ack?.({ ok: true });
    } catch (e) {
      logger.error("http:handler_error", { at: "socket/taskHandlers.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
      ack?.({ ok: false, error: "Request failed.", code: "INTERNAL_ERROR" });
    }
  });

  socket.on("room:leave", (payload) => {
    const teamId = payload?.teamId;
    if (isValidId(teamId)) socket.leave(`team:${teamId}`);
  });

  // ── task:create ────────────────────────────────────────────────────────────
  socket.on("task:create", async (payload, ack) => {
    try {
      const {
        teamId, title, urgency = 1, impact = 1, dependencies = [],
        description, estimatedHours, businessValue, deadline, startDate, dueDate,
        priorityLabel, source = "manual", category, reminderAt, status, assignedTo,
      } = payload ?? {};

      if (!teamId) return ack?.({ ok: false, error: "teamId is required." });
      const auth = await verifyTeamAccess(teamId, socket.data.user);
      if (auth.error) return ack?.({ ok: false, error: auth.error });
      if (typeof title !== "string" || !title.trim()) return ack?.({ ok: false, error: "title is required." });
      if (!Array.isArray(dependencies) || !(await assertTasksInTeam(dependencies, auth.team._id))) {
        return ack?.({ ok: false, error: "Dependencies must reference tasks in this workspace." });
      }
      if (assignedTo !== undefined && !isAssignableMember(auth.team, assignedTo)) {
        return ack?.({ ok: false, error: "Assignee must be a member of this workspace." });
      }

      const task = await Task.create({
        teamId,
        title,
        urgency,
        impact,
        dependencies, // dependencyCount / dependentCount are derived (taskGraphService)
        source,
        ...(validCreator(socket.data.user?.id) ? { createdBy: validCreator(socket.data.user?.id) } : {}),
        ...(status          !== undefined ? { status } : {}),
        ...(description     !== undefined ? { description } : {}),
        ...(estimatedHours  !== undefined ? { estimatedHours } : {}),
        ...(businessValue   !== undefined ? { businessValue } : {}),
        ...(deadline        !== undefined ? { deadline } : {}),
        ...(startDate       !== undefined ? { startDate } : {}),
        ...(dueDate         !== undefined ? { dueDate } : {}),
        ...(priorityLabel   !== undefined ? { priorityLabel } : {}),
        ...(category        !== undefined ? { category } : {}),
        ...(reminderAt      !== undefined ? { reminderAt } : {}),
        ...(assignedTo      !== undefined ? { assignedTo } : {}),
        ...(status === "done" ? { completedAt: new Date() } : {}),
        stateVersion: 1,
        greedyVersion: 1,
        planningVersion: 1,
      });

      await Team.updateOne({ _id: teamId }, { $inc: { taskCount: 1 } });

      const taskObj = task.toObject();
      io.to(`team:${teamId}`).emit("task:created", taskObj);
      notifyHealthAndRiskChange(io, teamId);
      ack?.({ ok: true, task: taskObj });

      if (dependencies.length > 0) {
        await recomputeAndBroadcast(io, teamId);
      }
    } catch (e) {
      logger.error("http:handler_error", { at: "socket/taskHandlers.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
      ack?.({ ok: false, error: "Request failed.", code: "INTERNAL_ERROR" });
    }
  });

  // ── task:delete ──────────────────────────────────────────────────────────────
  socket.on("task:delete", async ({ teamId, taskId }, ack) => {
    try {
      if (!teamId || !taskId) return ack?.({ ok: false, error: "teamId and taskId are required." });
      const auth = await verifyTeamAccess(teamId, socket.data.user);
      if (auth.error) return ack?.({ ok: false, error: auth.error });

      const task = await Task.findOneAndDelete({ _id: taskId, teamId });
      if (!task) return ack?.({ ok: false, error: "not_found" });

      await Task.updateMany({ teamId, dependencies: taskId }, { $pull: { dependencies: taskId } });
      const dec = { taskCount: -1 };
      if (task.status === "done") dec.doneCount = -1;
      await Team.updateOne({ _id: teamId }, { $inc: dec });

      io.to(`team:${teamId}`).emit("task:deleted", { taskId });
      notifyHealthAndRiskChange(io, teamId);
      ack?.({ ok: true, taskId });

      await recomputeAndBroadcast(io, teamId);
    } catch (e) {
      logger.error("http:handler_error", { at: "socket/taskHandlers.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
      ack?.({ ok: false, error: "Request failed.", code: "INTERNAL_ERROR" });
    }
  });

  // ── task:update ────────────────────────────────────────────────────────────
  socket.on("task:update", async ({ teamId, taskId, status, prevStatus, urgency, impact, fields }, ack) => {
    try {
      if (!teamId || !taskId) return ack?.({ ok: false, error: "teamId and taskId are required." });
      const auth = await verifyTeamAccess(teamId, socket.data.user);
      if (auth.error) return ack?.({ ok: false, error: auth.error });
      if (!isValidId(taskId)) return ack?.({ ok: false, error: "invalid_task_id" });
      // Phase 1 (D-3): the task must belong to the authorized team.
      const scope = { _id: taskId, teamId: auth.team._id };
      if (!(await Task.exists(scope))) return ack?.({ ok: false, error: "not_found" });

      let updatePayload = {};
      if (status !== undefined) updatePayload.status = status;

      // Generic task-management fields (Edit Task modal). `status` is allowed
      // here too so the edit form can change status; doneCount is reconciled below.
      const ALLOWED = ["title", "description", "progress", "deadline", "startDate", "dueDate",
                       "priorityLabel", "estimatedHours", "businessValue", "assignedTo",
                       "category", "reminderAt", "status"];
      if (fields && typeof fields === "object") {
        for (const k of ALLOWED) if (fields[k] !== undefined) updatePayload[k] = fields[k];
      }

      const priorityChanging = urgency !== undefined || impact !== undefined;
      if (priorityChanging) {
        // Phase 3 (D-20): write ONLY the provided factors; the model recomputes
        // priorityScore atomically from the persisted document afterwards, so
        // unchanged factors keep their stored values and no stale read exists.
        if (urgency !== undefined) updatePayload.urgency = urgency;
        if (impact !== undefined) updatePayload.impact = impact;
        updatePayload.greedyVersion   = 0;   // mark greedy result stale
        updatePayload.planningVersion = 0;   // mark planning result stale
      }

      // Effective status transition (status may arrive top-level OR via fields).
      const newStatus = updatePayload.status;
      let effPrev = prevStatus;
      if (newStatus !== undefined && effPrev === undefined) {
        const cur = await Task.findOne(scope).select("status").lean();
        effPrev = cur?.status;
      }

      // Waterfall Phase Gate Server-side Enforcement
      if (newStatus && (newStatus === "in_progress" || newStatus === "done")) {
        const existingTask = await Task.findOne(scope).lean();
        if (!existingTask) return ack?.({ ok: false, error: "not_found" });
        try {
          await assertWaterfallTaskExecutable(existingTask, newStatus);
        } catch (gateErr) {
          return ack?.({ ok: false, error: gateErr.message, phase: gateErr.phase, locked: true });
        }
      }

      // Stamp/clear completedAt for accurate deadline-success tracking.
      if (newStatus !== undefined) {
        if (newStatus === "done" && effPrev !== "done") updatePayload.completedAt = new Date();
        else if (newStatus !== "done" && effPrev === "done") updatePayload.completedAt = null;
      }

      if (updatePayload.assignedTo !== undefined && !isAssignableMember(auth.team, updatePayload.assignedTo)) {
        return ack?.({ ok: false, error: "Assignee must be a member of this workspace." });
      }
      const task = await Task.findOneAndUpdate(scope, updatePayload, {
        returnDocument: "after", runValidators: true, context: "query",
      }).lean();
      if (!task) return ack?.({ ok: false, error: "not_found" });

      if (newStatus !== undefined) {
        const wasDone = effPrev === "done";
        const isDone  = newStatus === "done";
        if (!wasDone && isDone) await Team.updateOne({ _id: teamId }, { $inc: { doneCount: 1 } });
        if (wasDone && !isDone) await Team.updateOne({ _id: teamId }, { $inc: { doneCount: -1 } });
      }

      io.to(`team:${teamId}`).emit("task:updated", { ...task, prevStatus: effPrev });
      if (newStatus !== undefined) {
        const wfState = await getWaterfallPhaseStates(task.projectId, teamId).catch(() => null);
        if (wfState) {
          io.to(`team:${teamId}`).emit("waterfall:phase:updated", wfState);
          if (task.projectId) {
            io.to(`project:${task.projectId}`).emit("waterfall:phase:updated", wfState);
          }
        }
      }
      notifyHealthAndRiskChange(io, teamId);
      ack?.({ ok: true, task });
    } catch (e) {
      logger.error("http:handler_error", { at: "socket/taskHandlers.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
      ack?.({ ok: false, error: "Request failed.", code: "INTERNAL_ERROR" });
    }
  });

  // ── task:recompute_team (Greedy bulk refresh) ───────────────────────────────
  socket.on("task:recompute_team", async ({ teamId }, ack) => {
    try {
      if (!teamId) return ack?.({ ok: false, error: "teamId is required." });
      const auth = await verifyTeamAccess(teamId, socket.data.user);
      if (auth.error) return ack?.({ ok: false, error: auth.error });

      // Phase 3: one graph recompute + one atomic pipeline update instead of
      // N read-modify-write round trips.
      const { recomputeDependencyMetrics, recomputePriorityScores } = await import("../services/taskGraphService.js");
      await recomputeDependencyMetrics(teamId);
      const { modified } = await recomputePriorityScores({ teamId: auth.team._id, status: { $ne: "done" } });
      const updated = modified;
      io.to(`team:${teamId}`).emit("task:priority_refreshed", { teamId, count: updated });
      ack?.({ ok: true, updated });
    } catch (e) {
      logger.error("http:handler_error", { at: "socket/taskHandlers.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
      ack?.({ ok: false, error: "Request failed.", code: "INTERNAL_ERROR" });
    }
  });

  // ── task:get-execution-order (Topo Sort) ────────────────────────────────────
  socket.on("task:get-execution-order", async ({ teamId }, ack) => {
    try {
      if (!teamId) return ack?.({ ok: false, error: "teamId is required." });
      const auth = await verifyTeamAccess(teamId, socket.data.user);
      if (auth.error) return ack?.({ ok: false, error: auth.error });

      await recomputeAndBroadcast(io, teamId);
      ack?.({ ok: true });
    } catch (e) {
      logger.error("http:handler_error", { at: "socket/taskHandlers.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
      ack?.({ ok: false, error: "Request failed.", code: "INTERNAL_ERROR" });
    }
  });
}
