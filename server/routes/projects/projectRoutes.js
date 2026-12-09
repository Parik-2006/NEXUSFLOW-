/**
 * routes/projects/projectRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import { requireAuth } from "../../auth.js";
import { authorizeProjectAccess, authorizeTeamAccess } from "../../services/accessControlService.js";
import { getAuthUserId } from "../../utils/identity.js";
import { archiveProject } from "../../services/lifecycleService.js";
import Project from "../../models/Project.js";
import Team from "../../models/Team.js";
import Task from "../../models/Task.js";
import Decision from "../../models/Decision.js";
import ResearchItem from "../../models/ResearchItem.js";
import Recommendation from "../../models/Recommendation.js";
import ArchitectureComponent from "../../models/ArchitectureComponent.js";
import Resource from "../../models/Resource.js";
import AIConversation from "../../models/AIConversation.js";
import { decomposeTasksWithContext } from "../../services/projectIntelligence.js";
import { getProjectToolRecommendations } from "../../services/projectToolsService.js";
import { isMethodologyAllowedForNewProjects, getMethodologyAvailability, getMethodologyRegistry, normalizeMethodologyId } from "../../config/methodologyAvailability.js";
import { selectMethodology } from "../../services/methodologyAdvisor.js";
import { getFacultyAssignedProjects } from "../../services/teacherReviewService.js";
import { findProject } from "./shared.js";

// ─────────────────────────────────────────────────────────────────────────────
// METHODOLOGY AVAILABILITY & PRODUCTION SAFETY (FIX 8)
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/methodologies & GET /api/methodologies/availability
const handleGetMethodologies = (req, res) => {
  const registry = getMethodologyRegistry();
  res.json({
    success: true,
    methodologies: Object.values(registry),
    registry,
  });
};

/** Registers 15 Project API route(s) on `router` (original relative order). */
export function register(router) {
  router.get("/methodologies", handleGetMethodologies);

  router.get("/methodologies/availability", handleGetMethodologies);

  // ─────────────────────────────────────────────────────────────────────────────  
  // PROJECT CRUD  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects ─────────────────────────────────────────────────────────  
  // List all projects strictly scoped to teams the authenticated user belongs to.  
  router.get("/projects", requireAuth, async (req, res) => {  
    try {  
      const userId = req.user?._id || req.user?.id;  
      // (identity: user id only)  
      const userName = req.user?.name?.trim();  
    
      const teamConditions = [];  
      if (userId && mongoose.isValidObjectId(userId)) {  
        teamConditions.push({ ownerId: userId });  
        teamConditions.push({ "members.userId": userId });  
      }  
      // Phase 1 (D-5): no display-name / email membership matching.  
    
      // Find all teams the user belongs to  
      const userTeams = await Team.find(teamConditions.length > 0 ? { $or: teamConditions } : { _id: null }).select("_id").lean();  
      const allowedTeamIds = userTeams.map((t) => t._id);  
    
      const filter = { teamId: { $in: allowedTeamIds } };  
      if (req.query.teamId && mongoose.isValidObjectId(req.query.teamId)) {  
        const requestedId = new mongoose.Types.ObjectId(req.query.teamId);  
        if (allowedTeamIds.some((id) => id.equals(requestedId))) {  
          filter.teamId = requestedId;  
        } else {  
          return res.json([]); // Not authorized for this team -> return empty  
        }  
      }  
    
      const projects = await Project.find(filter).sort({ createdAt: -1 }).lean();  
      res.json(projects);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects ────────────────────────────────────────────────────────  
  // Create a new project.  
  router.post("/projects", requireAuth, async (req, res) => {  
    try {  
      const {  
        teamId, title, description = "", originalPrompt = "",  
        domain = "", projectType = "", academicContext = "",  
        teamSize, sprintWeeks, context = {}, status = "ideation",  
        methodology = "WATERFALL",  
      } = req.body ?? {};  
    
      if (!teamId || !mongoose.isValidObjectId(teamId)) {  
        return res.status(400).json({ error: "teamId (valid ObjectId) is required." });  
      }  
      if (!title || !String(title).trim()) {  
        return res.status(400).json({ error: "Project title is required." });  
      }  
    
      // FIX A & B: Project description validation — minimum 1000 meaningful characters  
      const rawProjectDesc = description || originalPrompt || req.body?.projectDescription || "";  
      const projectDescTrimmed = String(rawProjectDesc || "").trim();  
      if (!projectDescTrimmed || projectDescTrimmed.length < 1000) {  
        return res.status(400).json({  
          error: "INVALID_DESCRIPTION",  
          message: "Project description must contain at least 1000 meaningful characters.",  
        });  
      }  
    
      // Phase 1: membership by immutable id only (no name/email, no ownerless bypass).  
      const teamAuth = await authorizeTeamAccess(teamId, req.user, { permission: "project:manage" });  
      if (teamAuth.error) {  
        if (teamAuth.status === 404) return res.status(404).json({ error: "team_not_found" });  
        return res.status(teamAuth.status).json({ error: teamAuth.error, code: teamAuth.code });  
      }  
      const team = teamAuth.team;  
    
      // SAFEGUARD B: Validate methodology input (missing -> WATERFALL, unknown -> null)  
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
    
      // Create the project document  
      const project = await Project.create({  
        teamId,  
        title:          String(title).trim(),  
        description:    String(description).trim(),  
        originalPrompt: String(originalPrompt).trim(),  
        domain:         String(domain).trim(),  
        projectType:    String(projectType).trim(),  
        academicContext: String(academicContext).trim(),  
        methodology:    normalizedMethodology,  
        teamSize:       teamSize  ? Number(teamSize)  : null,  
        sprintWeeks:    sprintWeeks ? Number(sprintWeeks) : null,  
        status,  
        context,  
      });  
    
      // If the team has no active project yet, point it to the new one.  
      // This is additive — we only set it if null, never overwrite an existing pointer.  
      if (!team.activeProjectId) {  
        await Team.updateOne({ _id: teamId }, { $set: { activeProjectId: project._id } });  
      }  
    
      res.status(201).json(project);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── GET /api/projects/:projectId ──────────────────────────────────────────────  
  // Fetch a single project with all its embedded context.  
  router.get("/projects/:projectId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
      res.json(project);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId ───────────────────────────────────────────  
  // Update top-level project fields. Does NOT touch embedded context (use /context).  
  router.patch("/projects/:projectId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const ALLOWED = [  
        "title", "description", "originalPrompt", "domain", "projectType",  
        "academicContext", "teamSize", "sprintWeeks", "status", "currentPhase",  
        "methodology",  
      ];  
      const update = {};  
      for (const k of ALLOWED) {  
        if (req.body[k] !== undefined) {  
          if (k === "methodology") {  
            const norm = normalizeMethodologyId(req.body[k]);  
            if (!norm) {  
              return res.status(400).json({  
                error: "INVALID_METHODOLOGY",  
                message: `Unknown or invalid methodology specified: "${req.body[k]}". Must be one of WATERFALL, CLASSIC, SCRUM, KANBAN, HYBRID.`,  
              });  
            }  
            if (!isMethodologyAllowedForNewProjects(norm)) {  
              const meta = getMethodologyAvailability(norm);  
              return res.status(403).json({  
                error: "METHODOLOGY_UNAVAILABLE",  
                message: `${meta?.name || norm} is currently in development and is not available in this environment.`,  
                methodology: norm,  
                status: meta?.status || "IN_PROGRESS",  
                reason: meta?.reason || "In development.",  
              });  
            }  
            update[k] = norm;  
          } else {  
            update[k] = req.body[k];  
          }  
        }  
      }  
      if (!Object.keys(update).length) {  
        return res.status(400).json({ error: "No valid fields to update." });  
      }  
    
      const updated = await Project.findByIdAndUpdate(  
        req.params.projectId,  
        { $set: update },  
        { returnDocument: "after", lean: true }  
      );  
    
      if (update.title && updated?.teamId) {  
        await Team.updateOne({ _id: updated.teamId }, { $set: { projectTitle: String(update.title).trim() } });  
      }  
    
      res.json(updated);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/methodology-select ─────────────────────────  
  // Dedicated endpoint to switch or select a project methodology safely.  
  router.post("/projects/:projectId/methodology-select", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const { methodology } = req.body || {};  
      const norm = normalizeMethodologyId(methodology);  
      if (!norm) {  
        return res.status(400).json({  
          error: "INVALID_METHODOLOGY",  
          message: `Unknown or invalid methodology specified: "${methodology}". Must be one of WATERFALL, CLASSIC, SCRUM, KANBAN, HYBRID.`,  
        });  
      }  
    
      if (!isMethodologyAllowedForNewProjects(norm)) {  
        const meta = getMethodologyAvailability(norm);  
        return res.status(403).json({  
          error: "METHODOLOGY_UNAVAILABLE",  
          message: `${meta?.name || norm} is currently in development and is not available in this environment.`,  
          methodology: norm,  
          status: meta?.status || "IN_PROGRESS",  
          reason: meta?.reason || "In development.",  
        });  
      }  
    
      const updated = await Project.findByIdAndUpdate(  
        req.params.projectId,  
        { $set: { methodology: norm } },  
        { returnDocument: "after", lean: true }  
      );  
    
      res.json({ success: true, project: updated });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── DELETE /api/projects/:projectId ──────────────────────────────────────────  
  // Delete a project and all associated sub-entities (Decisions, Research,  
  // Recommendations, Architecture, Resources, Conversations, Messages).  
  // Does NOT delete Tasks (Tasks remain with teamId; projectId is cleared).  
  // Does NOT delete the Team.  
  router.delete("/projects/:projectId", requireAuth, async (req, res) => {  
    try {  
      const { projectId } = req.params;  
      const project = await findProject(projectId, res);  
      if (!project) return;  
    
      // Phase 1 (D-9): owner/leader only, and the exact project title must be  
      // typed to confirm. Unauthorized requests are rejected before any write.  
      const delAuth = await authorizeProjectAccess(projectId, req.user, { permission: "project:delete", allowTeamId: false });  
      if (delAuth.error) {  
        return res.status(delAuth.status).json({ error: "Forbidden: Only the workspace owner or a leader can delete a project.", code: delAuth.code });  
      }  
      const confirmName = String(req.body?.confirmName ?? "").trim();  
      if (!confirmName || confirmName !== String(project.title || "").trim()) {  
        return res.status(400).json({ error: "Confirmation required: type the exact project title to delete it.", code: "CONFIRMATION_REQUIRED" });  
      }  
      // Phase 2 (Tasks 6/7): DELETE archives the project (recoverable). Its  
      // tasks are hidden from scheduling/counters; nothing is destroyed here.  
      const result = await archiveProject({ projectId, actorId: getAuthUserId(req.user) });  
      const io = req.app.get("io");  
      if (io && !result.alreadyArchived) {  
        io.to(`project:${projectId}`).emit("project:archived", { projectId, purgeAfter: result.purgeAfter });  
        io.to(`team:${project.teamId}`).emit("project:archived", { projectId, purgeAfter: result.purgeAfter });  
        io.in(`project:${projectId}`).socketsLeave(`project:${projectId}`);  
      }  
      res.json({ ok: true, archived: true, deletedProjectId: projectId, purgeAfter: result.purgeAfter ?? null });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ─────────────────────────────────────────────────────────────────────────────  
  // PROJECT TASKS  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/tasks ────────────────────────────────────────  
  // Fetch tasks that belong to this project, sorted by Greedy priority (DESC).  
  // Legacy tasks (projectId = null) are NOT included here; use /api/teams/:teamId/tasks  
  // for team-wide task listings.  
  router.get("/projects/:projectId/tasks", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const tasks = await Task.find({ projectId: req.params.projectId })  
        .sort({ priorityScore: -1, createdAt: 1 })  
        .lean();  
    
      res.json(tasks);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── GET /api/projects/:projectId/tools ────────────────────────────────────────  
  // Returns project-tailored APIs, developer tools, SDKs, and models.  
  // READ-ONLY / DECISION SUPPORT ONLY — DOES NOT CREATE TASKS OR MODIFY KANBAN.  
  router.get("/projects/:projectId/tools", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const tools = await getProjectToolRecommendations(project);  
      res.json({  
        success: true,  
        projectId: req.params.projectId,  
        tools,  
      });  
    } catch (e) {  
      console.error("[GET /projects/:id/tools] error:", e.message);  
      res.status(500).json({ error: "Failed to load project tools", code: "INTERNAL_ERROR" });  
    }  
  });

  // ─────────────────────────────────────────────────────────────────────────────  
  // PROJECT SUMMARY (convenient combined endpoint for dashboard)  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/summary ─────────────────────────────────────  
  // Returns project + counts of all sub-entities in one request.  
  // Used by the project dashboard to show progress overview without N queries.  
  router.get("/projects/:projectId/summary", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const pid = req.params.projectId;  
      const [  
        taskCount, doneTaskCount,  
        decisionCount, acceptedDecisionCount,  
        researchCount, appliedResearchCount,  
        recommendationCount, acceptedRecommendationCount,  
        componentCount,  
        resourceCount, integratedResourceCount,  
        conversationCount,  
      ] = await Promise.all([  
        Task.countDocuments({ projectId: pid }),  
        Task.countDocuments({ projectId: pid, status: "done" }),  
        Decision.countDocuments({ projectId: pid }),  
        Decision.countDocuments({ projectId: pid, status: "accepted" }),  
        ResearchItem.countDocuments({ projectId: pid }),  
        ResearchItem.countDocuments({ projectId: pid, status: "applied" }),  
        Recommendation.countDocuments({ projectId: pid }),  
        Recommendation.countDocuments({ projectId: pid, status: "accepted" }),  
        ArchitectureComponent.countDocuments({ projectId: pid }),  
        Resource.countDocuments({ projectId: pid }),  
        Resource.countDocuments({ projectId: pid, status: "integrated" }),  
        AIConversation.countDocuments({ projectId: pid }),  
      ]);  
    
      res.json({  
        project,  
        counts: {  
          tasks: { total: taskCount, done: doneTaskCount },  
          decisions: { total: decisionCount, accepted: acceptedDecisionCount },  
          research: { total: researchCount, applied: appliedResearchCount },  
          recommendations: { total: recommendationCount, accepted: acceptedRecommendationCount },  
          architectureComponents: componentCount,  
          resources: { total: resourceCount, integrated: integratedResourceCount },  
          conversations: conversationCount,  
        },  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ─────────────────────────────────────────────────────────────────────────────  
  // PHASE 3: PROJECT-AWARE TASK DECOMPOSITION ENDPOINTS  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── POST /api/projects/:projectId/tasks/generate ─────────────────────────────  
  // Generates project tasks using Phase 2 Project Intelligence context (accepted  
  // decisions, architecture components, recommendations, research topics, team skills).  
  // Supports modes: "project", "related", "missing_phases", "subtasks", "architecture", "research".  
  // Also supports previewOnly: true for reviewing proposed tasks before persisting.  
  router.post("/projects/:projectId/tasks/generate", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { mode = "project", prompt = "", taskId, phase, previewOnly = false } = req.body ?? {};  
    
      const result = await decomposeTasksWithContext({  
        projectId: req.params.projectId,  
        teamId: project.teamId,  
        mode,  
        prompt,  
        taskId,  
        phase,  
        previewOnly: Boolean(previewOnly),  
        user: req.user,  
      });  
    
      res.json(result);  
    } catch (e) {  
      console.error("[POST /projects/:id/tasks/generate] error:", e.message);  
      res.status(500).json({ error: "Task decomposition failed", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/projects/:projectId/tasks/ai-suggest ───────────────────────────  
  // Project-aware AI autofill suggestion for the Create Task modal.  
  router.post("/projects/:projectId/tasks/ai-suggest", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { mode = "related", taskId } = req.body ?? {};  
    
      const result = await decomposeTasksWithContext({  
        projectId: req.params.projectId,  
        teamId: project.teamId,  
        mode,  
        taskId,  
        previewOnly: true,  
        user: req.user,  
      });  
    
      const candidate = result.tasks?.[0] || null;  
      if (!candidate) {  
        return res.status(404).json({ error: "No suggestion could be generated." });  
      }  
    
      const dueInDays = Math.max(2, Math.round((candidate.estimatedHours || 4) / 2));  
      const start = new Date();  
      const due = new Date(Date.now() + dueInDays * 86_400_000);  
      const reminder = new Date(due.getTime() - 86_400_000);  
      reminder.setHours(9, 0, 0, 0);  
    
      res.json({  
        task: {  
          title: candidate.title,  
          description: candidate.description,  
          category: candidate.category,  
          urgency: candidate.urgency,  
          impact: candidate.impact,  
          estimatedHours: candidate.estimatedHours,  
          businessValue: candidate.businessValue,  
          skillWeights: candidate.skillWeights,  
          startDate: start.toISOString(),  
          dueDate: due.toISOString(),  
          reminderAt: reminder.toISOString(),  
        },  
        explanation: {  
          mode,  
          reason: candidate.reason,  
          domain: result.contextHighlights?.domain,  
          acceptedDecisionsCount: result.contextHighlights?.acceptedDecisionsCount,  
        },  
      });  
    } catch (e) {  
      console.error("[POST /projects/:id/tasks/ai-suggest] error:", e.message);  
      res.status(500).json({ error: "AI suggestion failed", code: "INTERNAL_ERROR" });  
    }  
  });

  // POST /api/projects/:projectId/methodology-select  
  router.post(  
    "/projects/:projectId/methodology-select",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const { methodology } = req.body;  
        if (!methodology) return res.status(400).json({ error: "methodology is required" });  
        const norm = normalizeMethodologyId(methodology);  
        if (!isMethodologyAllowedForNewProjects(norm)) {  
          const meta = getMethodologyAvailability(norm);  
          return res.status(403).json({  
            error: "METHODOLOGY_UNAVAILABLE",  
            message: `${meta.name} is currently in development and is not available in this environment.`,  
            methodology: norm,  
            status: meta.status,  
            reason: meta.reason,  
          });  
        }  
        const userId = (req.user?._id || req.user?.id)?.toString();  
        const result = await selectMethodology(req.params.projectId, norm, userId, req.user?.name);  
        res.json(result);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/faculty/assigned-projects  
  router.get(  
    "/faculty/assigned-projects",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const userId = (req.user?._id || req.user?.id)?.toString();  
        const projects = await getFacultyAssignedProjects(userId);  
        res.json({ projects });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );
}
