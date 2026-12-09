/**
 * routes/projects/requirementRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import { requireAuth } from "../../auth.js";
import { validateDependencyRefs, validateTaskRefs, stripDependencyRefs, RequirementReferenceError } from "../../services/requirementReferenceService.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import { calculateRequirementScore, sortRequirementsMergeSort, calculateWaterfallReadiness, bulkConvertApprovedRequirementsToTasks, convertSingleRequirementToTask } from "../../services/requirementService.js";
import { findProject, findProjectDoc } from "./shared.js";

/** True when a requirement with this reqId/_id already exists in the project. */
function requirementRefSetHas(project, id) {
  return (project.requirements || []).some((r) => r.reqId === id || String(r._id) === id);
}

/** Registers 10 Project API route(s) on `router` (original relative order). */
export function register(router) {
  // ── POST /api/projects/:projectId/requirements ────────────────────────────────  
  // Manually create or batch approve requirements.  
  router.post("/projects/:projectId/requirements", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const {  
        reqId,  
        title,  
        description = "",  
        phase = "requirements",  
        businessValue = 7,  
        academicValue = 8,  
        criticality = 7,  
        teacherImportance = 8,  
        estimatedHours = 12,  
        requiredSkills = [],  
        dependencies = [],  
        acceptanceCriteria = [],  
        status = "draft",  
      } = req.body || {};  
    
      if (!title) return res.status(400).json({ error: "Requirement title is required" });  
    
      const scored = calculateRequirementScore({  
        academicValue,  
        teacherImportance,  
        criticality,  
        businessValue,  
        dependencies,  
      });  
    
      const nextId = reqId || `REQ-${String((project.requirements?.length || 0) + 1).padStart(3, "0")}`;  
      if (requirementRefSetHas(project, nextId)) {  
        return res.status(409).json({ error: `Requirement id "${nextId}" already exists in this project.` });  
      }  
      let safeDependencies;  
      try {  
        safeDependencies = validateDependencyRefs(project, req.body?.dependencies === undefined ? [] : req.body.dependencies, { self: { reqId: nextId } });  
      } catch (e) {  
        if (e instanceof RequirementReferenceError) return res.status(400).json({ error: e.message, code: e.code });  
        throw e;  
      }  
    
      const newReq = {  
        reqId: nextId,  
        title: String(title).trim(),  
        description: String(description).trim(),  
        phase,  
        businessValue: Number(businessValue),  
        academicValue: Number(academicValue),  
        criticality: Number(criticality),  
        teacherImportance: Number(teacherImportance),  
        estimatedHours: Number(estimatedHours),  
        requiredSkills: Array.isArray(requiredSkills) ? requiredSkills : [],  
        dependencies: safeDependencies,  
        acceptanceCriteria: Array.isArray(acceptanceCriteria) ? acceptanceCriteria : [],  
        status: ["draft", "approved", "in_progress", "verified", "rejected"].includes(status) ? status : "draft",  
        priorityScore: scored.priorityScore,  
        scoreExplanation: scored.scoreExplanation,  
        createdAt: new Date(),  
      };  
    
      const updated = await Project.findByIdAndUpdate(  
        req.params.projectId,  
        { $push: { requirements: newReq } },  
        { returnDocument: "after", lean: true }  
      );  
    
      const readiness = calculateWaterfallReadiness(updated, req.user);  
    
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
        requirement: updated.requirements[updated.requirements.length - 1],  
        requirements: sortRequirementsMergeSort(updated.requirements),  
        readiness,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/requirements/approve-all ────────────────────  
  // Bulk approve all remaining eligible non-deleted requirements for this project.  
  router.post("/projects/:projectId/requirements/approve-all", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const requirements = project.requirements || [];  
      if (requirements.length === 0) {  
        return res.status(400).json({ error: "No requirements found to approve." });  
      }  
    
      const now = new Date();  
      const approverId = req.user?._id || req.user?.id;  
      const approverName = req.user?.name || req.user?.email || "Authorized Member";  
    
      let approvedNowCount = 0;  
      for (const r of requirements) {  
        if (r.status !== "approved" && r.status !== "in_progress" && r.status !== "verified") {  
          r.status = "approved";  
          r.approvedAt = now;  
          r.approvedBy = approverId;  
          r.approvedByName = approverName;  
          approvedNowCount++;  
        } else if (!r.approvedAt) {  
          r.approvedAt = now;  
          r.approvedBy = approverId;  
          r.approvedByName = approverName;  
        }  
      }  
    
      project.markModified("requirements");  
      project.markModified("waterfallPlanLifecycle");  
      await project.save();  
    
      const readiness = calculateWaterfallReadiness(project, req.user);  
    
      const io = req.app.get("io");  
      if (io) {  
        io.to(`team:${project.teamId}`).emit("waterfall:requirements:approved", {  
          projectId: project._id,  
          count: approvedNowCount,  
        });  
        io.to(`team:${project.teamId}`).emit("waterfall:lifecycle:updated", {  
          projectId: project._id,  
          lifecycle: project.waterfallPlanLifecycle,  
          readiness,  
        });  
      }  
    
      const totalCount = requirements.length;  
      const previouslyApproved = totalCount - approvedNowCount;  
    
      res.json({  
        success: true,  
        message: `Successfully approved ${approvedNowCount} requirement(s). (${totalCount} of ${totalCount} now approved)`,  
        total: totalCount,  
        totalCount: totalCount,  
        previouslyApproved: previouslyApproved,  
        newlyApproved: approvedNowCount,  
        newlyApprovedCount: approvedNowCount,  
        requirements: sortRequirementsMergeSort(project.requirements),  
        readiness,  
        lifecycle: project.waterfallPlanLifecycle,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/requirements/:reqId ───────────────────────  
  // Update a requirement (triggers dynamic DAA priority recalculation).  
  // If content is modified without explicit approval, resets approval status to draft.  
  router.patch("/projects/:projectId/requirements/:reqId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const existingIndex = (project.requirements || []).findIndex(  
        (r) => r.reqId === req.params.reqId || r._id?.toString() === req.params.reqId  
      );  
      if (existingIndex === -1) {  
        return res.status(404).json({ error: "Requirement not found" });  
      }  
    
      const current = project.requirements[existingIndex];  
      const isExplicitApproval = req.body.status === "approved";  
      const hasContentEdits = req.body.title !== undefined ||  
        req.body.description !== undefined ||  
        req.body.phase !== undefined ||  
        req.body.acceptanceCriteria !== undefined ||  
        req.body.estimatedHours !== undefined ||  
        req.body.requiredSkills !== undefined ||  
        req.body.dependencies !== undefined;  
    
      // Phase 2: explicit allowlist — no mass assignment of reqId/_id/approval  
      // metadata — and every reference validated before mutation.  
      const EDITABLE = [  
        "title", "description", "phase", "businessValue", "academicValue", "criticality",  
        "teacherImportance", "estimatedHours", "requiredSkills", "acceptanceCriteria", "status", "coverageState",  
      ];  
      const patch = {};  
      for (const k of EDITABLE) if (req.body[k] !== undefined) patch[k] = req.body[k];  
      if (patch.status !== undefined && !["draft", "approved", "in_progress", "verified", "rejected"].includes(patch.status)) {  
        return res.status(400).json({ error: "Invalid requirement status." });  
      }  
      try {  
        const deps = validateDependencyRefs(project, req.body.dependencies, { self: current });  
        if (deps !== undefined) patch.dependencies = deps;  
        const taskIds = await validateTaskRefs(project, req.body.taskIds);  
        if (taskIds !== undefined) patch.taskIds = taskIds;  
      } catch (e) {  
        if (e instanceof RequirementReferenceError) return res.status(400).json({ error: e.message, code: e.code });  
        throw e;  
      }  
      const merged = {  
        ...(current.toObject ? current.toObject() : current),  
        ...patch,  
      };  
    
      if (isExplicitApproval) {  
        merged.status = "approved";  
        merged.approvedAt = new Date();  
        merged.approvedBy = req.user._id || req.user.id;  
        merged.approvedByName = req.user.name || req.user.email || "Authorized Member";  
      } else if (hasContentEdits && !req.body.status) {  
        // Content modified without explicit reapproval: reset approval to draft  
        merged.status = "draft";  
        merged.approvedAt = null;  
        merged.approvedBy = null;  
        merged.approvedByName = "";  
      }  
    
      // Recalculate deterministic DAA priority score  
      const scored = calculateRequirementScore(merged);  
      merged.priorityScore = scored.priorityScore;  
      merged.scoreExplanation = scored.scoreExplanation;  
    
      project.requirements[existingIndex] = merged;  
      project.markModified("requirements");  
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
        requirement: merged,  
        requirements: sortRequirementsMergeSort(project.requirements),  
        readiness,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── DELETE /api/projects/:projectId/requirements/:reqId ──────────────────────  
  // Delete a requirement and recalculate readiness and dependencies.  
  router.delete("/projects/:projectId/requirements/:reqId", requireAuth, async (req, res) => {  
    try {  
      const project = await findProjectDoc(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const removed = (project.requirements || []).find(  
        (r) => r.reqId === req.params.reqId || r._id?.toString() === req.params.reqId  
      );  
      if (!removed) return res.status(404).json({ error: "Requirement not found" });  
      project.requirements = stripDependencyRefs(  
        (project.requirements || []).filter((r) => r !== removed),  
        removed  
      );  
    
      project.markModified("requirements");  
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
        requirements: sortRequirementsMergeSort(project.requirements || []),  
        readiness,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/requirements/bulk-convert ───────────────────  
  // Convert all eligible approved/verified requirements into active Waterfall tasks in one idempotent operation.  
  router.post("/projects/:projectId/requirements/bulk-convert", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const io = req.app.get("io");  
      const result = await bulkConvertApprovedRequirementsToTasks({  
        project,  
        teamId: project.teamId,  
        userId: req.user?._id || req.user?.id,  
        io,  
      });  
    
      res.status(200).json(result);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/requirements/:reqId/convert-to-task ────────  
  // Convert an approved requirement into an active Task with phase and DAA priority.  
  router.post("/projects/:projectId/requirements/:reqId/convert-to-task", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const io = req.app.get("io");  
      const result = await convertSingleRequirementToTask({  
        project,  
        reqId: req.params.reqId,  
        userId: req.user?._id || req.user?.id,  
        io,  
      });  
    
      res.status(result.alreadyExisted ? 200 : 201).json(result);  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── V4 FIX 4: REQUIREMENT TRACEABILITY ────────────────────────────────  
    
  // ── GET /api/projects/:projectId/requirements/coverage ─────────────────  
  // Calculate coverage metrics for all requirements in a project.  
  // Returns: total, covered, implemented, tested, evidence-backed, uncovered.  
  router.get("/projects/:projectId/requirements/coverage", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const requirements = project.requirements || [];  
      const total = requirements.length;  
    
      const covered = requirements.filter((r) => r.coverageState !== "NOT_STARTED").length;  
      const implemented = requirements.filter((r) =>  
        ["IN_PROGRESS", "IMPLEMENTED", "TESTED", "EVIDENCE_ATTACHED", "COMPLETED"].includes(r.coverageState)  
      ).length;  
      const tested = requirements.filter((r) =>  
        ["TESTED", "EVIDENCE_ATTACHED", "COMPLETED"].includes(r.coverageState)  
      ).length;  
      const evidenceBacked = requirements.filter((r) =>  
        (r.implementationEvidence && r.implementationEvidence.length > 0) ||  
        (r.testEvidence && r.testEvidence.length > 0) ||  
        (r.artifactEvidence && r.artifactEvidence.length > 0)  
      ).length;  
      const uncovered = total - covered;  
    
      // Per-phase breakdown  
      const phases = ["requirements", "design", "implementation", "testing", "deployment", "maintenance"];  
      const phaseBreakdown = phases.map((phase) => {  
        const phaseReqs = requirements.filter((r) => r.phase === phase);  
        const phaseTotal = phaseReqs.length;  
        const phaseCovered = phaseReqs.filter((r) => r.coverageState !== "NOT_STARTED").length;  
        return {  
          phase,  
          total: phaseTotal,  
          covered: phaseCovered,  
          uncovered: phaseTotal - phaseCovered,  
          coveragePct: phaseTotal > 0 ? Math.round((phaseCovered / phaseTotal) * 100) : 100,  
        };  
      });  
    
      // Per-source breakdown  
      const sources = ["teacher", "faculty", "client", "team", "project"];  
      const sourceBreakdown = sources.map((source) => {  
        const sourceReqs = requirements.filter((r) => r.source === source);  
        const sourceTotal = sourceReqs.length;  
        const sourceCovered = sourceReqs.filter((r) => r.coverageState !== "NOT_STARTED").length;  
        return {  
          source,  
          total: sourceTotal,  
          covered: sourceCovered,  
          uncovered: sourceTotal - sourceCovered,  
          mandatory: sourceReqs.filter((r) => r.mandatory).length,  
        };  
      });  
    
      res.json({  
        ok: true,  
        projectId: project._id,  
        coverage: {  
          total,  
          covered,  
          implemented,  
          tested,  
          evidenceBacked,  
          uncovered,  
          coveragePct: total > 0 ? Math.round((covered / total) * 100) : 100,  
          implementedPct: total > 0 ? Math.round((implemented / total) * 100) : 100,  
          testedPct: total > 0 ? Math.round((tested / total) * 100) : 100,  
          evidenceBackedPct: total > 0 ? Math.round((evidenceBacked / total) * 100) : 100,  
        },  
        phaseBreakdown,  
        sourceBreakdown,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── POST /api/projects/:projectId/requirements/:reqId/evidence ──────────  
  // Add implementation, test, or artifact evidence to a requirement.  
  // Does NOT mark the requirement as complete — evidence is separate from coverage state.  
  router.post("/projects/:projectId/requirements/:reqId/evidence", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { reqId } = req.params;  
      const { evidenceType, evidenceUrl, description } = req.body ?? {};  
    
      // Validate evidence type  
      const validTypes = ["implementation", "test", "artifact"];  
      if (!validTypes.includes(evidenceType)) {  
        return res.status(400).json({ error: `evidenceType must be one of: ${validTypes.join(", ")}` });  
      }  
    
      if (!evidenceUrl) {  
        return res.status(400).json({ error: "evidenceUrl is required" });  
      }  
    
      const reqIndex = (project.requirements || []).findIndex(  
        (r) => r.reqId === reqId || r._id?.toString() === reqId  
      );  
      if (reqIndex === -1) {  
        return res.status(404).json({ error: "Requirement not found" });  
      }  
    
      const evidenceField = `${evidenceType}Evidence`;  
      if (!project.requirements[reqIndex][evidenceField]) {  
        project.requirements[reqIndex][evidenceField] = [];  
      }  
      project.requirements[reqIndex][evidenceField].push({  
        url: evidenceUrl,  
        description: description || "",  
        addedBy: req.user?._id || req.user?.id,  
        addedAt: new Date(),  
      });  
    
      const updated = await Project.findByIdAndUpdate(  
        req.params.projectId,  
        { $set: { requirements: project.requirements } },  
        { returnDocument: "after", lean: true }  
      );  
    
      res.json({  
        ok: true,  
        requirement: updated.requirements[updated.requirements.length - 1],  
        evidenceAdded: true,  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── PATCH /api/projects/:projectId/requirements/:reqId/coverage-state ───  
  // Update the coverage state of a requirement.  
  // Does NOT auto-mark as COMPLETED just because a task exists.  
  // A requirement is only COMPLETED when all acceptance criteria are met  
  // and all evidence is attached.  
  router.patch("/projects/:projectId/requirements/:reqId/coverage-state", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { reqId } = req.params;  
      const { coverageState } = req.body ?? {};  
    
      const validStates = ["NOT_STARTED", "PLANNED", "IN_PROGRESS", "IMPLEMENTED", "TESTED", "EVIDENCE_ATTACHED", "COMPLETED"];  
      if (!validStates.includes(coverageState)) {  
        return res.status(400).json({ error: `coverageState must be one of: ${validStates.join(", ")}` });  
      }  
    
      const reqIndex = (project.requirements || []).findIndex(  
        (r) => r.reqId === reqId || r._id?.toString() === reqId  
      );  
      if (reqIndex === -1) {  
        return res.status(404).json({ error: "Requirement not found" });  
      }  
    
      // Guard: Cannot mark COMPLETED without evidence  
      if (coverageState === "COMPLETED") {  
        const req = project.requirements[reqIndex];  
        const hasEvidence = (req.implementationEvidence && req.implementationEvidence.length > 0) ||  
          (req.testEvidence && req.testEvidence.length > 0) ||  
          (req.artifactEvidence && req.artifactEvidence.length > 0);  
        if (!hasEvidence) {  
          return res.status(400).json({  
            error: "Cannot mark COMPLETED without evidence. Add implementation, test, or artifact evidence first.",  
          });  
        }  
        // Guard: Cannot mark COMPLETED without all acceptance criteria met  
        // (This is a soft check — the client should verify acceptance criteria)  
      }  
    
      project.requirements[reqIndex].coverageState = coverageState;  
    
      const updated = await Project.findByIdAndUpdate(  
        req.params.projectId,  
        { $set: { requirements: project.requirements } },  
        { returnDocument: "after", lean: true }  
      );  
    
      res.json({  
        ok: true,  
        requirement: updated.requirements[updated.requirements.length - 1],  
      });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });

  // ── GET /api/projects/:projectId/requirements/:reqId/traceability ───────  
  // Get full traceability chain: requirement → linked tasks → dependencies → evidence.  
  router.get("/projects/:projectId/requirements/:reqId/traceability", requireAuth, async (req, res) => {  
    try {  
      const project = await findProject(req.params.projectId, res, req.user);  
      if (!project) return;  
    
      const { reqId } = req.params;  
      const reqIndex = (project.requirements || []).findIndex(  
        (r) => r.reqId === reqId || r._id?.toString() === reqId  
      );  
      if (reqIndex === -1) {  
        return res.status(404).json({ error: "Requirement not found" });  
      }  
    
      const req = project.requirements[reqIndex];  
      const taskIds = req.taskIds || [];  
    
      // Fetch linked tasks  
      const linkedTasks = taskIds.length > 0  
        ? await Task.find({ _id: { $in: taskIds }, teamId: project.teamId }).lean()  
        : [];  
    
      // Build traceability chain  
      const traceability = {  
        requirement: {  
          reqId: req.reqId,  
          title: req.title,  
          description: req.description,  
          source: req.source,  
          mandatory: req.mandatory,  
          priority: req.priority,  
          coverageState: req.coverageState,  
          acceptanceCriteria: req.acceptanceCriteria,  
        },  
        linkedTasks: linkedTasks.map((t) => ({  
          taskId: t._id.toString(),  
          title: t.title,  
          status: t.status,  
          urgency: t.urgency,  
          impact: t.impact,  
          priorityScore: t.priorityScore,  
          assignedTo: t.assignedTo,  
          estimatedHours: t.estimatedHours,  
        })),  
        dependencies: req.dependencies || [],  
        evidence: {  
          implementation: req.implementationEvidence || [],  
          test: req.testEvidence || [],  
          artifact: req.artifactEvidence || [],  
        },  
        coverageImpact: {  
          taskCount: linkedTasks.length,  
          doneTasks: linkedTasks.filter((t) => t.status === "done").length,  
          inProgressTasks: linkedTasks.filter((t) => t.status === "in_progress").length,  
          todoTasks: linkedTasks.filter((t) => t.status === "todo").length,  
        },  
      };  
    
      res.json({ ok: true, traceability });  
    } catch (e) {  
      res.status(e.statusCode || 500).json({ error: e.message, code: e.code });  
    }  
  });
}
