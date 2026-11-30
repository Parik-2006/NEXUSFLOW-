/**
 * routes/kanban/shared.js — NEXUSFLOW Phase 5 modularisation of routes/kanban.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */
import Project from "../../models/Project.js";
import Team from "../../models/Team.js";
import { ensureKanbanConfig } from "../../services/kanbanEngine.js";
import { getDefaultKanbanConfig } from "../../services/kanbanMethodologyService.js";
import { authorizeProjectAccess, initializeWorkspaceProject, findScopedTask, assertTasksInTeam, isTeamMember } from "../../services/accessControlService.js";
import { idEquals, isValidId } from "../../utils/identity.js";

/**
 * Helper: verify project / team access (Accepts Project ID OR Team ID)
 */
export async function verifyProjectAccess(req, res, targetId) {
  // Phase 1 (D-10): authenticate → resolve (read-only) → authorize → only then
  // (non-GET only) initialize. Unauthorized callers can no longer create a
  // project or flip a team's methodology.
  const id =
    targetId ||
    req.params.id ||
    req.params.projectId ||
    req.params.teamId ||
    req.body?.projectId ||
    req.body?.teamId;

  if (!id) {
    res.status(400).json({ error: "Target ID (Project or Team) is required" });
    return null;
  }

  const access = await authorizeProjectAccess(String(id), req.user, { allowTeamId: true, lean: false });
  if (access.error) {
    const status = access.status === 404 ? 404 : access.status;
    res.status(status).json({ error: status === 404 ? "Project or Workspace not found" : "Access denied: you are not a member of this workspace", code: access.code });
    return null;
  }

  let { project, team } = access;
  const isOwner = access.membership.isOwner;

  if (!project) {
    if (req.method === "GET") {
      res.status(409).json({ error: "Kanban workspace is not initialized yet.", code: "PROJECT_NOT_INITIALIZED" });
      return null;
    }
    if (team.methodology && team.methodology !== "KANBAN") {
      res.status(400).json({ error: `Workspace methodology is ${team.methodology}, not Kanban.` });
      return null;
    }
    ({ project } = await initializeWorkspaceProject(team, {
      methodology: "KANBAN",
      extra: { kanbanConfig: getDefaultKanbanConfig() },
    }));
  }

  // Ensure Kanban methodology config is hydrated (authorized callers only)
  if (!project.kanbanConfig || !project.kanbanConfig.workflowColumns) {
    await ensureKanbanConfig(project);
  }

  return { project, team, isOwner, userId: access.userId, membership: access.membership };
}

/** Phase 1 (D-3): load a task only inside the authorized workspace/project. */
export async function loadScopedTask(auth, taskId) {
  return findScopedTask(taskId, { teamId: auth.team._id, projectId: auth.project._id, lean: false });
}

/** Phase 1: dependency ids and assignee must stay inside the workspace. */
export async function validateTaskRefs(auth, { dependencies, assignedTo }) {
  if (dependencies !== undefined) {
    if (!Array.isArray(dependencies) || !(await assertTasksInTeam(dependencies, auth.team._id))) {
      return "Dependencies must reference tasks in this workspace.";
    }
  }
  if (assignedTo !== undefined && assignedTo !== null && assignedTo !== "") {
    const ok = isValidId(assignedTo) && (isTeamMember(auth.team, assignedTo) || (auth.team.members || []).some((m) => idEquals(m.userId, assignedTo)));
    if (!ok) return "Assignee must be a member of this workspace.";
  }
  return null;
}
