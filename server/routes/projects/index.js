/**
 * routes/projects/index.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import { Router } from "express";
import { registerIdParams } from "../../utils/httpSafety.js";
import { requireAuth } from "../../auth.js";
import { requireProjectAccess } from "../../middleware/authorization.js";
import { findProject } from "./shared.js";
import { register as registerProject } from "./projectRoutes.js";
import { register as registerMemory } from "./memoryRoutes.js";
import { register as registerPlan } from "./planRoutes.js";
import { register as registerArtifact } from "./artifactRoutes.js";
import { register as registerPhaseGate } from "./phaseGateRoutes.js";
import { register as registerRequirement } from "./requirementRoutes.js";
import { register as registerDecision } from "./decisionRoutes.js";
import { register as registerKnowledge } from "./knowledgeRoutes.js";
import { register as registerAiAssistant } from "./aiAssistantRoutes.js";
import { register as registerIntelligence } from "./intelligenceRoutes.js";
import { register as registerHealth } from "./healthRoutes.js";
import { register as registerRisk } from "./riskRoutes.js";
import { register as registerRetrospective } from "./retrospectiveRoutes.js";
import { register as registerAcademic } from "./academicRoutes.js";

const router = Router();
// Phase 5 (Task 12): malformed ObjectIds are rejected with 400 before any handler or query.
registerIdParams(router, ["projectId","taskId","memoryId","itemId","recId","compId","decisionId","resourceId","convId","messageId"]);

// ── Router-level project guard (Phase 1 / D-2) ───────────────────────────────
// Runs for EVERY /projects/:projectId/* request entering this router — under
// both the /api and the root dual-mount, and for later routers (github,
// workstreams) whose paths share the prefix. It authenticates, resolves the id
// (project id, or a team id for legacy clients) read-only, and requires
// membership. Assigned faculty pass this guard; member-only handlers still
// re-check via findProject().
router.use(
  "/projects/:projectId",
  requireAuth,
  requireProjectAccess({ param: "projectId", allowTeamId: true, allowFaculty: true }),
  (req, res, next) => {
    // Assigned faculty (non-members) are read-only except on the review /
    // academic-evaluation endpoints that exist for them.
    const m = req.projectAccess?.membership;
    if (m?.isFaculty && req.method !== "GET" && !/\/(teacher-reviews|academic-evaluation)(\/|$)/.test(req.path)) {
      return res.status(403).json({ error: "Forbidden: faculty access is read-only here.", code: "FACULTY_READ_ONLY" });
    }
    next();
  }
);
registerProject(router);
registerMemory(router);
registerPlan(router);
registerArtifact(router);
registerPhaseGate(router);
registerRequirement(router);
registerDecision(router);
registerKnowledge(router);
registerAiAssistant(router);
registerIntelligence(router);
registerHealth(router);
registerRisk(router);
registerRetrospective(router);
registerAcademic(router);

export default router;
