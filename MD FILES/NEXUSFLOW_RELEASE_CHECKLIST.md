# NEXUSFLOW — Release Checklist (Phase 5.1 release candidate)

Operator checklist for releasing `branch5.1`. Nothing here has been executed
against production: Phase 5.1 never deployed, never contacted a production
database and never made a live provider call. Every item marked **[verified]**
was verified locally or in GitHub Actions; every other item is an operator
action. Detailed procedures: `NEXUSFLOW_DEPLOYMENT_AND_MIGRATION_GUIDE.md`.

## 0. Release candidate

| Item | Value |
|---|---|
| Branch | `branch5.1` (never merged; `main` untouched) |
| Release-candidate commit | the latest `branch5.1` commit whose `CI` and `Security` runs are green — record the SHA here before releasing: **the `branch5.1` head carrying an `rv-<sha>` tag with green CI, Security and Release validation** — see `NEXUSFLOW_FINAL_RELEASE_AND_HANDOVER_REPORT.md` §B for the exact SHA and run ids (application code last changed in `bfd69a1`) |
| Scope | web (Vercel) + one or more backend instances (Render) on a MongoDB replica set ≥ 4.4. Native builds are a separate release with their own gate (§10) |

## 1. CI requirements

- [ ] `CI` green on the release-candidate SHA (server: syntax, unit, jest-compat, security, integration, distributed, DAA logic + zero-cost policy, route inventory; client: Expo compatibility, TypeScript, tests, web export, branding asset).
- [ ] `Security` green on the same SHA (server production audit gated on high/critical; client audit gated on high/critical; gitleaks).
- [ ] `Release validation` green on the same SHA. Trigger: push a tag `rv-<sha>` for the commit (`git tag -a rv-<sha> <sha> -m ... && git push origin rv-<sha>`); after the release merge, Actions → Release validation → Run workflow also works. The gate fails on any legacy FAIL/TIMEOUT (`--strict`, `pipefail`). Green on `bfd69a1` (run 48478165569).

## 2. Security requirements

- [x] [verified] No JWT or refresh credential in `localStorage`, `sessionStorage` or IndexedDB on the web; refresh credential only in the `nf_rt` HttpOnly cookie (`Path=/api/auth`, `SameSite=Lax`, always `Secure` in production).
- [x] [verified] CSRF: custom header + exact Origin allowlist on cookie login/signup/exchange, refresh and logout; foreign Origin refused (single instance and through a two-instance proxy).
- [x] [verified] Dependency audit 2026-12-09: server production 0, client 0. Server dev-only: 3 entries from `mongodb-memory-server` (test harness; upgrade to 12.x tracked).
- [x] [verified] gitleaks full-history scan clean with the reviewed synthetic-fixture allowlist.
- [ ] Re-run `npm audit` on release day (new advisories appear continuously — two critical MongoDB driver advisories were published the day before this checklist was written).
- [ ] Production secrets generated fresh and stored only in Render settings (`JWT_SECRET` ≥ 32 random bytes, `GITHUB_TOKEN_ENCRYPTION_KEY`); none in `EXPO_PUBLIC_*`.
- [ ] Credentials retained by operator decision (2026-12-10): **unresolved operational risk** — treat previously shared values as potentially compromised; per-credential rotation procedure in SECURITY.md (8 credentials; the new AES-GCM key is separate). Public-production security is not certified until rotation.

## 3. Configuration requirements

- [ ] `node scripts/ops/releasePreflight.js --env-file <intended Render values, outside the repo>` (from `server/`): 0 FAIL; every MANUAL VERIFICATION REQUIRED line confirmed in the dashboards (guide §6.6).

