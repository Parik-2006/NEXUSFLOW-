/**
 * routes/projects/artifactRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import { requireAuth } from "../../auth.js";
import ProjectMemory from "../../models/ProjectMemory.js";
import { recalculateProjectConflicts, calculateWaterfallReadiness } from "../../services/requirementService.js";
import { findProjectDoc } from "./shared.js";

/** Registers 5 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // ── POST /api/projects/:projectId/artifacts ──────────────────────────────────  
  // Upload or save project artifact (persistent or temporary).  
  router.post("/projects/:projectId/artifacts", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { name, artifactType = "document", content = "", scope = "persistent", summary = "" } = req.body || {};  
      if (!name || !String(name).trim()) {  
        return res.status(400).json({ error: "Artifact name is required" });  
      }  
      if (!content || !String(content).trim()) {  
        return res.status(400).json({ error: "Artifact content is required" });  
      }  
    
      const trimmedContent = String(content).trim();  
      const artifactScope = scope === "temporary" ? "temporary" : "persistent";  
      const newArtifactId = new mongoose.Types.ObjectId();  
    
      const newArtifact = {  
        _id: newArtifactId,  
        name: String(name).trim(),  
        artifactType,  
        content: trimmedContent,  
        scope: artifactScope,  
        fileSize: Buffer.byteLength(trimmedContent, "utf8"),  
        summary: String(summary || ""),  
        approvalStatus: "pending",  
        approvedAt: null,  
        approvedBy: null,  
        approvedByName: "",  
        uploadedAt: new Date(),  
      };  
    
      if (!project.waterfallPlanLifecycle) {  
        project.waterfallPlanLifecycle = { status: "ANALYSIS_PENDING" };  
      }  
    
      // Invalidate stale plan finalization if documents change  
      if (["PLAN_FINALIZED", "TASKS_GENERATED", "IN_EXECUTION"].includes(project.waterfallPlanLifecycle.status)) {  
        project.waterfallPlanLifecycle.documentReadinessConfirmed = false;  
        project.waterfallPlanLifecycle.status = "PLAN_REVIEW_REQUIRED";  
      } else {  
        project.waterfallPlanLifecycle.status = "ANALYSIS_PENDING";  
      }  
      project.waterfallPlanLifecycle.planRevision = (project.waterfallPlanLifecycle.planRevision || 0) + 1;  
    
      project.artifacts.push(newArtifact);  
    
      // If analysis was previously executed, recalculate conflicts with newly added artifact  
      if (project.waterfallPlanLifecycle.artifactAnalysisRevision > 0) {  
        project.waterfallPlanLifecycle.conflicts = recalculateProjectConflicts({  
          project,  
          remainingArtifacts: project.artifacts,  
          user: req.user,  
          modificationType: "artifact_added",  
        });  
      }  
    
      // If persistent scope, also sync with structured ProjectMemory as IMPORTANT_ARTIFACT  
      if (artifactScope === "persistent") {  
        try {  
          await ProjectMemory.create({  
            projectId: project._id,  
            title: String(name).trim().slice(0, 200),  
            content: trimmedContent.slice(0, 5000),  
            category: "IMPORTANT_ARTIFACT",  
            scope: "persistent",  
            source: "manual",  
            createdBy: (req.user?._id || req.user?.id) || null,  
            tags: ["artifact", artifactType, newArtifactId.toString()],  
            relatedEntityIds: [newArtifactId.toString()],  
          });  
        } catch (memErr) {  
          console.warn("[ProjectMemory Sync] Non-blocking warning:", memErr.message);  
        }  
      }  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
      project.markModified("artifacts");  
      project.markModified("waterfallPlanLifecycle");  
      await project.save();  
    
      const savedArtifact = project.artifacts[project.artifacts.length - 1];  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${project.teamId}`).emit("waterfall:lifecycle:updated", {  
          projectId: project._id,  
          lifecycle: project.waterfallPlanLifecycle,  
          readiness,  
        });  
      }  
    
      res.status(201).json({  
        success: true,  
        artifact: savedArtifact,  
        artifacts: project.artifacts,  
        conflicts: project.waterfallPlanLifecycle.conflicts || [],  
        lifecycle: project.waterfallPlanLifecycle,  
        readiness,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/artifacts/:artifactId ─────────────────────  
  // Update an existing uploaded artifact (name, content, type, scope).  
  router.patch("/projects/:projectId/artifacts/:artifactId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const artifactId = req.params.artifactId;  
      const { name, content, artifactType, scope, summary } = req.body || {};  
    
      const target = (project.artifacts || []).find(  
        (a) => a._id?.toString() === artifactId || a.id?.toString() === artifactId  
      );  
      if (!target) {  
        return res.status(404).json({ error: "Artifact not found" });  
      }  
    
      if (name !== undefined) {  
        if (!String(name).trim()) return res.status(400).json({ error: "Artifact name cannot be empty" });  
        target.name = String(name).trim();  
      }  
      if (content !== undefined) {  
        if (!String(content).trim()) return res.status(400).json({ error: "Artifact content cannot be empty" });  
        target.content = String(content).trim();  
        target.fileSize = Buffer.byteLength(target.content, "utf8");  
      }  
      if (artifactType !== undefined) target.artifactType = artifactType;  
      if (scope !== undefined) target.scope = scope === "temporary" ? "temporary" : "persistent";  
      if (summary !== undefined) target.summary = String(summary || "");  
    
      // Reset approval on edit because content/scope changed  
      target.approvalStatus = "pending";  
      target.approvedAt = null;  
      target.approvedBy = null;  
      target.approvedByName = "";  
    
      if (!project.waterfallPlanLifecycle) project.waterfallPlanLifecycle = {};  
      project.waterfallPlanLifecycle.documentReadinessConfirmed = false;  
      project.waterfallPlanLifecycle.planRevision = (project.waterfallPlanLifecycle.planRevision || 0) + 1;  
    
      // Update synced ProjectMemory if persistent  
      if (target.scope === "persistent") {  
        await ProjectMemory.findOneAndUpdate(  
          { projectId: project._id, $or: [{ relatedEntityIds: artifactId }, { tags: artifactId }] },  
          {  
            $set: {  
              title: target.name.slice(0, 200),  
              content: target.content.slice(0, 5000),  
              updatedAt: new Date(),  
            },  
          },  
          { upsert: false }  
        ).catch(() => {});  
      }  
    
      // Authoritative conflict recalculation against updated artifact text!  
      project.waterfallPlanLifecycle.conflicts = recalculateProjectConflicts({  
        project,  
        remainingArtifacts: project.artifacts,  
        user: req.user,  
        modificationType: "artifact_edited",  
      });  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
      project.markModified("artifacts");  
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
        message: "Artifact updated successfully.",  
        artifact: target,  
        artifacts: project.artifacts,  
        conflicts: project.waterfallPlanLifecycle.conflicts,  
        lifecycle: project.waterfallPlanLifecycle,  
        readiness,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/artifacts/:artifactId/approve ─────────────  
  // Approve an individual artifact.  
  router.patch("/projects/:projectId/artifacts/:artifactId/approve", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const artifactId = req.params.artifactId;  
      const target = (project.artifacts || []).find(  
        (a) => a._id?.toString() === artifactId || a.id?.toString() === artifactId  
      );  
      if (!target) {  
        return res.status(404).json({ error: "Artifact not found" });  
      }  
    
      target.approvalStatus = "approved";  
      target.approvedAt = new Date();  
      target.approvedBy = req.user?._id || req.user?.id;  
      target.approvedByName = req.user?.name || "Authorized Member";  
    
      project.markModified("artifacts");  
      project.markModified("waterfallPlanLifecycle");  
      await project.save();  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
    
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
        message: `Artifact "${target.name}" approved.`,  
        artifact: target,  
        artifacts: project.artifacts,  
        lifecycle: project.waterfallPlanLifecycle,  
        readiness,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/artifacts/approve-all ──────────────────────  
  // Bulk approve all remaining eligible non-deleted artifacts belonging to this project.  
  router.post("/projects/:projectId/artifacts/approve-all", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const artifacts = project.artifacts || [];  
      if (artifacts.length === 0) {  
        return res.status(400).json({ error: "No artifacts to approve." });  
      }  
    
      const now = new Date();  
      const approverId = req.user?._id || req.user?.id;  
      const approverName = req.user?.name || "Authorized Member";  
    
      let approvedNowCount = 0;  
      for (const a of artifacts) {  
        if (a.approvalStatus !== "approved") {  
          a.approvalStatus = "approved";  
          a.approvedAt = now;  
          a.approvedBy = approverId;  
          a.approvedByName = approverName;  
          approvedNowCount++;  
        } else if (!a.approvedAt) {  
          a.approvedAt = now;  
          a.approvedBy = approverId;  
          a.approvedByName = approverName;  
        }  
      }  
    
      project.markModified("artifacts");  
      project.markModified("waterfallPlanLifecycle");  
      await project.save();  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
    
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
        message: `Successfully approved ${artifacts.length} of ${artifacts.length} artifacts.`,  
        approvedCount: artifacts.length,  
        totalCount: artifacts.length,  
        newlyApprovedCount: approvedNowCount,  
        artifacts: project.artifacts,  
        lifecycle: project.waterfallPlanLifecycle,  
        readiness,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── DELETE /api/projects/:projectId/artifacts/:artifactId ────────────────────  
  // Remove an uploaded artifact.  
  router.delete("/projects/:projectId/artifacts/:artifactId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const artifactId = req.params.artifactId;  
      if (!artifactId) {  
        return res.status(400).json({ error: "artifactId is required" });  
      }  
    
      const artifactIndex = (project.artifacts || []).findIndex(  
        (a) => a._id?.toString() === artifactId || a.id?.toString() === artifactId  
      );  
    
      if (artifactIndex === -1) {  
        return res.status(404).json({ error: "Artifact not found" });  
      }  
    
      project.artifacts.splice(artifactIndex, 1);  
      project.markModified("artifacts");  
    
      // Remove any synced ProjectMemory record  
      await ProjectMemory.deleteMany({  
        projectId: project._id,  
        $or: [  
          { relatedEntityIds: artifactId },  
          { tags: artifactId },  
        ],  
      }).catch(() => {});  
    
      if (!project.waterfallPlanLifecycle) project.waterfallPlanLifecycle = {};  
      if (project.artifacts.length === 0) {  
        project.waterfallPlanLifecycle.status = "ARTIFACTS_PENDING";  
      } else {  
        project.waterfallPlanLifecycle.status = "PLAN_REVIEW_REQUIRED";  
      }  
      project.waterfallPlanLifecycle.documentReadinessConfirmed = false;  
      project.waterfallPlanLifecycle.planRevision = (project.waterfallPlanLifecycle.planRevision || 0) + 1;  
    
      // Authoritative conflict recalculation when artifact is deleted!  
      project.waterfallPlanLifecycle.conflicts = recalculateProjectConflicts({  
        project,  
        remainingArtifacts: project.artifacts,  
        user: req.user,  
        modificationType: "artifact_deleted",  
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
        message: "Artifact removed successfully.",  
        deletedArtifactId: artifactId,  
        artifacts: project.artifacts,  
        conflicts: project.waterfallPlanLifecycle.conflicts,  
        lifecycle: project.waterfallPlanLifecycle,  
        readiness,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });
}
