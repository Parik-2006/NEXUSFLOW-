/**
 * routes/projects/decisionRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import { requireAuth } from "../../auth.js";
import Project from "../../models/Project.js";
import Team from "../../models/Team.js";
import Decision from "../../models/Decision.js";
import Recommendation from "../../models/Recommendation.js";
import DecisionFeedback from "../../models/DecisionFeedback.js";
import Opinion from "../../models/Opinion.js";
import { broadcastDecisionUpdate, broadcastOpinionUpdate } from "../../socket/projectSyncHandlers.js";
import { findProject } from "./shared.js";

/** Registers 14 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // ─────────────────────────────────────────────────────────────────────────────  
  // DECISIONS  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/decisions ────────────────────────────────────  
  router.get("/projects/:projectId/decisions", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const filter = { projectId: req.params.projectId };  
      if (req.query.status) filter.status = req.query.status;  
      if (req.query.category) filter.category = req.query.category;  
    
      const decisions = await Decision.find(filter).sort({ createdAt: -1 }).lean();  
      res.json(decisions);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/decisions ───────────────────────────────────  
  router.post("/projects/:projectId/decisions", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const { title, decision, reasoning = "", alternativesConsidered = [],  
              selectedOption = "", category = "technology", source = "manual",  
              confidence, status = "proposed" } = req.body ?? {};  
    
      if (!title || !String(title).trim()) {  
        return res.status(400).json({ error: "Decision title is required." });  
      }  
      if (!decision || !String(decision).trim()) {  
        return res.status(400).json({ error: "Decision statement is required." });  
      }  
    
      const createdBy = mongoose.isValidObjectId(req.user?.id) ? req.user.id : null;  
      const doc = await Decision.create({  
        projectId: req.params.projectId,  
        title: String(title).trim(),  
        decision: String(decision).trim(),  
        reasoning, alternativesConsidered, selectedOption,  
        category, source, confidence: confidence ?? null,  
        status, createdBy,  
      });  
      res.status(201).json(doc);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/decisions/:decisionId ─────────────────────  
  router.patch("/projects/:projectId/decisions/:decisionId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const ALLOWED = [  
        "title", "decision", "reasoning", "alternativesConsidered",  
        "selectedOption", "category", "source", "confidence",  
        "status", "supersededBy", "rejectionReason",  
      ];  
      const update = {};  
      for (const k of ALLOWED) if (req.body[k] !== undefined) update[k] = req.body[k];  
    
      const updated = await Decision.findOneAndUpdate(  
        { _id: req.params.decisionId, projectId: req.params.projectId },  
        { $set: update },  
        { returnDocument: "after", lean: true }  
      );  
      if (!updated) return res.status(404).json({ error: "Decision not found." });  
      res.json(updated);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── DELETE /api/projects/:projectId/decisions/:decisionId ────────────────────  
  router.delete("/projects/:projectId/decisions/:decisionId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const deleted = await Decision.findOneAndDelete({  
        _id: req.params.decisionId,  
        projectId: req.params.projectId,  
      });  
      if (!deleted) return res.status(404).json({ error: "Decision not found." });  
      res.json({ ok: true, deletedId: req.params.decisionId });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ─────────────────────────────────────────────────────────────────────────────  
  // RECOMMENDATIONS  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/recommendations ─────────────────────────────  
  router.get("/projects/:projectId/recommendations", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const filter = { projectId: req.params.projectId };  
      if (req.query.status) filter.status = req.query.status;  
      if (req.query.recommendationType) filter.recommendationType = req.query.recommendationType;  
    
      const recs = await Recommendation.find(filter).sort({ createdAt: -1 }).lean();  
      res.json(recs);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/recommendations ────────────────────────────  
  router.post("/projects/:projectId/recommendations", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const { recommendationType = "technology", recommendedItem, category = "",  
              reason = "", confidence, source = "system", alternatives = [],  
              relatedTaskId, status = "pending" } = req.body ?? {};  
    
      if (!recommendedItem || !String(recommendedItem).trim()) {  
        return res.status(400).json({ error: "recommendedItem is required." });  
      }  
    
      const doc = await Recommendation.create({  
        projectId: req.params.projectId,  
        recommendationType,  
        recommendedItem: String(recommendedItem).trim(),  
        category, reason, confidence: confidence ?? null, source, alternatives,  
        relatedTaskId: relatedTaskId && mongoose.isValidObjectId(relatedTaskId) ? relatedTaskId : null,  
        status,  
      });  
      res.status(201).json(doc);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/recommendations/:recId ────────────────────  
  router.patch("/projects/:projectId/recommendations/:recId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const ALLOWED = [  
        "recommendationType", "recommendedItem", "category", "reason",  
        "confidence", "source", "alternatives", "relatedTaskId",  
        "status", "rejectionReason",  
      ];  
      const update = {};  
      for (const k of ALLOWED) if (req.body[k] !== undefined) update[k] = req.body[k];  
    
      const updated = await Recommendation.findOneAndUpdate(  
        { _id: req.params.recId, projectId: req.params.projectId },  
        { $set: update },  
        { returnDocument: "after", lean: true }  
      );  
      if (!updated) return res.status(404).json({ error: "Recommendation not found." });  
      res.json(updated);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── DELETE /api/projects/:projectId/recommendations/:recId ───────────────────  
  router.delete("/projects/:projectId/recommendations/:recId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const deleted = await Recommendation.findOneAndDelete({  
        _id: req.params.recId,  
        projectId: req.params.projectId,  
      });  
      if (!deleted) return res.status(404).json({ error: "Recommendation not found." });  
      res.json({ ok: true, deletedId: req.params.recId });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ─────────────────────────────────────────────────────────────────────────────  
  // NEXUSFLOW 3.0 — Fix 2: Decision Engine Feedback & Reliability Learning  
  // ─────────────────────────────────────────────────────────────────────────────  
  //  
  // Endpoints to persist Decision Engine feedback signals and compute historical  
  // reliability context for future AI explanations. DAA scores remain untouched.  
    
  router.post("/projects/:projectId/decision-feedback", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { feedback, decisionType, question, options, selected, score, factors, tradeoffs, risks, reason, comment, linkedDecisionId } = req.body ?? {};  
    
      if (!["helpful", "not_helpful", "saved"].includes(feedback)) {  
        return res.status(400).json({ error: "feedback must be 'helpful', 'not_helpful', or 'saved'." });  
      }  
    
      const userId = mongoose.isValidObjectId(req.user?.id) ? req.user.id : null;  
    
      const record = await DecisionFeedback.create({  
        projectId: req.params.projectId,  
        teamId: project.teamId,  
        userId,  
        feedback,  
        decisionType: ["technology", "task-priority", "sprint", "assignment"].includes(decisionType) ? decisionType : "technology",  
        question: typeof question === "string" ? question.slice(0, 500) : "",  
        options: Array.isArray(options) ? options.map((o) => String(o)).slice(0, 25) : [],  
        selected: typeof selected === "string" ? selected.slice(0, 250) : "",  
        score: Number.isFinite(score) ? score : null,  
        factors: factors ?? null,  
        tradeoffs: tradeoffs ?? null,  
        risks: risks ?? null,  
        reason: typeof reason === "string" ? reason.slice(0, 1000) : "",  
        comment: typeof comment === "string" ? comment.slice(0, 500) : "",  
        linkedDecisionId: mongoose.isValidObjectId(linkedDecisionId) ? linkedDecisionId : null,  
      });  
    
      res.json({ success: true, feedbackId: record._id });  
    } catch (e) {  
      console.error("[POST /projects/:id/decision-feedback] error:", e.message);  
      res.status(500).json({ error: "Failed to record decision feedback", code: "INTERNAL_ERROR" });  
    }  
  });

  router.get("/projects/:projectId/decision-feedback/summary", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const MIN_SAMPLES = 3; // avoid misleading percentages from tiny samples  
      const records = await DecisionFeedback.find({ projectId: req.params.projectId }).lean();  
      const total = records.length;  
    
      const helpful = records.filter((r) => r.feedback === "helpful").length;  
      const notHelpful = records.filter((r) => r.feedback === "not_helpful").length;  
      const saved = records.filter((r) => r.feedback === "saved").length;  
    
      const byCategory = {};  
      for (const r of records) {  
        const cat = r.decisionType || "technology";  
        if (!byCategory[cat]) byCategory[cat] = { helpful: 0, notHelpful: 0, saved: 0 };  
        if (r.feedback === "helpful") byCategory[cat].helpful += 1;  
        else if (r.feedback === "not_helpful") byCategory[cat].notHelpful += 1;  
        else if (r.feedback === "saved") byCategory[cat].saved += 1;  
      }  
    
      const summary = {  
        total,  
        helpful,  
        notHelpful,  
        saved,  
        minSamplesRequired: MIN_SAMPLES,  
        sufficientSamples: total >= MIN_SAMPLES,  
        helpfulPct: total > 0 ? Math.round((helpful / total) * 100) : null,  
        byCategory: Object.fromEntries(  
          Object.entries(byCategory).map(([k, v]) => {  
            const cTotal = v.helpful + v.notHelpful;  
            const helpfulRatio = cTotal > 0 ? Math.round((v.helpful / cTotal) * 100) : null;  
            return [k, { ...v, total: cTotal, helpfulPct: helpfulRatio }];  
          })  
        ),  
      };  
    
      res.json({ success: true, summary });  
    } catch (e) {  
      console.error("[GET /projects/:id/decision-feedback/summary] error:", e.message);  
      res.status(500).json({ error: "Failed to compute feedback summary", code: "INTERNAL_ERROR" });  
    }  
  });

  // =============================================================================  
  // NEXUSFLOW 3.0 — PHASE 14: OPINION + DECISION SYSTEM  
  // =============================================================================  
    
  // GET /api/projects/:projectId/opinions  
  router.get("/projects/:projectId/opinions", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    try {  
      const opinions = await Opinion.find({ projectId }).sort({ createdAt: -1 }).lean();  
      res.json({ opinions });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // POST /api/projects/:projectId/opinions  
  router.post("/projects/:projectId/opinions", requireAuth, async (req, res) => {  
    const { projectId } = req.params;  
    const { question, options, deadline } = req.body;  
    if (!mongoose.isValidObjectId(projectId)) return res.status(400).json({ error: "invalid_project_id" });  
    if (!question || !Array.isArray(options) || options.length < 2) {  
      return res.status(400).json({ error: "question and at least 2 options required" });  
    }  
    try {  
      const project = await Project.findById(projectId).lean();  
      if (!project) return res.status(404).json({ error: "project_not_found" });  
      const opinion = await Opinion.create({  
        projectId,  
        teamId: project.teamId,  
        createdBy: req.user.id,  
        question,  
        options,  
        deadline: deadline || null,  
      });  
      const io = req.app.get("io");  
      if (io) broadcastOpinionUpdate(io, projectId, { action: "create", opinion });  
      res.status(201).json({ opinion });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // POST /api/projects/:projectId/opinions/:opinionId/respond  
  router.post("/projects/:projectId/opinions/:opinionId/respond", requireAuth, async (req, res) => {  
    const { projectId, opinionId } = req.params;  
    const { option, reasoning } = req.body;  
    if (!mongoose.isValidObjectId(projectId) || !mongoose.isValidObjectId(opinionId)) {  
      return res.status(400).json({ error: "invalid_id" });  
    }  
    if (!option) return res.status(400).json({ error: "option is required" });  
    try {  
      const opinion = await Opinion.findOneAndUpdate(  
        { _id: opinionId, projectId, status: "open" },  
        {  
          $push: {  
            responses: {  
              userId: req.user.id,  
              userName: req.user.name || "Team Member",  
              option,  
              reasoning: reasoning || "",  
            },  
          },  
        },  
        { returnDocument: "after" }  
      );  
      if (!opinion) return res.status(404).json({ error: "opinion_not_found_or_closed" });  
      const io = req.app.get("io");  
      if (io) broadcastOpinionUpdate(io, projectId, { action: "response", opinionId });  
      res.json({ opinion });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // POST /api/projects/:projectId/opinions/:opinionId/decide  
  router.post("/projects/:projectId/opinions/:opinionId/decide", requireAuth, async (req, res) => {  
    const { projectId, opinionId } = req.params;  
    const { selectedOption, reasoning } = req.body;  
    if (!mongoose.isValidObjectId(projectId) || !mongoose.isValidObjectId(opinionId)) {  
      return res.status(400).json({ error: "invalid_id" });  
    }  
    if (!selectedOption) return res.status(400).json({ error: "selectedOption required" });  
    try {  
      const opinion = await Opinion.findOne({ _id: opinionId, projectId });  
      if (!opinion) return res.status(404).json({ error: "opinion_not_found" });  
    
      const decision = await Decision.create({  
        projectId,  
        title: `Team consensus: ${opinion.question.slice(0, 80)}`,  
        decision: selectedOption,  
        selectedOption,  
        reasoning: reasoning || opinion.aiAnalysis?.reasoning || "",  
        status: "accepted",  
        category: "process",  
      });  
    
      opinion.status = "decided";  
      opinion.finalDecisionId = decision._id;  
      await opinion.save();  
    
      const io = req.app.get("io");  
      if (io) broadcastOpinionUpdate(io, projectId, { action: "decided", opinionId, opinion });  
      if (io) broadcastDecisionUpdate(io, projectId, { action: "create", decision });  
      res.status(201).json({ decision, opinion });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });
}
