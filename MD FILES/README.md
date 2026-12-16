# MD FILES — documentation index

Consolidated 2026-11-30 (Phase 5.1, Task 12 — closes D-36). **Nothing was deleted.**
The top level of this folder now holds only current documents; the 67 historical
documents (V2–V4 plans, audits, agent prompts, superseded reference snapshots) were
moved with `git mv` (history preserved) into `archive/`. Where an archived document
disagrees with a current one, **the current document wins** — archived documents may
describe features, providers, auth flows or test counts that no longer exist.

## Current documentation set

| Topic | Document |
|---|---|
| **Final release status and handover (start here)** | `NEXUSFLOW_RELEASE_HANDOVER.md` |
| Overview, features, status | `../README.md` |
| Developer setup and tests | `../RUN.md` |
| Architecture | `../docs/Architecture.md` |
| DAA technical reference | `../docs/DAAIntegration.md` |
| Security | `../SECURITY.md` |
| Deployment, environment, migrations | `NEXUSFLOW_DEPLOYMENT_AND_MIGRATION_GUIDE.md` |
| Release gates and readiness (Phase 5.1) | `NEXUSFLOW_FINAL_RELEASE_ACCEPTANCE_AUDIT.md` |
| Release checklist (Phase 5.1) | `NEXUSFLOW_RELEASE_CHECKLIST.md` |
| Phase 5.1 changes and evidence | `NEXUSFLOW_PHASE_5_1_IMPLEMENTATION_REPORT.md` |
| Phase 5.1 verification ledger (every command, commit, result) | `NEXUSFLOW_PHASE_5_1_VERIFICATION_LEDGER.md` |
| Earlier release report (superseded by `NEXUSFLOW_RELEASE_HANDOVER.md`) | `NEXUSFLOW_FINAL_RELEASE_AND_HANDOVER_REPORT.md` |
| Feature status and D-1…D-36 baseline (Phase 5) | `NEXUSFLOW_FINAL_ENGINEERING_AUDIT.md` (D-matrix re-verified in the Phase 5.1 acceptance audit) |

Other current material: `../docs/MENTOR_DEMO_GUIDE.md`, `../docs/ProductVision.md`, `../docs/UserFlow.md` (product narrative; feature availability per the acceptance audit).

## Implementation reports (engineering history of the hardening programme)

- `NEXUSFLOW_PHASE_1_IMPLEMENTATION_REPORT.md` … `NEXUSFLOW_PHASE_5_IMPLEMENTATION_REPORT.md`, then `NEXUSFLOW_PHASE_5_1_IMPLEMENTATION_REPORT.md`

## Kept at top level for tooling

- `NEXUSFLOW_V3_SHARED_CONTRACT.md` — historical contract, read as a fixture by `server/scripts/testNexusflowV3.js` (legacy suite); not current documentation.

# Archive (`archive/`)

## Technical reference — superseded snapshot (pre-Phase-5; see current docs) (7)

- `archive/NEXUSFLOW_AI_HANDOFF_CONTEXT.md`
- `archive/NEXUSFLOW_API_AND_SOCKET_REFERENCE.md`
- `archive/NEXUSFLOW_ARCHITECTURE_MAP.md`
- `archive/NEXUSFLOW_FEATURE_STATUS.md`
- `archive/NEXUSFLOW_FILE_INDEX.md`
- `archive/NEXUSFLOW_MASTER_PROJECT_CONTEXT.md`
- `archive/NEXUSFLOW_TECHNICAL_RISKS.md`

## Historical audit / status report (32)

