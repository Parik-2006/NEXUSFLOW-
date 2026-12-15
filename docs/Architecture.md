# NEXUSFLOW — Architecture (current, Phase 5.1)

> Authoritative architecture description for branch `branch5.1`. Historical
> architecture plans (V2/V3/V4) remain in `MD FILES/` for reference only.

## 1. System overview

```mermaid
flowchart LR
  subgraph Client["Client — Expo SDK 57 · React 19.2 · React Native 0.86 · expo-router 57"]
    UI[Screens<br/>app/ (file routes)] --> Hooks[hooks/ + context/AuthContext]
    Hooks --> API[REST fetch<br/>utils/api.ts]
    Hooks --> Sock[services/socket.ts<br/>typed events · room re-join]
  end
  API -->|HTTPS + JWT| LB[(Load balancer / Render)]
  Sock -->|WebSocket + JWT| LB
  LB --> A[Backend instance A]
  LB --> B[Backend instance B]
  subgraph Backend["Node.js · Express 4 · Socket.IO 4.8 (each instance)"]
    MW[requestContext · health · DB guard ·<br/>safe errors · body limits · input checks] --> R[Routers<br/>auth · teams/ · projects/ · scrum/ · kanban · github · ai · chat …]
    R --> AZ[Central authorization<br/>accessControlService · requireTeamAccess]
    AZ --> SVC[Domain services]
    SVC --> DAA[DAA engines<br/>algorithms/]
    SVC --> OMNI[OmniRoute<br/>zero-cost AI routing]
    SVC --> GH[GitHub service<br/>AES-256-GCM tokens]
  end
  A --- Mongo[(MongoDB replica set<br/>application data + coord_* + socket_io_events)]
  B --- Mongo
  OMNI -->|only verified free models| Prov[Gemini · Groq · OpenRouter :free]
  GH --> GHAPI[GitHub REST API]
```

Both instances are identical and stateless with respect to correctness: every
piece of shared state lives in MongoDB (see §6). A deployment with a single
instance is fully supported.

## 2. Frontend

| Area | Implementation |
|---|---|
| Routing | `client/app/` file routes: `(auth)/` login, signup, forgot/reset password; `(tabs)/` dashboard, profile; `team/[teamId]` workspace; `auth/callback` (OAuth one-time code); `daa-insights`, `docs`, `global-chat`, `skill-graph`, `skill-verification`; branded `+not-found` |
| Auth state | `context/AuthContext.tsx`; **native:** JWT in SecureStore; **web (Phase 5.1):** access JWT in memory only + HttpOnly rotating refresh cookie (`utils/webSession.ts`: single-flight refresh across tabs via the Web Locks API, proactive refresh at ~60 % of token life and on focus; legacy `localStorage` token purged); responses validated at runtime (`types/api.ts`) |
| Toolchain | Expo SDK 58.1.2, React 19.3, React Native 0.88.2, expo-router 58 (typed routes; async route chunks on web) |
| Heavy visuals (Phase 5.1) | `components/workspace/LazyVisualizations.tsx`: the three.js digital-twin canvases (one shared `ThreeCanvases` dynamic entry, so Metro does not hoist three.js into the common chunk) and the @xyflow/react dependency graph load on first render behind a labelled placeholder |
| Domain types | `types/domain.ts` (canonical User/Team/Task/Project/Sprint/…), `types/socket.ts` (typed Socket.IO contract) |
| Real-time | `services/socket.ts`: one socket per user identity (token refresh does not reconnect; the `auth` callback supplies the current token on each reconnect), ref-counted room registry re-joins rooms on every reconnect (server re-authorizes); `EXPO_PUBLIC_SOCKET_URL` when REST is proxied |
| Design system | `theme.ts` (cream/beige canvas, muted teal/pine accents; WCAG-AA text tokens), `components/ui.tsx`, `components/feedback.tsx` |
| Workspaces | `components/workspace/*` per methodology (Classic, Waterfall, Scrum; Kanban/Hybrid feature-gated) |
| Branding | `client/assets/branding/nexusflow-logo*.png`, `components/branding/NexusFlowLogo.tsx` |

## 3. Backend modules

