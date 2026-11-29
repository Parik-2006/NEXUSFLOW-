/**
 * routes/scrum/index.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import { Router } from "express";

import { register as registerSetup } from "./setupRoutes.js";
import { register as registerAnalytics } from "./analyticsRoutes.js";
import { register as registerSprint } from "./sprintRoutes.js";
import { register as registerRetrospective } from "./retrospectiveRoutes.js";
import { register as registerBacklog } from "./backlogRoutes.js";
import { register as registerPlanning } from "./planningRoutes.js";
import { register as registerCapacity } from "./capacityRoutes.js";
import { register as registerDependency } from "./dependencyRoutes.js";
import { register as registerCopilot } from "./copilotRoutes.js";

const router = Router();

registerSetup(router);
registerAnalytics(router);
registerSprint(router);
registerRetrospective(router);
registerBacklog(router);
registerPlanning(router);
registerCapacity(router);
registerDependency(router);
registerCopilot(router);

export default router;