- `archive/ARTIFACT_SAVE_DELETE_FIX_REPORT.md`
- `archive/MANUAL_TESTING_PHASE_6_RESULTS.md`
- `archive/NEXUSFLOW_3.0_FORENSIC_AUDIT_AGENT2.md`
- `archive/NexusFlow_V4_Classic_Guide_and_Scrum_Analytics_Audit.md`
- `archive/NexusFlow_V4_Classic_Restoration_and_Scrum_Scroll_Audit.md`
- `archive/NexusFlow_V4_Documentation_Methodology_Release_Safety_Audit.md`
- `archive/NexusFlow_V4_Final_Two_Fixes_Audit.md`
- `archive/NexusFlow_V4_Four_Fixes_Integrated_Final_Audit.md`
- `archive/NexusFlow_V4_GitHub_OAuth_Backend_Hardening_Audit.md`
- `archive/NexusFlow_V4_GitHub_Workspace_Memory_Documentation_Audit.md`
- `archive/NexusFlow_V4_GitHub_Workspace_Tab_and_Memory_Audit.md`
- `archive/NexusFlow_V4_Git_Release_and_Branch_Synchronization_Audit.md`
- `archive/NexusFlow_V4_Part2_Current_Implementation_Status.md`
- `archive/NexusFlow_V4_Scrum_Delete_Sprint_and_Retrospective_Audit.md`
- `archive/NexusFlow_V4_Scrum_Development_Enablement_Audit.md`
- `archive/NexusFlow_V4_Scrum_Fix_5_Finalization_Audit.md`
- `archive/NexusFlow_V4_Scrum_Fixes_1_to_4_Audit.md`
- `archive/NexusFlow_V4_Scrum_Health_Risk_Persistence_Audit.md`
- `archive/NexusFlow_V4_Scrum_Production_Release_and_Deployment_Audit.md`
- `archive/NexusFlow_V4_Scrum_RealData_Insights_Graph_Audit.md`
- `archive/NexusFlow_V4_Scrum_Redesign_Audit_Report.md`
- `archive/NexusFlow_V4_Scrum_Sprint_Generation_DAG_Fix_Audit.md`
- `archive/NexusFlow_V4_Version4_Main_Synchronization_Report.md`
- `archive/NexusFlow_V4_Waterfall_Protection_Regression_Audit.md`
- `archive/NexusFlow_V4_Waterfall_Three_Fixes_Final_Audit.md`
- `archive/NexusFlow_V4_Waterfall_Workspace_Redesign_Artifact_Gating_Audit.md`
- `archive/NexusFlow_V4_Workstreams_11-15_Execution_Report.md`
- `archive/NexusFlow_V4_Workstreams_16-20_Execution_Report.md`
- `archive/PHASE_0_AUDIT.md`
- `archive/waterfall_artifact_approval_finalization_audit.md`
- `archive/waterfall_bulk_requirement_approval_audit.md`
- `archive/waterfall_duplicate_react_key_fix_report.md`

## Historical — agent prompt / work order (7)

- `archive/NexusFlow_V4_First_5_Fixes_Agent_Prompts.md`
- `archive/NexusFlow_V4_Next_5_Fixes_Agent_Prompts.md`
- `archive/NexusFlow_V4_Next_5_Implementation_Agent_Prompts.md`
- `archive/NexusFlow_V4_Workstreams_11-15_Implementation_Prompts.md`
- `archive/NexusFlow_V4_Workstreams_16-20_Implementation_Prompts.md`
- `archive/NexusFlow_V4_Workstreams_21-25_Implementation_Prompts.md`
- `archive/NexusFlow_V4_Workstreams_26-30_Implementation_Prompts.md`

## Historical plan / design document (22)

- `archive/LOCAL_AI_RESEARCH_FOUNDATION.md`
- `archive/MANUAL_TESTING_PHASE_6.md`
- `archive/NEXUSFLOW_V2.0_ARCHITECTURE_PLAN_UPDATED.md`
- `archive/NEXUSFLOW_V3.0_ARCHITECTURE_PLAN.md`
- `archive/NEXUSFLOW_V3_AGENT2_IMPLEMENTATION.md`
- `archive/NEXUSFLOW_V3_INTEGRATION.md`
- `archive/NEXUSFLOW_V3_INTEGRATION_MATRIX.md`
- `NEXUSFLOW_V3_SHARED_CONTRACT.md`
- `archive/NexusFlow_V4_Kanban_Implementation_Plan.md`
- `archive/NexusFlow_V4_Master_Ideas_Plan.md`
- `archive/NexusFlow_V4_Part_2_Remaining_Architecture_Roadmap.md`
- `archive/NexusFlow_V4_Scrum_Implementation_Plan.md`
- `archive/NexusFlow_V4_Waterfall_Implementation_Plan(2).md`
- `archive/PHASE_1_DATABASE_ARCHITECTURE.md`
- `archive/PHASE_1_MIGRATION_PLAN.md`
- `archive/PHASE_2_PROJECT_INTELLIGENCE.md`
- `archive/PHASE_3_AI_TASK_DECOMPOSITION.md`
- `archive/PHASE_4_AI_PROJECT_ASSISTANT.md`
- `archive/PHASE_5_DECISION_RECOMMENDATION.md`
- `archive/PHASE_6_STUDENT_PROJECT_GUIDANCE.md`
- `archive/WATERFALL_ARTIFACT_PLAN_GATING_IMPLEMENTATION.md`
- `archive/version4.0_5-fixes.md`