| Module | Responsibility |
|---|---|
| `index.js` | Startup: auth-config check (fail closed), bind early (health only), bounded MongoDB connect, Socket.IO cluster adapter, coordination indexes, readiness, graceful shutdown |
| `app.js` | Express + Socket.IO wiring, middleware order, signup/login/profile, socket auth + payload checks |
| `utils/appLifecycle.js` | `/health/live`, `/health/ready`, `/health`, DB-availability guard (503), sanitised final error handler |
| `utils/httpSafety.js` | Body limits (2 MB / 8 MB), operator & prototype-pollution rejection, ObjectId param validation, safe 5xx/leak-proof error bodies, `AppError` codes |
| `utils/rateLimiter.js` + `services/coordination/sharedState.js` | Shared authentication limits (MongoDB), memory fallback mode |
| `middleware/authorization.js`, `services/accessControlService.js` | Team/project access, role permissions, socket room revocation |
| `routes/teams/` | workspace, member, invitation, aiPlanning, planning (DAA), task, dependency modules (`routes/teams.js` is a facade) |
| `routes/projects/` | project, memory, plan, artifact, phaseGate, requirement, decision, knowledge, aiAssistant, intelligence, health, risk, retrospective, academic modules |
| `routes/scrum/` | setup, analytics, sprint, retrospective, backlog, planning, capacity, dependency, copilot modules |
| `routes/{auth,github,ai,chat,kanban,hybrid,lifecycle,discovery,skills,…}.js` | Remaining domain routers |
| `socket/` | task, project-sync, chat and AI orchestrator handlers |
| `services/omniRoute.js` + `services/ai/*` | Model registry, zero-cost policy, error classification, breakers, limits, cache, structured output, context guard; `aiCoordinator.js` (shared/memory state) |
| `algorithms/` | DAA engines (see `docs/DAAIntegration.md`) |
| `models/` | 44 Mongoose 9 models (async pre-hooks without `next`; `returnDocument` instead of `new`) |

Route registration order and middleware chains of the modularised routers are
verified against the pre-refactor inventory with
`scripts/dumpRouteInventory.js` + `scripts/compareRouteInventory.js`
(582 routes, identical chains, no precedence change).

Phase 5.1: `routes/ai.js` (thin router; skill-quiz logic in `services/skillQuizService.js`) and `routes/kanban.js` (facade over `routes/kanban/{board,flow,blocker,policy}Routes.js`, registration order preserved and verified by a route-inventory diff) were modularised; 5xx responses never include raw exception text.

## 4. Authentication and authorization

- **JWT**: startup refuses weak/missing `JWT_SECRET`; tokens carry `tokenVersion`, bumped by password reset (all sessions and sockets revoked).
- **Web sessions (Phase 5.1)**: login/signup/OAuth exchange with `session: "cookie"` return a 15-min access token and set `nf_rt` (HttpOnly, `Path=/api/auth`, `SameSite=Lax`, `Secure` in production). `RefreshSession` stores only a hash; `POST /api/auth/refresh` rotates atomically (compare-and-swap), tolerates a 30 s multi-tab grace, and treats replay outside it as theft (whole family revoked). `POST /api/auth/logout` and password reset revoke server-side on every instance. Cookie endpoints require `X-NexusFlow-CSRF: 1` and an exact Origin allowlist; the socket handshake checks Origin too.
- **Login**: shared per-IP and per-account failure limits; the account failure slot is reserved atomically before password verification. An unknown address still costs one bcrypt comparison (cost 10, ≈150 ms on the reference laptop) against a per-process random hash, so response time does not reveal whether an account exists (2026-12-15).
- **Security events** (structured stdout via the redacting `utils/logger.js`; no database table, so no growth to manage): `security:login_locked` (account key = HMAC keyed by the server secret, never the address), `security:privileged_denied` (role-insufficient 403), `security:sessions_revoked`, `security:ownership_transferred`, `security:member_role_changed`, `security:member_removed`, `session:refresh_replay`, `session:csrf_rejected`, `db:disconnected`. Passwords, tokens, keys and cookies are redacted by key name.
- **Google OAuth**: server-side state + PKCE-style verifier, verified identity claims, one-time exchange code (never a JWT in a URL); native callback bound to the configured scheme.
- **Password reset**: hashed single-use tokens with TTL, rate-limited; delivery through an optional transport (Brevo/Resend HTTPS or SMTP). Excluded from this release: with no transport configured the API answers 503 `PASSWORD_RECOVERY_UNAVAILABLE` for every address and creates no token.
- **Authorization**: immutable user ids; roles (owner/leader/manager/member/viewer) through `hasPermission`; `requireTeamAccess` guard on every `/teams/:teamId/*`; project → workspace resolution; archived-resource restrictions; socket room joins re-authorized; membership changes revoke rooms on every instance (Socket.IO adapter broadcasts `socketsLeave` / `disconnectSockets`).

