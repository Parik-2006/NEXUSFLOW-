/**
 * routes/projects/retrospectiveRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import { requireAuth } from "../../auth.js";
import Retrospective from "../../models/Retrospective.js";
import { resolveProjectAndTeam } from "../../services/teamHealth.js";
import { generateRetrospective } from "../../services/retrospectiveService.js";
import { broadcastRetrospectiveUpdate } from "../../socket/projectSyncHandlers.js";

/** Registers 4 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // =============================================================================  
  // NEXUSFLOW 3.0 — PHASE 15: AI SPRINT RETROSPECTIVE  
  // =============================================================================  
    
  // POST /api/projects/:projectId/retrospectives  
  router.post("/projects/:projectId/retrospectives", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    const { sprintName, period } = req.body;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    if (!sprintName) return res.status(400).json({ error: "sprintName is required" });  
    try {  
      const { project, team, projectId: resolvedPid, teamId } = await resolveProjectAndTeam(projectId);  
      const retro = await generateRetrospective({ projectId: resolvedPid, teamId, sprintName, period });  
      const io = req.app.get("io");  
      if (io) {  
        broadcastRetrospectiveUpdate(io, resolvedPid, { action: "create", retrospective: retro });  
        broadcastRetrospectiveUpdate(io, projectId, { action: "create", retrospective: retro });  
      }  
      res.status(201).json({ retrospective: retro });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // GET /api/projects/:projectId/retrospectives  
  router.get("/projects/:projectId/retrospectives", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const { projectId: resolvedPid, teamId } = await resolveProjectAndTeam(projectId);  
      const retros = await Retrospective.find({  
        $or: [{ projectId: resolvedPid }, { teamId }, { projectId }],  
      }).sort({ createdAt: -1 }).lean();  
      res.json({ retrospectives: retros });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // GET /api/projects/:projectId/retrospectives/:retroId  
  router.get("/projects/:projectId/retrospectives/:retroId", requireAuth, async (req, res) => {  
    const { projectId, retroId } = req.params;  
    if (!mongoose.isValidObjectId(projectId) || !mongoose.isValidObjectId(retroId)) {  
      return res.status(400).json({ error: "invalid_id" });  
    }  
    try {  
      const { projectId: resolvedPid, teamId } = await resolveProjectAndTeam(projectId);  
      const retro = await Retrospective.findOne({  
        _id: retroId,  
        $or: [{ projectId: resolvedPid }, { teamId }, { projectId }],  
      }).lean();  
      if (!retro) return res.status(404).json({ error: "retrospective_not_found" });  
      res.json({ retrospective: retro });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // PATCH /api/projects/:projectId/retrospectives/:retroId/acknowledge  
  router.patch("/projects/:projectId/retrospectives/:retroId/acknowledge", requireAuth, async (req, res) => {  
    const { projectId, retroId } = req.params;  
    if (!mongoose.isValidObjectId(projectId) || !mongoose.isValidObjectId(retroId)) {  
      return res.status(400).json({ error: "invalid_id" });  
    }  
    try {  
      const { projectId: resolvedPid, teamId } = await resolveProjectAndTeam(projectId);  
      const userId = req.user?.id || req.user?._id;  
      const retro = await Retrospective.findOneAndUpdate(  
        { _id: retroId, $or: [{ projectId: resolvedPid }, { teamId }, { projectId }] },  
        { $addToSet: { acknowledgedBy: userId } },  
        { returnDocument: "after" }  
      );  
      if (!retro) return res.status(404).json({ error: "retrospective_not_found" });  
      res.json({ retrospective: retro });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });
}
