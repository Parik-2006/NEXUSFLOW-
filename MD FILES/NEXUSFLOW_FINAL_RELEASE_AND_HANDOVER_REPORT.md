# NEXUSFLOW — Final Release and Handover Report

**Status: RELEASE PREPARED (2026-12-10) — production operations NOT started.**
This document records the final release workstream. No production database
connection, merge into `main` or deployment has been made. Live calls made:
three operator-approved AI requests (one per free provider) and unauthenticated
OAuth authorisation-endpoint checks (§H). The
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

## B. Git status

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
| **Fixed:** developer `.env` | the local `server/.env` `MONGO_URI` targets the Atlas database `nexusflow` (apparently production). `start.bat` now runs local development against a local database and the server ignores the remote URI in local-dev mode unless `ALLOW_REMOTE_DB_IN_DEV=1` |

## E. Database

| Item | Status |
|---|---|
| Production database | **confirmed read-only 2026-12-10:** Atlas `nexusflow`, the only application database on the cluster; MongoDB 8.0.40 (≥ 4.4 ✓), 3-member replica set, 42 collections, ≈1,861 documents, ≈2 MB. `githubcredentials` / `githubintegrations` empty → the AES-GCM migration is a verified no-op today |
| Backup | PREPARED, not run on production: `scripts/ops/backupDatabase.js` (driver-based logical backup; no Database Tools needed; refuses to write inside the repo; manifest with counts before/after, indexes, SHA-256). Atlas free clusters have no snapshots. A live dump is not point-in-time consistent; the manifest flags any change during the dump — take it in a write pause |
| Restore verification | PREPARED and rehearsed locally: `scripts/ops/restoreVerify.js` restores only into an empty local database and compares file hash, count, content hash and indexes per collection. Rehearsal 50/50 identical; corruption detected (ledger 45) |
| Local development | isolated: `start.bat` uses a local persistent replica set; a remote `MONGO_URI` is ignored in local dev unless explicitly allowed (ledger 44). The local `.env` still names the production database for operator scripts |
| Migration previews / applies | NOT STARTED (need approval) |
| Production backend today | `https://nexusflow-nxeg.onrender.com` answers 404 on `/health/*` → pre-Phase-1 code; release order stays backend → GitHub token migration → task-graph backfill → frontend |

## F. DAA

Unchanged in this workstream; reference, seeded and logic suites pass (unit 150+, logic 142). Formulas and guarantees: `docs/DAAIntegration.md`.

## G. AI

Registry re-verified 2026-12-10 against official pages (ledger 42). Routable: Gemini `gemini-2.5-flash-lite`, Groq `openai/gpt-oss-20b`, `openai/gpt-oss-120b`; OpenRouter only operator-listed `:free` ids. `gemini-2.5-flash` withdrawn (no free-tier entry found). No OpenAI (or other paid) provider route exists in the code.

| Provider | Live check 2026-12-10 (one request each, operator-approved) |
|---|---|
| Gemini `gemini-2.5-flash-lite` | **ok** ("OK", 1.6 s, $0.00) |
| Groq `openai/gpt-oss-20b` | **ok** ("OK", 0.35 s, $0.00) |
| OpenRouter `google/gemma-4-26b-a4b-it:free` | **429 rate limited** — not retried; free-route connectivity unconfirmed. Free accounts: 50 free requests/day, 20/min |

When no free provider answers, every AI surface reports a stable reason — free-tier quota exhausted, rate limit reached, provider temporarily unavailable, no eligible free model, configuration missing, request timed out — shown in a themed notice (advisor chat) or as "Deterministic (not AI) · <reason>" (decision, guidance). Provider error text, keys and infrastructure are never shown. Answers are labelled "AI-generated · <provider> (free tier)". Gemini free tier: prompts "used to improve our products" (SECURITY.md).

## H. External integrations

| Service | Status |
|---|---|
| Google OAuth | Vercel callback **registered** (re-checked 2026-12-10: accepted; same-host wrong path rejected). Render `GOOGLE_REDIRECT_URI` must switch to it at the frontend step (runbook §6.4 step 12). Full sign-in with a test account: NOT RUN (hosted acceptance) |
| GitHub OAuth | flow uses server-side state, so the onrender callback stays valid behind the proxy; registration not verifiable signed out → operator confirms in GitHub settings. Connect/sync with a test repo: NOT RUN. `GITHUB_TOKEN_ENCRYPTION_KEY` absent locally; must exist on Render before the backend release |
| E-mail (password recovery) | **Intentionally excluded from the current production release (operator decision 2026-12-10).** Email-based password recovery is not configured; the application states honestly that it is unavailable (API 503 `PASSWORD_RECOVERY_UNAVAILABLE`, identical for every address, no token created; banner on the forgot-password screen). Optional HTTPS (Brevo, Resend) and SMTP transports are retained for future use. Sign-up, password login and Google sign-in are unaffected |
| Credentials | retained by operator decision; residual exposure documented (SECURITY.md); nothing revoked, replaced, printed or committed |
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

## K. Feature availability (final decisions, 2026-12-10)

Classic, Waterfall, **Scrum: enabled** (`SCRUM_PRODUCTION_ENABLED=true`; exact configuration tested — integration gate test, Scrum suites 14/14 under the release configuration, also run by Release validation). Kanban, Hybrid: disabled in production (hard-blocked when `NODE_ENV=production`, even with the experimental flag or a stray development channel — tested). AI: optional, free routes only, truthful when unavailable. E-mail password recovery: out of scope (unavailable, stated honestly). Web only; native and multi-instance deployment out of scope.

## L. Cost

No paid operation performed. Services planned: Vercel Hobby, Render free (sleeps after 15 min idle; 750 instance-hours per month), Atlas free (0.5 GB, 500 connections), free AI tiers, GitHub Actions (public repository). Never unlimited: free quotas apply and can change.

## M. Rollback

Per deployment guide §11. The previous Render and Vercel deployments must be identified before release. After the GitHub CBC → GCM migration the pre-Phase-4 backend cannot read credentials: restore only the two credential collections from the backup, or accept "reconnect required".

## N. Verdict (before production operations)

| Area | Status |
|---|---|
| Software implementation | **READY** — candidate `ffd1f32` (+ docs-only head), CI / Security / Release validation success |
| Production branch | **READY, not integrated** — `main` = `69a5f9a`, fast-forward possible |
| Backend deployment | NOT DEPLOYED (live backend is pre-Phase-1) |
| Frontend deployment | NOT DEPLOYED (live frontend is the old build) |
| Production database | confirmed (`nexusflow`, 8.0.40); backup / previews / migrations awaiting approval |
| Hosted application | NOT VERIFIED |
| Final web release | **NOT RELEASED** — awaiting operator approval of the production runbook (guide §6.4) and the operator-only dashboard steps (guide §6.5) |

Email-based password recovery is intentionally not configured for the current production release; optional HTTPS and SMTP transports are retained, and the application displays an honest unavailable message.

## O. Approval still required

Production backup, migration previews and applies, the merge into `main`, and the Render/Vercel deployments have not been approved. The operator's 2026-12-10 instruction approved the live AI checks and release preparation and kept the production approval requirements in force.
