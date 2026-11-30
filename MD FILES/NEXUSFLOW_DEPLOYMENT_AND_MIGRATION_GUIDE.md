# NEXUSFLOW — Deployment and Migration Guide (Phase 5)

> Preparation only. **Nothing in this guide was executed against production**
> during Phase 5: no deployment was triggered, no production database was
> accessed, and no migration was applied. Every command below was verified only
> against isolated in-memory databases.

---

## 1. Supported runtime versions

| Component | Version |
|---|---|
| Node.js | **24.x** — pinned in `server/package.json` engines (hosts that honour engines, e.g. Render, would otherwise pick the newest matching major); toolchain minimum 20.19.4 |
| npm | 10+ (verified with 11.19) |
| Expo SDK / React / React Native | 57.0.34 / 19.2.3 / 0.86.3 (New Architecture only) |
| MongoDB | Replica set required (transactions for archive/purge; change streams for the Socket.IO adapter). Atlas clusters are replica sets |
| Backend packages | Express 4.22, Mongoose 8.24, Socket.IO 4.8, `@socket.io/mongo-adapter` 0.4.0 |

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

### 2.2 Client (build-time, **public** — embedded in the bundle)

| Variable | Purpose |
|---|---|
| `EXPO_PUBLIC_API_URL` | backend base URL (e.g. the Render service URL) |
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

Coordination collections (`coord_*`) and `socket_io_events` are created on first
use; their TTL indexes are ensured at startup and by the index migration. They
hold only expiring operational state (safe to drop entirely; limits reset).

## 6. Safe release order

1. **Backup.** Atlas snapshot (or `mongodump`) of the production database; record the restore point.
2. **Pre-deployment verification.** CI green on the release commit (`CI`, `Security`); run `Release validation` manually; review its artefacts.
3. **Configuration.** Set all required variables (§2) in Render; set `TRUST_PROXY=1`; generate `GITHUB_TOKEN_ENCRYPTION_KEY` (+ id) if not already set; keep `GITHUB_TOKEN_LEGACY_KEY` only for the migration window. Decide `MONGO_AUTO_INDEX=false` for controlled index builds (recommended).
4. **Migration preview** (from an operator machine with `MONGO_URI` pointing at production): run every script in §5 without flags; review.
5. **Index creation** (`--apply-create`) during a quiet period; check Atlas index build progress.
6. **Data migrations:** Phase 4 GitHub token migration `--apply` (re-run dry run → expect 0 legacy), then Phase 3 backfill `--apply`.
7. **Backend release** (Render deploy of the release commit). Watch `/health/ready`; old and new backends are wire-compatible (additive collections and indexes only).
8. **Frontend release** (Vercel) with `EXPO_PUBLIC_API_URL` pointing at the backend.
9. **Smoke tests** (§9).
10. **Index cleanup** (`--apply-drop`) only after a stable period.
11. Remove `GITHUB_TOKEN_LEGACY_KEY` / old `ENCRYPTION_KEY`.

## 7. Render (backend) preparation — no live change made

- Root directory `server`; build `npm ci`; start `node index.js`; Node 24.x (from `engines`, or set `NODE_VERSION`).
- Health check path **`/health/ready`**; startup may take up to `MONGO_CONNECT_ATTEMPTS × timeout` before exit-and-restart.
- Graceful shutdown on SIGTERM within `SHUTDOWN_TIMEOUT_MS` (Render default grace 30 s).
- Atlas network access must allow Render egress.
- **Free-tier limitations:** instances sleep when idle (first request is slow; sockets drop and the client re-joins rooms automatically); a single instance — leave `SOCKET_ADAPTER` empty, `COORDINATION_STORE=mongo` still works (or `memory`).
- **Multiple instances:** `SOCKET_ADAPTER=mongo`; long-polling needs sticky sessions (the client uses WebSocket transport); verify change-stream support on the Atlas tier.

## 8. Vercel (frontend) preparation — no live change made

- Root directory `client`; install `npm ci`; build `npx expo export --platform web`; output `dist`.
- Deep links (`/team/<id>`, `/reset-password?token=…`, `/auth/callback`) require an SPA rewrite of unknown paths to `/index.html` (Vercel project setting or a `vercel.json` with `{"rewrites":[{"source":"/(.*)","destination":"/index.html"}]}` in `client/`) — confirm the existing project setting before release; not changed in Phase 5.
- `EXPO_PUBLIC_API_URL` set per environment (preview vs production).
- Google/GitHub OAuth redirect URIs and `FRONTEND_URL` must match the deployed domains.
- Note: pushing a non-production branch may create a Vercel *preview* deployment if Git integration is enabled; this is not a production deployment.

## 9. External smoke tests (operator-authorised, opt-in, never automated)

| Check | Command / steps | Bounds |
|---|---|---|
| Gemini / Groq / OpenRouter | `NEXUSFLOW_ALLOW_LIVE_AI=1 node scripts/testOmniRouteZeroCostPolicy.js --live` or `node scripts/aiLiveSmokeTest.js` | free-tier keys only, no billing linked, synthetic prompt, ≤ 1 request per provider |
| GitHub OAuth + sync | connect a test repository from a test account; run sync twice (second = incremental, 1 request) | public test repo |
| Google web OAuth | sign in on the deployed web app; verify `/auth/callback` exchange | test Google account |
| Native Google (Android / iOS) | development build (`npx expo run:android|ios` / EAS), Google iOS/Android client ids + SHA-1, `GOOGLE_NATIVE_REDIRECT_SCHEME=nexusflow` | physical or emulator device |
| SMTP password reset | request reset for a test account; open link; confirm old sessions revoked | test mailbox |
| Health | `curl https://<api>/health/ready` → 200 | — |

## 10. Monitoring

Watch `/health`, Render logs for `db:disconnected`, `ai:coordination_unavailable`, `http:error_sanitized`, `http:unsafe_input`, rate-limit 429 rates, Atlas index build and replication metrics.

## 11. Rollback

| Condition | Action |
|---|---|
| Backend errors after release | Redeploy the previous commit on Render. Phase 5 schema changes are additive (new collections/indexes); older code ignores them |
| Index migration problem | Recreate a dropped index with the key printed by `--apply-drop`; dropping new indexes is safe |
| Coordination store issues | `COORDINATION_STORE=memory` on a **single** instance as a temporary measure |
| GitHub token migration failure | Restore the pre-migration backup (GCM → CBC is not reversible in code) |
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
- [ ] Known client advisory chain accepted or SDK 58 upgrade completed
