/**
 * routes/projects/knowledgeRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import { requireAuth } from "../../auth.js";
import Team from "../../models/Team.js";
import ResearchItem from "../../models/ResearchItem.js";
import ArchitectureComponent from "../../models/ArchitectureComponent.js";
import Resource from "../../models/Resource.js";
import { discoverAcademicPapers } from "../../services/academicResearchService.js";
import { discoverProjectResources } from "../../services/resourceDiscoveryService.js";
import { findProject } from "./shared.js";

/** Registers 14 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // ─────────────────────────────────────────────────────────────────────────────  
  // RESEARCH ITEMS  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/research ─────────────────────────────────────  
  router.get("/projects/:projectId/research", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const filter = { projectId: req.params.projectId };  
      if (req.query.status) filter.status = req.query.status;  
      if (req.query.source) filter.source = req.query.source;  
    
      const items = await ResearchItem.find(filter).sort({ relevance: -1, createdAt: -1 }).lean();  
      res.json(items);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/research/discover ───────────────────────────  
  // Triggers real academic paper discovery from OpenAlex / Crossref.  
  // Strictly $0 cost, returns real academic papers with valid DOIs and OA PDFs.  
  router.post("/projects/:projectId/research/discover", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const papers = await discoverAcademicPapers(project);  
      res.json({  
        success: true,  
        count: papers.length,  
        papers,  
      });  
    } catch (e) {  
      console.error("[POST /projects/:id/research/discover] error:", e.message);  
      res.status(500).json({ error: "Failed to discover research papers", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/projects/:projectId/research ────────────────────────────────────  
  router.post("/projects/:projectId/research", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const { title, authors = [], url = "", source = "article", abstract = "",  
              topics = [], relevance = 3, notes = "", publishedAt,  
              status = "found" } = req.body ?? {};  
    
      if (!title || !String(title).trim()) {  
        return res.status(400).json({ error: "Research item title is required." });  
      }  
    
      const addedBy = mongoose.isValidObjectId(req.user?.id) ? req.user.id : null;  
      const doc = await ResearchItem.create({  
        projectId: req.params.projectId,  
        title: String(title).trim(),  
        authors, url, source, abstract, topics, relevance, notes,  
        publishedAt: publishedAt ? new Date(publishedAt) : null,  
        status, addedBy,  
      });  
      res.status(201).json(doc);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/research/:itemId ──────────────────────────  
  router.patch("/projects/:projectId/research/:itemId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const ALLOWED = [  
        "title", "authors", "url", "source", "abstract", "topics",  
        "relevance", "notes", "publishedAt", "status",  
      ];  
      const update = {};  
      for (const k of ALLOWED) if (req.body[k] !== undefined) update[k] = req.body[k];  
    
      const updated = await ResearchItem.findOneAndUpdate(  
        { _id: req.params.itemId, projectId: req.params.projectId },  
        { $set: update },  
        { returnDocument: "after", lean: true }  
      );  
      if (!updated) return res.status(404).json({ error: "Research item not found." });  
      res.json(updated);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── DELETE /api/projects/:projectId/research/:itemId ─────────────────────────  
  router.delete("/projects/:projectId/research/:itemId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const deleted = await ResearchItem.findOneAndDelete({  
        _id: req.params.itemId,  
        projectId: req.params.projectId,  
      });  
      if (!deleted) return res.status(404).json({ error: "Research item not found." });  
      res.json({ ok: true, deletedId: req.params.itemId });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ─────────────────────────────────────────────────────────────────────────────  
  // ARCHITECTURE COMPONENTS  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/architecture ─────────────────────────────────  
  router.get("/projects/:projectId/architecture", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const filter = { projectId: req.params.projectId };  
      if (req.query.componentType) filter.componentType = req.query.componentType;  
      if (req.query.status) filter.status = req.query.status;  
    
      const components = await ArchitectureComponent.find(filter).lean();  
      res.json(components);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/architecture ────────────────────────────────  
  router.post("/projects/:projectId/architecture", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const { componentType, name, description = "", technology = "",  
              supportingTools = [], dependsOn = [], relatedTaskIds = [],  
              configuration = {}, status = "planned" } = req.body ?? {};  
    
      if (!componentType) return res.status(400).json({ error: "componentType is required." });  
      if (!name || !String(name).trim()) return res.status(400).json({ error: "Component name is required." });  
    
      const doc = await ArchitectureComponent.create({  
        projectId: req.params.projectId,  
        componentType,  
        name: String(name).trim(),  
        description, technology, supportingTools, dependsOn,  
        relatedTaskIds, configuration, status,  
      });  
      res.status(201).json(doc);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/architecture/:compId ──────────────────────  
  router.patch("/projects/:projectId/architecture/:compId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const ALLOWED = [  
        "componentType", "name", "description", "technology",  
        "supportingTools", "dependsOn", "relatedTaskIds", "configuration", "status",  
      ];  
      const update = {};  
      for (const k of ALLOWED) if (req.body[k] !== undefined) update[k] = req.body[k];  
    
      const updated = await ArchitectureComponent.findOneAndUpdate(  
        { _id: req.params.compId, projectId: req.params.projectId },  
        { $set: update },  
        { returnDocument: "after", lean: true }  
      );  
      if (!updated) return res.status(404).json({ error: "Architecture component not found." });  
      res.json(updated);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── DELETE /api/projects/:projectId/architecture/:compId ─────────────────────  
  router.delete("/projects/:projectId/architecture/:compId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const deleted = await ArchitectureComponent.findOneAndDelete({  
        _id: req.params.compId,  
        projectId: req.params.projectId,  
      });  
      if (!deleted) return res.status(404).json({ error: "Architecture component not found." });  
      res.json({ ok: true, deletedId: req.params.compId });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ─────────────────────────────────────────────────────────────────────────────  
  // RESOURCES  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/resources ────────────────────────────────────  
  router.get("/projects/:projectId/resources", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const filter = { projectId: req.params.projectId };  
      if (req.query.resourceType) filter.resourceType = req.query.resourceType;  
      if (req.query.status) filter.status = req.query.status;  
    
      const resources = await Resource.find(filter).sort({ resourceType: 1, createdAt: -1 }).lean();  
      res.json(resources);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/resources ───────────────────────────────────  
  router.post("/projects/:projectId/resources", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const { resourceType, name, description = "", url = "",  
              accessType = "unknown", estimatedCostUsd, metadata = {},  
              status = "identified", relatedTaskId } = req.body ?? {};  
    
      if (!resourceType) return res.status(400).json({ error: "resourceType is required." });  
      if (!name || !String(name).trim()) return res.status(400).json({ error: "Resource name is required." });  
    
      const addedBy = mongoose.isValidObjectId(req.user?.id) ? req.user.id : null;  
      const doc = await Resource.create({  
        projectId: req.params.projectId,  
        resourceType,  
        name: String(name).trim(),  
        description, url, accessType,  
        estimatedCostUsd: estimatedCostUsd != null ? Number(estimatedCostUsd) : null,  
        metadata, status,  
        relatedTaskId: relatedTaskId && mongoose.isValidObjectId(relatedTaskId) ? relatedTaskId : null,  
        addedBy,  
      });  
      res.status(201).json(doc);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/resources/:resourceId ─────────────────────  
  router.patch("/projects/:projectId/resources/:resourceId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const ALLOWED = [  
        "resourceType", "name", "description", "url", "accessType",  
        "estimatedCostUsd", "metadata", "status", "relatedTaskId",  
      ];  
      const update = {};  
      for (const k of ALLOWED) if (req.body[k] !== undefined) update[k] = req.body[k];  
    
      const updated = await Resource.findOneAndUpdate(  
        { _id: req.params.resourceId, projectId: req.params.projectId },  
        { $set: update },  
        { returnDocument: "after", lean: true }  
      );  
      if (!updated) return res.status(404).json({ error: "Resource not found." });  
      res.json(updated);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── DELETE /api/projects/:projectId/resources/:resourceId ────────────────────  
  router.delete("/projects/:projectId/resources/:resourceId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const deleted = await Resource.findOneAndDelete({  
        _id: req.params.resourceId,  
        projectId: req.params.projectId,  
      });  
      if (!deleted) return res.status(404).json({ error: "Resource not found." });  
      res.json({ ok: true, deletedId: req.params.resourceId });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ─────────────────────────────────────────────────────────────────────────────  
  // NEXUSFLOW 3.0 — Fix 1: AI & Dataset Resources Discovery  
  // ─────────────────────────────────────────────────────────────────────────────  
  //  
  // RESOURCE DISCOVERY (recommendation only — no tasks, no downloads, no model  
  // training). Returns structured datasets and pretrained models that fit the  
  // project context. Uses OmniRoute ($0 policy). Falls back to a deterministic  
  // curated set when AI is unavailable.  
    
  router.post("/projects/:projectId/resources/discover", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const team = project.teamId  
        ? await Team.findById(project.teamId).lean()  
        : null;  
    
      const result = await discoverProjectResources({ project, team });  
    
      res.json({  
        success: true,  
        datasets: result.datasets,  
        models: result.models,  
        provider: result.provider,  
        tier: result.tier,  
        aiEnhanced: result.aiEnhanced,  
      });  
    } catch (e) {  
      console.error("[POST /projects/:id/resources/discover] error:", e.message);  
      res.status(500).json({ error: "Resource discovery failed", code: "INTERNAL_ERROR" });  
    }  
  });
}
