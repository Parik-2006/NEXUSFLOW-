/**
 * routes/teams/invitationRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/teams.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Team from "../../models/Team.js";
import Invitation from "../../models/Invitation.js";
import Notification from "../../models/Notification.js";
import { requireAuth } from "../../auth.js";
import { sendTeamInvitation, checkInvitationExpiry } from "../../services/invitationService.js";
import { getMembership, hasPermission, classifyRoleLabel, roleRank } from "../../services/accessControlService.js";
import { isValidId } from "../../utils/identity.js";
import { resolveAuthUser } from "./shared.js";

/** Registers 7 Workspace (team) API route(s) on `router` (original relative order). */
export function register(router) {
  // ── POST /api/teams/:teamId/invitations ───────────────────────────────────────  
  // GitHub-like Email Teammate Invitation Flow — centralized via invitationService  
  router.post("/teams/:teamId/invitations", requireAuth, async (req, res) => {  
    try {  
      const inviter = await resolveAuthUser(req.user);  
      if (!inviter) {  
        return res.status(401).json({ error: "Unauthorized: Could not resolve your account. Please log in again." });  
      }  
    
      const { email, role = "member" } = req.body ?? {};  
      const result = await sendTeamInvitation({  
        teamId: req.params.teamId,  
        inviter,  
        email,  
        role,  
        io: req.app.get("io"),  
      });  
    
      if (result.error) {  
        return res.status(result.status || 400).json({ error: result.error });  
      }  
    
      res.status(result.status || 201).json({  
        success: true,  
        message: result.message,  
        invitation: result.invitation,  
      });  
    } catch (e) {  
      console.error("[POST /invitations] Error:", e.message);  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── DELETE /api/teams/:teamId/invitations/:invitationId ───────────────────────  
  // Phase 1: cancel a pending invitation (inviting roles only, scoped to team).  
  router.delete("/teams/:teamId/invitations/:invitationId", requireAuth, async (req, res) => {  
    try {  
      const { teamId, invitationId } = req.params;  
      if (!isValidId(invitationId)) return res.status(400).json({ error: "Invalid invitation ID." });  
      if (!hasPermission(req.teamAccess.team, req.teamAccess.userId, "member:invite")) {  
        return res.status(403).json({ error: "Forbidden: Your workspace role does not permit this action.", code: "INSUFFICIENT_ROLE" });  
      }  
      const inv = await Invitation.findOneAndUpdate(  
        { _id: invitationId, teamId, status: "pending" },  
        { $set: { status: "canceled" } },  
        { returnDocument: "after" }  
      );  
      if (!inv) return res.status(404).json({ error: "Pending invitation not found." });  
      await Notification.updateMany(  
        { userId: inv.invitedUserId, "data.invitationId": inv._id },  
        { $set: { read: true, status: "archived" } }  
      );  
      const io = req.app.get("io");  
      if (io) io.to(`user:${inv.invitedUserId}`).emit("invitation:updated", { invitationId: inv._id, status: "canceled", teamId });  
      res.json({ success: true, invitationId: inv._id, status: "canceled" });  
    } catch (e) {  
      res.status(500).json({ error: "Failed to cancel invitation." });  
    }  
  });

  // ── GET /api/invitations ──────────────────────────────────────────────────────  
  // Returns all pending invitations for the authenticated user.  
  router.get("/invitations", requireAuth, async (req, res) => {  
    try {  
      // Resolve authenticated user to real ObjectId to prevent Cast errors  
      const authUser = await resolveAuthUser(req.user);  
      if (!authUser) {  
        return res.status(401).json({ error: "Unauthorized: Could not resolve your account." });  
      }  
    
      const invitations = await Invitation.find({  
        invitedUserId: authUser._id,  // ObjectId — never email  
        status: "pending",  
        $or: [  
          { expiresAt: { $exists: false } },  
          { expiresAt: null },  
          { expiresAt: { $gt: new Date() } },  
        ],  
      }).sort({ createdAt: -1 }).lean();  
    
      res.json(invitations);  
    } catch (e) {  
      console.error("[GET /invitations] Error:", e.message);  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/invitations/:invitationId/accept ────────────────────────────────  
  // Accepts team invitation and adds user to team members.  
  router.post("/invitations/:invitationId/accept", requireAuth, async (req, res) => {  
    try {  
      // Guard: invitationId param must be a valid ObjectId  
      if (!mongoose.isValidObjectId(req.params.invitationId)) {  
        return res.status(400).json({ error: "Invalid invitation ID." });  
      }  
    
      // Resolve authenticated user to real ObjectId  
      const authUser = await resolveAuthUser(req.user);  
      if (!authUser) {  
        return res.status(401).json({ error: "Unauthorized: Could not resolve your account." });  
      }  
    
      const inv = await Invitation.findById(req.params.invitationId);  
      if (!inv) return res.status(404).json({ error: "Invitation not found." });  
    
      // Authorization: only the invited user may accept  
      if (inv.invitedUserId.toString() !== authUser._id.toString()) {  
        return res.status(403).json({ error: "Forbidden: You are not the recipient of this invitation." });  
      }  
    
      const expiryCheck = await checkInvitationExpiry(inv);  
      if (expiryCheck.error) return res.status(expiryCheck.status).json({ error: expiryCheck.error });  
    
      const existingTeam = await Team.findById(inv.teamId).lean();  
      if (!existingTeam) return res.status(404).json({ error: "Team no longer exists." });  
    
      // Atomically consume the invitation: exactly one concurrent accept wins.  
      const consumed = await Invitation.findOneAndUpdate(  
        { _id: inv._id, invitedUserId: authUser._id, status: "pending", expiresAt: { $gt: new Date() } },  
        { $set: { status: "accepted" } },  
        { returnDocument: "after" }  
      );  
      if (!consumed) return res.status(409).json({ error: "Invitation is no longer pending." });  
    
      // The granted role cannot exceed what the inviter can currently grant.  
      let grantedRole = inv.role || "member";  
      const inviterAccess = getMembership(existingTeam, inv.inviterId).accessRole;  
      if (!inviterAccess || roleRank(classifyRoleLabel(grantedRole)) > roleRank(inviterAccess)) {  
        grantedRole = "member";  
      }  
    
      // Add the member only if absent (atomic uniqueness guard).  
      await Team.updateOne(  
        { _id: existingTeam._id, "members.userId": { $ne: authUser._id } },  
        {  
          $push: {  
            members: {  
              userId: authUser._id,  
              name: authUser.name || authUser.email,  
              avatar: authUser.avatar || "",  
              role: grantedRole,  
              skills: { frontend: 5, backend: 5, devops: 5, design: 5, ml: 5, testing: 5 },  
              capacity: 40,  
              assignedLoad: 0,  
            },  
          },  
        }  
      );  
      const team = await Team.findById(existingTeam._id).lean();  
    
      // Mark corresponding notification as read  
      await Notification.updateMany(  
        { userId: authUser._id, "data.invitationId": inv._id },  
        { $set: { read: true, status: "read" } }  
      );  
    
      // Notify inviter of acceptance  
      await Notification.create({  
        userId: inv.inviterId,          // ObjectId — stored when invitation was created  
        type: "invitation_accepted",  
        title: "Invitation Accepted",  
        message: `${authUser.name || authUser.email} accepted your invitation to join ${team.name}.`,  
        data: { teamId: team._id, teamName: team.name },  
        status: "unread",  
      });  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${team._id}`).emit("member:added", {  
          teamId: team._id.toString(),  
          member: {  
            userId: authUser._id,  
            name: authUser.name || authUser.email,  
            avatar: authUser.avatar || "",  
            role: grantedRole,  
          },  
          team,  
        });  
        if (inv.inviterId) {  
          io.to(`user:${inv.inviterId}`).emit("invitation:updated", {  
            invitationId: inv._id,  
            status: "accepted",  
            teamId: team._id,  
          });  
        }  
      }  
    
      res.json({  
        success: true,  
        message: `You have joined team "${team.name}".`,  
        teamId: team._id,  
      });  
    } catch (e) {  
      console.error("[POST /invitations/accept] Error:", e.message);  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/invitations/:invitationId/reject ────────────────────────────────  
  // Rejects team invitation.  
  router.post("/invitations/:invitationId/reject", requireAuth, async (req, res) => {  
    try {  
      // Guard: invitationId param must be a valid ObjectId  
      if (!mongoose.isValidObjectId(req.params.invitationId)) {  
        return res.status(400).json({ error: "Invalid invitation ID." });  
      }  
    
      // Resolve authenticated user to real ObjectId  
      const authUser = await resolveAuthUser(req.user);  
      if (!authUser) {  
        return res.status(401).json({ error: "Unauthorized: Could not resolve your account." });  
      }  
    
      const inv = await Invitation.findById(req.params.invitationId);  
      if (!inv) return res.status(404).json({ error: "Invitation not found." });  
    
      // Authorization: only the invited user may reject  
      if (inv.invitedUserId.toString() !== authUser._id.toString()) {  
        return res.status(403).json({ error: "Forbidden: You are not the recipient of this invitation." });  
      }  
    
      const expiryCheck = await checkInvitationExpiry(inv);  
      if (expiryCheck.error) return res.status(expiryCheck.status).json({ error: expiryCheck.error });  
    
      inv.status = "rejected";  
      await inv.save();  
    
      // Mark corresponding notification as read  
      await Notification.updateMany(  
        { userId: authUser._id, "data.invitationId": inv._id },  
        { $set: { read: true, status: "read" } }  
      );  
    
      const io = req.app.get("io");  
      if (io && inv.inviterId) {  
        io.to(`user:${inv.inviterId}`).emit("invitation:updated", {  
          invitationId: inv._id,  
          status: "rejected",  
          teamId: inv.teamId,  
        });  
      }  
    
      res.json({  
        success: true,  
        message: "Invitation rejected.",  
      });  
    } catch (e) {  
      console.error("[POST /invitations/reject] Error:", e.message);  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/notifications ────────────────────────────────────────────────────  
  // Returns user's notifications.  
  router.get("/notifications", requireAuth, async (req, res) => {  
    try {  
      // Resolve authenticated user to real ObjectId to prevent Cast errors  
      const authUser = await resolveAuthUser(req.user);  
      if (!authUser) {  
        return res.status(401).json({ error: "Unauthorized: Could not resolve your account." });  
      }  
    
      const notifs = await Notification.find({ userId: authUser._id })  // ObjectId — never email  
        .sort({ createdAt: -1 })  
        .limit(50)  
        .lean();  
      res.json(notifs);  
    } catch (e) {  
      console.error("[GET /notifications] Error:", e.message);  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── PATCH /api/notifications/:id/read ─────────────────────────────────────────  
  // Marks a single notification as read.  
  router.patch("/notifications/:id/read", requireAuth, async (req, res) => {  
    try {  
      // Guard: notification id must be a valid ObjectId  
      if (!mongoose.isValidObjectId(req.params.id)) {  
        return res.status(400).json({ error: "Invalid notification ID." });  
      }  
    
      const authUser = await resolveAuthUser(req.user);  
      if (!authUser) {  
        return res.status(401).json({ error: "Unauthorized: Could not resolve your account." });  
      }  
    
      const notif = await Notification.findOneAndUpdate(  
        { _id: req.params.id, userId: authUser._id },  // ObjectId scoping — prevents cross-user access  
        { $set: { read: true, status: "read" } },  
        { returnDocument: "after", lean: true }  
      );  
      if (!notif) return res.status(404).json({ error: "Notification not found." });  
      res.json(notif);  
    } catch (e) {  
      console.error("[PATCH /notifications/read] Error:", e.message);  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });
}
