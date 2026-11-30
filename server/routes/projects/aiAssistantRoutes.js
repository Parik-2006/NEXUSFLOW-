/**
 * routes/projects/aiAssistantRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import { requireAuth } from "../../auth.js";
import Project from "../../models/Project.js";
import Team from "../../models/Team.js";
import AIConversation from "../../models/AIConversation.js";
import AIMessage from "../../models/AIMessage.js";
import { chatWithProjectAdvisor } from "../../services/projectIntelligence.js";
import { ingestAttachment, getProjectTemporaryContexts, promoteAttachmentToMemory, deleteTemporaryContext } from "../../services/copilotAttachmentService.js";
import { answerMultimodalQuery } from "../../services/multimodalCopilotService.js";
import { LOCAL_MODEL_REGISTRY } from "../../services/aiProviderAbstraction.js";
import { findProject } from "./shared.js";

/** Registers 14 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // ─────────────────────────────────────────────────────────────────────────────  
  // AI CONVERSATIONS & MESSAGES  
  // ─────────────────────────────────────────────────────────────────────────────  
    
  // ── GET /api/projects/:projectId/conversations ────────────────────────────────  
  router.get("/projects/:projectId/conversations", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const filter = { projectId: req.params.projectId };  
      if (req.query.status) filter.status = req.query.status;  
    
      const conversations = await AIConversation.find(filter).sort({ createdAt: -1 }).lean();  
      res.json(conversations);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/conversations ───────────────────────────────  
  router.post("/projects/:projectId/conversations", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const { title = "New Conversation", topic = "general_assistance" } = req.body ?? {};  
      const startedBy = mongoose.isValidObjectId(req.user?.id) ? req.user.id : null;  
    
      const conv = await AIConversation.create({  
        projectId: req.params.projectId,  
        title: String(title).trim(),  
        topic,  
        startedBy,  
      });  
      res.status(201).json(conv);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── GET /api/projects/:projectId/conversations/:convId/messages ───────────────  
  // Returns messages in chronological order. Supports ?limit= and ?before= for pagination.  
  router.get("/projects/:projectId/conversations/:convId/messages", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const conv = await AIConversation.findOne({  
        _id: req.params.convId,  
        projectId: req.params.projectId,  
      }).lean();  
      if (!conv) return res.status(404).json({ error: "Conversation not found." });  
    
      const limit = Math.min(parseInt(req.query.limit) || 50, 200);  
      const filter = { conversationId: req.params.convId };  
      if (req.query.before) filter.createdAt = { $lt: new Date(req.query.before) };  
    
      const messages = await AIMessage.find(filter)  
        .sort({ createdAt: 1 })  
        .limit(limit)  
        .lean();  
    
      res.json({ conversation: conv, messages });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/conversations/:convId/messages ──────────────  
  // Add a message to a conversation. Also increments conversation.messageCount.  
  router.post("/projects/:projectId/conversations/:convId/messages", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res);  
      if (!project) return;  
    
      const conv = await AIConversation.findOne({  
        _id: req.params.convId,  
        projectId: req.params.projectId,  
      });  
      if (!conv) return res.status(404).json({ error: "Conversation not found." });  
    
      const { role = "user", content, contextSnapshot, toolAction, tokensUsed } = req.body ?? {};  
      if (!content || !String(content).trim()) {  
        return res.status(400).json({ error: "Message content is required." });  
      }  
      if (!["user", "assistant", "system"].includes(role)) {  
        return res.status(400).json({ error: "role must be 'user', 'assistant', or 'system'." });  
      }  
    
      const sentBy = role === "user" && mongoose.isValidObjectId(req.user?.id)  
        ? req.user.id  
        : null;  
    
      const [message] = await Promise.all([  
        AIMessage.create({  
          conversationId: conv._id,  
          projectId:      req.params.projectId,  
          role,  
          content: String(content).trim(),  
          contextSnapshot: contextSnapshot ?? null,  
          toolAction:      toolAction ?? null,  
          tokensUsed:      tokensUsed ?? { prompt: null, completion: null, total: null },  
          sentBy,  
        }),  
        // Increment denormalized message counter on the conversation  
        AIConversation.updateOne({ _id: conv._id }, { $inc: { messageCount: 1 } }),  
      ]);  
    
      res.status(201).json(message);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── GET /api/projects/:projectId/ai/conversation ────────────────────────────  
  // Fetches the user's active private Copilot conversation and message history.  
  router.get("/projects/:projectId/ai/conversation", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const userId = mongoose.isValidObjectId(req.user?.id) ? req.user.id : null;  
      const query = { projectId: req.params.projectId, status: "active" };  
      if (userId) query.startedBy = userId;  
    
      let conversation = await AIConversation.findOne(query).sort({ updatedAt: -1 }).lean();  
      if (!conversation) {  
        return res.json({ conversation: null, messages: [] });  
      }  
    
      const messages = await AIMessage.find({ conversationId: conversation._id })  
        .sort({ createdAt: 1 })  
        .limit(100)  
        .lean();  
    
      res.json({  
        success: true,  
        conversation,  
        messages,  
      });  
    } catch (e) {  
      console.error("[GET /projects/:id/ai/conversation] error:", e.message);  
      res.status(500).json({ error: "Failed to load conversation", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── DELETE /api/projects/:projectId/ai/conversation ─────────────────────────  
  // Clears the authenticated user's private Copilot conversation for this project.  
  // Strictly deletes only the active user's AIConversation and AIMessages for [projectId + userId].  
  // Leaves project knowledge, brief, guidance, decisions, architecture, and team intact.  
  router.delete("/projects/:projectId/ai/conversation", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const userId = mongoose.isValidObjectId(req.user?.id) ? req.user.id : null;  
      const query = { projectId: req.params.projectId };  
      if (userId) query.startedBy = userId;  
    
      const userConversations = await AIConversation.find(query).select("_id").lean();  
      const convIds = userConversations.map((c) => c._id);  
    
      if (convIds.length > 0) {  
        await Promise.all([  
          AIMessage.deleteMany({ conversationId: { $in: convIds } }),  
          AIConversation.deleteMany({ _id: { $in: convIds } }),  
        ]);  
      }  
    
      res.json({  
        success: true,  
        message: "Copilot conversation cleared successfully. Project intelligence and memory remain intact.",  
      });  
    } catch (e) {  
      console.error("[DELETE /projects/:id/ai/conversation] error:", e.message);  
      res.status(500).json({ error: "Failed to clear conversation", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/projects/:projectId/ai/chat ────────────────────────────────────  
  // Project-aware AI chat conversation endpoint.  
  // Injects project context, decisions, architecture, and recent conversation turns.  
  router.post("/projects/:projectId/ai/chat", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { message, conversationId, clientRequestId } = req.body ?? {};  
      if (!message || !String(message).trim()) {  
        return res.status(400).json({ error: "Message content is required" });  
      }  
      if (String(message).length > 8000) return res.status(413).json({ error: "Message is too long.", code: "MESSAGE_TOO_LONG" });  
      if (clientRequestId !== undefined && !(typeof clientRequestId === "string" && /^[A-Za-z0-9._:-]{8,64}$/.test(clientRequestId))) {  
        return res.status(400).json({ error: "Invalid clientRequestId.", code: "INVALID_REQUEST_ID" });  
      }  
    
      const response = await chatWithProjectAdvisor({  
        projectId: req.params.projectId,  
        conversationId,  
        message,  
        user: req.user,  
        clientRequestId,  
      });  
      // Phase 5.1 (Task 8): re-authorize after the AI await (access may have been revoked meanwhile).
      if (!(await findProject(req.params.projectId, res, req.user))) return;
    
      res.json({  
        success: true,  
        ...response,  
      });  
    } catch (e) {  
      console.error("[POST /projects/:id/ai/chat] error:", e.message);  
      res.status(500).json({ error: "Project chat advisory failed", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/projects/:projectId/ai/messages/:messageId/feedback ────────────  
  // Records helpful/unhelpful rating on an assistant message.  
  router.post("/projects/:projectId/ai/messages/:messageId/feedback", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { rating, comment = "" } = req.body ?? {};  
      if (!["helpful", "unhelpful", null].includes(rating)) {  
        return res.status(400).json({ error: "Rating must be 'helpful', 'unhelpful', or null." });  
      }  
    
      const msg = await AIMessage.findOne({  
        _id: req.params.messageId,  
        projectId: req.params.projectId,  
      });  
    
      if (!msg) {  
        return res.status(404).json({ error: "Message not found." });  
      }  
    
      msg.feedback = {  
        rating,  
        comment: String(comment).trim(),  
        feedbackAt: new Date(),  
      };  
      await msg.save();  
    
      res.json({  
        success: true,  
        messageId: msg._id,  
        feedback: msg.feedback,  
      });  
    } catch (e) {  
      console.error("[POST /projects/:id/ai/messages/:msgId/feedback] error:", e.message);  
      res.status(500).json({ error: "Failed to record feedback", code: "INTERNAL_ERROR" });  
    }  
  });

  // POST /api/projects/:projectId/attachments  
  router.post(  
    "/projects/:projectId/attachments",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const userId = (req.user?._id || req.user?.id)?.toString();  
        const { filename, mimeType, content, size } = req.body;  
        const attachment = await ingestAttachment({  
          projectId: req.params.projectId,  
          userId,  
          filename,  
          mimeType,  
          content,  
          size,  
        });  
        res.status(201).json(attachment);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/projects/:projectId/temporary-contexts  
  router.get(  
    "/projects/:projectId/temporary-contexts",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const userId = (req.user?._id || req.user?.id)?.toString();  
        const contexts = await getProjectTemporaryContexts(req.params.projectId, userId);  
        res.json({ contexts });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // DELETE /api/projects/:projectId/temporary-contexts/:contextId  
  router.delete(  
    "/projects/:projectId/temporary-contexts/:contextId",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const userId = (req.user?._id || req.user?.id)?.toString();  
        const deleted = await deleteTemporaryContext(req.params.contextId, userId);  
        res.json(deleted);  
      } catch (e) {  
        res.status(403).json({ error: e.message });  
      }  
    }  
  );

  // POST /api/projects/:projectId/temporary-contexts/:contextId/promote  
  router.post(  
    "/projects/:projectId/temporary-contexts/:contextId/promote",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const userId = (req.user?._id || req.user?.id)?.toString();  
        const memory = await promoteAttachmentToMemory(  
          req.params.contextId,  
          userId,  
          req.body,  
          req.user?.name || "Team Member"  
        );  
        res.status(201).json(memory);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // POST /api/projects/:projectId/copilot/query  
  router.post(  
    "/projects/:projectId/copilot/query",  
    requireAuth,  
    async (req, res) => {  
      try {  
        const project = await findProject(req.params.projectId, res, req.user);  
        if (!project) return;  
        const userId = (req.user?._id || req.user?.id)?.toString();  
        const answer = await answerMultimodalQuery({  
          projectId: req.params.projectId,  
          userId,  
          query: req.body.query,  
          attachmentIds: req.body.attachmentIds || [],  
        });  
        res.json(answer);  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );

  // GET /api/ai/local-models  
  router.get(  
    "/ai/local-models",  
    requireAuth,  
    async (req, res) => {  
      try {  
        res.json({  
          models: LOCAL_MODEL_REGISTRY,  
          productionPolicy: "$0 Free Whitelist (Gemini -> Groq -> OpenRouter)",  
          localAiStatus: "RESEARCH_AND_INTEGRATION_FOUNDATION",  
        });  
      } catch (e) {  
        res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
      }  
    }  
  );
}