- [ ] MongoDB server **≥ 4.4** (MongoDB Node driver 7 minimum) and a replica set.
- [ ] Render: `NODE_ENV=production`, `MONGO_URI`, `JWT_SECRET`, `FRONTEND_URL` = exact web origin, `TRUST_PROXY=1`, `SESSION_ALLOWED_ORIGINS` only if more than one web origin, `MONGO_AUTO_INDEX=false` (recommended), health check `/health/ready`.
- [ ] Multi-instance only: `SOCKET_ADAPTER=mongo`, change streams available on the Atlas tier, `COORDINATION_STORE=mongo` (default).
- [ ] Vercel web build: `EXPO_PUBLIC_API_URL` = the web origin (same-origin `/api` rewrite), `EXPO_PUBLIC_SOCKET_URL` = the Render origin; `client/vercel.json` rewrite destination and CSP `connect-src` match the Render host.
- [ ] Methodology gates (decided 2026-12-10): `SCRUM_PRODUCTION_ENABLED=true` (Classic, Waterfall, Scrum on); `METHODOLOGY_RELEASE_CHANNEL` and `ENABLE_EXPERIMENTAL_METHODOLOGIES` unset (Kanban, Hybrid stay blocked — hard-blocked whenever `NODE_ENV=production`). Exact configuration tested (integration gate test; Scrum suites 14/14 under the release configuration).
- [ ] AI keys: free-tier only, no billing linked to the provider accounts (operator responsibility; the code refuses non-registry/paid routes). Registry re-verified 2026-12-10: Gemini `gemini-2.5-flash-lite`, Groq `gpt-oss-20b/120b` routable; `gemini-2.5-flash` withdrawn. Optional `OPENROUTER_FREE_MODELS=google/gemma-4-26b-a4b-it:free`.
- [x] [verified] Google Cloud Console: authorised redirect URI `https://nexusflow-eta.vercel.app/api/auth/google/callback` **added** (accepted by Google's authorisation endpoint, ledger 51). Render `GOOGLE_REDIRECT_URI` switched to it **at the frontend release** (guide §6.2).
- [ ] GitHub OAuth App callback = `https://nexusflow-nxeg.onrender.com/api/github/auth/callback` (confirm in GitHub settings; not verifiable signed out).
- [x] E-mail transport: **excluded from this release (operator decision 2026-12-10)**; no e-mail variables on Render; password recovery reports UNAVAILABLE honestly. Not a release blocker.
- [ ] Local development isolated: `start.bat` uses the local dev database (guide §6.3); nobody runs local tools with `ALLOW_REMOTE_DB_IN_DEV=1` against production.

## 4. Backup and restore

- [ ] Logical backup with `scripts/ops/backupDatabase.js` (guide §6.1) in a write pause; manifest `consistent: true`; stored outside the repository, offline.
- [ ] `scripts/ops/restoreVerify.js` into an empty local database: every collection PASS (file hash, count, content hash, indexes); restore-check database dropped afterwards.
- [x] [verified] Procedure rehearsed on synthetic legacy data (`phase51.migrationRehearsal.test.js`: logical backup, restore into a separate database, counts / ciphertext / archive state / indexes compared).

## 5. Migration previews (read-only)

- [ ] `phase1MemberIdentityAudit.js`, `phase2RequirementReferenceAudit.js`, `phase3TaskGraphBackfill.js`, `phase4GitHubTokenMigration.js`, `phase5IndexMigration.js` run **without flags** against production from an operator machine; output reviewed.
- [x] [verified] Previews are read-only (document hashes unchanged) and print no plaintext token or password hash (rehearsal).

## 6. Compatible backend release

- [ ] Index `--apply-create` during a quiet period; builds complete.
- [ ] Phase 1 `--apply` (old-backend compatible) if desired.
- [ ] Backend deployed (Render); `/health/ready` 200 on every instance.
- [ ] Note: Mongoose 9 / driver 7 changes no stored data; old and new instances can share the database during a rolling deploy.

## 7. GitHub encryption migration — only after §6 is healthy

- [ ] `GITHUB_TOKEN_LEGACY_KEY` = the old `ENCRYPTION_KEY` value for the migration window.
- [ ] `phase4GitHubTokenMigration.js --apply`; re-run preview → 0 legacy credentials.
- [x] [verified] The new backend reads CBC (with the legacy key) and GCM; the old backend cannot read GCM — hence this ordering. Rollback after this step = restore only the two credential collections from §4 (rehearsed).

## 8. Task graph backfill

- [ ] `phase3TaskGraphBackfill.js --apply`; a second run reports 0 changes.
- [x] [verified] Re-run is a true no-op (no `updatedAt` churn); graph reconciliation is durable across instances (revision + lease + fencing; crash gap repaired without a further mutation).

## 9. Frontend release

- [ ] Vercel deploy with §3 values. Existing web users sign in once more (the legacy `localStorage` token is purged on first load).
- [ ] On the deployed origin: sign in, reload (session restored), log out (refresh refused), Socket.IO connects, 0 CSP violations in the console.

## 10. Live external smoke tests (operator-authorised, opt-in)

- [ ] Gemini, Groq, OpenRouter (free routes only; ≤ 1 synthetic request each).
- [ ] Google web OAuth sign-in and one-time exchange.
- [ ] GitHub OAuth, own-credential connect, sync twice (second incremental), disconnect.
- [ ] Password recovery: forgot-password shows the unavailable banner; API answers 503 `PASSWORD_RECOVERY_UNAVAILABLE` (email delivery out of scope).
- [ ] Native (only if shipping native): development build, Google Android/iOS client ids, SecureStore session, deep-link callback, logout — on physical devices.

## 11. Health checks and monitoring

- [ ] `/health/ready` wired as the Render health check; `/health/live` for liveness.
- [ ] Watch logs for `db:disconnected`, `ai:coordination_unavailable`, `http:error_sanitized`, `session:csrf_rejected`, 429 rates; Atlas index builds and replication.

## 12. Rollback

- [ ] Previous Render deploy and previous Vercel deploy identified before release.
- [ ] Backend rollback before §7: redeploy (additive schema only). After §7: restore the two GitHub credential collections or accept "reconnect required". Rolling back to Mongoose 8 re-introduces the critical driver advisory — temporary only.
- [ ] Frontend rollback: previous Vercel deployment (users sign in again).

## 13. Cleanup (after a stable period)

- [ ] Index `--apply-drop`.
- [ ] Remove `GITHUB_TOKEN_LEGACY_KEY` / old `ENCRYPTION_KEY` after confirming 0 legacy credentials.

## 14. Final operator approval

- [ ] All unchecked items above completed or explicitly waived with a reason.
- [ ] Release scope recorded (web only / web + native; single / multiple backend instances).
- [ ] Approved by: __________ Date: __________
