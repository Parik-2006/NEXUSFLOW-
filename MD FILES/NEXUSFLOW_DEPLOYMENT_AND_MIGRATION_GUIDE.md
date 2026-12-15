# NEXUSFLOW — Deployment and Migration Guide (Phase 5.1)

> Preparation only. **Nothing in this guide was executed against production**
> during Phase 5 or 5.1: no deployment was triggered, no production database was
> accessed, and no migration was applied. Every command below was verified only
> against isolated in-memory databases
> (`server/tests/integration/phase51.migrationRehearsal.test.js` rehearses the
> full backup → migrate → verify → rollback sequence on synthetic legacy data).
>
> **Phase 5.1 changes to this guide:** SDK 58 versions; web cookie-session and
> graph-reconciler variables; the **release order is corrected** — the GitHub
> credential migration must run *after* the new backend is live (§6); the web
> frontend now proxies `/api` through Vercel (`client/vercel.json`, §8); a
> release migration matrix (§5.1).
>
> **Phase 5.1 closure (2026-12-09):** Mongoose 8 → **9.13** (MongoDB Node driver
> 6.20 → **7.9.1**) for the critical driver advisory GHSA-qmhq-mh7j-xr7c
> published 2026-12-08 — *requires MongoDB server ≥ 4.4*; no data migration,
> no schema change, and old and new backends can share the database (§6, §11).
> Expo SDK 58 patch releases (expo 58.1.2, RN 0.88.2). Workspace 3D/graph
> visualizations now load on demand (web).

---

## 1. Supported runtime versions

| Component | Version |
|---|---|
| Node.js | **24.x** — pinned in `server/package.json` engines (hosts that honour engines, e.g. Render, would otherwise pick the newest matching major); toolchain minimum 20.19.4 |
| npm | 10+ (verified with 11.19) |
| Expo SDK / React / React Native | 58.1.2 / 19.3.0 / 0.88.2 (New Architecture only); expo-router 58.0.35; expo-secure-store 58.0.4; `app.json` `web.output: "single"` (static SPA export) |
| MongoDB | **Server 4.4 or newer** (MongoDB Node driver 7.x minimum). Replica set required (transactions for archive/purge; change streams for the Socket.IO adapter). Atlas clusters are replica sets |
| Backend packages | Express 4.22, **Mongoose 9.13 (driver 7.9.1)**, Socket.IO 4.8, `@socket.io/mongo-adapter` 0.4.0 |

## 2. Environment variables

Placeholders only — real values belong in the host's secret settings. Full
annotated list: `server/.env.example`, `client/.env.example`.

### 2.1 Server

