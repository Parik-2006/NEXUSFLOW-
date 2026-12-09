/**
 * routes/teams/workspaceRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/teams.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Team from "../../models/Team.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import User from "../../models/User.js";
import { requireAuth } from "../../auth.js";
import { decomposeProject, mapCategoryOrTitleToWaterfallPhase } from "../../algorithms/projectDecomposer.js";
import { getWaterfallPhaseStates } from "../../services/phaseGateService.js";
import { sendTeamInvitation } from "../../services/invitationService.js";
import { isMethodologyAllowedForNewProjects, getMethodologyAvailability, normalizeMethodologyId } from "../../config/methodologyAvailability.js";
import { getScrumTaskQuery } from "../scrum.js";
import { hasPermission, classifyRoleLabel, initializeWorkspaceProject } from "../../services/accessControlService.js";
import { getAuthUserId, idEquals, isValidId } from "../../utils/identity.js";
import { logger } from "../../utils/logger.js";
import { archiveWorkspace } from "../../services/lifecycleService.js";
import { computeTeamTaskStats, buildDashboardSummary } from "../../services/taskStatsService.js";
import { resolveAuthUser, verifyTeamAccess, normalizeSkills, createSeededTasks, computeHealthScore } from "./shared.js";

/** Remove every live socket from a workspace's project rooms (archive/purge). */
async function revokeAllProjectRooms(io, teamId) {
  const projects = await Project.find({ teamId }).setOptions({ includeArchived: true }).select("_id").lean();
  for (const p of projects) io.in(`project:${p._id}`).socketsLeave(`project:${p._id}`);
  io.in(`project:${teamId}`).socketsLeave(`project:${teamId}`);
}

