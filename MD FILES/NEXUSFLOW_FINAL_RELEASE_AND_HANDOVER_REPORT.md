# NEXUSFLOW — Final Release and Handover Report

**Status: CHECKPOINT 1 — release prepared, production operations NOT started.**
This document records the final release workstream. Everything here up to
§N was done without production access: no production database connection, no
merge into `main`, no deployment, and no live provider, OAuth or SMTP call. The
production phase (backup, migrations, merge, deployment, hosted verification)
waits for the operator approval requested in §O. This report will be updated
with the actual outcome; until then **NEXUSFLOW has not been released**.

Evidence for every result: `NEXUSFLOW_PHASE_5_1_VERIFICATION_LEDGER.md`,
rows 29 onward.

## A. Executive summary

NEXUSFLOW is a project-management and project-intelligence platform: Expo/React
Native web client, Node/Express + Socket.IO backend, MongoDB, deterministic DAA
engines, and an optional zero-cost AI layer. Phases 1–5.1 hardened security,
data integrity, the DAA engines, AI cost policy, multi-instance coordination and
documentation.

This workstream so far:
- made the **Release validation gate real and green**. Before, it could not be triggered (dispatch-only and not on the default branch) and could not fail (the runner always exited 0, and `| tee` ran without `pipefail`). Making it strict exposed and fixed 6 real CI-only legacy failures;
- closed 3 security issues found in review: the bcrypt 72-byte truncation, a password-reset request that signed the account owner out, and the dev-only driver advisories;
- typed the AI, task-search and repository-context boundaries;
- verified the web session in Chromium, Firefox and WebKit.

**Release scope proposed:** production web app (Vercel) + one Render backend
instance + MongoDB Atlas. Native Android/iOS out of scope.

## B. Git status (at checkpoint)