| Variable | Purpose | Required | Sensitive | Default / behaviour when missing |
|---|---|---|---|---|
| `MONGO_URI` | MongoDB connection (replica set) | **yes** | **yes** | startup retries `MONGO_CONNECT_ATTEMPTS` then exits 1 |
| `MONGO_CONNECT_ATTEMPTS`, `MONGO_CONNECT_TIMEOUT_MS` | bounded startup connect | no | no | 5, 10000 |
| `MONGO_AUTO_INDEX` | `false` disables Mongoose startup index builds | no | no | unset = Mongoose creates missing indexes (never drops) |
| `JWT_SECRET` | JWT signing (≥ 32 random bytes) | **yes** | **yes** | server refuses to start |
| `PORT` | HTTP port | no | no | 4000 (Render injects `PORT`) |
| `FRONTEND_URL` | CORS origin + OAuth/reset redirects | **yes** in prod | no | localhost |
| `TRUST_PROXY` | trusted proxy hops for client IPs (Render: 1) | **yes** behind a proxy | no | off → all clients share the proxy IP for IP limits |
| `COORDINATION_STORE` | `mongo` (shared, default) or `memory` (single instance only) | no | no | `mongo` |
| `SOCKET_ADAPTER` / `SOCKET_ADAPTER_COLLECTION` | `mongo` enables cross-instance Socket.IO | only with >1 instance | no | single-instance adapter / `socket_io_events` |
| `SHUTDOWN_TIMEOUT_MS` | graceful shutdown bound | no | no | 10000 |
| `RATE_LIMIT_*` (7) | auth limit maxima | no | no | login IP 30/15 min, failures 5/15 min, signup 5/h, forgot IP 10/h, forgot account 3/h, reset IP 10/15 min, OAuth IP 20/15 min |
| `SMTP_HOST/PORT/SECURE/USER/PASS/FROM` | password-reset e-mail | for password reset | `SMTP_PASS` yes | reset e-mails disabled (logged at startup) |
| `PASSWORD_RESET_BASE_URL`, `PASSWORD_RESET_TTL_MINUTES` | reset link | no | no | `FRONTEND_URL`, 20 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | web Google sign-in | for Google login | secret yes | Google login unavailable |
| `GOOGLE_NATIVE_REDIRECT_SCHEME` | native callback scheme (`nexusflow`) | for native Google | no | native flow refused |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_REDIRECT_URI` | GitHub OAuth | for GitHub | secret yes | GitHub integration unavailable |
| `GITHUB_TOKEN_ENCRYPTION_KEY` (32 bytes, base64/hex), `GITHUB_TOKEN_ENCRYPTION_KEY_ID` | AES-256-GCM token key | for GitHub | **yes** | GitHub credential operations fail safely |
| `GITHUB_TOKEN_PREVIOUS_KEYS` | decrypt-only rotated keys | rotation only | **yes** | — |
| `GITHUB_TOKEN_LEGACY_KEY` | old CBC key, **migration window only** | migration only | **yes** | legacy tokens marked reconnect-required |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` | free-tier AI providers | no | **yes** | AI reports "unavailable"; deterministic features continue |
| `OPENROUTER_FREE_MODELS`, `AI_DISABLED_MODELS` | narrow the verified registry | no | no | registry defaults |
| `AI_REQUEST_DEADLINE_MS`, `AI_MAX_PROVIDER_ATTEMPTS`, `AI_CIRCUIT_*`, `AI_*_PER_MINUTE`, `AI_*_CONCURRENT_REQUESTS`, `AI_CACHE_*`, `AI_MAX_INPUT_CHARS` | AI bounds | no | no | 25 s, 4, 3 failures / 60 s, 10/3/30 per min, 2/3 concurrent, 10 min / 500, 60k |
| `LIFECYCLE_RECOVERY_DAYS`, `LIFECYCLE_AUTO_PURGE`, `LIFECYCLE_PURGE_INTERVAL_MINUTES` | Trash recovery / purge | no | no | 7 days, off, 60 |
| `SCRUM_PRODUCTION_ENABLED`, `METHODOLOGY_RELEASE_CHANNEL`, `ENABLE_EXPERIMENTAL_METHODOLOGIES` | methodology gates | no | no | Scrum off in production; Kanban/Hybrid hidden; experimental never in prod |
| `GREEDY_W_*`, `PRIORITY_W_*`, `ASSIGNMENT_*` | DAA weights/policies | no | no | validated defaults |
| `SESSION_ALLOWED_ORIGINS` | additional exact Origins allowed to use the web cookie session (comma-separated) | only if the web app is served from more than `FRONTEND_URL` | no | allowlist = `FRONTEND_URL` + this list (+ localhost:8081/19006 outside production); any other Origin is refused (CSRF) |
| `SESSION_COOKIE_SAMESITE`, `SESSION_COOKIE_SECURE`, `SESSION_COOKIE_PARTITIONED` | refresh-cookie attributes | no | no | `lax`; `Secure` forced in production; not partitioned. Keep `lax` with the same-origin proxy (§8) |
| `WEB_ACCESS_TOKEN_TTL_SECONDS`, `WEB_REFRESH_TTL_DAYS`, `REFRESH_REUSE_GRACE_MS` | web access-token life, refresh-session life, multi-tab rotation grace | no | no | 900 s, 14 days, 30 000 ms |
| `RATE_LIMIT_REFRESH_IP_MAX` | `/api/auth/refresh` limit per IP | no | no | 120 / 15 min |
| `GRAPH_RECONCILE_INTERVAL_MS`, `GRAPH_LEASE_MS` | cross-instance task-graph reconciliation sweep and lease | no | no | 60 000 ms sweep, 60 000 ms lease (bounded eventual consistency: a crashed recompute is repaired within about one interval plus one lease); lower only for tests |

### 2.2 Client (build-time, **public** — embedded in the bundle)

| Variable | Purpose |
|---|---|
| `EXPO_PUBLIC_API_URL` | **Web build:** the web origin itself (`https://<vercel-domain>`), so REST goes through the same-origin `/api` rewrite and the HttpOnly refresh cookie is first-party. **Native builds:** the backend URL (Render) — native keeps the bearer token in SecureStore |
| `EXPO_PUBLIC_SOCKET_URL` | **Web build:** the backend URL (`https://<render-service>`); Socket.IO connects directly (WebSocket proxying through Vercel rewrites is not documented). Empty = same as `EXPO_PUBLIC_API_URL` |
| `EXPO_PUBLIC_METHODOLOGY_RELEASE_CHANNEL` | UI methodology channel (must match server) |

Never place any server credential in an `EXPO_PUBLIC_*` variable.

## 3. Build and start commands

| Target | Command |
|---|---|
| Backend install | `cd server && npm ci` |
| Backend start | `node index.js` (`npm start`) |
| Backend verify | `npm run verify` (syntax + unit + jest-compat + security + integration + distributed + logic) |
| Frontend install | `cd client && npm ci` |
| Frontend web build | `npx expo export --platform web` → `client/dist/` (static, single-page) |
| Frontend checks | `npx expo install --check`, `npx expo-doctor`, `npx tsc --noEmit`, `npm test` |

## 4. Health endpoints

| Path | Meaning | Use |
|---|---|---|
| `GET /health/live` | process alive (no DB) | liveness |
| `GET /health/ready` | startup complete, DB connected, not shutting down | **host health check** / load-balancer readiness |
| `GET /health` | sanitised summary (AI/GitHub optional) | dashboards |

Until ready, API routes answer 503 (`DATABASE_UNAVAILABLE` / `SHUTTING_DOWN`) with `Retry-After`.

## 5. Migration inventory

