/**
 * routes/scrum/copilotRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Sprint from "../../models/Sprint.js";
import Task from "../../models/Task.js";
import ProjectMemory from "../../models/ProjectMemory.js";
import { getActiveSprint, calculateScrumHealth } from "../../services/scrumEngine.js";
import { analyzeScrumDependencies } from "../../services/scrumDependencyEngine.js";
import { verifyProjectAccess } from "./shared.js";
import { logger } from "../../utils/logger.js";

// ══════════════════════════════════════════════════════════════════════════════
// COPILOT CONTEXT
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/copilot/context/:id or /api/scrum/:projectId/copilot-context
 */
const handleGetCopilotContext = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const activeSprint = await getActiveSprint(project._id.toString());
    const allTasks = await Task.find({
      $or: [{ projectId: project._id }, { teamId: team._id }],
    }).lean();

    const sprintTasks = activeSprint
      ? allTasks.filter((t) => t.sprintId?.toString() === activeSprint._id.toString())
      : [];
    const sprints = await Sprint.find({ projectId: project._id }).sort({ sprintNumber: -1 }).limit(5).lean();
    const memories = await ProjectMemory.find({ projectId: project._id, status: "active" })
      .sort({ createdAt: -1 }).limit(20).lean();

    const health = calculateScrumHealth(activeSprint, allTasks, team);
    const deps = analyzeScrumDependencies(allTasks, activeSprint?._id?.toString());

    res.json({
      context: {
        methodology: "SCRUM",
        project: {
          title: project.title,
          description: project.description,
          domain: project.domain,
          status: project.status,
        },
        currentSprint: activeSprint ? {
          name: activeSprint.name,
          goal: activeSprint.goal,
          status: activeSprint.status,
          progress: sprintTasks.length > 0
            ? Math.round((sprintTasks.filter((t) => t.scrumStatus === "DONE").length / sprintTasks.length) * 100)
            : 0,
          remainingDays: activeSprint.endDate
            ? Math.max(0, Math.ceil((new Date(activeSprint.endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
            : null,
          blockedTasksCount: sprintTasks.filter((t) => t.scrumStatus === "BLOCKED").length,
        } : null,
        backlog: {
          totalCount: allTasks.filter((t) => !t.sprintId).length,
          readyCount: allTasks.filter((t) => !t.sprintId && t.userStory).length,
        },
        health: {
          score: health.healthScore,
          grade: health.grade,
          risks: health.riskFactors,
        },
        dependencies: {
          cycleCount: deps.hasCycle ? 1 : 0,
          crossSprintCount: deps.crossSprintDependencies?.length || 0,
        },
        velocityHistory: sprints.map((s) => ({
          name: s.name,
          status: s.status,
          completionRate: s.plannedTaskCount > 0 ? Math.round((s.completedTaskCount / s.plannedTaskCount) * 100) : 0,
        })),
        projectMemory: memories.map((m) => ({ category: m.category, title: m.title, content: m.content })),
        requirements: (project.requirements || []).slice(0, 10).map((r) => ({
          title: r.title, priority: r.priority, status: r.status,
        })),
      },
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/copilotRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/** Registers 2 Scrum API route(s) on `router` (original relative order). */
export function register(router) {
  router.get("/copilot/context/:id([0-9a-fA-F]{24})", handleGetCopilotContext);

  router.get("/:projectId([0-9a-fA-F]{24})/copilot-context", handleGetCopilotContext);
}
