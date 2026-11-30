/**
 * routes/kanban/index.js — NEXUSFLOW Phase 5 modularisation of routes/kanban.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import { Router } from "express";
import { registrations as boardRegistrations } from "./boardRoutes.js";
import { registrations as flowRegistrations } from "./flowRoutes.js";
import { registrations as blockerRegistrations } from "./blockerRoutes.js";
import { registrations as policyRegistrations } from "./policyRoutes.js";

const router = Router();

// Exact original registration order across modules (route precedence preserved).
for (const [, register] of [...boardRegistrations, ...flowRegistrations, ...blockerRegistrations, ...policyRegistrations].sort((a, b) => a[0] - b[0])) register(router);

export default router;