| Migration | Purpose | Preview (read-only) | Apply | Idempotent | Backup / recovery |
|---|---|---|---|---|---|
| `scripts/migrations/phase1MemberIdentityAudit.js` | classify members (linked / placeholder / duplicate), report owner-less teams | default (dry run) | `--apply` sets `placeholder: true` on unlinked members only (no access change, no owner guessing) | yes | backup `teams`; reversible by unsetting the flag |
| `scripts/migrations/phase2RequirementReferenceAudit.js` | report invalid / cross-project / cross-workspace requirement references | default run | none (read-only by design) | yes | — |
| `scripts/migrations/phase3TaskGraphBackfill.js` | recompute `dependencyCount` / `dependentCount` / `priorityScore` | default (dry run) | `--apply` | yes (deterministic recompute) | backup `tasks`; derived fields can be recomputed again |
| `scripts/migrations/phase4GitHubTokenMigration.js` | AES-CBC → AES-256-GCM owner-bound tokens | default (dry run) | `--apply` (needs `GITHUB_TOKEN_LEGACY_KEY`) | yes (compare-and-swap) | **irreversible** without the old code + key: keep a pre-migration backup; unrecoverable tokens → reconnect required |
| `scripts/migrations/phase5IndexMigration.js` (`npm run migrate:indexes`) | build Phase 5 indexes (notifications, invitations, coordination TTL), drop redundant prefixes | default (dry run, lists create/drop/extra/conflicts) | `--apply-create`, then `--apply-drop` | yes | drops print the exact key to recreate; unique duplicates are reported and skipped |

Coordination collections (`coord_*`, including `coord_graph_state`),
`refreshsessions` and `socket_io_events` are created on first use; their TTL
indexes are ensured at startup and by the index migration. `coord_*` hold only
expiring operational state (safe to drop; limits reset, graphs are re-marked by
the next sweep). Dropping `refreshsessions` signs every web user out.

### 5.1 Release migration matrix (rehearsed in Phase 5.1)

| # | Step | Runs against | Old backend still running? | Old backend compatible afterwards? | Rehearsal result |
|---|---|---|---|---|---|
| 1 | Backup (Atlas snapshot / `mongodump`) | prod DB (operator) | yes | — | EJSON logical backup restored into a separate DB: counts, ciphertext bytes, archive state, task graph, index definitions preserved |
| 2 | Index preview + `--apply-create` | prod DB | yes | **yes** (additive) | idempotent (second plan: 0 creates) |
| 3 | Phase 1 member identity `--apply` | prod DB | yes | **yes** (adds `placeholder` flag only) | name-only member flagged; owner never guessed; idempotent |
| 4 | Phase 2 requirement audit | prod DB (read-only) | yes | yes | report only |
| 5 | **Backend release** | Render | replaced | — | — |
| 6 | Phase 4 GitHub credentials CBC → GCM `--apply` | prod DB | **no — only after step 5** | **NO**: the pre-Phase-4 backend (`main` @ `69a5f9a`) can decrypt only CBC | new backend reads both CBC (with `GITHUB_TOKEN_LEGACY_KEY`) and GCM; old backend cannot read GCM (asserted); idempotent |
| 7 | Phase 3 task-graph backfill `--apply` | prod DB | no | yes (derived fields only) | counts/scores corrected; **re-run is a true no-op** (fixed in 5.1 — previously re-wrote every `updatedAt`) |
| 8 | Frontend release (Vercel) | Vercel | — | — | — |
| 9 | Index cleanup `--apply-drop` (after a stable period) | prod DB | no | yes (performance only) | idempotent; dropped keys recreatable from the printed definitions |
| 10 | Remove `GITHUB_TOKEN_LEGACY_KEY` / old `ENCRYPTION_KEY` | Render | no | — | after verifying 0 legacy credentials |

Rollback rehearsal: restoring **only** the two credential collections
(`githubcredentials`, `githubintegrations`) from the step-1 backup makes them
readable by the old backend again without discarding newer user activity.

## 6. Safe release order

1. **Backup.** Atlas free clusters have no snapshots, so take a logical backup (§6.1) of the production database; record the restore point; **test-restore it into a separate, local database** and compare counts, content hashes and indexes (`restoreVerify.js` does all three).
2. **Pre-deployment verification.** CI green on the release commit (`CI`, `Security`); run `Release validation` manually; review its artefacts.
3. **Configuration.** Set all required variables (§2) in Render; set `TRUST_PROXY=1`; make sure `FRONTEND_URL` (plus `SESSION_ALLOWED_ORIGINS` for any additional web origin) lists the exact web origin(s); generate `GITHUB_TOKEN_ENCRYPTION_KEY` (+ id) if not already set; set `GITHUB_TOKEN_LEGACY_KEY` to the **old `ENCRYPTION_KEY` value** for the migration window. Decide `MONGO_AUTO_INDEX=false` for controlled index builds (recommended).
4. **Migration preview** (from an operator machine with `MONGO_URI` pointing at production): run every script in §5 without flags; review.
5. **Index creation** (`--apply-create`) during a quiet period; check Atlas index build progress. Phase 1 `--apply` may run here (old-backend compatible).
6. **Backend release** (Render deploy of the release commit). Watch `/health/ready`. The new backend reads legacy CBC GitHub tokens through `GITHUB_TOKEN_LEGACY_KEY`, so GitHub keeps working before the migration. The Mongoose 9 / driver 7 upgrade changes no stored data: confirm the cluster runs MongoDB ≥ 4.4 *before* this step (Atlas: cluster overview); during a rolling deploy old (Mongoose 8) and new instances can serve the same database.
7. **Data migrations — only after step 6 is healthy:** Phase 4 GitHub token migration `--apply` (re-run dry run → expect 0 legacy), then Phase 3 backfill `--apply`. *(Phase 5 guide placed these before the backend release; that order would break GitHub for every user while the old backend is still serving — corrected in 5.1.)*
8. **Frontend release** (Vercel) with the §2.2 web values (`EXPO_PUBLIC_API_URL` = web origin, `EXPO_PUBLIC_SOCKET_URL` = backend). Existing web users are signed out once (the legacy `localStorage` token is purged; they sign in again and receive the HttpOnly cookie).
9. **Smoke tests** (§9).
10. **Index cleanup** (`--apply-drop`) only after a stable period.
11. Remove `GITHUB_TOKEN_LEGACY_KEY` / old `ENCRYPTION_KEY`.