function clampInt(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function numOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Registers 10 Workspace (team) API route(s) on `router` (original relative order). */
export function register(router) {
  // ── GET /api/teams ────────────────────────────────────────────────────────────  
  // STRICT USER ISOLATION: Return ONLY teams where the user is owner or a member  
  router.get("/teams", requireAuth, async (req, res) => {  
    try {  
      const userId = getAuthUserId(req.user);  
      const filter = userId  
        ? { $or: [{ ownerId: userId }, { "members.userId": userId }] }  
        : { _id: null };  
      const teams = await Team.find(filter).sort({ updatedAt: -1 }).lean(); // archived hidden  
      // Phase 2 (D-18/D-35): authoritative counts from ONE scoped aggregation  
      // (replaces stored counters and the per-team N+1 queries; the old Scrum  
      // done-count query also lost its workspace scope via a duplicate $or).  
      const stats = await computeTeamTaskStats(teams);  
      for (const t of teams) {  
        if (!t.methodology) {  
          t.methodology = t.discoverySettings?.methodology || "WATERFALL";  
        }  
        const s = stats.get(String(t._id));  
        t.taskCount = s.total;  
        t.doneCount = s.done;  
        t.taskStats = s;  
      }  
      res.json(teams);  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/workspaceRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/dashboard/summary ───────────────────────────────────────────────  
  // Phase 2 (D-19): authoritative dashboard metrics for the caller's ACCESSIBLE,  
  // ACTIVE workspaces only (archived workspaces/projects/tasks excluded).  
  router.get("/dashboard/summary", requireAuth, async (req, res) => {  
    try {  
      const userId = getAuthUserId(req.user);  
      if (!userId) return res.status(401).json({ error: "Unauthorized" });  
      const teams = await Team.find({ $or: [{ ownerId: userId }, { "members.userId": userId }] }).lean();  
      res.json(await buildDashboardSummary(teams));  
    } catch (e) {  
      logger.error("dashboard:summary_failed", { reason: e.message });  
      res.status(500).json({ error: "Failed to load dashboard summary." });  
    }  
  });

  // ── GET /api/teams/:teamId ────────────────────────────────────────────────────  
  // Single team (with members) for the workspace / assignment board.  
  router.get("/teams/:teamId", requireAuth, async (req, res) => {  
    try {  
      const authCheck = await verifyTeamAccess(req.params.teamId, req.user);  
      if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });  
      const team = { ...authCheck.team };  
    
      // Dynamically resolve projectTitle and methodology from linked active Project if not explicitly populated  
      let resolvedProjectId = team.activeProjectId;  
      if (team.activeProjectId) {  
        const proj = await Project.findById(team.activeProjectId).select("title methodology").lean();  
        if (proj?.title && !team.projectTitle) team.projectTitle = proj.title;  
        if (proj?.methodology && !team.methodology) team.methodology = proj.methodology;  
      } else {  
        const proj = await Project.findOne({ teamId: team._id }).sort({ updatedAt: -1 }).select("title methodology").lean();  
        if (proj?.title && !team.projectTitle) team.projectTitle = proj.title;  
        if (proj?.methodology && !team.methodology) team.methodology = proj.methodology;  
        if (proj?._id) resolvedProjectId = proj._id;  
      }  
    
      if (!team.methodology && team.discoverySettings?.methodology) {  
        team.methodology = team.discoverySettings.methodology;  
      }  
      if (!team.methodology) {  
        team.methodology = "WATERFALL";  
      }  
    
      {  
        const s = (await computeTeamTaskStats([team])).get(String(team._id));  
        team.taskCount = s.total;  
        team.doneCount = s.done;  
        team.taskStats = s;  
      }  
      if (team.methodology === "SCRUM" || team.methodology === "Scrum") {  
        const scrumQuery = getScrumTaskQuery(resolvedProjectId, team._id);  
        team.backlogCount = await Task.countDocuments({  
          ...scrumQuery,  
          sprintId: null,  
        });  
        team.sprintTaskCount = await Task.countDocuments({  
          ...scrumQuery,  
          sprintId: { $ne: null },  
        });  
      }  
    
      res.json(team);  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/workspaceRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/teams ───────────────────────────────────────────────────────────  
  // Create a team. Body: { name, members?: [{ name, skills? }], tasks?: [{title,...}] }  
  // The creator is always added as the first member so they appear in the roster.  
  router.post("/teams", requireAuth, async (req, res) => {  
    try {  
      const {  
        name,  
        members = [],  
        invitations = [],  
        tasks = [],  
        projectTitle = "",  
        projectDescription = "",  
        domain = "General",  
        methodology = "WATERFALL",  
        deadline = null,  
        clientRequirements = "",  
        logo = "",  
        creatorImage = "",  
        role = "leader",  
      } = req.body ?? {};  
      if (!name || !name.trim()) return res.status(400).json({ error: "Team name is required." });  
    
      // FIX A & B: Backend validation — description must be at least 1000 meaningful characters  
      const rawDesc = projectDescription ?? req.body?.description ?? "";  
      const descriptionTrimmed = String(rawDesc || "").trim();  
      if (!descriptionTrimmed || descriptionTrimmed.length < 1000) {  
        return res.status(400).json({  
          error: "INVALID_DESCRIPTION",  
          message: "Project description must contain at least 1000 meaningful characters.",  
        });  
      }  
    
      const authUserId = getAuthUserId(req.user);  
      if (!authUserId) return res.status(401).json({ error: "Unauthorized" });  
      const creatorId = new mongoose.Types.ObjectId(authUserId);  
    
      // The creator is the owner (ownerId); the role label is informational.  
      const creatorRole = typeof role === "string" && role.trim() ? role.trim() : "leader";  
      const creator = {  
        userId: creatorId,  
        name: req.user?.name || req.user?.email || "You",  
        avatar: typeof creatorImage === "string" && creatorImage ? creatorImage : (req.user?.avatar || ""),  
        role: creatorRole,  
        skills: normalizeSkills(req.body.creatorSkills),  
      };  
    
      // Separate direct mock members (only if explicitly supplied without invitation flow, for legacy test compatibility)  
      // from teammates invited via email. Teammates with emails receive genuine Invitations!  
      // Phase 1 (D-8): a caller-supplied userId is NEVER trusted to attach a real  
      // account. If it belongs to a registered user, that user is invited  
      // (consent required); otherwise the entry becomes an unlinked planning  
      // placeholder with a fresh id that can never authenticate.  
      const extraMembers = [];  
      const consentInvites = [];  
      const directList = Array.isArray(members) ? members : [];  
      for (const m of directList) {  
        if (!m || !m.name?.trim()) continue;  
        if (m.userId && mongoose.isValidObjectId(m.userId)) {  
          if (idEquals(m.userId, authUserId)) continue; // creator already added  
          const realUser = await User.findById(m.userId).select("_id email").lean();  
          if (realUser) {  
            consentInvites.push({ email: realUser.email, role: m.role || "member" });  
            continue;  
          }  
          extraMembers.push({  
            userId: new mongoose.Types.ObjectId(),  
            name: m.name.trim(),  
            avatar: typeof m.avatar === "string" ? m.avatar : "",  
            role: classifyRoleLabel(m.role) === "member" ? (m.role || "member") : "member",  
            skills: normalizeSkills(m.skills),  
            placeholder: true,  
          });  
        }  
      }  
    
      // Build the starter backlog. When a project description exists we DECOMPOSE  
      // it into a grouped, professional backlog (Planning / Backend / Frontend / …)  
      // — the description is never copied verbatim. Explicit client `tasks` are  
      // only used as a fallback when no description is provided.  
      const desc = String(projectDescription).trim();  
      const generated = desc ? decomposeProject(String(projectTitle).trim(), desc) : [];  
      const sourceTasks = generated.length ? generated : (Array.isArray(tasks) ? tasks : []);  
    
      const seeds = sourceTasks  
        .filter((t) => t && t.title?.trim())  
        .map((t) => ({  
          title: t.title.trim(),  
          description: (t.description ?? "").trim(),  
          category: t.category ?? "General",  
          phase: t.phase || mapCategoryOrTitleToWaterfallPhase(t.category, t.title),  
          phaseIndex: typeof t.phaseIndex === "number" ? t.phaseIndex : 0,  
          urgency: clampInt(t.urgency, 1, 5, 2),  
          impact: clampInt(t.impact, 1, 5, 2),  
          businessValue: numOrNull(t.businessValue),  
          estimatedHours: numOrNull(t.estimatedHours),  
          priorityLabel: t.priorityLabel ?? null,  
        }));  
    
      // SAFEGUARD B: Validate methodology input  
      const normalizedMethodology = normalizeMethodologyId(methodology);  
      if (!normalizedMethodology) {  
        return res.status(400).json({  
          error: "INVALID_METHODOLOGY",  
          message: `Unknown or invalid methodology specified: "${methodology}". Must be one of WATERFALL, CLASSIC, SCRUM, KANBAN, HYBRID.`,  
        });  
      }  
    
      // SAFEGUARD A & C: Enforce production methodology availability  
      if (!isMethodologyAllowedForNewProjects(normalizedMethodology)) {  
        const meta = getMethodologyAvailability(normalizedMethodology);  
        return res.status(403).json({  
          error: "METHODOLOGY_UNAVAILABLE",  
          message: `${meta?.name || normalizedMethodology} is currently in development and is not available for new projects in this environment.`,  
          methodology: normalizedMethodology,  
          status: meta?.status || "IN_PROGRESS",  
          reason: meta?.reason || "In development.",  
        });  
      }  
    
      const team = await Team.create({  
        name: name.trim(),  
        ownerId: creatorId,  
        logo: typeof logo === "string" ? logo : "",  
        projectTitle: String(projectTitle).trim(),  
        projectDescription: String(projectDescription).trim(),  
        methodology: normalizedMethodology,  
        members: [creator, ...extraMembers],  
        aiGeneratedTasks: seeds,  
      });  
    
      const parsedDeadline = deadline ? new Date(deadline) : null;  
      const finalDeadline = parsedDeadline && !isNaN(parsedDeadline.getTime()) ? parsedDeadline : null;  
    
      const project = await Project.create({  
        teamId: team._id,  
        title: String(projectTitle).trim() || team.name,  
        description: String(projectDescription).trim(),  
        domain: String(domain).trim() || "General",  
        methodology: normalizedMethodology,  
        context: {  
          problemStatement: String(projectDescription).trim(),  
          goals: clientRequirements ? [String(clientRequirements).trim()] : [],  
          constraints: finalDeadline ? [`Deadline: ${finalDeadline.toISOString().split("T")[0]}`] : [],  
        },  
      });  
    
      await Team.updateOne(  
        { _id: team._id },  
        {  
          $set: {  
            activeProjectId: project._id,  
            "discoverySettings.domain": String(domain).trim() || "General",  
            "discoverySettings.methodology": normalizedMethodology,  
            "discoverySettings.deadline": finalDeadline,  
            "discoverySettings.expectations": String(clientRequirements).trim(),  
          },  
        }  
      );  
    
      // Create the initial AI/starter tasks (source = "ai") + wire phase deps for non-Waterfall / non-Scrum methodologies.  
      // For Waterfall, tasks are generated strictly from approved requirements and finalized plan in Project Setup & Plan.  
      // For Scrum, tasks are generated strictly through the authoritative planning pipeline (artifacts → suggestions → approved backlog).  
      if (seeds.length && normalizedMethodology !== "WATERFALL" && normalizedMethodology !== "SCRUM") {  
        const count = await createSeededTasks(team._id, seeds, project._id);  
        await Team.updateOne({ _id: team._id }, { $set: { taskCount: count } });  
      }  
    
      // Dispatch invitations for teammates added by email (from workflow creation)  
      const rawInvites = [  
        ...(Array.isArray(invitations) && invitations.length > 0  
          ? invitations  
          : Array.isArray(members)  
            ? members.filter((m) => m && m.email && !m.userId)  
            : []),  
        ...consentInvites,  
      ];  
    
      const invitationsSent = [];  
      const inviter = await resolveAuthUser(req.user);  
      if (inviter && rawInvites.length > 0) {  
        const io = req.app.get("io");  
        for (const item of rawInvites) {  
          const targetEmail = typeof item === "string" ? item : item.email;  
          const targetRole = typeof item === "object" && item.role ? item.role : "member";  
          if (targetEmail) {  
            const invResult = await sendTeamInvitation({  
              teamId: team._id,  
              inviter,  
              email: targetEmail,  
              role: targetRole,  
              io,  
            });  
            if (invResult.success && invResult.invitation) {  
              invitationsSent.push(invResult.invitation);  
            }  
          }  
        }  
      }  
    
      const fresh = await Team.findById(team._id).lean();  
      res.status(201).json({ ...fresh, invitationsSent });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/workspaceRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── PATCH /api/teams/:teamId ──────────────────────────────────────────────────  
  // Update team name / logo / title / description / settings. Additive, no breaking  
  // changes; persists instantly so all live views (which re-fetch the team) update.  
  router.patch("/teams/:teamId", requireAuth, async (req, res) => {  
    try {  
      const authCheck = await verifyTeamAccess(req.params.teamId, req.user, { permission: "team:update" });  
      if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error, code: authCheck.code });  
    
      const update = {};  
      const top = ["name", "logo", "projectTitle", "projectDescription"];  
      for (const k of top) if (req.body[k] !== undefined) update[k] = req.body[k];  
      if (update.name !== undefined && !String(update.name).trim())  
        return res.status(400).json({ error: "Team name cannot be empty." });  
      if (update.name !== undefined) update.name = String(update.name).trim();  
    
      if (req.body.settings && typeof req.body.settings === "object") {  
        const SET = ["sprintCapacity", "defaultReminder", "aiPreferences", "defaultPriority", "themeColor"];  
        for (const sk of SET) if (req.body.settings[sk] !== undefined) update[`settings.${sk}`] = req.body.settings[sk];  
      }  
      if (!Object.keys(update).length) return res.status(400).json({ error: "No valid fields to update." });  
    
      const team = await Team.findByIdAndUpdate(req.params.teamId, { $set: update }, { returnDocument: "after", lean: true });  
      if (!team) return res.status(404).json({ error: "team_not_found" });  
      res.json(team);  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/workspaceRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/teams/:teamId/initialize-project ────────────────────────────────  
  // Phase 1 (D-10): the ONLY place a missing workspace project is created for a  
  // legacy team. Authenticated + authorized member, explicit POST, idempotent and  
  // race-safe (see initializeWorkspaceProject). Methodology is taken from the  
  // team record, never from the caller.  
  router.post("/teams/:teamId/initialize-project", requireAuth, async (req, res) => {  
    try {  
      const { team, userId } = req.teamAccess;  
      if (!hasPermission(team, userId, "methodology:initialize")) {  
        return res.status(403).json({ error: "Forbidden", code: "INSUFFICIENT_ROLE" });  
      }  
      const methodology = normalizeMethodologyId(team.methodology) || undefined;  
      const { project, created } = await initializeWorkspaceProject(team, { methodology });  
      res.status(created ? 201 : 200).json({ success: true, created, projectId: project?._id, project });  
    } catch (e) {  
      res.status(500).json({ error: "Failed to initialize workspace project." });  
    }  
  });

  // ── POST /api/teams/:teamId/transfer-ownership ────────────────────────────────  
  // Phase 1: the ONLY way ownership changes. Owner-only; the new owner must be an  
  // existing, real (non-placeholder) member account. Atomic compare-and-set on  
  // ownerId so a workspace can never become ownerless or double-transferred.  
  router.post("/teams/:teamId/transfer-ownership", requireAuth, async (req, res) => {  
    try {  
      const { teamId } = req.params;  
      const { team, userId: callerId } = req.teamAccess;  
      if (!hasPermission(team, callerId, "ownership:transfer")) {  
        return res.status(403).json({ error: "Forbidden: Only the workspace owner can transfer ownership.", code: "INSUFFICIENT_ROLE" });  
      }  
      const newOwnerId = String(req.body?.newOwnerId || "");  
      if (!isValidId(newOwnerId) || idEquals(newOwnerId, callerId)) {  
        return res.status(400).json({ error: "A different existing member must be selected as the new owner." });  
      }  
      const target = (team.members || []).find((m) => idEquals(m.userId, newOwnerId));  
      if (!target || target.placeholder || !(await User.exists({ _id: newOwnerId }))) {  
        return res.status(400).json({ error: "The new owner must be a registered member of this workspace." });  
      }  
      const swapped = await Team.updateOne(  
        { _id: teamId, ownerId: callerId, "members.userId": newOwnerId },  
        { $set: { ownerId: newOwnerId } }  
      );  
      if (!swapped.modifiedCount) return res.status(409).json({ error: "Ownership changed concurrently; reload and retry." });  
    
      // Previous owner stays a member with leader access; new owner's label → leader.  
      await Team.updateOne(  
        { _id: teamId, "members.userId": { $ne: callerId } },  
        { $push: { members: { userId: callerId, name: req.user?.name || "Owner", role: "leader" } } }  
      );  
      await Team.updateOne(  
        { _id: teamId },  
        { $set: { "members.$[prev].role": "leader", "members.$[next].role": "leader" } },  
        { arrayFilters: [{ "prev.userId": new mongoose.Types.ObjectId(callerId) }, { "next.userId": new mongoose.Types.ObjectId(newOwnerId) }] }  
      );  
      logger.warn("security:ownership_transferred", { teamId, fromUserId: callerId, toUserId: newOwnerId });  
    
      const fresh = await Team.findById(teamId).lean();  
      const io = req.app.get("io");  
      if (io) io.to(`team:${teamId}`).emit("member:updated", { teamId, userId: newOwnerId, team: fresh });  
      res.json({ success: true, team: fresh });  
    } catch (e) {  
      res.status(500).json({ error: "Failed to transfer ownership." });  
    }  
  });

  // ── DELETE /api/teams/:teamId ─────────────────────────────────────────────────  
  // Remove a team and all of its owned data. STRICT: Only the team owner can delete.  
  //  
  // Cascade policy (kept in sync with the dashboard contract):  
  //   • Team record  
  //   • Tasks  
  //   • Invitations to the team  
  //   • Projects owned by the team  
  //   • Chat messages scoped to the team (team chat only)  
  //   • Risks / Retrospectives / Team Health / Learning Insights / Opinions  
  //   • Decision Feedback / Team Departures / GitHub Integrations  
  //   • Notifications that reference the team are NOT hard-deleted (so other  
  //     users keep an audit trail), but their teamId pointer is cleared.  
  //  
  // What is NEVER deleted by this route:  
  //   • The User profile(s) of any member (including the owner).  
  //   • Global chat (no teamId or unrelated teamId).  
  //   • Other teams / workspaces.  
  router.delete("/teams/:teamId", requireAuth, async (req, res) => {  
    try {  
      const { teamId } = req.params;  
      if (!mongoose.isValidObjectId(teamId)) {  
        return res.status(400).json({ error: "Invalid team ID." });  
      }  
    
      const team = await Team.findById(teamId);  
      if (!team) return res.status(404).json({ error: "team_not_found" });  
    
      // Authorize: must be the team's owner. Members cannot delete.  
      const authUser = await resolveAuthUser(req.user);  
      if (!authUser) {  
        return res.status(401).json({ error: "Unauthorized: Could not resolve your account." });  
      }  
      const userIdStr = authUser._id.toString();  
      if (!hasPermission(team, userIdStr, "team:delete")) {  
        return res.status(403).json({ error: "Forbidden: Only the workspace owner can delete this team.", code: "INSUFFICIENT_ROLE" });  
      }  
    
      // Phase 1 (D-9): deliberate confirmation — the exact workspace name must be  
      // supplied, so a stray/replayed request cannot wipe a workspace.  
      const confirmName = String(req.body?.confirmName ?? "").trim();  
      if (!confirmName || confirmName !== String(team.name || "").trim()) {  
        return res.status(400).json({  
          error: "Confirmation required: type the exact workspace name to delete it.",  
          code: "CONFIRMATION_REQUIRED",  
        });  
      }  
      // Phase 2 (Tasks 6/7): DELETE now ARCHIVES the workspace (recoverable for  
      // LIFECYCLE_RECOVERY_DAYS). Permanent, transactional deletion happens only  
      // via DELETE /api/trash/workspaces/:id or the opt-in expiry job.  
      const result = await archiveWorkspace({ teamId, actorId: userIdStr });  
    
      const io = req.app.get("io");  
      if (io && !result.alreadyArchived) {  
        io.to(`team:${teamId}`).emit("team:deleted", { teamId, archived: true, purgeAfter: result.purgeAfter });  
        io.in(`team:${teamId}`).socketsLeave([`team:${teamId}`, `chat:team:${teamId}`]);  
        await revokeAllProjectRooms(io, teamId);  
      }  
    
      res.json({  
        ok: true,  
        archived: true,  
        purgeAfter: result.purgeAfter ?? null,  
        message: "Workspace moved to Trash. It can be restored until the recovery window ends.",  
      });  
    } catch (e) {  
      console.error("[DELETE /teams/:teamId] error:", e.message);  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/teams/:teamId/health ─────────────────────────────────────────────  
  // Deterministic Workspace Health Score (0–100) with an explainable breakdown.  
  router.get("/teams/:teamId/health", requireAuth, async (req, res) => {  
    try {  
      const [tasks, team] = await Promise.all([  
        Task.find({ teamId: req.params.teamId }).lean(),  
        Team.findById(req.params.teamId).lean(),  
      ]);  
      res.json(computeHealthScore(tasks, team?.members ?? []));  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/workspaceRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/teams/:teamId/waterfall/state ────────────────────────────────────  
  router.get("/teams/:teamId/waterfall/state", requireAuth, async (req, res) => {  
    try {  
      const access = await verifyTeamAccess(req.params.teamId, req.user);  
      if (access.error) return res.status(access.status).json({ error: access.error });  
    
      const team = await Team.findById(req.params.teamId).select("activeProjectId").lean();  
      const state = await getWaterfallPhaseStates(team?.activeProjectId, req.params.teamId);  
      res.json({ success: true, ...state });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/workspaceRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });
}
