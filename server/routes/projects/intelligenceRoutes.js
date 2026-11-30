/**
 * routes/projects/intelligenceRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import { requireAuth } from "../../auth.js";
import Project from "../../models/Project.js";
import { buildProjectContext, analyzeProject } from "../../services/projectIntelligence.js";
import { simulateChangeImpact } from "../../services/changeImpactService.js";
import { generateRecommendation, recommendMethodology } from "../../services/methodologyAdvisor.js";
import { analyzeMethodologyDrift } from "../../services/methodologyDriftService.js";
import { getSimulationBaseline, runSimulation } from "../../services/simulationEngine.js";
import { getDigitalTwinState, getDigitalTwinDelta } from "../../services/digitalTwinService.js";
import { analyzeProjectProcess } from "../../services/processMiningEngine.js";
import { analyzeWorkflowConformance } from "../../services/workflowConformanceEngine.js";
import { evaluateDomainIntelligence, setProjectDomain } from "../../services/domainIntelligenceService.js";
import { resolveEnvironment } from "../../services/domainMethodologyResolver.js";
import { findProject } from "./shared.js";

/** Registers 16 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // ─────────────────────────────────────────────────────────────────────────────  
  // PHASE 2: PROJECT INTELLIGENCE & ADVISOR ENDPOINTS  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── POST /api/projects/:projectId/analyze ────────────────────────────────────  
  // Triggers structured AI / heuristic analysis of the project.  
  // Extracts domain, requirements, recommendations, decision candidates,  
  // research topics, and architecture components with duplicate prevention.  
  router.post("/projects/:projectId/analyze", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const result = await analyzeProject(req.params.projectId, req.body);  
      res.json(result);  
    } catch (e) {  
      console.error("[POST /projects/:id/analyze] error:", e.message);  
      res.status(500).json({ error: "Project analysis failed", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/projects/:projectId/intelligence ────────────────────────────────  
  // Returns aggregated project intelligence snapshot (context, accepted decisions,  
  // pending decisions, recommendations, architecture, research, risks, and task stats).  
  router.get("/projects/:projectId/intelligence", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const context = await buildProjectContext(req.params.projectId);  
      res.json({  
        success: true,  
        intelligence: context,  
      });  
    } catch (e) {  
      console.error("[GET /projects/:id/intelligence] error:", e.message);  
      res.status(500).json({ error: "Failed to load project intelligence", code: "INTERNAL_ERROR" });  
    }  
  });

  // POST /api/projects/:projectId/change-impact/simulate — Trace downstream impact  
  router.post("/projects/:projectId/change-impact/simulate", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    const project = await findProject(projectId, res, req.user);  
    if (!project) return;  
    const { changeType = "requirement_changed", entityId = "", payload = {} } = req.body;  
    try {  
      const impact = await simulateChangeImpact({  
        projectId,  
        changeType,  
        entityId,  
        payload,  
      });  
      res.json({ impact });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // GET /api/projects/:projectId/methodology-recommendation  
  router.get(  
    "/projects/:projectId/methodology-recommendation",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        // Pure deterministic recommendation — no DB mutation  
        const result = generateRecommendation(project, req.query);  
        res.json(result);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // POST /api/projects/:projectId/methodology-recommendation  
  router.post(  
    "/projects/:projectId/methodology-recommendation",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const userId = (req.user?._id || req.user?.id)?.toString();  
        const result = await recommendMethodology(req.params.projectId, req.body, userId, req.user?.name);  
        res.json(result);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/projects/:projectId/methodology-drift  
  router.get(  
    "/projects/:projectId/methodology-drift",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const result = await analyzeMethodologyDrift(req.params.projectId);  
        res.json(result);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // POST /api/projects/:projectId/methodology-drift/analyze  
  router.post(  
    "/projects/:projectId/methodology-drift/analyze",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const result = await analyzeMethodologyDrift(req.params.projectId);  
        res.json(result);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/projects/:projectId/simulation/baseline  
  router.get(  
    "/projects/:projectId/simulation/baseline",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const baseline = await getSimulationBaseline(req.params.projectId);  
        res.json(baseline);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // POST /api/projects/:projectId/simulation/run  
  router.post(  
    "/projects/:projectId/simulation/run",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const params = {  
          capacityChange: Number(req.body.capacityChange) || 0,  
          timelineCompression: Number(req.body.timelineCompression) || 0,  
          scopeShock: Number(req.body.scopeShock) || 0,  
          scopeShockHoursPerTask: Number(req.body.scopeShockHoursPerTask) || 8,  
          includeMonteCarlo: req.body.includeMonteCarlo !== false,  
          monteCarloIterations: Number(req.body.monteCarloIterations) || 500,  
        };  
        const result = await runSimulation(req.params.projectId, params);  
        res.json(result);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/projects/:projectId/digital-twin  
  router.get(  
    "/projects/:projectId/digital-twin",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const state = await getDigitalTwinState(req.params.projectId);  
        res.json(state);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/projects/:projectId/digital-twin/delta  
  router.get(  
    "/projects/:projectId/digital-twin/delta",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const delta = await getDigitalTwinDelta(req.params.projectId);  
        res.json(delta);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/projects/:projectId/process-mining  
  router.get(  
    "/projects/:projectId/process-mining",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const result = await analyzeProjectProcess(req.params.projectId, req.query);  
        res.json(result);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/projects/:projectId/workflow-conformance  
  router.get(  
    "/projects/:projectId/workflow-conformance",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const result = await analyzeWorkflowConformance(req.params.projectId, req.query);  
        res.json(result);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/projects/:projectId/domain-intelligence  
  router.get(  
    "/projects/:projectId/domain-intelligence",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const intelligence = await evaluateDomainIntelligence(req.params.projectId);  
        res.json(intelligence);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // PATCH /api/projects/:projectId/domain  
  router.patch(  
    "/projects/:projectId/domain",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const updated = await setProjectDomain(req.params.projectId, req.body);  
        res.json(updated);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/projects/:projectId/resolved-environment  
  router.get(  
    "/projects/:projectId/resolved-environment",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const resolved = resolveEnvironment({  
          domain: project.domain,  
          subdomain: project.subdomain,  
          methodology: project.methodology,  
          hybridConfig: project.hybridConfig,  
        });  
        res.json(resolved);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );
}
