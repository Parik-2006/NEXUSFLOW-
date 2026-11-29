/**
 * routes/projects/healthRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import { requireAuth } from "../../auth.js";
import Project from "../../models/Project.js";
import LearningInsight from "../../models/LearningInsight.js";
import { computeTeamHealth, resolveProjectAndTeam } from "../../services/teamHealth.js";
import { computeUnifiedProjectHealth } from "../../services/unifiedProjectHealthService.js";
import { generateInsights } from "../../services/learningService.js";
import { broadcastHealthUpdate } from "../../socket/projectSyncHandlers.js";

/** Registers 6 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // =============================================================================  
  // NEXUSFLOW V4 — UNIFIED PROJECT HEALTH ENDPOINTS  
  // =============================================================================  
    
  // GET /api/projects/:projectId/project-health & /api/projects/:projectId/health  
  router.get(["/projects/:projectId/project-health", "/projects/:projectId/health"], requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const io = req.app.get("io");  
      const health = await computeUnifiedProjectHealth(projectId, io);  
      res.json(health);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // POST /api/projects/:projectId/project-health/refresh & /api/projects/:projectId/health/refresh  
  router.post(["/projects/:projectId/project-health/refresh", "/projects/:projectId/health/refresh"], requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const io = req.app.get("io");  
      const health = await computeUnifiedProjectHealth(projectId, io);  
      res.json(health);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // GET /api/projects/:projectId/team-health  
  router.get("/projects/:projectId/team-health", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const health = await computeTeamHealth(projectId);  
      res.json({ health });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // POST /api/projects/:projectId/team-health/refresh  
  router.post("/projects/:projectId/team-health/refresh", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const { projectId: resolvedPid } = await resolveProjectAndTeam(projectId);  
      const health = await computeTeamHealth(projectId);  
      const io = req.app.get("io");  
      if (io) {  
        broadcastHealthUpdate(io, resolvedPid, { health });  
        broadcastHealthUpdate(io, projectId, { health });  
      }  
      res.json({ health });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // =============================================================================  
  // NEXUSFLOW 3.0 — PHASE 16: LEARNING LOOP  
  // =============================================================================  
    
  // GET /api/projects/:projectId/insights  
  router.get("/projects/:projectId/insights", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const insights = await LearningInsight.find({ projectId, isStale: false }).sort({ confidence: -1 }).lean();  
      res.json({ insights });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // POST /api/projects/:projectId/insights/generate  
  router.post("/projects/:projectId/insights/generate", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const project = await Project.findById(projectId).lean();  
      if (!project) return res.status(404).json({ error: "project_not_found" });  
      const insights = await generateInsights(projectId, project.teamId);  
      res.json({ insights });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });
}
