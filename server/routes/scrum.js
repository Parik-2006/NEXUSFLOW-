/**
 * routes/scrum.js — facade (NEXUSFLOW Phase 5). The Scrum API now lives in
 * routes/scrum/ (one module per domain); this file keeps every existing import path working.
 */
export { default } from "./scrum/index.js";
export { SCRUM_TASK_STATUSES, getScrumTaskQuery } from "./scrum/shared.js";