| Item | Value |
|---|---|
| Release candidate | `branch5.1` head at the checkpoint commit (this document's commit), tagged `rv-<sha>`; application code last changed in `bfd69a1` |
| Workflow evidence | `bfd69a1`: Release validation **success** (run 48478165569, 81/81 strict). CI / Security / Release validation on the checkpoint commit: reported in the checkpoint message; recorded as ledger row 39 with the next commit |
| Remote `main` | `69a5f9a` (unchanged) |
| Local `main` | `6e9c8d6` (unchanged). **No unique commits**: it is 2 commits *behind* `origin/main` (`b0b59d3` docs, `69a5f9a` merge of PR #5); merge-base = `6e9c8d6` |
| Ancestry | both `origin/main` and local `main` are ancestors of `branch5.1` (82 commits ahead of `origin/main`) |
| Other branches | branch1–5, version2.0–4.0, sparkling-felidae, backup/main-before-version2-sync-2026-08-31, parik: untouched |
| Tags added | annotated `rv-*` tags only (release-validation triggers). No GitHub release published |

**Proposed merge strategy (Task 13):** `origin/main` is an ancestor of the
candidate, so the integration is a **fast-forward of `main` to the candidate**:
no merge commit, no conflicts, no history rewritten, no force-push. First
create a preservation branch `preserve/main-before-release` at `69a5f9a`.
Afterwards local `main` is fast-forwarded too; its only commit `6e9c8d6` is
already in that history.

## C. Technology stack (verified versions)

Node 24.x · Express 4.22 · Mongoose 9.13 / MongoDB Node driver 7.9.1
(server ≥ 4.4) · Socket.IO 4.8 · Expo SDK 58.1.2 / React 19.3 / React Native
0.88.2 / expo-router 58.0.35 · bcryptjs 3.0.3 · test DB harness
mongodb-memory-server 12.0.0 (MongoDB 8.3.16 binary) · Atlas free tier runs
MongoDB 8.0.

## D. Security

| Area | Result |
|---|---|
| Dependency audit (2026-12-10) | server production **0**, server all (incl. dev) **0**, client **0**. Dev-only advisories closed by `mongodb-memory-server` 12 (driver ^7.9); its breaking changes do not apply here |
| Password storage | bcryptjs, **cost 10**, pre-save hook; synthetic-user test: stored `$2b$10$…`, plaintext nowhere, e-mail trimmed + lower-cased + unique, `password` `select:false`, no hash or `password` field in login or `/api/me`, profile PATCH allowlist cannot set it, reset tokens stored as SHA-256 hex only. Google sign-ups get a random 32-byte password (no usable password login) |
| **Fixed:** bcrypt truncation | bcrypt ignores bytes after 72; the policy allowed 128 characters. Signup and reset now refuse > 72 UTF-8 bytes (client mirror too); existing longer passwords still sign in |
| **Fixed:** reset request revoked sessions | `POST /auth/forgot-password` revoked every web session at request time (anyone knowing an address could sign the owner out). Revocation now happens on reset completion; the regression test fails on the old code |
| Browser sessions | HttpOnly `nf_rt` (Path=/api/auth, SameSite=Lax, 14 days, Secure forced in production), 15-min in-memory access token, rotation + family revocation, CSRF header + Origin allowlist, tokenVersion revocation on reset, sockets disconnected on reset |
| Cross-browser | Chromium 153, Firefox 159, WebKit 27.2: no credential in web storage, reload restores, CSRF 403, logout → refresh refused, 0 CSP violations. WebKit is not Safari |
| Secrets | gitleaks full history clean; allowlist = 4 anchored exact values (synthetic fixtures). Production web bundle: 0 key patterns, 0 server variable values |
| TypeScript | explicit `any` (AST) 343 → **339**; auth context, API client, session, socket, AI-chat, task-search and GitHub-context boundaries have none. The rest is presentation code (Scrum panels); < 150 not pursued |
| **Finding:** developer `.env` | the local `server/.env` `MONGO_URI` targets the Atlas database `nexusflow`, apparently production. `start.bat` therefore writes to production data. Test suites are protected by the DB guard. Recommendation: a separate dev database or local replica set |

## E. Database (at checkpoint)

| Item | Status |
|---|---|
| MongoDB version | Atlas free tier = 8.0 per Atlas docs (≥ 4.4 required). **Actual cluster version not yet confirmed** (needs production access) |
| Backup | NOT STARTED. Atlas free clusters have no cloud snapshots → logical `mongodump`. **MongoDB Database Tools are not installed on this machine** (free; install needs approval). A live dump is not point-in-time consistent unless writes are paused (maintenance window) or `--oplog` is supported by the tier — to be decided |
| Restore verification | NOT STARTED (needs a separate non-production database: a second free cluster is not allowed in the same Atlas project; use a local replica set or another free project) |
| Migration previews / applies | NOT STARTED |
| Production backend today | `https://nexusflow-nxeg.onrender.com` answers 404 on `/health/live`, `/health/ready`, `/health`, so it runs **pre-Phase-1 code** (consistent with `main`). It can read only CBC GitHub tokens, which confirms the release order: backend → GitHub token migration → task-graph backfill → frontend |

## F. DAA

Unchanged in this workstream; reference, seeded and logic suites pass (unit 150+, logic 142). Formulas and guarantees: `docs/DAAIntegration.md`.

## G. AI (mocked only so far)

| Provider | Registry route (verified 2026-11-26) | Live status |
|---|---|---|
| Gemini | gemini-2.5-flash, -flash-lite (CONDITIONALLY_AVAILABLE: free tier ends if billing is linked; 2.5 access limited to projects that used it) | NOT RUN, needs approval. Local key present |
| Groq | openai/gpt-oss-20b, -120b | NOT RUN, needs approval. Local key present |
| OpenRouter | `:free` variants only (OPENROUTER_FREE_MODELS); `openrouter/free` disabled | NOT RUN, needs approval. Free accounts: 50 free requests per day, and failed requests count |

## H. External integrations

| Service | Status |
|---|---|
| Google OAuth | mocked tests only; local client id + redirect `…onrender.com/api/auth/google/callback` present |
| GitHub OAuth | mocked tests only; local client id present; **`GITHUB_TOKEN_ENCRYPTION_KEY` absent locally** (Render value unknown) |
| SMTP | **not configured** (no SMTP variable in local `.env`); live password-reset e-mail is BLOCKED until a free SMTP account is provided |
| Atlas / Render / Vercel | dashboards not accessible from this session; Render and Vercel auto-deploy settings unknown |
| Native | out of scope |

## I. Deployment (at checkpoint)

| Item | Value |
|---|---|
| Frontend (current production) | `https://nexusflow-eta.vercel.app` — serves the old build: no CSP header, deep links 404 (no SPA fallback), no `/api` proxy |
| Backend (current production) | `https://nexusflow-nxeg.onrender.com` — pre-Phase-1, free tier (27.5 s cold start observed) |
| Released commit | none |

## J. Testing (this workstream)

| Suite | Result |
|---|---|
| Release validation (CI) | **success on `bfd69a1`**: legacy all-81 against the isolated server 81/81 (strict), mocked-AI pair 2/2, benchmarks; isolated classification 60 PASS / 6 FAIL / 15 BLOCKED (expected: AI keys absent, Scrum channel off, server needed) |
| Local hermetic legacy (no developer `.env`) | 81/81 |
| Security suite (MongoDB 8.3.16 binary) | 202/202; new password-storage 7/7, policy 4/4 |
| Client | tsc 0, tests 36/36 |
| Cross-browser | 3/3 engines pass |
| Earlier full sequential pass (Phase 5.1) | ledger rows 24–27 (not repeated for unchanged code) |

## K. Feature availability (proposed for this release)

Classic, Waterfall: available. Scrum: behind `SCRUM_PRODUCTION_ENABLED` (operator decides). Kanban: development only. Hybrid: experimental backend only. Both stay refused in production even with the experimental flag (tested). AI features: optional and truthful when unavailable.

## L. Cost

No paid operation performed. Services planned: Vercel Hobby, Render free (sleeps after 15 min idle; 750 instance-hours per month), Atlas free (0.5 GB, 500 connections), free AI tiers, GitHub Actions (public repository). Never unlimited: free quotas apply and can change.

## M. Rollback

Per deployment guide §11. The previous Render and Vercel deployments must be identified before release. After the GitHub CBC → GCM migration the pre-Phase-4 backend cannot read credentials: restore only the two credential collections from the backup, or accept "reconnect required".

## N. Verdict at checkpoint

Prepared and verified for release, **not released**. Gate 3 (Release
validation) now passes. Gates 23 (live services) and 24 (production
configuration + migrations) need the approvals below.

## O. Approval requested (Checkpoint 1)

See the session's checkpoint message for the itemised operations and the exact
targets to confirm.
