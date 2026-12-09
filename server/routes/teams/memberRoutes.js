/**
 * routes/teams/memberRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/teams.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import mongoose from "mongoose";
import Team from "../../models/Team.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import User from "../../models/User.js";
import Notification from "../../models/Notification.js";
import TeamDeparture from "../../models/TeamDeparture.js";
import SkillVerification from "../../models/SkillVerification.js";
import { requireAuth } from "../../auth.js";
import { getMembership, hasPermission, classifyRoleLabel, roleRank, revokeTeamRoomAccess } from "../../services/accessControlService.js";
import { getAuthUserId, idEquals, isValidId } from "../../utils/identity.js";
import { logger } from "../../utils/logger.js";
import { resolveAuthUser, verifyTeamAccess, normalizeSkills } from "./shared.js";

/** Registers 7 Workspace (team) API route(s) on `router` (original relative order). */
export function register(router) {
  // ── POST /api/teams/:teamId/members ───────────────────────────────────────────  
  // Add a member. Body: { name, skills? }  
  router.post("/teams/:teamId/members", requireAuth, async (req, res) => {  
    try {  
      const authCheck = await verifyTeamAccess(req.params.teamId, req.user, { permission: "member:add_placeholder" });  
      if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error, code: authCheck.code });  
    
      let { name, skills, avatar = "", role = "member" } = req.body ?? {};  
      if (typeof name !== "string" || !name.trim()) return res.status(400).json({ error: "Member name is required." });  
    
      const trimmedName = name.trim().slice(0, 120);  
    
      // Phase 1 (D-8): real registered accounts join ONLY through a consent-based  
      // invitation or application. This endpoint creates unlinked planning  
      // placeholders and never matches existing users by name or email.  
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedName)) {  
        return res.status(409).json({  
          error: "Registered teammates must be invited by email and accept the invitation.",  
          code: "INVITATION_REQUIRED",  
        });  
      }  
      const roleLabel = typeof role === "string" && role.trim() ? role.trim() : "member";  
      if (classifyRoleLabel(roleLabel) !== "member") {  
        return res.status(400).json({  
          error: "Placeholder members cannot hold leader or manager roles.",  
          code: "INVALID_ROLE",  
        });  
      }  
    
      const member = {  
        userId: new mongoose.Types.ObjectId(),  
        name: trimmedName,  
        avatar: typeof avatar === "string" ? avatar : "",  
        role: roleLabel,  
        skills: normalizeSkills(skills),  
        placeholder: true,  
      };  
      const team = await Team.findByIdAndUpdate(  
        req.params.teamId,  
        { $push: { members: member } },  
        { returnDocument: "after", lean: true }  
      );  
      if (!team) return res.status(404).json({ error: "team_not_found" });  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${req.params.teamId}`).emit("member:added", { teamId: req.params.teamId, member, team });  
      }  
    
      res.status(201).json(team);  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/memberRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── GET /api/teams/:teamId/members/:userId/profile ───────────────────────────  
  // FIX 3: Professional Member Profile View with Verified Skills & Badges  
  // Exposes email, team role, project role, skills, and verified badges while  
  // excluding sensitive account data (passwords, tokens, external OAuth IDs).  
  router.get("/teams/:teamId/members/:userId/profile", requireAuth, async (req, res) => {  
    try {  
      const { teamId, userId } = req.params;  
      if (!mongoose.isValidObjectId(teamId)) {  
        return res.status(400).json({ error: "Invalid team ID." });  
      }  
    
      const authCheck = await verifyTeamAccess(teamId, req.user);  
      if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });  
    
      const team = authCheck.team;  
    
      // Resolve target member in team  
      const targetMember = (team.members || []).find((m) => {  
        const mId = (m.userId?._id || m.userId)?.toString();  
        return mId === userId;  
      });  
    
      const isOwner = team.ownerId && team.ownerId.toString() === userId;  
      if (!targetMember && !isOwner) {  
        return res.status(404).json({ error: "Team member not found in this workspace." });  
      }  
    
      // Lookup User record for profile data  
      const memberUser = await User.findById(userId)  
        .select("_id name email avatar skills")  
        .lean();  
    
      // Fetch verified skill badges  
      let verifiedSkills = [];  
      if (mongoose.isValidObjectId(userId)) {  
        const verifications = await SkillVerification.find({  
          userId: new mongoose.Types.ObjectId(userId),  
          verified: true,  
        })  
          .sort({ createdAt: -1 })  
          .select("skill score totalQuestions percentage verified createdAt")  
          .lean();  
    
        // Deduplicate verified skills to latest per skill  
        const verifiedMap = new Map();  
        for (const v of verifications) {  
          const k = String(v.skill).toLowerCase().trim();  
          if (!verifiedMap.has(k)) {  
            verifiedMap.set(k, {  
              skill: v.skill,  
              score: v.score,  
              totalQuestions: v.totalQuestions,  
              percentage: v.percentage,  
              verified: v.verified,  
              verifiedAt: v.createdAt,  
            });  
          }  
        }  
        verifiedSkills = Array.from(verifiedMap.values());  
      }  
    
      const teamRole = targetMember?.role || (isOwner ? "leader" : "member");  
    
      res.json({  
        userId,  
        name: memberUser?.name || targetMember?.name || "Team Member",  
        email: memberUser?.email || "",  
        teamRole,  
        projectRole: teamRole === "leader" ? "Team Leader" : teamRole === "manager" ? "Project Manager" : "Team Member",  
        skills: targetMember?.skills || { frontend: 5, backend: 5, devops: 5, design: 5, ml: 5, testing: 5 },  
        profileSkills: Array.isArray(memberUser?.skills) ? memberUser.skills : [],  
        verifiedSkills,  
        isOwner: Boolean(isOwner),  
      });  
    } catch (e) {  
      console.error("[GET /teams/:teamId/members/:userId/profile] error:", e);  
      res.status(500).json({ error: "Failed to load member profile.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── DELETE /api/teams/:teamId/members/:userId ─────────────────────────────────  
  // FIX 3: Authorized leader-only teammate removal with audit record,  
  // notifications, and task unassignment.  
  router.delete("/teams/:teamId/members/:userId", requireAuth, async (req, res) => {  
    try {  
      const { teamId, userId } = req.params;  
      const { reason = "" } = req.body || {};  
      const authCheck = await verifyTeamAccess(teamId, req.user);  
      if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });  
    
      const team = authCheck.team;  
      const authUser = await resolveAuthUser(req.user);  
      if (!authUser) return res.status(401).json({ error: "Unauthorized" });  
      const authUserIdStr = authUser._id.toString();  
      if (!isValidId(userId)) return res.status(400).json({ error: "Invalid member ID." });  
    
      // 1. Authorization (central matrix): owner/leader/manager may remove, and  
      //    only members they strictly outrank (the owner may remove anyone else).  
      if (!hasPermission(team, authUserIdStr, "member:remove")) {  
        return res.status(403).json({ error: "Forbidden: Only authorized team leaders can remove members.", code: "INSUFFICIENT_ROLE" });  
      }  
    
      // 2. Prevent removing workspace owner  
      if (idEquals(team.ownerId, userId)) {  
        return res.status(400).json({ error: "Cannot remove the workspace owner from the team." });  
      }  
      if (idEquals(userId, authUserIdStr)) {  
        return res.status(400).json({ error: "Use 'Leave team' to remove yourself." });  
      }  
    
      // 3. Find target member in workspace  
      const targetMember = (team.members || []).find((m) => idEquals(m.userId, userId));  
    
      if (!targetMember) {  
        return res.status(404).json({ error: "Team member not found in this workspace." });  
      }  
      const callerAccess = getMembership(team, authUserIdStr).accessRole;  
      if (callerAccess !== "owner" && roleRank(classifyRoleLabel(targetMember.role)) >= roleRank(callerAccess)) {  
        return res.status(403).json({ error: "Forbidden: You can only remove members with a lower workspace role.", code: "INSUFFICIENT_ROLE" });  
      }  
    
      const targetUserIdObj = targetMember.userId?._id || targetMember.userId;  
    
      // 4. Remove target member from team.members  
      const updatedTeam = await Team.findByIdAndUpdate(  
        teamId,  
        { $pull: { members: { userId: targetUserIdObj } } },  
        { returnDocument: "after", lean: true }  
      );  
      if (!updatedTeam) return res.status(404).json({ error: "team_not_found" });  
    
      // 5. Unassign any tasks held by the removed member  
      await Task.updateMany(  
        { teamId, assignedTo: userId },  
        { $set: { assignedTo: null, assignmentCost: null } }  
      );  
    
      const departureReason = String(reason || "Removed by team leader").trim();  
    
      // 6. Create TeamDeparture audit record  
      try {  
        await TeamDeparture.create({  
          userId: targetUserIdObj,  
          teamId: team._id,  
          reason: departureReason,  
          explanation: `Member removed from workspace "${team.name}" by leader ${authUser.name || authUser.email}`,  
          timestamp: new Date(),  
        });  
      } catch (depErr) {  
        console.warn("[DELETE member] TeamDeparture audit creation error:", depErr.message);  
      }  
    
      // 7. Notify the removed member  
      try {  
        await Notification.create({  
          userId: targetUserIdObj,  
          type: "member_left",  
          title: "Removed from Team",  
          message: `You have been removed from the team "${team.name}".${reason ? ` Reason: ${reason}` : ""}`,  
          data: {  
            teamId: team._id,  
            teamName: team.name,  
            role: targetMember.role || "member",  
            reason: departureReason,  
          },  
          status: "unread",  
        });  
      } catch {  
        // non-fatal  
      }  
    
      logger.info("security:member_removed", { teamId, targetUserId: userId, actorId: authUserIdStr });  
    
      // 8. Real-time events — revoke private room access FIRST so the removed  
      //    member's live sessions stop receiving workspace broadcasts.  
      const io = req.app.get("io");  
      if (io) {  
        await revokeTeamRoomAccess(io, teamId, userId);  
        io.to(`team:${teamId}`).emit("member:removed", {  
          teamId,  
          userId,  
          team: updatedTeam,  
          reason: departureReason,  
        });  
        if (userId) {  
          io.to(`user:${userId}`).emit("team:member_left", {  
            teamId,  
            userId,  
            name: targetMember.name || "",  
            reason: departureReason,  
          });  
        }  
      }  
    
      res.json(updatedTeam);  
    } catch (e) {  
      console.error("[DELETE member] error:", e);  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── PATCH /api/teams/:teamId/members/:userId ──────────────────────────────────  
  // Update a member's name / role.  
  router.patch("/teams/:teamId/members/:userId", requireAuth, async (req, res) => {  
    try {  
      const { teamId, userId } = req.params;  
      const authCheck = await verifyTeamAccess(teamId, req.user, { permission: "member:update" });  
      if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error, code: authCheck.code });  
      if (!isValidId(userId)) return res.status(400).json({ error: "Invalid member ID." });  
    
      // Phase 1 (D-7) role-management rules:  
      //  - nobody edits their own role (no self-promotion);  
      //  - the owner's entry cannot be changed here (use ownership transfer);  
      //  - non-owners may only edit members they strictly outrank;  
      //  - a granted role may not exceed the granter's own access role.  
      const team = authCheck.team;  
      const callerId = authCheck.userId;  
      const callerAccess = authCheck.membership.accessRole;  
      const target = (team.members || []).find((m) => idEquals(m.userId, userId));  
      if (!target) return res.status(404).json({ error: "Team or member not found." });  
      if (idEquals(team.ownerId, userId) && callerAccess !== "owner") {  
        return res.status(403).json({ error: "Forbidden: The workspace owner's membership cannot be changed here.", code: "OWNER_PROTECTED" });  
      }  
      if (callerAccess !== "owner" && roleRank(classifyRoleLabel(target.role)) >= roleRank(callerAccess)) {  
        return res.status(403).json({ error: "Forbidden: You can only manage members with a lower workspace role.", code: "INSUFFICIENT_ROLE" });  
      }  
    
      const set = {};  
      if (req.body.name !== undefined) {  
        const n = String(req.body.name).trim();  
        if (!n) return res.status(400).json({ error: "Name cannot be empty." });  
        set["members.$.name"] = n.slice(0, 120);  
      }  
      if (req.body.role !== undefined) {  
        const newRole = String(req.body.role).trim().slice(0, 60) || "member";  
        if (idEquals(userId, callerId)) {  
          return res.status(403).json({ error: "Forbidden: You cannot change your own workspace role.", code: "SELF_ROLE_CHANGE" });  
        }  
        if (roleRank(classifyRoleLabel(newRole)) > roleRank(callerAccess)) {  
          return res.status(403).json({ error: "Forbidden: You cannot grant a role higher than your own.", code: "INSUFFICIENT_ROLE" });  
        }  
        if (target.placeholder && classifyRoleLabel(newRole) !== "member") {  
          return res.status(400).json({ error: "Placeholder members cannot hold leader or manager roles.", code: "INVALID_ROLE" });  
        }  
        set["members.$.role"] = newRole;  
      }  
      if (!Object.keys(set).length) return res.status(400).json({ error: "No valid member fields." });  
      const result = await Team.updateOne({ _id: teamId, "members.userId": userId }, { $set: set });  
      if (set["members.$.role"]) {  
        logger.info("security:member_role_changed", { teamId, targetUserId: userId, actorId: callerId, role: set["members.$.role"] });  
      }  
      if (!result.matchedCount) return res.status(404).json({ error: "Team or member not found." });  
      const updatedTeam = await Team.findById(teamId).lean();  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${teamId}`).emit("member:updated", { teamId, userId, team: updatedTeam });  
      }  
    
      res.json(updatedTeam);  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/memberRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── PATCH /api/teams/:teamId/members/me/skills ─────────────────────────────────  
  // Update the authenticated user's own skill ratings in this team.  
  // Users can ONLY edit their own ratings, not teammates'.  
  router.patch("/teams/:teamId/members/me/skills", requireAuth, async (req, res) => {  
    try {  
      const { teamId } = req.params;  
      const authUser = await resolveAuthUser(req.user);  
      if (!authUser) return res.status(401).json({ error: "Unauthorized" });  
    
      const authCheck = await verifyTeamAccess(teamId, req.user);  
      if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });  
    
      const skillKeys = ["frontend", "backend", "devops", "design", "ml", "testing"];  
      const updates = {};  
      for (const key of skillKeys) {  
        if (req.body[key] !== undefined) {  
          const val = Number(req.body[key]);  
          if (!Number.isFinite(val) || val < 1 || val > 10) {  
            return res.status(400).json({ error: `${key} must be a number between 1 and 10.` });  
          }  
          updates[`members.$[elem].skills.${key}`] = val;  
        }  
      }  
    
      if (!Object.keys(updates).length) {  
        return res.status(400).json({ error: "No valid skill fields provided." });  
      }  
    
      const result = await Team.updateOne(  
        { _id: teamId, "members.userId": authUser._id },  
        { $set: updates },  
        { arrayFilters: [{ "elem.userId": authUser._id }] }  
      );  
    
      if (!result.matchedCount) return res.status(404).json({ error: "Team member not found." });  
    
      const team = await Team.findById(teamId).lean();  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${teamId}`).emit("member:skills_updated", {  
          teamId,  
          userId: authUser._id.toString(),  
          skills: Object.fromEntries(  
            skillKeys.map((k) => [k, req.body[k] !== undefined ? Number(req.body[k]) : undefined])  
          ),  
          team,  
        });  
      }  
    
      res.json({ success: true, team });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/memberRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/teams/:teamId/leave ─────────────────────────────────────────────  
  // Normal members can leave a team. Persists leave reason. Owners cannot leave (must delete).  
  router.post("/teams/:teamId/leave", requireAuth, async (req, res) => {  
    try {  
      const { teamId } = req.params;  
      const { reason, explanation = "" } = req.body || {};  
    
      if (!mongoose.isValidObjectId(teamId)) {  
        return res.status(400).json({ error: "Invalid team ID." });  
      }  
    
      const team = await Team.findById(teamId);  
      if (!team) return res.status(404).json({ error: "Team not found." });  
    
      const userIdStr = getAuthUserId(req.user) || "";  
    
      // Check if user is owner (an owner must transfer ownership or delete)  
      if (idEquals(team.ownerId, userIdStr)) {  
        return res.status(400).json({  
          error: "Team owners cannot leave their own workspace. Transfer ownership or delete the team.",  
        });  
      }  
    
      // Membership by immutable id only  
      const leavingMember = (team.members || []).find((m) => idEquals(m.userId, userIdStr));  
      if (!leavingMember) {  
        return res.status(403).json({ error: "You are not a member of this team." });  
      }  
      const memberUserId = leavingMember.userId;  
    
      // Capture remaining members BEFORE removing the leaving member  
      const remainingMembers = team.members.filter((m) => !idEquals(m.userId, memberUserId) && !m.placeholder);  
    
      // Remove member from team (atomic)  
      await Team.updateOne({ _id: team._id }, { $pull: { members: { userId: memberUserId } } });  
      await revokeTeamRoomAccess(req.app.get("io"), teamId, userIdStr);  
    
      // Unassign tasks assigned to this user in this team  
      if (memberUserId) {  
        await Task.updateMany(  
          { teamId, assignedTo: memberUserId },  
          { $set: { assignedTo: null, assignmentCost: null } }  
        );  
      }  
    
      // Persist leave reason in TeamDeparture  
      try {  
        await TeamDeparture.create({  
          userId: memberUserId || authUser?._id,  
          teamId,  
          reason: String(reason || "other").trim(),  
          explanation: String(explanation || "").trim(),  
          timestamp: new Date(),  
        });  
      } catch (depErr) {  
        console.warn("[Team Departure] Could not record departure:", depErr.message);  
      }  
    
      // Notify remaining teammates  
      if (remainingMembers.length > 0) {  
        try {  
          const notificationPromises = remainingMembers.map((m) => {  
            const mUserId = m.userId?.toString?.() || m.userId?.toString?.();  
            return Notification.create({  
              userId: mUserId,  
              type: "member_left",  
              title: "Team Member Left",  
              message: `${leavingMember.name || "A member"} left the team. Reason: ${String(reason || "other").trim()}`,  
              data: {  
                teamId,  
                teamName: team.name,  
              },  
              status: "unread",  
            });  
          });  
          await Promise.all(notificationPromises);  
          console.log(`[Leave Team] Notifications created for ${remainingMembers.length} remaining members`);  
        } catch (notifErr) {  
          console.warn("[Leave Team] Could not create notifications:", notifErr.message);  
        }  
    
        const io = req.app.get("io");  
        if (io) {  
          for (const m of remainingMembers) {  
            const mUserId = m.userId?.toString?.() || m.userId?.toString?.();  
            io.to(`user:${mUserId}`).emit("team:member_left", {  
              teamId,  
              userId: memberUserId ? memberUserId.toString() : userIdStr,  
              name: leavingMember.name,  
              reason: String(reason || "other").trim(),  
            });  
          }  
        }  
      }  
    
      // Emit real-time member:removed to team room  
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${teamId}`).emit("member:removed", {  
          teamId,  
          userId: memberUserId ? memberUserId.toString() : userIdStr,  
          name: leavingMember.name,  
        });  
      }  
    
      res.json({ ok: true, message: "You have left the team." });  
    } catch (e) {  
      console.error("[POST /teams/:teamId/leave] error:", e);  
      res.status(500).json({ error: "Failed to leave team.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── PATCH /api/teams/:teamId/members/:userId/skills ───────────────────────────  
  // Branch & Bound: update a member's skill profile with 1–10 ratings.  
  // STRICT SECURITY (Fix 2): Users can edit ONLY THEIR OWN skills.  
  router.patch("/teams/:teamId/members/:userId/skills", requireAuth, async (req, res) => {  
    try {  
      const { teamId, userId } = req.params;  
      if (!mongoose.isValidObjectId(teamId)) {  
        return res.status(400).json({ error: "Invalid team ID format." });  
      }  
    
      const team = await Team.findById(teamId);  
      if (!team) return res.status(404).json({ error: "Team not found." });  
    
      const authUserIdStr = getAuthUserId(req.user) || "";  
    
      // Find target member in team.members (immutable id only — no name lookup)  
      const member = (team.members || []).find((m) => idEquals(m.userId, userId));  
    
      if (!member) {  
        return res.status(404).json({ error: "Team member not found in this workspace." });  
      }  
    
      // STRICT OWNERSHIP (Fix 3): Only the member themselves can edit their skills  
      const isSelf = idEquals(member.userId, authUserIdStr);  
    
      if (!isSelf) {  
        return res.status(403).json({ error: "Forbidden: You can only edit your own skill ratings. Teammate skills are read-only." });  
      }  
    
      // Canonical skill map for robust parsing  
      const KEY_MAP = {  
        frontend: "frontend",  
        frontendskill: "frontend",  
        backend: "backend",  
        backendskill: "backend",  
        devops: "devops",  
        devopsskill: "devops",  
        design: "design",  
        ux: "design",  
        ui: "frontend",  
        ml: "ml",  
        ai: "ml",  
        "ml / ai": "ml",  
        "ai / ml": "ml",  
        testing: "testing",  
        qa: "testing",  
      };  
    
      // Support both nested { skills: { frontend: 8, ... } } and flat { frontend: 8, ... }  
      const rawPayload = req.body?.skills && typeof req.body.skills === "object" ? req.body.skills : (req.body || {});  
      const updatedSkills = {};  
    
      for (const [rawKey, rawVal] of Object.entries(rawPayload)) {  
        const normalizedKey = KEY_MAP[String(rawKey).toLowerCase().trim()];  
        if (!normalizedKey) continue;  
    
        const num = Number(rawVal);  
        if (!Number.isFinite(num) || num < 1 || num > 10) {  
          return res.status(400).json({ error: `Skill '${rawKey}' rating must be a number between 1 and 10.` });  
        }  
        updatedSkills[normalizedKey] = Math.round(num);  
      }  
    
      if (!Object.keys(updatedSkills).length) {  
        return res.status(400).json({ error: "No valid skill ratings provided (expected 1–10 for frontend, backend, devops, design, ml, testing)." });  
      }  
    
      // Ensure member.skills subdocument exists  
      if (!member.skills) {  
        member.skills = { frontend: 5, backend: 5, devops: 5, design: 5, ml: 5, testing: 5 };  
      }  
    
      // Apply updates  
      for (const [k, v] of Object.entries(updatedSkills)) {  
        member.skills[k] = v;  
      }  
    
      team.markModified("members");  
      await team.save();  
    
      const refreshedTeam = await Team.findById(teamId).lean();  
      const refreshedMember = (refreshedTeam.members || []).find((m) => idEquals(m.userId, userId));  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${teamId}`).emit("member:skills_updated", {  
          teamId,  
          userId,  
          skills: member.skills,  
          member: refreshedMember,  
          team: refreshedTeam,  
        });  
      }  
    
      // Automatically recompute project health and scan risks following skill rating updates  
      if (team.activeProjectId) {  
        try {  
          if (team.methodology === "SCRUM") {  
            const { computeScrumHealth } = await import("../../services/scrumHealthService.js");  
            await computeScrumHealth(team.activeProjectId, io, userId);  
          } else {  
            const { computeUnifiedProjectHealth } = await import("../../services/unifiedProjectHealthService.js");  
            await computeUnifiedProjectHealth(team.activeProjectId, io);  
          }  
        } catch (err) {  
          console.warn("[teams.js] Health recalculation after skill save notice:", err.message);  
        }  
      }  
    
      res.json({  
        ok: true,  
        message: "Skill ratings updated successfully.",  
        member: refreshedMember,  
        team: refreshedTeam,  
      });  
    } catch (e) {  
      console.error("[PATCH /teams/:teamId/members/:userId/skills] error:", e);  
      res.status(500).json({ error: "Failed to update member skills.", code: "INTERNAL_ERROR" });  
    }  
  });
}
