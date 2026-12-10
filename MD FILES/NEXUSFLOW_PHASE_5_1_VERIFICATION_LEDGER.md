# NEXUSFLOW — Phase 5.1 verification ledger

Append-only record of every verification command run during Phase 5.1
closure (resumed 2026-12-09 after the low-memory interruption). One row per
run. Interrupted runs are recorded as INTERRUPTED, never as passed.

Machine: Windows 11, 15.6 GB RAM (≈2 GB free at resume; no orphaned
mongod/node processes from the interrupted session were found). Node v24.20.0.
All suites run sequentially, one at a time.

| # | Date | Commit | Command | Result | Passed | Failed | Blocked | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | 2026-12-09 | 6dc5d74 | GitHub Actions `CI` (push) | success | — | — | — | Counts not available (job logs need auth) |
| 2 | 2026-12-09 | 6dc5d74 | GitHub Actions `Security` (push) | **failure** | — | — | — | gitleaks: 2 findings, `aws-access-token` = synthetic `AKIAABCDEFGHIJKLMNOP` in `server/tests/security/phase51.aiContext.test.js:72,80` (commit fdbf792) |
| 3 | 2026-12-09 | 6dc5d74 + allowlist | gitleaks 8.30.1 `git` full history, repo `.gitleaks.toml` | no leaks | — | 0 | — | After exact-value allowlist of the synthetic key. Note: the push-triggered action scans only the pushed range, so this local full-history scan is the evidence for the history fix |
| 4 | 2026-12-09 | 84ecde8 | `npm run check:syntax` | pass | 377 files | 0 | 0 | |
| 5 | 2026-12-09 | 84ecde8 | `node --test --test-concurrency=1 tests/unit/*.test.js` | pass | 146 | 0 | 0 | 142 + 4 Phase 5.1 bounded-reach; 34 files |
| 6 | 2026-12-09 | 84ecde8 | `npm run test:jest-compat` (concurrency 1) | pass | 51 | 0 | 0 | |
| 7 | 2026-12-09 | 84ecde8 | `npm run test:security` | pass | 202 | 0 | 0 | includes phase51 session 12 + aiContext 5 |
| 8 | 2026-12-09 | 84ecde8 | `npm run test:integration` | pass | 69 | 0 | 0 | includes phase51 methodology gates 8 + migration rehearsal 5 |
| 9 | 2026-12-09 | 84ecde8 | `npm run test:distributed` | pass | 37 | 0 | 0 | includes 4 graph reconciliation + 6 proxy topology |
| 10 | 2026-12-09 | 84ecde8 | `test:logic` scripts, one by one | pass | 54+11+22+30+17+8 | 0 | 0 | TaskPriorityEngine 54, ScrumV4 11, Fixes1to5 22, LocalAICore 30, DomainMethodology 17, ReactKeyDedup 8 |
| 11 | 2026-12-09 | 84ecde8 | `node scripts/testOmniRouteZeroCostPolicy.js` | pass | 33 | 0 | 0 | zero-cost policy |
| 12 | 2026-12-09 | 84ecde8 | GitHub Actions `CI` + `Security` (push) | **failure** / **failure** | — | — | — | CI: `expo install --check` (SDK 58 patch releases). Security: server production audit — critical MongoDB driver advisories published 2026-12-08 → fixed in f1df42b |
| 13 | 2026-12-09 | f1df42b (Mongoose 9.13 / driver 7.9.1) | syntax, unit, jest-compat, security, integration, distributed, logic, zero-cost (sequential) | pass | 377 files / 146 / 51 / 202 / 69 / 37 / 142 / 33 | 0 | 0 | 58 `new` → `returnDocument` conversions; 0 Mongoose deprecation warnings at the end. Security and distributed ran before the `ws` override was applied to the lockfile — re-run on the final commit (below) |
| 14 | 2026-12-09 | f1df42b | `npm audit` server `--omit=dev` / server all / client | 0 / 3 critical (dev-only) / 0 | — | — | — | dev-only: `mongodb-memory-server` 11.4 pins driver ~7.5 (test harness); before: client 3 high + 1 low |
| 15 | 2026-12-09 | f1df42b | client `expo install --check`, `expo-doctor`, `tsc --noEmit`, `npm test`, `expo export -p web` | pass | 20/20 doctor, 0 tsc errors, 34 tests | 0 | 0 | |
| 16 | 2026-12-09 | 8dd0e87 | web bundle measurement (`client/test/browser/measure.mjs`, local, synthetic data) | measured | — | — | — | workspace route JS before graph/3D: 4,018 → 2,895 KB raw (1,016 → 734 KB gzip, −28 %); graph chunk loaded only on the Graph tab |
| 17 | 2026-12-09 | c45b062 | axe-core 4.14.1 (`a11y.mjs`), 36 views + 49 responsive checks (320–1920 px) | pass | 36 views 0 violations; 49/49 | 0 | 0 | before: 40 contrast/name nodes; no screen-reader test |
| 18 | 2026-12-09 | 97bc5ce | browser storage check (`graphcheck.mjs`) | pass | — | 0 | — | no token in local/session storage or IndexedDB; `document.cookie` empty; `nf_rt` HttpOnly; reload restores session |
| 19 | 2026-12-09 | 2d5355c | GitHub Actions `CI` + `Security` (push) | success / success | — | — | — | first fully green pair since 8e96e54 |
| 20 | 2026-12-09 | 8f1b6ae | `node --test tests/unit/phase51.sessionCookie.test.js` | pass | 4 | 0 | 0 | override case fails on the previous code (regression proven) |
| 21 | 2026-12-09 | 8f1b6ae | `node tests/helpers/runLegacyIsolated.js 1` (isolated DB, no server, no mocks) | 62 PASS | 62 | 4 | 15 | FAIL: 2 scroll-label scripts (expected labels changed by c45b062 a11y fix → updated in 9b58354, both PASS), 2 AI scripts (need provider → PASS with `--mock-ai`, mocked ≠ live). BLOCKED: 15 need a running API (row 22) |
| 22 | 2026-12-09 | 9b58354 | `runLegacyIsolated.js 1 testScrumTasksBoardScrollSuite.js testClassicRestorationAndScrumScrollSuite.js` / `… testMasterCorrections.js testNexusflowAiHub.js --mock-ai` | pass | 2 / 2 | 0 | 0 | |
| 23 | 2026-12-09 | 9b58354 | `runLegacyIsolated.js 1 --with-server --mock-ai --experimental-methodologies` (all 81) | pass | 81 | 0 | 0 | 342 s summed script time; isolated in-process API on an in-memory replica set; mocked provider (not live); experimental channel exists only in the harness |
| 24 | 2026-12-09 | 9b58354 | final sequential server pass: syntax, unit, jest-compat, security, integration, distributed, 6 logic scripts, zero-cost, `bench`, `bench:queries` | **1 failure** | 378 files / 150 / 51 / 202 / 69 / **36 of 37** / 142 / 33 / bench OK | 1 | 0 | distributed: abandoned-lease test read `reconciledRevision` between the reconciler's count write and its CAS (test race under memory pressure) → 24057aa. Benchmark files rewritten by the run were restored (timings under load not committed) |
| 25 | 2026-12-09 | 24057aa | `node --test --test-concurrency=1 tests/distributed/*.test.js` | pass | 37 | 0 | 0 | after the bounded wait for the reconciled revision; assertions unchanged |
| 26 | 2026-12-09 | 24057aa | client: `expo install --check`, `expo-doctor`, `tsc --noEmit`, `npm test`, `expo export -p web` | pass | 20/20 doctor, 0 tsc errors, 34 tests, 22 JS files exported | 0 | 0 | |
| 27 | 2026-12-09 | 24057aa | `npm audit` client / server `--omit=dev` | 0 / 0 | — | — | — | all severities 0 |
| 28 | 2026-12-10 | 993c663 | GitHub Actions `CI` + `Security` (push) | success / success | — | — | — | all four jobs green (server, client, dependency audit, gitleaks). Release validation (`workflow_dispatch`) not triggered — needs repository credentials; operator action |

