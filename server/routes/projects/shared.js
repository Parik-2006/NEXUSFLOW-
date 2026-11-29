/**
 * routes/projects/shared.js — NEXUSFLOW Phase 5 modularisation of routes/projects.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */
import mongoose from "mongoose";
import { authorizeProjectAccess } from "../../services/accessControlService.js";

// ── Helper: verify project exists, check authorization, and return it ────────
export async function findProject(projectId, res, user = null, { lean = true } = {}) {
  if (!mongoose.isValidObjectId(projectId)) {
    res.status(400).json({ error: "invalid_project_id" });
    return null;
  }
  // Phase 1 (D-2/D-5/D-6): central, id-only, fail-closed authorization. A
  // project with no team, a missing team, or a non-member caller is rejected.
  const effectiveUser = user || res?.req?.user;
  const result = await authorizeProjectAccess(projectId, effectiveUser, { allowTeamId: false, lean });
  if (result.error) {
    if (result.status === 404) res.status(404).json({ error: "project_not_found" });
    else res.status(result.status).json({ error: result.error, code: result.code });
    return null;
  }
  return result.project;
}

// ── Helper: get real Mongoose document with .save() and subdocument methods ──
export async function findProjectDoc(projectId, res, user = null) {
  return findProject(projectId, res, user, { lean: false });
}
