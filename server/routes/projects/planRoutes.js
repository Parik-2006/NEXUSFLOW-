/**
 * routes/projects/planRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import { requireAuth } from "../../auth.js";
import { sanitizeExtractedDependencies } from "../../services/requirementReferenceService.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import ProjectMemory from "../../models/ProjectMemory.js";
import { sortRequirementsMergeSort, extractRequirementsFromArtifacts, generateWaterfallTasksFromPlan, recalculateProjectConflicts, calculateWaterfallReadiness } from "../../services/requirementService.js";
import { getWaterfallPhaseStates } from "../../services/phaseGateService.js";
import { findProject, findProjectDoc } from "./shared.js";

/** Registers 8 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // ─────────────────────────────────────────────────────────────────────────────  
  // V4 WATERFALL PLAN & REQUIREMENTS WORKSPACE  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/plan ─────────────────────────────────────────  
  // Fetch project plan data: uploaded artifacts, structured requirements, scope cards, and lifecycle.  
  router.get("/projects/:projectId/plan", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      // Backward-compatible lifecycle state resolution  
      if (!project.waterfallPlanLifecycle) {  
        project.waterfallPlanLifecycle = {  
          status: (project.artifacts?.length || 0) === 0 ? "ARTIFACTS_PENDING" : "ANALYSIS_PENDING",  
          planRevision: 1,  
          artifactAnalysisRevision: 0,  
          finalizedPlanRevision: 0,  
          taskGenerationRevision: 0,  
          documentReadinessConfirmed: false,  
          conflicts: [],  
          scope: { goals: [], deliverables: [], constraints: [] },  
        };  
      }  
    
      const lifecycle = project.waterfallPlanLifecycle;  
      const status = lifecycle.status || "ARTIFACTS_PENDING";  
      const executionUnlocked = ["PLAN_FINALIZED", "TASKS_GENERATED", "IN_EXECUTION", "COMPLETED"].includes(status);  
    
      const existingTasks = await Task.find({ project: project._id }).select("_id title status customFields phase").lean();  
      const taskByReqId = new Map();  
      for (const t of existingTasks) {  
        const customReq = t.customFields?.requirementId || (t.customFields instanceof Map ? t.customFields.get("requirementId") : null);  
        const titleMatch = t.title?.match(/^(?:FR-\d+|W-\d+|REQ-\d+)/)?.[0];  
        const matchKey = customReq || titleMatch;  
        if (matchKey) {  
          taskByReqId.set(matchKey, t);  
        }  
      }  
    
      const rawRequirements = sortRequirementsMergeSort(project.requirements || []);  
      const requirements = rawRequirements.map((r) => {  
        const rObj = typeof r.toObject === "function" ? r.toObject() : { ...r };  
        const linked = taskByReqId.get(rObj.reqId);  
        rObj.hasActiveTask = Boolean(linked);  
        rObj.linkedTaskId = linked ? linked._id : null;  
        rObj.linkedTaskStatus = linked ? linked.status : null;  
        return rObj;  
      });  
      const scope = lifecycle.scope || { goals: [], deliverables: [], constraints: [] };  
    
      // Format goals, deliverables, constraints for display  
      const goals = (scope.goals && scope.goals.length > 0)  
        ? scope.goals.map((g) => `${g.label}: ${g.description || g.label}`)  
        : (project.context?.goals || []);  
    
      const deliverables = (scope.deliverables && scope.deliverables.length > 0)  
        ? scope.deliverables.map((d) => `${d.label}: ${d.description || d.label}`)  
        : (project.context?.expectedOutputs || []);  
    
      const constraints = (scope.constraints && scope.constraints.length > 0)  
        ? scope.constraints.map((c) => `${c.label}: ${c.description || c.label}`)  
        : (project.context?.constraints || []);  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
    
      res.json({  
        success: true,  
        artifacts: project.artifacts || [],  
        requirements,  
        context: project.context || {},  
        goals,  
        constraints,  
        deliverables,  
        scope,  
        conflicts: lifecycle.conflicts || [],  
        waterfallPlanLifecycle: lifecycle,  
        readiness,  
        executionUnlocked,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/plan/extract ───────────────────────────────  
  // Extract requirements, goals, deliverables, constraints, and detect scope conflicts.  
  // Persists the extracted results to project memory and lifecycle state.  
  router.post("/projects/:projectId/plan/extract", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const artifacts = project.artifacts || [];  
      if (!artifacts || artifacts.length === 0) {  
        return res.status(400).json({  
          error: "Upload an SRS, specification, or project artifact before analyzing.",  
        });  
      }  
    
      const extracted = await extractRequirementsFromArtifacts({  
        artifacts,  
        projectTitle: project.title,  
        projectDescription: project.description || project.originalPrompt,  
        domain: project.domain || "General Software",  
        existingGoals: project.context?.goals || [],  
      });  
    
      if (!project.waterfallPlanLifecycle) {  
        project.waterfallPlanLifecycle = {};  
      }  
    
      const hasUnresolvedConflicts = (extracted.conflicts || []).some((c) => c.status === "unresolved");  
      project.waterfallPlanLifecycle.status = hasUnresolvedConflicts ? "PLAN_REVIEW_REQUIRED" : "AWAITING_FINALIZATION";  
      project.waterfallPlanLifecycle.artifactAnalysisRevision = (project.waterfallPlanLifecycle.artifactAnalysisRevision || 0) + 1;  
      project.waterfallPlanLifecycle.planRevision = (project.waterfallPlanLifecycle.planRevision || 0) + 1;  
      project.waterfallPlanLifecycle.conflicts = extracted.conflicts || [];  
      project.waterfallPlanLifecycle.scope = extracted.scope;  
    
      // Persist to context so Copilot and Project AI share authoritative ground truth  
      if (!project.context) project.context = {};  
      project.context.goals = extracted.scope.goals.map((g) => `${g.label}: ${g.description || g.label}`);  
      project.context.expectedOutputs = extracted.scope.deliverables.map((d) => `${d.label}: ${d.description || d.label}`);  
      project.context.constraints = extracted.scope.constraints.map((c) => `${c.label}: ${c.description || c.label}`);  
    
      // If project has no requirements, initialize with extracted items  
      if (!project.requirements || project.requirements.length === 0) {  
        // Phase 2: AI/document-extracted dependencies may only name requirements  
        // in the same extracted batch (no foreign or invented references).  
        project.requirements = sanitizeExtractedDependencies(extracted.requirements || []);  
      }  
    
      project.markModified("waterfallPlanLifecycle");  
      project.markModified("context");  
      project.markModified("requirements");  
      await project.save();  
    
      res.json({  
        success: true,  
        extracted,  
        scope: extracted.scope,  
        conflicts: extracted.conflicts,  
        lifecycle: project.waterfallPlanLifecycle,  
        message: "Artifacts analyzed and scope extracted successfully. Key Deliverables and Constraints populated.",  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/plan/scope ────────────────────────────────  
  // Update or edit extracted scope cards (goals, deliverables, constraints).  
  router.patch("/projects/:projectId/plan/scope", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { goals, deliverables, constraints } = req.body || {};  
      if (!project.waterfallPlanLifecycle) project.waterfallPlanLifecycle = {};  
      if (!project.waterfallPlanLifecycle.scope) project.waterfallPlanLifecycle.scope = {};  
    
      if (Array.isArray(goals)) project.waterfallPlanLifecycle.scope.goals = goals;  
      if (Array.isArray(deliverables)) project.waterfallPlanLifecycle.scope.deliverables = deliverables;  
      if (Array.isArray(constraints)) project.waterfallPlanLifecycle.scope.constraints = constraints;  
    
      // Synchronize to project.context  
      if (!project.context) project.context = {};  
      if (Array.isArray(goals)) project.context.goals = goals.map((g) => `${g.label}: ${g.description || g.label}`);  
      if (Array.isArray(deliverables)) project.context.expectedOutputs = deliverables.map((d) => `${d.label}: ${d.description || d.label}`);  
      if (Array.isArray(constraints)) project.context.constraints = constraints.map((c) => `${c.label}: ${c.description || c.label}`);  
    
      project.waterfallPlanLifecycle.planRevision = (project.waterfallPlanLifecycle.planRevision || 0) + 1;  
      project.markModified("waterfallPlanLifecycle");  
      project.markModified("context");  
      await project.save();  
    
      res.json({  
        success: true,  
        scope: project.waterfallPlanLifecycle.scope,  
        lifecycle: project.waterfallPlanLifecycle,  
        message: "Plan scope updated successfully.",  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/plan/conflicts/:conflictId ────────────────  
  // Resolve a scope conflict by selecting a resolution or entering a custom rationale.  
  router.patch("/projects/:projectId/plan/conflicts/:conflictId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { resolution, note = "", resolutionType = "custom_rationale" } = req.body || {};  
      if (!resolution || !String(resolution).trim()) {  
        return res.status(400).json({ error: "Resolution choice or documented rationale is required." });  
      }  
    
      let conflicts = project.waterfallPlanLifecycle?.conflicts || [];  
      let isScrumConflict = false;  
      let target = conflicts.find((c) => c.id === req.params.conflictId);  
    
      if (!target && project.scrumPlanLifecycle?.conflicts?.length) {  
        conflicts = project.scrumPlanLifecycle.conflicts;  
        target = conflicts.find((c) => c.id === req.params.conflictId);  
        if (target) isScrumConflict = true;  
      }  
    
      if (!target) return res.status(404).json({ error: "Conflict not found." });  
    
      const trimmedResolution = String(resolution).trim();  
      const resolutionNoteText = note ? String(note).trim() : `Resolved by ${req.user.name || "user"}: ${trimmedResolution}`;  
    
      target.status = "resolved";  
      target.selectedResolution = trimmedResolution;  
      target.resolutionNote = resolutionNoteText;  
      target.resolutionType = resolutionType;  
      target.resolvedAt = new Date();  
      target.resolvedBy = req.user._id;  
      target.resolvedByName = req.user.name || "Authorized Member";  
    
      if (!Array.isArray(target.history)) target.history = [];  
      target.history.push({  
        action: "resolved",  
        performedBy: req.user._id,  
        performedByName: req.user.name || "Authorized Member",  
        timestamp: new Date(),  
        notes: resolutionNoteText,  
      });  
    
      if (isScrumConflict) {  
        project.markModified("scrumPlanLifecycle");  
        await project.save();  
        const io = req.app.get("io");  
        if (io) {  
          io.to(`team:${project.teamId}`).emit("scrum:lifecycle:updated", {  
            projectId: project._id,  
            lifecycle: project.scrumPlanLifecycle,  
          });  
        }  
        return res.json({  
          success: true,  
          conflicts,  
          lifecycle: project.scrumPlanLifecycle,  
          message: "Scope contradiction resolved successfully.",  
        });  
      }  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
    
      // If all conflicts are resolved and readiness confirmed, move to awaiting finalization  
      if (readiness.details.conflictsResolved && project.waterfallPlanLifecycle.documentReadinessConfirmed) {  
        project.waterfallPlanLifecycle.status = "AWAITING_FINALIZATION";  
      }  
    
      project.markModified("waterfallPlanLifecycle");  
      await project.save();  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${project.teamId}`).emit("waterfall:lifecycle:updated", {  
          projectId: project._id,  
          lifecycle: project.waterfallPlanLifecycle,  
          readiness,  
        });  
      }  
    
      res.json({  
        success: true,  
        conflicts,  
        lifecycle: project.waterfallPlanLifecycle,  
        readiness,  
        message: "Scope contradiction resolved successfully.",  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/plan/conflicts/recalculate ─────────────────  
  // Force recalculation of scope conflicts against current artifacts and concept.  
  router.post("/projects/:projectId/plan/conflicts/recalculate", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      if (!project.waterfallPlanLifecycle) project.waterfallPlanLifecycle = {};  
    
      project.waterfallPlanLifecycle.conflicts = recalculateProjectConflicts({  
        project,  
        remainingArtifacts: project.artifacts,  
        user: req.user,  
        modificationType: "manual_recalculation",  
      });  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
      project.markModified("waterfallPlanLifecycle");  
      await project.save();  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${project.teamId}`).emit("waterfall:lifecycle:updated", {  
          projectId: project._id,  
          lifecycle: project.waterfallPlanLifecycle,  
          readiness,  
        });  
      }  
    
      res.json({  
        success: true,  
        conflicts: project.waterfallPlanLifecycle.conflicts,  
        lifecycle: project.waterfallPlanLifecycle,  
        readiness,  
        message: "Scope contradictions recalculated.",  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── GET /api/projects/:projectId/plan/readiness ──────────────────────────────  
  // Fetch authoritative finalization readiness state and remaining blockers.  
  router.get("/projects/:projectId/plan/readiness", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
      res.json({  
        success: true,  
        readiness,  
        lifecycle: project.waterfallPlanLifecycle || {},  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/plan/readiness ────────────────────────────  
  // Toggle explicit document readiness confirmation.  
  router.patch("/projects/:projectId/plan/readiness", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { confirmed = false } = req.body || {};  
      if (!project.waterfallPlanLifecycle) project.waterfallPlanLifecycle = {};  
    
      project.waterfallPlanLifecycle.documentReadinessConfirmed = Boolean(confirmed);  
      project.waterfallPlanLifecycle.readinessConfirmedAt = confirmed ? new Date() : null;  
      project.waterfallPlanLifecycle.readinessConfirmedBy = confirmed ? req.user._id : null;  
    
      const hasUnresolved = (project.waterfallPlanLifecycle.conflicts || []).some((c) => c.status === "unresolved");  
      if (confirmed && !hasUnresolved) {  
        project.waterfallPlanLifecycle.status = "AWAITING_FINALIZATION";  
      } else if (!confirmed) {  
        project.waterfallPlanLifecycle.status = "PLAN_REVIEW_REQUIRED";  
      }  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
      project.markModified("waterfallPlanLifecycle");  
      await project.save();  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${project.teamId}`).emit("waterfall:lifecycle:updated", {  
          projectId: project._id,  
          lifecycle: project.waterfallPlanLifecycle,  
          readiness,  
        });  
      }  
    
      res.json({  
        success: true,  
        lifecycle: project.waterfallPlanLifecycle,  
        readiness,  
        message: confirmed ? "Document readiness confirmed." : "Document readiness unconfirmed.",  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/plan/finalize ──────────────────────────────  
  // Finalize Waterfall Plan & Generate Tasks.  
  // Strictly validates document readiness, methodology, revisions, and unresolved conflicts.  
  router.post("/projects/:projectId/plan/finalize", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
      if (!readiness.isReady) {  
        return res.status(400).json({  
          error: `Cannot finalize Waterfall plan: ${readiness.blockers.join(" ")}`,  
          blockers: readiness.blockers,  
          readiness,  
        });  
      }  
    
      // Generate Waterfall tasks from finalized plan (idempotent reconciliation)  
      const generatedTasks = await generateWaterfallTasksFromPlan({  
        project,  
        teamId: project.teamId,  
        userId: req.user._id,  
      });  
    
      // Update Waterfall lifecycle state  
      project.waterfallPlanLifecycle.status = "IN_EXECUTION";  
      project.waterfallPlanLifecycle.finalizedAt = new Date();  
      project.waterfallPlanLifecycle.finalizedBy = req.user._id;  
      project.waterfallPlanLifecycle.finalizedPlanRevision = (project.waterfallPlanLifecycle.planRevision || 1);  
      project.waterfallPlanLifecycle.taskGenerationRevision = project.waterfallPlanLifecycle.finalizedPlanRevision;  
      project.waterfallPhase = "requirements"; // Activates Requirements phase first  
      project.taskCount = generatedTasks.length;  
    
      // Persist finalized plan context into ProjectMemory  
      try {  
        await ProjectMemory.create({  
          projectId: project._id,  
          title: `Finalized Waterfall Plan (Rev v${project.waterfallPlanLifecycle.finalizedPlanRevision})`,  
          content: `Finalized Waterfall plan with ${project.artifacts.length} approved artifacts, ${generatedTasks.length} generated tasks across 6 phases, and zero unresolved scope contradictions.`,  
          category: "IMPORTANT_ARTIFACT",  
          scope: "persistent",  
          source: "system",  
          createdBy: req.user._id,  
          tags: ["waterfall", "plan_finalized", `rev_${project.waterfallPlanLifecycle.finalizedPlanRevision}`],  
        });  
      } catch (memErr) {  
        console.warn("[ProjectMemory Sync] Plan memory warning:", memErr.message);  
      }  
    
      project.markModified("waterfallPlanLifecycle");  
      await project.save();  
    
      // Broadcast socket events for real-time unlock and tab synchronization  
      const io = req.app.get("io");  
      if (io) {  
        const wfState = await getWaterfallPhaseStates(project._id, project.teamId).catch(() => null);  
        io.to(`team:${project.teamId}`).emit("waterfall:plan:finalized", {  
          projectId: project._id,  
          lifecycle: project.waterfallPlanLifecycle,  
          waterfallState: wfState,  
          readiness: { isReady: true, blockers: [] },  
        });  
        io.to(`team:${project.teamId}`).emit("waterfall:phase:updated", wfState);  
        io.to(`team:${project.teamId}`).emit("waterfall:lifecycle:updated", {  
          projectId: project._id,  
          lifecycle: project.waterfallPlanLifecycle,  
          readiness: { isReady: true, blockers: [] },  
        });  
        io.to(`team:${project.teamId}`).emit("tasks:updated");  
        io.to(`team:${project.teamId}`).emit("project:updated", {  
          projectId: project._id,  
          taskCount: generatedTasks.length,  
        });  
      }  
    
      res.json({  
        success: true,  
        lifecycle: project.waterfallPlanLifecycle,  
        tasks: generatedTasks,  
        taskCount: generatedTasks.length,  
        readiness: { isReady: true, blockers: [] },  
        executionUnlocked: true,  
        message: "Waterfall plan finalized successfully! Tasks generated and Requirements phase activated.",  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });
}