## Release engineering (final workstream, from 2026-12-10)

| # | Date | Commit | Command | Result | Passed | Failed | Blocked | Notes |
|---|---|---|---|---|---|---|---|---|
| 29 | 2026-12-10 | 8f7ae68 | GitHub API: runs for head_sha | CI run 48466700581 success; Security run 48466700592 success | — | — | — | https://github.com/Parik-2006/NEXUSFLOW-/actions/runs/48466700581 , …/48466700592 (resolves the 993c663-vs-8f7ae68 evidence question: both commits have green CI + Security) |
| 30 | 2026-12-10 | 8f7ae68 | Release validation | **NOT RUNNABLE** | — | — | — | `workflow_dispatch` only, and the file is not on the default branch → GitHub offers no dispatch (UI or API). Added an `rv-*` tag trigger (e957982) |
| 31 | 2026-12-10 | e957982 (tag rv-e957982) | Release validation run 48471139307 | **failure** | — | — | — | first run with the new strict gate (bash -eo pipefail + `--strict`); before e957982 the gate could not fail at all (runner always exited 0, `| tee` without pipefail) |
| 32 | 2026-12-10 | 193574e (tag rv-193574e) | Release validation run 48474404166 | **failure** | server mode 76/81 | 5 | 0 | annotations: crashes in testWorkstream28Contracts, testWorkstream26SecurityHardening, testFixes1to5Integration, testChatMarkdownAndPresentation; testWorkstream29DaaAiBoundary provider assertions. **Correction to row 23:** the local 81/81 loaded the developer `server/.env` (e.g. `METHODOLOGY_RELEASE_CHANNEL=development`); it was not hermetic. Under investigation |
| 33 | 2026-12-10 | 3c5eace (rv-3c5eace) | Release validation run 48476053851 | failure | server mode 80/81 | 1 | 0 | 4 crashes fixed (scripts imported socket.io-client from client/node_modules, not installed in server-only CI); WS29 remains |
| 34 | 2026-12-10 | d50acf1 (rv-d50acf1) | Release validation run 48476608383 | failure | 80/81 | 1 | 0 | WS29 diagnostic: AI_UNAVAILABLE, two gemini entries in 38 ms → circuit breakers opened by earlier scripts' mocked 503s (shared harness DB, 60 s cooldown) |
| 35 | 2026-12-10 | bfd69a1 (working tree) | `runLegacyIsolated.js 1 --with-server --mock-ai --experimental-methodologies --strict`, no manual env overrides | pass | 81 | 0 | 0 | hermetic runner (developer .env neutralised, synthetic JWT secret) + per-script breaker reset |
| 36 | 2026-12-10 | e7eac9f…b398f69 | security suite on mongodb-memory-server 12 (MongoDB 8.3.16 test binary); new tests | pass | 202; password storage 7; password policy 4; client 36 | 0 | 0 | `npm audit` server all 0, production 0; client 0. Reset-request revocation test fails on the previous code |
| 37 | 2026-12-10 | b398f69 build | `crossbrowser.mjs` on the local demo server (production CSP headers) | pass | Chromium 153, Firefox 159, WebKit 27.2 | 0 | — | per engine: no credential in web storage, HttpOnly cookie, reload restore, deep link, socket, CSRF 403, logout → refresh refused, 0 page errors, 0 CSP violations. WebKit ≠ Safari; WebKit reports SameSite=None (Windows reporting limitation; server sends Lax) |
| 38 | 2026-12-10 | bfd69a1 (rv-bfd69a1) | Release validation run 48478165569 | **success** | all-81 server mode 81/81 strict; mocked-AI 2/2; benchmarks ran | 0 | 0 | isolated classification 60/6/15 (expected). Gate 3 first green. https://github.com/Parik-2006/NEXUSFLOW-/actions/runs/48478165569 |
| 39 | 2026-12-10 | 34b490f (rv-34b490f) | CI 48482452459 · Security 48482452550 · Release validation 48482457637 | success ×3 | — | 0 | 0 | checkpoint 1 commit; superseded as release candidate by the AI/dev-isolation work below |
| 40 | 2026-12-10 | a662d99 | server unit / integration / security; client tests + tsc; hermetic legacy strict (all 81, server mode, mocked AI) | pass | 162 / 69 / 209; 37; 81 | 0 | 0 | AI unavailable reasons; registry re-verification |
| 41 | 2026-12-10 | a662d99 (operator machine, local keys, no DB) | LIVE: one synthetic request per free provider via OmniRoute policy ("Reply with the single word OK.") — operator-approved | Gemini ok · Groq ok · OpenRouter 429 | gemini-2.5-flash-lite "OK" 1558 ms; groq openai/gpt-oss-20b "OK" 347 ms; openrouter google/gemma-4-26b-a4b-it:free RATE_LIMIT → reason rate_limited, not retried | — | — | cost $0.00 each; 3 requests total. OpenRouter free-route connectivity NOT confirmed |
| 42 | 2026-12-10 | — | free-eligibility evidence | — | — | — | — | Gemini pricing page (fetched, verbatim): 2.5 Flash-Lite Free Tier input/output "Free of charge", "Used to improve our products: Yes"; no section for gemini-2.5-flash → withdrawn. Groq models page: gpt-oss-20b/120b production models (free-plan billing terms not re-confirmed). OpenRouter public models API: 11 `:free` ids with prompt/completion price "0" |
| 43 | 2026-12-10 | — | Google authorisation endpoint, unauthenticated, configured client id | — | onrender callback ACCEPTED; same host wrong path REJECTED redirect_uri_mismatch (control); localhost ACCEPTED; Vercel proxied callback REJECTED redirect_uri_mismatch | — | — | finding: web Google sign-in via the Vercel proxy needs the Vercel callback registered + GOOGLE_REDIRECT_URI switched at the frontend step (binding cookie). GitHub: not determinable signed out |
| 44 | 2026-12-10 | 161cebd | dev isolation: guard unit tests; real .env resolved with NEXUSFLOW_LOCAL_DEV=1; dev server start | pass | 5 tests; resolves to 127.0.0.1 nexusflow_dev; server connected locally, 50 collections created there | 0 | — | no production connection made |
| 45 | 2026-12-10 | working tree | backup/restore rehearsal on the local dev DB (synthetic docs incl. Decimal128/Long/Binary) | pass | 50/50 collections identical; corrupted file → FAIL exit 1; in-repo output, remote target, non-empty target refused | 0 | — | synthetic data and restore-check databases removed |
| 46 | 2026-12-10 | 161cebd | server unit / integration / security after decision-guidance reason + status mapping | pass | 168 / 69 / 209 | 0 | 0 | — |
| 47 | 2026-12-10 | 5c99bd9 (rv-5c99bd9) | CI 48562415509 · Security 48562415504 · Release validation 48562433709 | **success ×3** | — | 0 | 0 | release candidate (application code); the next commit only adds this ledger row and is validated the same way |
