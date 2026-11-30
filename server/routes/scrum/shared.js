/**
 * routes/scrum/shared.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */
import mongoose from "mongoose";
import Sprint from "../../models/Sprint.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import Team from "../../models/Team.js";
import Retrospective from "../../models/Retrospective.js";
import { getActiveSprint } from "../../services/scrumEngine.js";
import { scorePlanningCandidates } from "../../services/scrumPriorityEngine.js";
import { suggestAllocation } from "../../services/scrumCapacityEngine.js";
import { buildDeterministicAnalysis } from "../../services/retrospectiveService.js";
import { authorizeProjectAccess, authorizeSprintAccess, initializeWorkspaceProject, findScopedTask } from "../../services/accessControlService.js";
import { idEquals } from "../../utils/identity.js";
import { logger } from "../../utils/logger.js";

// Phase 2 (Task 10): every :id / :projectId / :sprintId / :taskId route
// parameter is constrained to a 24-hex ObjectId, so static segments such as
// "check-cycle" can never be captured by a parameterized route
// (POST /dependencies/check-cycle was previously shadowed by /dependencies/:id).

// ── Helper: verify project / team access (Accepts Project ID OR Team ID) ───────
// Phase 1: delegates to the central, id-only, fail-closed access service.
// Resolution is read-only; a missing Scrum project is initialized ONLY on a
// non-GET request AFTER authorization (idempotent, race-safe). GET requests on
// an uninitialized workspace receive 409 PROJECT_NOT_INITIALIZED.
export async function verifyProjectAccess(req, res, targetId, { permission = "team:read" } = {}) {
  const id = targetId || req.params.id || req.params.projectId || req.params.teamId || req.body?.projectId || req.body?.teamId;
  if (!id) {
    res.status(400).json({ error: "Target ID (Project or Team) is required" });
    return null;
  }

  const access = await authorizeProjectAccess(String(id), req.user, { permission, allowTeamId: true, lean: false });
  if (access.error) {
    const status = access.status === 404 ? 404 : access.status;
    res.status(status).json({ error: status === 404 ? "Workspace or Project not found" : access.error, code: access.code });
    return null;
  }

  let { project, team } = access;

  // If no project exists for this team yet:
  if (!project) {
    const isSetup = req.path === "/setup" || req.url === "/setup";
    if (isSetup) {
      return { project: null, team, membership: access.membership, userId: access.userId };
    }
    if (team.methodology !== "SCRUM" && team.methodology !== "Scrum") {
      res.status(400).json({ error: `Workspace methodology is ${team.methodology || "unspecified"}, not Scrum.` });
      return null;
    }
    if (req.method === "GET") {
      res.status(409).json({ error: "Scrum workspace is not initialized yet.", code: "PROJECT_NOT_INITIALIZED" });
      return null;
    }
    ({ project } = await initializeWorkspaceProject(team, {
      methodology: "SCRUM",
      extra: {
        scrumConfig: {
          sprintDuration: 14,
          defaultCapacityPerMember: 30,
          estimationUnit: "both",
          definitionOfDone: ["Code complete", "Tests passing", "Code reviewed", "Documentation updated"],
        },
      },
    }));
  }

  return { project, team, membership: access.membership, userId: access.userId };
}

// ── Helper: Authoritative Scrum Task Query ───────────────────────────────────
// Ensures only genuine Scrum backlog items and sprint tasks are returned,
// strictly excluding generic Waterfall phase starter tasks.
export const SCRUM_TASK_STATUSES = [
  "BACKLOG",
  "TODO",
  "IN_PROGRESS",
  "IN_REVIEW",
  "DONE",
  "BLOCKED",
  "SELECTED_FOR_SPRINT",
  "CARRIED_OVER",
];

