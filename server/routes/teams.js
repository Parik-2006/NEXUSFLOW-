/**
 * routes/teams.js — facade (NEXUSFLOW Phase 5). The Workspace (team) API now lives in
 * routes/teams/ (one module per domain); this file keeps every existing import path working.
 */
export { default } from "./teams/index.js";
export { resolveAuthUser, verifyTeamAccess, isAssignableMember, computeHealthScore } from "./teams/shared.js";
