/**
 * routes/scrum/capacityRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Sprint from "../../models/Sprint.js";
import Task from "../../models/Task.js";
import Team from "../../models/Team.js";
import { computeScrumHealth } from "../../services/scrumHealthService.js";
import { scanScrumRisks } from "../../services/scrumRiskEngine.js";
import { recordProjectEvent } from "../../services/eventService.js";
import { hasPermission } from "../../services/accessControlService.js";
import { verifyProjectAccess, handleGetCapacity } from "./shared.js";
import { logger } from "../../utils/logger.js";

/**
 * POST /api/scrum/capability/:id/assign or /api/scrum/:projectId/capability/assign
 * Working Accept Assign operation that persists assignment to MongoDB without altering sprint commitment
 */
const handleAcceptScrumAssignment = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const { taskId, memberId, newAssigneeId } = req.body;
    const targetMemberId = memberId || newAssigneeId;

    if (!taskId || !targetMemberId) {
      return res.status(400).json({ error: "taskId and memberId (or newAssigneeId) are required." });
    }

    const task = await Task.findOne({
      _id: taskId,
      $or: [{ projectId: project._id }, { teamId: team._id }],
    });
    if (!task) {
      return res.status(404).json({ error: "Task not found in this Scrum project." });
    }

    const members = team.members || [];
    const member = members.find(
      (m) => (m.userId?._id || m.userId)?.toString() === targetMemberId.toString()
    );
    if (!member) {
      return res.status(400).json({ error: "Proposed assignee is not a member of this team." });
    }

    const memberName = member.name || "Team Member";

    // Persist assignment without altering sprint commitment
    task.assignedTo = targetMemberId;
    task.assignedName = memberName;
    await task.save();

    const userId = req.user?._id?.toString() || req.user?.id?.toString();
    await recordProjectEvent({
      projectId: project._id,
      teamId: team._id,
      actorId: userId,
      actorName: req.user?.name || "User",
      eventType: "ASSIGNMENT_ACCEPTED",
      entityType: "task",
      entityId: task._id.toString(),
      title: `Assignment Accepted: ${task.title} → ${memberName}`,
      description: `Task "${task.title}" assigned to ${memberName} via Branch & Bound recommendation. Sprint commitment status preserved.`,
      source: "scrum_capability",
    });

    const io = req.app?.get("io");
    if (io) {
      io.to(`team:${team._id}`).emit("scrum:assignment_updated", {
        taskId: task._id.toString(),
        assignedTo: targetMemberId,
        assignedName: memberName,
        sprintId: task.sprintId,
      });
    }

    res.json({
      success: true,
      task,
      assignedTo: memberName,
      message: `Assignment successfully persisted for "${task.title}".`,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/capacityRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/capability/:id/bulk-assign or /api/scrum/:projectId/capability/bulk-assign
 * Idempotent, partial-success capable bulk assignment accepting multiple Branch & Bound recommendations.
 * Enforces leader authorization, preserves sprint commitments, and respects capacity boundaries.
 */
const handleBulkAcceptScrumAssignments = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const { assignments, allowCapacityOverrun } = req.body;
    const userId = req.user?._id?.toString() || req.user?.id?.toString();

    // Verify permission (central matrix; manager rank or above)
    if (!hasPermission(team, userId, "assignment:bulk")) {
      return res.status(403).json({
        error: "FORBIDDEN",
        message: "Only authorized team leaders can execute bulk task assignments.",
      });
    }

    if (!Array.isArray(assignments) || assignments.length === 0) {
      return res.status(400).json({
        error: "NO_ASSIGNMENTS_PROVIDED",
        message: "Please provide an array of eligible assignments ({ taskId, memberId }).",
      });
    }

    // Query active sprint to calculate current committed load accurately
    const activeSprint = await Sprint.findOne({
      projectId: project._id,
      status: "ACTIVE",
    }).lean();

    const sprintFilter = activeSprint
      ? { sprintId: activeSprint._id }
      : { $or: [{ projectId: project._id }, { teamId: team._id }], scrumStatus: { $nin: ["DONE", "CANCELLED"] } };

    const existingTasks = await Task.find(sprintFilter).lean();
    const memberWorkload = new Map();
    for (const et of existingTasks) {
      const aId = (et.assignedTo?._id || et.assignedTo)?.toString();
      if (aId) {
        const hrs = Number(et.estimatedHours) || (Number(et.storyPoints) ? et.storyPoints * 2 : 4);
        memberWorkload.set(aId, (memberWorkload.get(aId) || 0) + hrs);
      }
    }

    // Resolve referenced tasks
    const taskIds = assignments.map((a) => a.taskId).filter((id) => mongoose.isValidObjectId(id));
    const tasks = await Task.find({
      _id: { $in: taskIds },
      $or: [{ projectId: project._id }, { teamId: team._id }],
    });
    const taskMap = new Map(tasks.map((t) => [t._id.toString(), t]));

    const members = team.members || [];
    const memberMap = new Map(
      members.map((m) => [(m.userId?._id || m.userId)?.toString(), m])
    );

    const results = [];
    let assignedCount = 0;
    let skippedCount = 0;
    let alreadyAssignedCount = 0;
    let failedCount = 0;

    for (const item of assignments) {
      const { taskId, memberId } = item;
      if (!taskId || !memberId) {
        failedCount++;
        results.push({ taskId, memberId, status: "failed", reason: "Missing taskId or memberId" });
        continue;
      }

      const task = taskMap.get(taskId.toString());
      if (!task) {
        failedCount++;
        results.push({ taskId, memberId, status: "failed", reason: "Task not found in this project" });
        continue;
      }

      const targetMember = memberMap.get(memberId.toString());
      if (!targetMember) {
        skippedCount++;
        results.push({ taskId, taskTitle: task.title, memberId, status: "skipped", reason: "Target member not found in team roster" });
        continue;
      }

      const memberName = targetMember.name || targetMember.userName || (targetMember.userId && targetMember.userId.name) || "Team Member";
      const currentAssignee = (task.assignedTo?._id || task.assignedTo)?.toString();

      // Idempotency: Already assigned to this exact member
      if (currentAssignee === memberId.toString()) {
        alreadyAssignedCount++;
        results.push({ taskId, taskTitle: task.title, memberId, memberName, status: "already_assigned", reason: "Already assigned to target member" });
        continue;
      }

      // Check capacity impact
      const taskEffort = Number(task.estimatedHours) || (Number(task.storyPoints) ? task.storyPoints * 2 : 4);
      const currentHours = memberWorkload.get(memberId.toString()) || 0;
      const maxCapacity = Number(targetMember.capacity || targetMember.capacityHours || 40);
      const projectedHours = currentHours + taskEffort;

      if (!allowCapacityOverrun && projectedHours > maxCapacity) {
        skippedCount++;
        results.push({
          taskId,
          taskTitle: task.title,
          memberId,
          memberName,
          status: "skipped",
          reason: `Capacity limit reached (${projectedHours}h exceeds ${maxCapacity}h weekly capacity)`,
          currentHours,
          projectedHours,
          maxCapacity,
        });
        continue;
      }

      // Persist assignment without altering sprint commitment
      task.assignedTo = memberId;
      task.assignedName = memberName;
      await task.save();

      memberWorkload.set(memberId.toString(), projectedHours);
      assignedCount++;
      results.push({
        taskId,
        taskTitle: task.title,
        memberId,
        memberName,
        status: "assigned",
        taskEffort,
        newWorkload: projectedHours,
      });
    }

    if (assignedCount > 0) {
      await recordProjectEvent({
        projectId: project._id,
        teamId: team._id,
        actorId: userId,
        actorName: req.user?.name || "Team Leader",
        eventType: "BULK_ASSIGNMENT_ACCEPTED",
        entityType: "task",
        entityId: project._id.toString(),
        title: `Bulk Assignment Accepted (${assignedCount} stories assigned)`,
        description: `${assignedCount} candidate stories assigned via Branch & Bound bulk solver by ${req.user?.name || "Team Leader"}. ${skippedCount} skipped, ${alreadyAssignedCount} already assigned.`,
        source: "daa_engine",
      });

      const io = req.app?.get("io");
      if (io) {
        io.to(`team:${team._id}`).emit("scrum:bulk_assignment_updated", {
          teamId: team._id.toString(),
          projectId: project._id.toString(),
          assignedCount,
          skippedCount,
        });
      }

      // Trigger Scrum health recalculation & risk scan
      computeScrumHealth(project._id).catch(() => null);
      scanScrumRisks(project._id).catch(() => null);
    }

    res.json({
      success: true,
      totalRequested: assignments.length,
      assignedCount,
      skippedCount,
      alreadyAssignedCount,
      failedCount,
      results,
      message: `Bulk assignment complete: ${assignedCount} assigned, ${skippedCount} skipped, ${alreadyAssignedCount} already assigned.`,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/capacityRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/** Registers 12 Scrum API route(s) on `router` (original relative order). */
export function register(router) {
  router.get("/capacity/:id([0-9a-fA-F]{24})", handleGetCapacity);

  router.get("/:projectId([0-9a-fA-F]{24})/capacity", handleGetCapacity);

  router.get("/capability/:id([0-9a-fA-F]{24})", handleGetCapacity);

  router.get("/:projectId([0-9a-fA-F]{24})/capability", handleGetCapacity);

  router.post("/capability/:id([0-9a-fA-F]{24})/assign", handleAcceptScrumAssignment);

  router.post("/:projectId([0-9a-fA-F]{24})/capability/assign", handleAcceptScrumAssignment);

  router.post("/assignment/accept", handleAcceptScrumAssignment);

  router.post("/:projectId([0-9a-fA-F]{24})/assignment/accept", handleAcceptScrumAssignment);

  router.post("/capability/:id([0-9a-fA-F]{24})/bulk-assign", handleBulkAcceptScrumAssignments);

  router.post("/:projectId([0-9a-fA-F]{24})/capability/bulk-assign", handleBulkAcceptScrumAssignments);

  router.post("/assignment/bulk-accept", handleBulkAcceptScrumAssignments);

  router.post("/:projectId([0-9a-fA-F]{24})/assignment/bulk-accept", handleBulkAcceptScrumAssignments);
}