### 6.1 Backup and restore runbook (prepared and rehearsed 2026-12-10; not yet run on production)

No MongoDB Database Tools are needed: the scripts use the server's own driver.

1. Pause writes if a point-in-time copy is required: announce a short maintenance window (or scale Render to 0 / suspend the service). A live dump is **not** point-in-time consistent; the manifest records `changedDuringDump` per collection and `consistent` overall.
2. Back up (operator machine, from `server/`), to a folder **outside** the repository (the script refuses paths inside it):
   `BACKUP_SOURCE_URI=<production URI> node scripts/ops/backupDatabase.js --out <folder outside the repo>`
   Output: one gzip canonical-EJSON file per collection (types preserved: ObjectId, Date, Decimal128, Long, Binary) + `manifest.json` (counts before/after, indexes, SHA-256 per file, MongoDB version). Keep it offline/encrypted; never commit or upload it.
3. Verify by restoring into an **empty local** database (refuses remote or non-empty targets):
   `node scripts/devLocalDb.js` (other window), then `node scripts/ops/restoreVerify.js --backup <backup dir>`
   → `PASS` per collection (file hash, count, content hash, index names); exit 0 only if all match. Drop `nexusflow_restore_check` afterwards. Restored data stays local and is never sent to any AI provider.
4. Rehearsal (local, synthetic data): 50/50 collections identical including Decimal128 / Long / Binary / nested values; a corrupted file is reported `FAIL … file CORRUPT` with exit 1; in-repo output and remote/non-empty targets are refused.
5. Restore in an emergency: restore into a new empty database the same way (`--target` with a local URI only by design); for production, restore selectively per §11 — never overwrite the whole database over newer legitimate activity.

### 6.2 Release configuration (verified 2026-12-10)

