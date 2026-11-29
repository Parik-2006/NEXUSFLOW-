/**
 * routes/projects/phaseGateRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import { requireAuth } from "../../auth.js";
import { evaluateProjectPhaseGate, advanceProjectPhase, overrideProjectPhaseGate, getWaterfallPhaseStates } from "../../services/phaseGateService.js";
import { handleProjectMutation } from "../../services/reactiveEngine.js";
import { findProject } from "./shared.js";

/** Registers 4 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // ── GET /api/projects/:projectId/waterfall/state ──────────────────────────────  
  // Authoritative Waterfall phase and sequential gate evaluation across all tabs.  
  router.get("/projects/:projectId/waterfall/state", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const state = await getWaterfallPhaseStates(project._id, project.teamId);  
      res.json({ success: true, ...state });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // =============================================================================  
  // NEXUSFLOW V4.0 — PROMPTS 14, 15, 17: PHASE GATES, CHANGE IMPACT, EVENTS  
  // =============================================================================  
    
  // GET /api/projects/:projectId/phase-gates — Evaluate current Waterfall phase gate  
  router.get("/projects/:projectId/phase-gates", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    const project = await findProject(projectId, res, req.user);  
    if (!project) return;  
    try {  
      const gate = await evaluateProjectPhaseGate(projectId);  
      res.json({ gate });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // POST /api/projects/:projectId/phase-gates/advance — Advance to next phase  
  router.post("/projects/:projectId/phase-gates/advance", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    const project = await findProject(projectId, res, req.user);  
    if (!project) return;  
    try {  
      const result = await advanceProjectPhase({  
        projectId,  
        teamId: project.teamId,  
        userId: req.user.id,  
        userName: req.user.name,  
      });  
      // Trigger reactive engine invalidation  
      await handleProjectMutation({  
        projectId,  
        teamId: project.teamId,  
        actorId: req.user.id,  
        actorName: req.user.name,  
        mutationType: "PHASE_ADVANCED",  
        entityId: result.toPhase,  
        payload: result,  
        io: req.app?.get("io") || null,  
      });  
      res.json({ success: true, ...result });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, blockers: e.blockers || [] });  
    }  
  });

  // POST /api/projects/:projectId/phase-gates/override — Leader override for blocked gate  
  router.post("/projects/:projectId/phase-gates/override", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    const project = await findProject(projectId, res, req.user);  
    if (!project) return;  
    const { phase, reason } = req.body;  
    try {  
      const result = await overrideProjectPhaseGate({  
        projectId,  
        teamId: project.teamId,  
        userId: req.user.id,  
        userName: req.user.name,  
        phase,  
        reason,  
      });  
      res.json({ success: true, ...result });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message });  
    }  
  });
}
