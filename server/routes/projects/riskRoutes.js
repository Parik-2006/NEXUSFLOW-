/**
 * routes/projects/riskRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import { requireAuth } from "../../auth.js";
import Risk from "../../models/Risk.js";
import { resolveProjectAndTeam } from "../../services/teamHealth.js";
import { scanProjectRisks } from "../../services/riskEngine.js";
import { broadcastRiskUpdate, broadcastHealthUpdate } from "../../socket/projectSyncHandlers.js";

/** Registers 3 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // =============================================================================  
  // NEXUSFLOW 3.0 — PHASE 13: RISK INTELLIGENCE ENGINE  
  // =============================================================================  
    
  // GET /api/projects/:projectId/risks  
  router.get("/projects/:projectId/risks", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    const { status = "open" } = req.query;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const { projectId: resolvedPid, teamId } = await resolveProjectAndTeam(projectId);  
      // Reconcile risks authoritatively from live task state before returning  
      await scanProjectRisks(projectId).catch(() => {});  
      const filter = { $or: [{ projectId: resolvedPid }, { teamId }, { projectId }] };  
      const allRisks = await Risk.find(filter).lean();  
      const counts = {  
        open: allRisks.filter((r) => r.status === "open").length,  
        acknowledged: allRisks.filter((r) => r.status === "acknowledged").length,  
        resolved: allRisks.filter((r) => r.status === "resolved").length,  
        all: allRisks.length,  
      };  
      const filteredRisks = status === "all" ? allRisks : allRisks.filter((r) => r.status === status);  
      filteredRisks.sort((a, b) => {  
        const sevOrder = { critical: 0, high: 1, medium: 2, low: 3 };  
        const sDiff = (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9);  
        if (sDiff !== 0) return sDiff;  
        return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();  
      });  
      res.json({ risks: filteredRisks, counts });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // POST /api/projects/:projectId/risks/scan  
  router.post("/projects/:projectId/risks/scan", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const { projectId: resolvedPid, teamId } = await resolveProjectAndTeam(projectId);  
      const risks = await scanProjectRisks(projectId);  
      const io = req.app.get("io");  
      if (io) {  
        broadcastRiskUpdate(io, resolvedPid, { action: "scan", risks });  
        broadcastRiskUpdate(io, projectId, { action: "scan", risks });  
        broadcastHealthUpdate(io, resolvedPid, { reason: "risk_scan" });  
        broadcastHealthUpdate(io, projectId, { reason: "risk_scan" });  
        if (teamId) {  
          io.to(`team:${teamId.toString()}`).emit("project:risk:updated", { action: "scan", risks });  
          io.to(`team:${teamId.toString()}`).emit("project:health:updated", { reason: "risk_scan" });  
        }  
      }  
      res.json({ risks, count: risks.length });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // PATCH /api/projects/:projectId/risks/:riskId  
  router.patch("/projects/:projectId/risks/:riskId", requireAuth, async (req, res) => {  
    const { projectId, riskId } = req.params;  
    const { status } = req.body;  
    if (!mongoose.isValidObjectId(projectId) || !mongoose.isValidObjectId(riskId)) {  
      return res.status(400).json({ error: "invalid_id" });  
    }  
    if (!["acknowledged", "resolved"].includes(status)) {  
      return res.status(400).json({ error: "status must be acknowledged or resolved" });  
    }  
    try {  
      const { projectId: resolvedPid, teamId } = await resolveProjectAndTeam(projectId);  
      const updates = { status };  
      if (status === "acknowledged") {  
        updates.acknowledgedBy = req.user.id || req.user._id;  
        updates.acknowledgedAt = new Date();  
      }  
      if (status === "resolved") {  
        updates.resolvedBy = req.user.id || req.user._id;  
        updates.resolvedAt = new Date();  
      }  
      const risk = await Risk.findOneAndUpdate(  
        { _id: riskId, $or: [{ projectId: resolvedPid }, { teamId }, { projectId }] },  
        { $set: updates },  
        { returnDocument: "after" }  
      );  
      if (!risk) return res.status(404).json({ error: "risk_not_found" });  
      const io = req.app.get("io");  
      if (io) {  
        broadcastRiskUpdate(io, resolvedPid, { action: "status_update", risk });  
        broadcastRiskUpdate(io, projectId, { action: "status_update", risk });  
        broadcastHealthUpdate(io, resolvedPid, { reason: "risk_status_updated" });  
        broadcastHealthUpdate(io, projectId, { reason: "risk_status_updated" });  
        if (teamId) {  
          io.to(`team:${teamId.toString()}`).emit("project:risk:updated", { action: "status_update", risk });  
          io.to(`team:${teamId.toString()}`).emit("project:health:updated", { reason: "risk_status_updated" });  
        }  
      }  
      res.json({ risk });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });
}