export function getScrumTaskQuery(projectId, teamId) {
  return {
    $or: [{ projectId }, { teamId }],
    $and: [
      {
        $or: [
          { scrumStatus: { $in: SCRUM_TASK_STATUSES } },
          { sprintId: { $ne: null } },
          { source: { $in: ["approved_suggestion", "user_story", "scrum_planning", "manual"] } },
          { userStory: { $exists: true, $ne: "" } },
        ],
      },
      { scrumStatus: { $ne: "CANCELLED" } },
      {
        $nor: [
          {
            scrumStatus: null,
            sprintId: null,
            phase: { $in: ["requirements", "design", "testing", "deployment", "maintenance"] },
            userStory: { $in: [null, ""] },
          },
        ],
      },
    ],
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// SPRINT PLANNING (DAA DETERMINISTIC ENGINE)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * POST /api/scrum/planning/candidates/:id or /api/scrum/:projectId/sprints/:sprintId/plan
 */
export const handlePlanningCandidates = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const capacityHours = Number(req.body.capacityHours) || 80;

    const backlog = await Task.find({
      $or: [{ projectId: project._id }, { teamId: team._id }],
      $and: [
        { $or: [{ sprintId: null }, { scrumStatus: "BACKLOG" }, { scrumStatus: "CARRIED_OVER" }] },
        { scrumStatus: { $nin: ["DONE", "CANCELLED"] } },
      ],
    }).lean();

    const teamSkills = [];
    team.members?.forEach((m) => {
      Object.entries(m.skills || {})
        .filter(([, v]) => (v || 0) >= 5)
        .forEach(([k]) => teamSkills.push(k));
    });

    const planning = scorePlanningCandidates(backlog, {
      totalCapacity: capacityHours,
      teamSkills,
    });

    res.json({
      candidates: planning.candidates || [],
      committed: planning.committed || [],
      remainingBacklog: planning.remainingBacklog || [],
      capacitySummary: planning.capacitySummary || {
        totalCapacityHours: capacityHours,
        allocatedHours: (planning.committed || []).reduce((sum, c) => sum + (c.estimatedHours || 0), 0),
        utilizationPct: 0,
      },
      recommendations: [
        `Recommended commitment fits comfortably within team capacity of ${capacityHours}h`,
        "Deterministic DAA ranking prioritizes high-value, unblocked critical path user stories",
      ],
      planning,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/shared.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * Phase 1 (D-3): authorize a sprint (via its own project) and verify that the
 * task belongs to the same workspace and project before any mutation.
 */
export async function authorizeSprintTaskOperation(req, res, sprintId, taskId) {
  const access = await authorizeSprintAccess(sprintId, req.user, { permission: "sprint:manage" });
  if (access.error) {
    res.status(access.status).json({ error: access.error, code: access.code });
    return null;
  }
  if (req.params.projectId && !idEquals(req.params.projectId, access.sprint.projectId) && !idEquals(req.params.projectId, access.team._id)) {
    res.status(403).json({ error: "Forbidden: Sprint does not belong to specified project", code: "SCOPE_MISMATCH" });
    return null;
  }
  const task = await findScopedTask(taskId, { teamId: access.team._id, projectId: access.sprint.projectId });
  if (!task) {
    res.status(404).json({ error: "Task not found in this workspace.", code: "NOT_FOUND" });
    return null;
  }
  return { ...access, task };
}

// ══════════════════════════════════════════════════════════════════════════════
// CAPACITY & TEAM
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/capacity/:id or /api/scrum/:projectId/capacity
 */
export const handleGetCapacity = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    const activeSprint = await getActiveSprint(project._id.toString());
    const sprintTasks = activeSprint
      ? await Task.find({ sprintId: activeSprint._id }).lean()
      : [];
    const backlogTasks = await Task.find({
      ...getScrumTaskQuery(project._id, team._id),
      sprintId: null,
    }).lean();

    const members = team.members || [];
    const totalCapacityHours = members.reduce((s, m) => s + (m.capacity || 40), 0);
    const totalCommittedHours = activeSprint
      ? sprintTasks.reduce((s, t) => s + (t.estimatedHours || 0), 0)
      : 0;
    const utilizationPct = totalCapacityHours > 0
      ? Math.round((totalCommittedHours / totalCapacityHours) * 100)
      : 0;

    const memberCards = members.map((m) => {
      const mId = (m.userId?._id || m.userId)?.toString();
      const mName = m.name || "";
      const memberSprintTasks = sprintTasks.filter(
        (t) => (t.assignedTo?._id || t.assignedTo)?.toString() === mId || (mName && t.assignedToName === mName)
      );
      const memberBacklogTasks = backlogTasks.filter(
        (t) => (t.assignedTo?._id || t.assignedTo)?.toString() === mId || (mName && t.assignedToName === mName)
      );
      const committedHours = memberSprintTasks.reduce((sum, t) => sum + (t.estimatedHours || 0), 0);
      const memberCapacity = m.capacity || 40;
      const memberUtilPct = memberCapacity > 0 ? Math.round((committedHours / memberCapacity) * 100) : 0;
      const isOverloaded = committedHours > memberCapacity;

      return {
        id: mId,
        userId: mId,
        name: m.name || "Developer",
        role: m.role || "Developer",
        capacityHours: memberCapacity,
        committedHours,
        allocatedHours: committedHours,
        utilizationPct: memberUtilPct,
        assignedTasksCount: memberSprintTasks.length,
        backlogAssignedCount: memberBacklogTasks.length,
        backlogAssignedHours: memberBacklogTasks.reduce((sum, t) => sum + (t.estimatedHours || 0), 0),
        overloaded: isOverloaded,
        skills: m.skills || {},
        verifiedSkills: Object.entries(m.skills || {})
          .filter(([, val]) => (val || 0) >= 5)
          .map(([k]) => k.toUpperCase()),
      };
    });

    // Authoritative skill gap detection: check real tasks against verified team skills
    const teamSkillSet = new Set();
    members.forEach((m) => {
      Object.entries(m.skills || {}).forEach(([k, v]) => {
        if ((v || 0) >= 5) teamSkillSet.add(k.toLowerCase());
      });
      if (Array.isArray(m.verifiedSkills)) {
        m.verifiedSkills.forEach((s) => teamSkillSet.add(String(s).toLowerCase()));
      }
    });

    const targetTasksForGaps = activeSprint && sprintTasks.length > 0 ? sprintTasks : backlogTasks;
    const skillGaps = [];
    const seenGaps = new Set();
    for (const t of targetTasksForGaps) {
      const reqSkills = Array.isArray(t.requiredSkills) ? [...t.requiredSkills] : [];
      if (reqSkills.length === 0 && t.skillWeights) {
        Object.entries(t.skillWeights).forEach(([sk, weight]) => {
          if ((weight || 0) >= 6) reqSkills.push(sk);
        });
      }
      for (const sk of reqSkills) {
        const normalized = sk.trim().toLowerCase();
        if (normalized && !teamSkillSet.has(normalized)) {
          const gapKey = `${normalized}:${t._id}`;
          if (!seenGaps.has(gapKey)) {
            seenGaps.add(gapKey);
            skillGaps.push({
              skill: sk.charAt(0).toUpperCase() + sk.slice(1),
              taskTitle: t.title || "Untitled Task",
              taskId: t._id,
              missingCapability: `No team member with verified ${sk} competency (level >= 5)`,
              basis: t.requiredSkills?.length ? "Explicit story requirement" : "Inferred skill demand",
              scope: activeSprint ? "Committed Sprint Work" : "Candidate Backlog Work",
              action: "Pair with experienced developer or update member skill profile",
            });
          }
        }
      }
    }

    // Branch & Bound balancing advisory
    const memberLoads = {};
    memberCards.forEach((m) => {
      memberLoads[m.userId] = m.committedHours;
    });

    const candidateTasks = activeSprint
      ? sprintTasks.filter((t) => !t.assignedTo)
      : backlogTasks.filter((t) => !t.assignedTo).slice(0, 15);

    const tasksToSolve = candidateTasks.length > 0
      ? candidateTasks
      : (activeSprint ? sprintTasks : backlogTasks).slice(0, 15);

    const rawSuggestions = suggestAllocation(tasksToSolve, members, { memberLoads });
    const balancingSuggestions = rawSuggestions.length > 0
      ? rawSuggestions.map((sug) => ({
          type: "ADVISORY",
          taskId: sug.taskId,
          taskTitle: sug.taskTitle,
          topCandidate: sug.topCandidate,
          message: sug.reason || `Suggest assigning "${sug.taskTitle}" (${sug.estimatedHours}h) to ${sug.topCandidate?.userName} (Score: ${sug.topCandidate?.totalScore}%)`,
        }))
      : [
          {
            type: "ADVISORY",
            message: activeSprint
              ? "All sprint tasks are assigned and within capacity."
              : "Team capacity is ready for sprint planning. Backlog items can be assigned upon sprint commitment.",
          },
        ];

    res.json({
      capacity: {
        totalCapacityHours,
        totalCommittedHours,
        utilizationPct,
        overloadCount: memberCards.filter((m) => m.overloaded).length,
        backlogHours: backlogTasks.reduce((s, t) => s + (t.estimatedHours || 0), 0),
        backlogStoryCount: backlogTasks.length,
        backlogStoryPoints: backlogTasks.reduce((s, t) => s + (t.storyPoints || 1), 0),
        activeSprintId: activeSprint?._id || null,
        activeSprintName: activeSprint?.name || null,
      },
      members: memberCards,
      skillGaps,
      balancingSuggestions,
      assignments: rawSuggestions,
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/shared.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// RETROSPECTIVE (CURRENT SPRINT LIVE ANALYSIS)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/scrum/retrospective/:id or /api/scrum/:projectId/retrospective
 */
export const handleGetRetrospective = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;

    const { project, team } = access;
    let targetSprint = null;
    const reqSprintId = req.query.sprintId || req.params.sprintId;

    if (reqSprintId && mongoose.isValidObjectId(reqSprintId)) {
      targetSprint = await Sprint.findOne({ _id: reqSprintId, projectId: project._id });
    }
    if (!targetSprint) {
      targetSprint = await getActiveSprint(project._id.toString());
    }
    if (!targetSprint) {
      targetSprint = await Sprint.findOne({ projectId: project._id }).sort({ sprintNumber: -1 });
    }

    if (!targetSprint) {
      return res.json({
        retrospective: {
          sprintName: "No Sprints Available",
          analysis: {
            whatWentWell: [],
            whatNeedsAttention: [],
            rootCauses: [],
            recommendations: [],
          },
          actionItems: [],
        },
        sprint: null,
        metrics: { completionRate: 0, velocityPoints: 0, blockedTasksCount: 0, carryingOverCount: 0 },
        noActiveSprint: true,
      });
    }

    // Task query isolated strictly to selected sprint
    const tasks = await Task.find({ sprintId: targetSprint._id }).lean();
    const completed = tasks.filter((t) => t.scrumStatus === "DONE" || t.status === "done");
    const blocked = tasks.filter((t) => t.scrumStatus === "BLOCKED" || t.status === "blocked");
    const inProgress = tasks.filter((t) => t.scrumStatus === "IN_PROGRESS" || t.status === "in_progress");
    const incomplete = tasks.filter((t) => t.scrumStatus !== "DONE" && t.status !== "done");

    const totalPoints = tasks.reduce((sum, t) => sum + (t.storyPoints || 0), 0);
    const completedPoints = completed.reduce((sum, t) => sum + (t.storyPoints || 0), 0);
    const completionRate = tasks.length > 0 ? Math.round((completed.length / tasks.length) * 100) : 0;

    // Check if an authoritative persisted retrospective exists for this specific sprint
    let retro = await Retrospective.findOne({ projectId: project._id, sprintId: targetSprint._id }).lean();

    // If no retrospective saved yet, produce a faithful, lifecycle-aware interim/draft view WITHOUT persisting fake records
    if (!retro) {
      const liveAnalysis = buildDeterministicAnalysis({
        sprint: targetSprint,
        tasks,
        team,
      });

      retro = {
        _id: null,
        projectId: project._id,
        teamId: team._id,
        sprintId: targetSprint._id,
        sprintNumber: targetSprint.sprintNumber,
        sprintName: targetSprint.name,
        period: { start: targetSprint.startDate, end: targetSprint.endDate || new Date() },
        taskStats: {
          total: tasks.length,
          completed: completed.length,
          inProgress: inProgress.length,
          blocked: blocked.length,
          completionRate,
        },
        analysis: liveAnalysis,
        actionItems: [],
        generatedBy: "live_observation",
        isSaved: false,
      };
    }

    res.json({
      retrospective: retro,
      sprint: {
        _id: targetSprint._id,
        name: targetSprint.name,
        sprintNumber: targetSprint.sprintNumber,
        status: targetSprint.status,
        goal: targetSprint.goal,
        startDate: targetSprint.startDate,
        endDate: targetSprint.endDate,
      },
      metrics: {
        completionRate,
        velocityPoints: completedPoints,
        totalStoryPoints: totalPoints,
        completedStoryPoints: completedPoints,
        blockedTasksCount: blocked.length,
        carryingOverCount: incomplete.length,
        totalTasks: tasks.length,
        completedTasks: completed.length,
        inProgressTasks: inProgress.length,
      },
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/shared.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};
