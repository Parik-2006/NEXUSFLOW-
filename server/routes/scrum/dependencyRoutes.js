/**
 * routes/scrum/dependencyRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Sprint from "../../models/Sprint.js";
import Task from "../../models/Task.js";
import { analyzeScrumDependencies, wouldCreateCycle } from "../../services/scrumDependencyEngine.js";
import { recordProjectEvent } from "../../services/eventService.js";
import { isValidId } from "../../utils/identity.js";
import { verifyProjectAccess, getScrumTaskQuery } from "./shared.js";
import { logger } from "../../utils/logger.js";

// ══════════════════════════════════════════════════════════════════════════════
// DEPENDENCIES
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/dependencies/:id or /api/scrum/:projectId/dependencies
 */
const handleGetDependencies = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const allTasks = await Task.find(getScrumTaskQuery(project._id, team._id)).lean();
    const sprints = await Sprint.find({ projectId: project._id }).sort({ sprintNumber: 1 }).lean();
    const sprintMap = new Map(sprints.map((s) => [s._id.toString(), s]));
    const activeSprint = sprints.find((s) => s.status === "ACTIVE" || s.status === "REVIEW") || sprints[0];
    const analysis = analyzeScrumDependencies(allTasks, activeSprint?._id?.toString());

    // Resolve human-readable prerequisite titles and sprint metadata for each task
    const taskMap = new Map(allTasks.map((t) => [t._id.toString(), t]));
    const memberMap = new Map((team.members || []).map((m) => [String(m.userId?._id || m.userId), m.name]));

    const formattedTasks = allTasks.map((t) => {
      const assignedName = t.assignedTo ? (memberMap.get(t.assignedTo.toString()) || "Member") : "Unassigned";
      const sRef = t.sprintId ? sprintMap.get(t.sprintId.toString()) : null;
      return {
        _id: t._id,
        id: t._id,
        title: t.title,
        status: t.scrumStatus || t.status || "BACKLOG",
        scrumStatus: t.scrumStatus || (t.sprintId ? "TODO" : "BACKLOG"),
        sprintId: t.sprintId || null,
        sprintName: sRef ? sRef.name : "Product Backlog (Unassigned)",
        storyPoints: t.storyPoints || 0,
        estimatedHours: t.estimatedHours || 0,
        priority: t.priorityScore || 50,
        priorityLabel: t.priorityLabel || null,
        assignedTo: t.assignedTo || null,
        assignedName,
        prerequisites: (t.dependencies || []).map((depId) => {
          const depStr = depId?.toString();
          const prereq = taskMap.get(depStr);
          return {
            id: depStr,
            title: prereq ? prereq.title : `Prerequisite (${depStr.slice(-4)})`,
          };
        }),
      };
    });

    const edges = [];
    allTasks.forEach((t) => {
      const targetId = t._id.toString();
      (t.dependencies || []).forEach((depId) => {
        const fromStr = depId?.toString();
        if (taskMap.has(fromStr)) {
          edges.push({ from: fromStr, to: targetId });
        }
      });
    });

    res.json({
      dependencies: analysis,
      nodes: allTasks.map((t) => {
        const sRef = t.sprintId ? sprintMap.get(t.sprintId.toString()) : null;
        return {
          id: t._id.toString(),
          title: t.title,
          status: (t.scrumStatus || t.status || "todo").toLowerCase().includes("done")
            ? "done"
            : (t.scrumStatus || t.status || "").toLowerCase().includes("prog")
            ? "in_progress"
            : "todo",
          sprintId: t.sprintId,
          sprintName: sRef ? sRef.name : null,
          priority: t.priorityScore || 50,
          priorityLabel: t.priorityLabel || null,
          estimatedHours: t.estimatedHours || 0,
          storyPoints: t.storyPoints || 0,
          assignee: t.assignedTo ? (memberMap.get(t.assignedTo.toString()) || "Member") : null,
          dependencies: (t.dependencies || []).map((d) => d.toString()),
        };
      }),
      edges,
      depCount: edges.length,
      criticalPath: analysis.criticalPath || [],
      crossSprintDependencies: analysis.crossSprintDependencies || [],
      tasks: formattedTasks,
      topoResult: {
        order: analysis.topologicalOrder || [],
        hasCycle: analysis.hasCycle || false,
      },
      algorithm: "Kahn's BFS Topological Sort",
      complexity: { time: "O(V + E)", space: "O(V + E)" },
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/dependencyRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST /api/scrum/dependencies/:id or /api/scrum/:projectId/dependencies
 * Add a dependency edge between two Scrum stories/tasks.
 */
const handleAddDependency = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const fromId = req.body.fromId || req.body.dependsOn || req.body.prerequisiteId;
    const toId = req.body.toId || req.body.taskId || req.body.dependentId;
    const type = req.body.type || "blocks";
    const notes = req.body.notes || "";

    if (!fromId || !toId) {
      return res.status(400).json({
        error: "MISSING_TASK_IDS",
        message: "Both prerequisite (from) and dependent (to) items are required.",
      });
    }

    if (String(fromId) === String(toId)) {
      return res.status(400).json({
        error: "self_dependency_not_allowed",
        message: "A story or task cannot depend on itself.",
      });
    }

    // Verify both tasks belong to this authorized project/team
    const allScrumTasks = await Task.find(getScrumTaskQuery(project._id, team._id)).lean();
    const fromTask = allScrumTasks.find((t) => t._id.toString() === String(fromId));
    const toTask = allScrumTasks.find((t) => t._id.toString() === String(toId));

    if (!fromTask || !toTask) {
      return res.status(404).json({
        error: "TASK_NOT_FOUND",
        message: "One or both selected tasks do not exist in this Scrum project.",
      });
    }

    // Check duplicate edge: does toTask already list fromId as dependency?
    if ((toTask.dependencies || []).some((d) => d.toString() === String(fromId))) {
      return res.status(409).json({
        error: "dependency_already_exists",
        message: "This dependency relationship already exists in the graph.",
      });
    }

    // Cycle detection check: adding fromId as prerequisite to toTask
    // (meaning fromId must finish before toId)
    // If toTask is already an ancestor of fromTask, adding this edge creates a cycle
    const createsCycle = wouldCreateCycle(allScrumTasks, String(toId), String(fromId));
    if (createsCycle) {
      return res.status(422).json({
        error: "cycle_detected",
        message: `Cycle detected — adding dependency "${fromTask.title}" → "${toTask.title}" would introduce a circular chain.`,
      });
    }

    // Persist dependency
    await Task.updateOne(
      { _id: toTask._id },
      { $addToSet: { dependencies: fromTask._id } } // counts derived (no $inc drift on re-adds)
    );

    const userId = req.user?._id?.toString() || req.user?.id?.toString();
    await recordProjectEvent({
      projectId: project._id.toString(),
      teamId: team._id.toString(),
      actorId: userId,
      actorName: req.user?.name || "User",
      eventType: "DEPENDENCY_ADDED",
      entityType: "task",
      entityId: toTask._id.toString(),
      title: `Dependency added: "${fromTask.title}" → "${toTask.title}"`,
      newValue: { fromId: fromTask._id, toId: toTask._id, type, notes },
      source: "user",
    });

    const io = req.app?.get("io");
    if (io) {
      io.to(`team:${team._id}`).emit("scrum:dependency_updated", {
        teamId: team._id.toString(),
        projectId: project._id.toString(),
        fromId: fromTask._id.toString(),
        toId: toTask._id.toString(),
      });
    }

    res.json({
      success: true,
      message: `Dependency added successfully: "${fromTask.title}" is now a prerequisite for "${toTask.title}".`,
      fromId: fromTask._id,
      toId: toTask._id,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/dependencyRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * DELETE /api/scrum/dependencies/:id or /api/scrum/:projectId/dependencies
 * Remove a dependency edge.
 */
const handleRemoveDependency = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const fromId = req.body.fromId || req.query.fromId || req.body.dependsOn;
    const toId = req.body.toId || req.query.toId || req.body.taskId;

    if (!fromId || !toId) {
      return res.status(400).json({ error: "MISSING_TASK_IDS", message: "Both fromId and toId are required." });
    }

    await Task.updateOne(
      { _id: toId, $or: [{ projectId: project._id }, { teamId: team._id }] },
      { $pull: { dependencies: fromId } }
    );

    res.json({
      success: true,
      message: "Dependency removed successfully.",
      fromId,
      toId,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/dependencyRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * POST check cycle
 */
const handleCheckCycle = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const fromId = String(req.body?.fromId || req.body?.dependsOn || "");
    const toId = String(req.body?.toId || req.body?.taskId || "");
    if (!isValidId(fromId) || !isValidId(toId)) {
      return res.status(400).json({ error: "fromId and toId must be valid task ids." });
    }
    if (fromId === toId) return res.json({ wouldCycle: true, reason: "self_dependency" });
    // Phase 2: tasks bound to the authorized workspace (and this project or none).
    const tasks = await Task.find({
      teamId: access.team._id,
      $or: [{ projectId: access.project._id }, { projectId: null }],
    }).lean();
    const ids = new Set(tasks.map((t) => String(t._id)));
    if (!ids.has(fromId) || !ids.has(toId)) {
      return res.status(404).json({ error: "Both tasks must belong to this project.", code: "TASK_NOT_IN_PROJECT" });
    }
    const wouldCycle = wouldCreateCycle(tasks, fromId, toId);
    res.json({ wouldCycle });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/dependencyRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/** Registers 9 Scrum API route(s) on `router` (original relative order). */
export function register(router) {
  router.get("/dependencies/:id([0-9a-fA-F]{24})", handleGetDependencies);

  router.get("/:projectId([0-9a-fA-F]{24})/dependencies", handleGetDependencies);

  router.post("/dependencies/:id([0-9a-fA-F]{24})", handleAddDependency);

  router.post("/:projectId([0-9a-fA-F]{24})/dependencies", handleAddDependency);

  router.delete("/dependencies/:id([0-9a-fA-F]{24})", handleRemoveDependency);

  router.delete("/:projectId([0-9a-fA-F]{24})/dependencies", handleRemoveDependency);

  router.post("/dependencies/check-cycle", handleCheckCycle);

  router.post("/dependencies/check-cycle/:id([0-9a-fA-F]{24})", handleCheckCycle);

  router.post("/:projectId([0-9a-fA-F]{24})/dependencies/check-cycle", handleCheckCycle);
}