## 5. Data model and lifecycle

- Team (workspace) → Project(s) → Tasks / Sprints / Requirements / Risks / Memory / Decisions …; every child carries `teamId` and/or `projectId`; queries are always scoped.
- Archive → Trash (recoverable `LIFECYCLE_RECOVERY_DAYS`) → transactional purge (MongoDB transactions; replica set required).
- Derived task-graph fields (`dependencyCount`, `dependentCount`, `priorityScore`) are recomputed atomically by `taskGraphService` after mutations.

## 6. Distributed coordination (Phase 5)

```mermaid
sequenceDiagram
  participant C as Caller (instance A or B)
  participant M as MongoDB (coord_*)
  C->>M: findOneAndUpdate(pipeline: drop expired, push if size < max) [$$NOW]
  M-->>C: lastAllowed?  (atomic per key)
  Note over C,M: same pattern for leases (owner token + expiry),<br/>breakers (conditional OPEN→HALF_OPEN, probe token),<br/>in-flight leases (take over only when expired)
```

| State | Collection | Semantics |
|---|---|---|
| Auth limits, AI quotas | `coord_windows` | sliding windows, hashed keys, ≤ max entries, refundable hits |
| AI concurrency | `coord_leases` | owner-token slots with expiry; stale owners cannot release others |
| Circuit breakers | `coord_breakers` | HEALTHY/DEGRADED/CIRCUIT_OPEN/RATE_LIMITED/DISABLED (expiring)/HALF_OPEN with a single probe token |
| AI cache | `coord_ai_cache`, `coord_ai_epochs` | validated results only (≤ 64 KB, never prompts); keys include workspace epoch, project, scope user, operation, template, context revision, model config |
| Deduplication | `coord_ai_inflight` | one provider call per key across instances; waiters poll within their deadline |
| Socket.IO | `socket_io_events` | `@socket.io/mongo-adapter` (change streams, TTL) |

Failure policy: if MongoDB is unreachable, auth endpoints answer **503** and AI
answers **unavailable** — limits are never silently disabled and no provider
call is made. `COORDINATION_STORE=memory` selects instance-local state for a
single-instance deployment.

### Task-graph reconciliation (Phase 5.1)

`services/graphReconciler.js` (`coord_graph_state`): mutation → `markGraphDirty` (revision++) → lease holder recomputes with a fencing token until `reconciledRevision == revision`; periodic sweep repairs crash gaps and takes over expired leases. Bounded eventual consistency; see `docs/DAAIntegration.md` §5.

## 7. AI pipeline (OmniRoute)

Authorized route/socket → context build (untrusted content delimited, secrets
redacted) → usage limits → scoped cache / cross-instance dedup → capability-aware
candidates from the verified registry → **zero-cost assertion before every
fetch** → breakers → bounded attempt (≤ 4 attempts, 25 s global deadline,
cancellation) → strict structured-output validation → persist with truthful
provenance (`provider` / `cache` / `deterministic` / `unavailable`).

Phase 5.1: before any AI content (fresh, coalesced or cached) is returned, the
scoped user's workspace membership is re-checked (`aiDeps.verifyScope`); routes
that can fall back to deterministic private context re-authorize after the await.
Outbound inventory: no code path contacts a provider host outside
`services/omniRoute.js`.

## 8. GitHub integration

Owner-bound AES-256-GCM token envelopes (`nf1.a256gcm.<keyId>.<iv>.<ct>.<tag>`,
AAD binds the owner), key rotation, dry-run legacy migration; only the requesting
user's credential is used; incremental, bounded, secret-excluding repository
indexing; Q&A grounded in the redacted index.

## 9. Deployment topology

See `MD FILES/NEXUSFLOW_DEPLOYMENT_AND_MIGRATION_GUIDE.md`. Frontend: static Expo
web export (Vercel) with `client/vercel.json` proxying `/api` to the backend
(same-origin refresh cookie) and serving the CSP/security headers; sockets go
direct to the backend. Backend: Node service (Render) with `/health/ready` health
check. Database: MongoDB Atlas replica set (transactions, change streams).