| Setting | Where | Value / action | When |
|---|---|---|---|
| `FRONTEND_URL` | Render | `https://nexusflow-eta.vercel.app` (local `.env` has `localhost:8081` — do not copy it) | before step 6 |
| `NODE_ENV` | Render | `production` (enables Secure cookies, production methodology gates) | before step 6 |
| `GITHUB_TOKEN_ENCRYPTION_KEY` (+ `_ID`) | Render | 32 random bytes, generated once (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`); **absent in the local .env** — confirm on Render | before step 6 |
| `GITHUB_TOKEN_LEGACY_KEY` | Render | the current `ENCRYPTION_KEY` value, for the migration window | before step 6 |
| `OPENROUTER_FREE_MODELS` | Render (optional) | `google/gemma-4-26b-a4b-it:free` (zero-priced on 2026-12-10; the live check hit its rate limit) — leave empty to use Gemini + Groq only | any time |
| E-mail transport | Render | **None — excluded from this release by operator decision (2026-12-10).** Leave `EMAIL_TRANSPORT`, `BREVO_API_KEY`, `RESEND_API_KEY`, `SMTP_*` unset. Password recovery then answers 503 `PASSWORD_RECOVERY_UNAVAILABLE` (same for every address, no token created) and the forgot-password screen says it is unavailable. Optional transports (Brevo/Resend over HTTPS, SMTP — blocked on Render free) stay in the code for future use | — |
| Google authorised redirect URI | Google Cloud Console → Credentials → the web OAuth client | **add** `https://nexusflow-eta.vercel.app/api/auth/google/callback` (keep the onrender one) | any time before step 8 (adding is harmless) |
| `GOOGLE_REDIRECT_URI` | Render | switch to `https://nexusflow-eta.vercel.app/api/auth/google/callback` | **together with step 8** |
| `NEXUSFLOW_LOCAL_DEV` / `ALLOW_REMOTE_DB_IN_DEV` | — | never set on Render (local launcher only) | — |

**Why the Google redirect must change.** The new web build starts Google sign-in at `<web origin>/api/auth/google` (same-origin proxy). The login-CSRF binding cookie `nf_oauth_bind` is therefore set on the Vercel domain, and the callback must arrive on that same domain. With the current `GOOGLE_REDIRECT_URI` (onrender.com) the cookie is missing at the callback and every web Google sign-in ends in `state_mismatch`. Checked 2026-12-10 against Google's authorisation endpoint: onrender callback **accepted**, localhost callback **accepted**, Vercel callback **rejected (redirect_uri_mismatch)** — so it must be added before the switch. Switch only at step 8: the old frontend (until then) starts sign-in on onrender.com and needs the old value.

**GitHub.** The GitHub connect flow uses a server-stored single-use state (no browser cookie), so its callback can stay on onrender.com (`GITHUB_REDIRECT_URI`). Its registration could not be verified without signing in (GitHub sends unauthenticated requests to its login page for any redirect); confirm in GitHub → Settings → Developer settings → OAuth Apps that the callback URL is `https://nexusflow-nxeg.onrender.com/api/github/auth/callback`.

### 6.3 Local development (isolated from production)

`start.bat` sets `NEXUSFLOW_LOCAL_DEV=1` and starts a persistent local MongoDB replica set (`server/scripts/devLocalDb.js`, data in `server/.local-db`, git-ignored, MongoDB binary from the mongodb-memory-server cache). In that mode the server ignores a remote `MONGO_URI` (the local `.env` currently points at the Atlas database `nexusflow`) and uses `mongodb://127.0.0.1:27017/nexusflow_dev` or `MONGO_URI_DEV` (must be local). `ALLOW_REMOTE_DB_IN_DEV=1` is the explicit, logged override. Hosting never sets the flag, so production behaviour is unchanged. Remaining local-to-production links: the OAuth redirect URIs in the local `.env` point at onrender.com (local Google/GitHub sign-in completes on the production backend) — use `http://localhost:4000/...` callbacks locally (the Google localhost callback is registered).

### 6.4 Final production runbook (reconciled 2026-12-10 with §6 and the operator's sequence)

Facts checked read-only on 2026-12-10: production database = Atlas `nexusflow` (the only application database on the cluster; MongoDB 8.0.40, 3-member replica set — driver 7 and transactions supported; 42 collections, ≈1,861 documents, ≈2 MB). `githubcredentials` and `githubintegrations` are **empty**, so the AES-GCM migration converts nothing today (it still runs, as a verified no-op). Until 2026-12-10 the local launcher also wrote to this database, so it may contain developer test data — the migration previews will show it; nothing is deleted.

| # | Step | Command / action | Gate |
|---|---|---|---|
| 0 | Prerequisites | `node scripts/ops/releasePreflight.js --env-file <intended Render values, outside the repo>` → 0 FAIL (§6.6); Render variables (§6.5); Google Vercel callback **registered (verified 2026-12-10)**; **automatic deployment controlled** (§6.5): Vercel production must not build `main` on push until step 13; Render auto-deploy noted (if on, the merge in step 6 *is* the backend deploy) | operator |
| 1 | Write pause | maintenance notice; Render service suspended (or scaled to 0) so the dump is consistent | operator |
| 2 | Backup | `BACKUP_SOURCE_URI=… node scripts/ops/backupDatabase.js --out <outside repo>` → manifest `consistent: true` | must pass |
| 3 | Restore check | `node scripts/devLocalDb.js`; `node scripts/ops/restoreVerify.js --backup <dir>` → all PASS, then drop `nexusflow_restore_check` | must pass, else STOP |
| 4 | Previews (read-only) | `phase1MemberIdentityAudit.js`, `phase2RequirementReferenceAudit.js` (read-only by design, no apply mode), `phase3TaskGraphBackfill.js`, `phase4GitHubTokenMigration.js`, `phase5IndexMigration.js` — each without flags | review; unexpected conflicts → STOP |
| 5 | Additive changes | `phase5IndexMigration.js --apply-create`; `phase1MemberIdentityAudit.js --apply` (flags placeholders only; ambiguous ownership never auto-assigned) | old backend compatible |
| 6 | Preserve + merge | `git branch preserve/main-before-release origin/main && git push origin preserve/main-before-release`; fast-forward `main` to the release candidate (`git push origin <sha>:main`, no force) | candidate green on CI/Security/Release validation |
| 7 | Backend | Render deploy of that commit (auto or manual); resume the service | — |
| 8 | Readiness | `/health/ready` 200; `/health/live` 200 (old code answered 404 → proves the old build no longer serves); Render shows one live instance | must pass before 9 |
| 9 | GitHub credentials | `phase4GitHubTokenMigration.js --apply`, re-run preview → 0 legacy | keep `GITHUB_TOKEN_LEGACY_KEY` |
| 10 | Task graph | `phase3TaskGraphBackfill.js --apply`; second run → 0 changes | idempotency |
| 11 | Integrity | re-run all previews; counts vs backup manifest (no unexplained loss) | — |
| 12 | Google redirect | Render `GOOGLE_REDIRECT_URI` → `https://nexusflow-eta.vercel.app/api/auth/google/callback` (redeploy/restart) | immediately before 13 |
| 13 | Frontend | Vercel production deployment of the same commit (re-enable Git deploys afterwards) | — |
| 14 | Hosted acceptance | synthetic accounts: signup/login/reload/logout, Google sign-in, deep link, sockets, CSP, AI notice, password-recovery state, Classic/Waterfall workspaces | — |
| 15 | Report | final release and handover report | — |

**Release incident 2026-12-16 (fixed).** Step 5 (`phase5IndexMigration.js --apply-create` on `5f181e7`) built the five coordination TTL indexes under default names (`expiresAt_1`). The new backend's startup requested the same keys as `ttl_expiresAt`, and MongoDB refused (code 85 `IndexOptionsConflict`), so Render restarted the service in a loop (`startup:coordination_failed`). Fix: one coordination index contract (`COORDINATION_INDEXES` in `services/coordination/sharedState.js`) used by both startup and the migration. Startup accepts an existing index with the same key and behaviour (unique / sparse / TTL / partial filter) whatever its name, so the production indexes are kept as they are and nothing is dropped or renamed. The same key with different options still fails startup and is now reported as a conflict by the migration plan and the preflight. The startup log now carries `step`, `code` and `codeName`.

Later (not in this release): index `--apply-drop`, removal of `GITHUB_TOKEN_LEGACY_KEY` / `ENCRYPTION_KEY`, credential rotation (SECURITY.md).

### 6.5 Final production configuration (operator decisions, 2026-12-10)

**Render (backend, service `nexusflow-nxeg`)** — names exactly as the code reads them; never paste values into tickets or chat.

| Variable | Value | Note |
|---|---|---|
| `NODE_ENV` | `production` | production channel: Secure cookies, Kanban/Hybrid hard-blocked |
| `FRONTEND_URL` | `https://nexusflow-eta.vercel.app` | CORS / session Origin allowlist, OAuth + reset redirects |
| `MONGO_URI` | existing value (Atlas `nexusflow`) | confirmed read-only 2026-12-10 |
| `JWT_SECRET` | existing value (≥ 32 bytes) | retained by operator decision (SECURITY.md residual risk) |
| `TRUST_PROXY` | `1` | Render = one proxy hop (code default on Render is also 1) |
| `COORDINATION_STORE` | `mongo` (or unset — same default) | |
| `MONGO_AUTO_INDEX` | `false` | indexes built by `phase5IndexMigration.js --apply-create` (runbook step 5) |
| `SCRUM_PRODUCTION_ENABLED` | `true` | Scrum enabled in production |
| `METHODOLOGY_RELEASE_CHANNEL` | **unset** (or `production`) | the local `.env` has `development` — do not copy it |
| `ENABLE_EXPERIMENTAL_METHODOLOGIES` | **unset** | ignored in production anyway |
| `GITHUB_TOKEN_ENCRYPTION_KEY` | **new** 32 random bytes, base64 / base64url / 64 hex: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` | required before step 7; keep a secure copy — losing it makes stored GitHub credentials unreadable |
| `GITHUB_TOKEN_ENCRYPTION_KEY_ID` | `k1` | 1–16 chars `[A-Za-z0-9_-]` |
| `GITHUB_TOKEN_LEGACY_KEY` | the current `ENCRYPTION_KEY` value | migration window; remove later, not now |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | existing | |
| `GOOGLE_REDIRECT_URI` | keep `https://nexusflow-nxeg.onrender.com/api/auth/google/callback` until runbook step 12, then `https://nexusflow-eta.vercel.app/api/auth/google/callback` | both registered with Google (verified) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | existing | |
| `GITHUB_REDIRECT_URI` | `https://nexusflow-nxeg.onrender.com/api/github/auth/callback` | registered (operator screenshot: local + production callbacks, no wildcard, Device Flow off) |
| `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` | existing free-tier keys | no billing linked (operator) |
| `OPENROUTER_FREE_MODELS` | `google/gemma-4-26b-a4b-it:free` or unset | only `:free` ids are accepted by the registry |
| e-mail variables | **unset** | out of scope (§6.2) |
| `NEXUSFLOW_LOCAL_DEV` / `ALLOW_REMOTE_DB_IN_DEV` | **never set** | local launcher only |

**Vercel (project serving `nexusflow-eta.vercel.app`)** — Root directory `client`; install `npm ci`; build `npx expo export --platform web`; output `dist`; production branch `main`; environment (Production): `EXPO_PUBLIC_API_URL=https://nexusflow-eta.vercel.app`, `EXPO_PUBLIC_SOCKET_URL=https://nexusflow-nxeg.onrender.com` (both public by design; no server secrets in `EXPO_PUBLIC_*`). `client/vercel.json` supplies the `/api` rewrite, SPA fallback and CSP.

**Automatic deployment control (before the merge).**
- Vercel: Project → Settings → Git → *Ignored Build Step* = "Don't build anything" (or command `exit 0`) until runbook step 13; then restore "Automatic" and deploy the `main` commit (Deployments → Redeploy / Create deployment). Preview deployments of other branches are not production.
- Render: Service → Settings → *Auto-Deploy*: note the value. If **On** (deploys on commit to `main`), the merge in step 6 triggers the backend deploy — acceptable only after steps 1–5. If **Off**, use *Manual Deploy → Deploy latest commit* at step 7. Record the currently live deploy (Events tab) for rollback before step 6.
- After the release: Vercel and Render auto-deploy from `main` (normal policy); releases are cut by fast-forwarding `main` to a commit with green CI, Security and Release validation.

**Users after cutover.** The old build kept a JWT in browser storage; the new build purges it and uses the HttpOnly refresh cookie, so every existing web user signs in once more.

### 6.6 Release preflight (read-only, added 2026-12-15)

`server/scripts/ops/releasePreflight.js` collects every check that can be made without a dashboard and labels the rest **MANUAL VERIFICATION REQUIRED**. It never deploys, migrates, writes to a database, changes Git refs or prints a secret value (names, byte lengths, format verdicts and masked hosts only). Exit 1 if any check FAILs.

| Option | Effect |
|---|---|
| (none) | repository/branch/candidate SHA, `origin/main` fast-forward ancestry (live `git ls-remote`, cached refs if offline), preservation branch, CI / Security / Release validation conclusions for the candidate (public GitHub API, no token), Node engines, methodology gates evaluated by the real registry under `NODE_ENV=production` + `SCRUM_PRODUCTION_ENABLED=true`, local launcher resolves to a local database, `client/vercel.json` rewrite / SPA fallback / CSP, no secret-like `EXPO_PUBLIC_*` names, declared index inventory |
| `--env-file <file>` | validates an operator-prepared dotenv file with the **intended** Render values: required names, `NODE_ENV`, `SCRUM_PRODUCTION_ENABLED`, channel, `MONGO_AUTO_INDEX=false`, `TRUST_PROXY=1`, exact `FRONTEND_URL`, `JWT_SECRET` ≥ 32 bytes, AES-GCM key decodes to 32 bytes and differs from the legacy key, key id format, OAuth callbacks for the stage, `:free` OpenRouter ids, e-mail / local-dev / experimental variables unset, remote `MONGO_URI` naming database `nexusflow`. A file is not proof of the dashboard: "Render variables match --env-file" stays MANUAL |
| `--stage post-cutover` | expects the Vercel Google callback (runbook step 12) |
| `--backup-dir <dir>` | backup outside the repository and manifest `consistent: true` |
| `--production-db-read` | only with `PREFLIGHT_ALLOW_PRODUCTION_READ=1` and `PREFLIGHT_MONGO_URI` (remote, database `nexusflow`): server version, replica set, collection/document counts, GitHub credential counts, Phase 5 index plan (read-only). `autoIndex`/`autoCreate` forced off; a test snapshots every collection, option, index and count before/after and finds no change |
| `--offline`, `--json` | skip network checks; machine-readable output |

First run on `bef1d46` (2026-12-15): CI 48592172629, Security 48592172863, Release validation 48592190986 — success; 45 models, 222 declared indexes (12 unique, 7 TTL); Classic/Waterfall/Scrum enabled, Kanban/Hybrid disabled.

## 7. Render (backend) preparation — no live change made

- Root directory `server`; build `npm ci`; start `node index.js`; Node 24.x (from `engines`, or set `NODE_VERSION`).
- Health check path **`/health/ready`**; startup may take up to `MONGO_CONNECT_ATTEMPTS × timeout` before exit-and-restart.
- Graceful shutdown on SIGTERM within `SHUTDOWN_TIMEOUT_MS` (Render default grace 30 s).
- Atlas network access must allow Render egress.
- **Free-tier limitations:** instances sleep when idle (first request is slow; sockets drop and the client re-joins rooms automatically); a single instance — leave `SOCKET_ADAPTER` empty, `COORDINATION_STORE=mongo` still works (or `memory`).
- **Multiple instances:** `SOCKET_ADAPTER=mongo`; long-polling needs sticky sessions (the client uses WebSocket transport); verify change-stream support on the Atlas tier.

## 8. Vercel (frontend) preparation — no live change made

- Root directory `client`; install `npm ci`; build `npx expo export --platform web`; output `dist`.
- **`client/vercel.json` (added in Phase 5.1 — takes effect when this branch is merged and deployed):**
  - rewrites `/api/:path*` → `https://nexusflow-nxeg.onrender.com/api/:path*` (same-origin REST, first-party refresh cookie);
  - SPA fallback `/(.*)` → `/index.html` for deep links (`/team/<id>`, `/reset-password?token=…`, `/auth/callback`);
  - security headers: CSP (`script-src 'self'` — the export has no inline scripts; `connect-src` limited to self + the Render https/wss origin), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP `same-origin-allow-popups` (Google/GitHub OAuth pop-ups).
  - **If the backend host or domain changes, update both the rewrite destination and the CSP `connect-src`.** Verified locally with the demo harness serving these exact headers (`DEMO_VERCEL_HEADERS=1`): 0 CSP violations across 36 views (Phase 5.1 closure: every Waterfall/Classic/Scrum workspace tab; the CSP also blocked an injected inline script during testing); not verified on a live Vercel deployment.
- Why a proxy: Safari blocks third-party cookies and partitioned-cookie (CHIPS) support is not universal, so a cross-site refresh cookie (`vercel.app` → `onrender.com`) would sign Safari users out on every reload. Same-origin `/api` avoids that without any paid service.
- Sockets: connect directly to Render (`EXPO_PUBLIC_SOCKET_URL`); the server checks the handshake `Origin` against the allowlist and authenticates with the in-memory access token.
- `EXPO_PUBLIC_API_URL` set per environment (preview vs production).
- Google/GitHub OAuth redirect URIs and `FRONTEND_URL` must match the deployed domains.
- Note: pushing a non-production branch may create a Vercel *preview* deployment if Git integration is enabled; this is not a production deployment.

## 9. External smoke tests (operator-authorised, opt-in, never automated)

| Check | Command / steps | Bounds |
|---|---|---|
| Gemini / Groq / OpenRouter | `NEXUSFLOW_ALLOW_LIVE_AI=1 node scripts/testOmniRouteZeroCostPolicy.js --live` or `node scripts/aiLiveSmokeTest.js` | free-tier keys only, no billing linked, synthetic prompt, ≤ 1 request per provider. Run 2026-12-10 from the operator machine (local keys): Gemini `gemini-2.5-flash-lite` ok, Groq `openai/gpt-oss-20b` ok, OpenRouter `google/gemma-4-26b-a4b-it:free` 429 rate limit (not retried) |
| GitHub OAuth + sync | connect a test repository from a test account; run sync twice (second = incremental, 1 request) | public test repo |
| Google web OAuth | sign in on the deployed web app; verify `/auth/callback` exchange | test Google account |
| Native Google (Android / iOS) | development build (`npx expo run:android|ios` / EAS), Google iOS/Android client ids + SHA-1, `GOOGLE_NATIVE_REDIRECT_SCHEME=nexusflow` | physical or emulator device |
| E-mail | out of release scope; when a transport is added later: `node scripts/ops/mailCheck.js` (`--send` with `MAIL_TEST_TO`) | operator mailbox |
| Password recovery | without a transport: forgot-password shows the unavailable banner; API 503 `PASSWORD_RECOVERY_UNAVAILABLE` | — |
| Health | `curl https://<api>/health/ready` → 200 | — |

## 10. Monitoring

Watch `/health`, Render logs for `db:disconnected`, security events (`security:login_locked`, `security:privileged_denied`, `security:sessions_revoked`, `security:ownership_transferred`, `security:member_role_changed`, `security:member_removed`, `session:refresh_replay`, `session:csrf_rejected` — stdout only, no database growth; account keys are HMACs, never addresses), `ai:coordination_unavailable`, `http:error_sanitized`, `http:unsafe_input`, rate-limit 429 rates, Atlas index build and replication metrics.

## 11. Rollback

| Condition | Action |
|---|---|
| Backend errors after release, **before** step 7 | Redeploy the previous commit on Render. Schema changes up to that point are additive (new collections/indexes/flags); older code ignores them. Rolling back from Mongoose 9 to the branch5 Mongoose 8 build needs no data change, but re-introduces the critical driver advisory — treat it as temporary |
| Backend rollback **after** the GitHub credential migration (step 7) | The old backend cannot read GCM credentials. Either (a) restore only `githubcredentials` + `githubintegrations` from the step-1 backup (rehearsed; tokens issued after the backup are lost → those users reconnect), or (b) accept that GitHub shows "reconnect required" until roll-forward |
| Frontend rollback | Redeploy the previous Vercel deployment. Its build stores the JWT in `localStorage` and calls Render directly; users simply sign in again. Refresh sessions remain valid server-side until expiry |
| Index migration problem | Recreate a dropped index with the key printed by `--apply-drop`; dropping new indexes is safe |
| Coordination store issues | `COORDINATION_STORE=memory` on a **single** instance as a temporary measure |
| Task-graph reconciliation issues | Derived fields only: re-run the Phase 3 backfill (idempotent); `GET /api/teams/:id/dependency-graph` reports `graphConsistency` |
| Data corruption | Restore the Atlas snapshot taken in step 1 |

## 12. Release approval checklist

- [ ] CI and Security workflows green on the release commit; Release validation reviewed
- [ ] Production backup taken and restore tested
- [ ] All required variables set; no secret in `EXPO_PUBLIC_*`
- [ ] Migration dry runs reviewed; index builds complete
- [ ] GitHub token migration applied and verified (0 legacy)
- [ ] `/health/ready` 200 on every instance
- [ ] Live smoke tests (§9) passed and recorded
- [ ] Native sign-in verified on devices (if shipping native builds)
- [x] Client advisory chain resolved (SDK 58; `npm audit` 0 in client and server on 2026-11-30)
- [x] MongoDB driver advisories of 2026-12-08 resolved (Mongoose 9.13 / driver 7.9.1); on 2026-12-09: server production `npm audit` 0, client `npm audit` 0 (server dev-only: 3 entries from the `mongodb-memory-server` test harness)
- [ ] Production cluster confirmed on MongoDB ≥ 4.4 (driver 7 minimum)
- [ ] GitHub credential migration scheduled **after** the backend release (§5.1)
- [ ] Web build uses `EXPO_PUBLIC_API_URL` = web origin and `EXPO_PUBLIC_SOCKET_URL` = backend; `FRONTEND_URL` / `SESSION_ALLOWED_ORIGINS` match the web origin
- [ ] Live check on the deployed web origin: sign in, reload (session restored), log out (refresh refused), no CSP violations, sockets connect

See also `MD FILES/NEXUSFLOW_RELEASE_CHECKLIST.md` (Phase 5.1) for the complete gate list.
