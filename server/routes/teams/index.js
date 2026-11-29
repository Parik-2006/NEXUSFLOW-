/**
 * routes/teams/index.js — NEXUSFLOW Phase 5 modularisation of routes/teams.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import { Router } from "express";
import { registerIdParams } from "../../utils/httpSafety.js";
import Team from "../../models/Team.js";
import { requireAuth } from "../../auth.js";
import { requireTeamAccess } from "../../middleware/authorization.js";

import { register as registerWorkspace } from "./workspaceRoutes.js";
import { register as registerMember } from "./memberRoutes.js";
import { register as registerInvitation } from "./invitationRoutes.js";
import { register as registerAiPlanning } from "./aiPlanningRoutes.js";
import { register as registerPlanning } from "./planningRoutes.js";
import { register as registerTask } from "./taskRoutes.js";
import { register as registerDependency } from "./dependencyRoutes.js";

const router = Router();
// Phase 5 (Task 12): malformed ObjectIds are rejected with 400 before any handler or query.
registerIdParams(router, ["teamId","taskId","invitationId","depId"]);

// ── Team-Scoped Authorization Guard ──────────────────────────────────────────
// STRICT IDOR ISOLATION: Verifies user is owner or member of :teamId for ALL subroutes
// Applies to every /api/teams/:teamId/* route in ANY router mounted after this
// one (discovery, workstreams, skills …). Read-only; sets req.teamAccess.
router.use("/teams/:teamId", requireAuth, requireTeamAccess({ param: "teamId" }));
registerWorkspace(router);
registerMember(router);
registerInvitation(router);
registerAiPlanning(router);
registerPlanning(router);
registerTask(router);
registerDependency(router);

export default router;
