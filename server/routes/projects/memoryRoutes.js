/**
 * routes/projects/memoryRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import { requireAuth } from "../../auth.js";
import Project from "../../models/Project.js";
import ProjectMemory from "../../models/ProjectMemory.js";
import { buildProjectBrainContext, serializeBrainForPrompt } from "../../services/projectBrain.js";
import { recordProjectEvent, getProjectEvents } from "../../services/eventService.js";
import { getProjectContext, getProjectContextSummary, getPersistentContext, getTemporaryContext, buildMemoryContextForPrompt } from "../../services/projectMemoryContext.js";
import { findProject } from "./shared.js";

/** Registers 15 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // ─────────────────────────────────────────────────────────────────────────────  
  // PROJECT CONTEXT  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── PATCH /api/projects/:projectId/context ────────────────────────────────────  
  // Update the embedded ProjectContext fields.  
  // Only the fields provided in the body are updated (partial update via $set).  
  router.patch("/projects/:projectId/context", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const CONTEXT_FIELDS = [  
        "problemStatement", "targetUsers", "goals", "constraints",  
        "expectedOutputs", "hardwareRequirements", "softwareRequirements",  
        "aiMlRequirements", "integrations", "deploymentRequirements",  
        "securityConsiderations", "budgetUsd", "estimatedDurationDays",  
        "preferredStack", "assumptions", "extractedBy", "extractionConfidence",  
      ];  
      const setOps = {};  
      for (const k of CONTEXT_FIELDS) {  
        if (req.body[k] !== undefined) setOps[`context.${k}`] = req.body[k];  
      }  
      if (!Object.keys(setOps).length) {  
        return res.status(400).json({ error: "No valid context fields to update." });  
      }  
    
      const updated = await Project.findByIdAndUpdate(  
        req.params.projectId,  
        { $set: setOps },  
        { returnDocument: "after", lean: true }  
      );  
      res.json(updated);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // =============================================================================  
  // NEXUSFLOW 3.0 — PHASE 17: PROJECT BRAIN RAG CONTEXT  
  // =============================================================================  
    
  // GET /api/projects/:projectId/brain  
  router.get("/projects/:projectId/brain", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const brain = await buildProjectBrainContext(projectId, req.user.id);  
      if (!brain) return res.status(404).json({ error: "project_not_found" });  
      const serialized = serializeBrainForPrompt(brain);  
      res.json({ brain, serialized });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // GET /api/projects/:projectId/events — Query project history & audit trail  
  router.get("/projects/:projectId/events", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    const project = await findProject(projectId, res, req.user);  
    if (!project) return;  
    const { limit, skip, eventType, entityType } = req.query;  
    try {  
      const result = await getProjectEvents(projectId, {  
        limit: limit ? parseInt(limit, 10) : 50,  
        skip: skip ? parseInt(skip, 10) : 0,  
        eventType,  
        entityType,  
      });  
      res.json(result);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // POST /api/projects/:projectId/events — Record manual or external project event  
  router.post("/projects/:projectId/events", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    const project = await findProject(projectId, res, req.user);  
    if (!project) return;  
    const { eventType, entityType, entityId, title, description, metadata } = req.body;  
    try {  
      const event = await recordProjectEvent({  
        projectId,  
        teamId: project.teamId,  
        actorId: req.user.id,  
        actorName: req.user.name,  
        eventType: eventType || "USER_ACTION",  
        entityType: entityType || "project",  
        entityId: entityId || "",  
        title: title || "User Event",  
        description: description || "",  
        metadata: metadata || {},  
        source: "user",  
      });  
      res.json({ event });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ─────────────────────────────────────────────────────────────────────────────  
  // V4 FIX 5 — PROJECT MEMORY ROUTES  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/memory/context — Full project memory context ──  
  router.get(  
    "/:projectId/memory/context",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const context = await getProjectContext(req.params.projectId);  
        if (!context) {  
          res.status(404).json({ error: "project_not_found" });  
          return;  
        }  
    
        res.json({ ok: true, context });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── GET /api/projects/:projectId/memory/summary — Memory summary ────────────────  
  router.get(  
    "/:projectId/memory/summary",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const summary = await getProjectContextSummary(req.params.projectId);  
        if (!summary) {  
          res.status(404).json({ error: "project_not_found" });  
          return;  
        }  
    
        res.json({ ok: true, summary });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── GET /api/projects/:projectId/memory/persistent — Persistent memory only ─────  
  router.get(  
    "/:projectId/memory/persistent",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const context = await getPersistentContext(req.params.projectId);  
        if (!context) {  
          res.status(404).json({ error: "project_not_found" });  
          return;  
        }  
    
        res.json({ ok: true, context });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── GET /api/projects/:projectId/memory/temporary — Temporary memory only ───────  
  router.get(  
    "/:projectId/memory/temporary",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const context = await getTemporaryContext(req.params.projectId);  
        if (!context) {  
          res.status(404).json({ error: "project_not_found" });  
          return;  
        }  
    
        res.json({ ok: true, context });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── GET /api/projects/:projectId/memory — List all memory entries ───────────────  
  router.get(  
    "/:projectId/memory",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const { category, scope, status } = req.query;  
        const filter = { projectId: req.params.projectId };  
        if (category) filter.category = category;  
        if (scope)   filter.scope   = scope;  
        if (status)  filter.status  = status;  
    
        const memories = await ProjectMemory.find(filter)  
          .sort({ createdAt: -1 })  
          .lean();  
    
        res.json({ ok: true, memories });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── POST /api/projects/:projectId/memory — Create memory entry ──────────────────  
  router.post(  
    "/:projectId/memory",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const { category, title, content, scope, source, confidence, tags, relatedEntityIds, evidence } = req.body;  
    
        if (!category || !title) {  
          res.status(400).json({ error: "category and title are required" });  
          return;  
        }  
    
        const memory = new ProjectMemory({  
          projectId:       req.params.projectId,  
          category,  
          title,  
          content:        content || "",  
          scope:          scope || "persistent",  
          source:         source || "manual",  
          confidence:     confidence ?? 1.0,  
          tags:           tags || [],  
          relatedEntityIds: relatedEntityIds || [],  
          evidence:       evidence || [],  
          createdBy:      req.user?._id || null,  
        });  
    
        await memory.save();  
    
        res.status(201).json({ ok: true, memory });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── PATCH /api/projects/:projectId/memory/:memoryId — Update memory entry ───────  
  router.patch(  
    "/:projectId/memory/:memoryId",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const memory = await ProjectMemory.findOne({  
          _id:       req.params.memoryId,  
          projectId: req.params.projectId,  
        });  
    
        if (!memory) {  
          res.status(404).json({ error: "memory_not_found" });  
          return;  
        }  
    
        const allowedFields = ["title", "content", "scope", "source", "confidence", "tags", "relatedEntityIds", "evidence", "lastVerifiedAt"];  
        for (const field of allowedFields) {  
          if (req.body[field] !== undefined) {  
            memory[field] = req.body[field];  
          }  
        }  
    
        await memory.save();  
        res.json({ ok: true, memory });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── DELETE /api/projects/:projectId/memory/:memoryId — Delete memory entry ──────  
  router.delete(  
    "/:projectId/memory/:memoryId",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const memory = await ProjectMemory.findOneAndDelete({  
          _id:       req.params.memoryId,  
          projectId: req.params.projectId,  
        });  
    
        if (!memory) {  
          res.status(404).json({ error: "memory_not_found" });  
          return;  
        }  
    
        res.json({ ok: true, deletedId: memory._id });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── POST /api/projects/:projectId/memory/:memoryId/archive — Archive memory ─────  
  router.post(  
    "/:projectId/memory/:memoryId/archive",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const memory = await ProjectMemory.findOne({  
          _id:       req.params.memoryId,  
          projectId: req.params.projectId,  
        });  
    
        if (!memory) {  
          res.status(404).json({ error: "memory_not_found" });  
          return;  
        }  
    
        memory.status = "archived";  
        await memory.save();  
    
        res.json({ ok: true, memory });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── POST /api/projects/:projectId/memory/:memoryId/restore — Restore archived memory ─  
  router.post(  
    "/:projectId/memory/:memoryId/restore",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const memory = await ProjectMemory.findOne({  
          _id:       req.params.memoryId,  
          projectId: req.params.projectId,  
        });  
    
        if (!memory) {  
          res.status(404).json({ error: "memory_not_found" });  
          return;  
        }  
    
        memory.status = "restored";  
        await memory.save();  
    
        res.json({ ok: true, memory });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // ── GET /api/projects/:projectId/memory/context/prompt — Build prompt context ────  
  router.get(  
    "/:projectId/memory/context/prompt",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
    
        const promptContext = await buildMemoryContextForPrompt(req.params.projectId);  
        res.json({ ok: true, promptContext });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );
}
