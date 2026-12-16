# NEXUSFLOW — Production Release Handover and Phase 5.1 Closure (2026-12-16)

## Final references

| Item | Value |
|---|---|
| Production code | `main` = **`b05c9c7`** (coordination index fix on top of candidate `5f181e7`) |
| `branch5.1` | `b05c9c7` + documentation-only commits (this report, ledger, SECURITY.md); frozen |
| Pre-release `main` | `69a5f9a`, kept as `preserve/main-before-release` |
| Workflows on `b05c9c7` | CI 49639442531, Security 49639442549, Release validation 49639454934: success |
| Other branches | unchanged (branch1–5, version1.0–4.0, sparkling-felidae); no force-push |
| Backup | `C:\Users\DELL\NexusFlowBackups\2026-12-16\nexusflow-2026-12-15T19-40-27-924Z` (outside the repository; keep) |

## Deployment status (verified from outside, 2026-12-16)

| Component | State | Evidence |
|---|---|---|
| Backend, Render `nexusflow-nxeg` | `b05c9c7`, ready | `/health/live` 200; `/health/ready` 200 (startup complete, database connected, AI configured) |
| Frontend, Vercel `nexusflow-eta.vercel.app` | Phase 5.1 web build (`entry-d012981a…`) | CSP, `X-Frame-Options: DENY`, COOP served; `/api` rewrite reaches the new backend; deep links 200 |
| Database, Atlas `nexusflow` | migrated | below |

## Rollback identifiers

| Platform | Previous production | Identifier |
|---|---|---|
| Render | build of `69a5f9a` (served `/` → 302, `/health/*` → 404) | deploy ID **not recorded**: no Render access from the release session; read it in Render → Events (the deploy before `b05c9c7` and `5f181e7`) |
| Vercel | bundle `entry-036250f8…` (no CSP header) | deployment ID **not recorded**: the Vercel connector was refused for the `parikshith18` scope; read it in Vercel → Deployments |
| Git | `69a5f9a` | `preserve/main-before-release` |

A backend rollback needs no data change: all schema changes are additive, and the GitHub credential migration converted nothing. Deployment guide §11.

## Migration results (production)

| Step | Result |
|---|---|
| Phase 1 member identity | 3 placeholder members flagged; 0 duplicates; **5 owner-less teams reported, not assigned** (needs a human decision) |
| Phase 2 requirement references | 58 projects, 0 issues |
| Phase 3 task-graph backfill | 67 workspaces, 495 task updates, 0 failures; second run 0 changes |
| Phase 4 GitHub tokens | 0 stored credentials: 0 migrated, 0 errors, 0 remaining |
| Phase 5 indexes | 24 created; 9 redundant indexes **kept** (drop not run); 0 conflicts |
| Integrity | no collection has fewer or more documents than the backup; 11 new collections are coordination / session / graph state |

## Acceptance results

| Area | Result |
|---|---|
| Authentication (synthetic account through the Vercel origin) | pass: signup, HttpOnly + Secure + SameSite=Lax refresh cookie on `/api/auth`, reload restores the session, CSRF enforced, logout ends the session, wrong password 401 |
| Authorization | pass: API without token 401; foreign origin refused (HTTP CSRF and Socket.IO `ORIGIN_REJECTED`) |
| Classic / Waterfall / Scrum | pass: workspaces created |
| Kanban / Hybrid | pass: blocked, 403 `METHODOLOGY_UNAVAILABLE` |
| DAA | pass: tasks and dependency graph, `graphConsistency.consistent = true` |
| Real-time | pass: Socket.IO connects from the web origin with the access token |
| Free-tier AI | pass: one request, provider Gemini, model `gemini-2.5-flash-lite`, answer "OK" |
| GitHub OAuth | start redirect correct (`redirect_uri` = Render callback as specified, scope `repo read:user`). **Interactive connect: no result reported, so none recorded** |
| Google OAuth | **open**: the live start redirect still uses `https://nexusflow-nxeg.onrender.com/api/auth/google/callback`. The running instance does not have the new `GOOGLE_REDIRECT_URI` (unset, not saved, or not yet restarted). **Interactive sign-in: no result reported, so none recorded** |
| Password recovery | as designed: reported unavailable (no e-mail transport in this release) |

## Remaining items

Release blockers: **none for the backend, database or frontend.** One configuration item is open:

1. **Google redirect:** in Render, confirm `GOOGLE_REDIRECT_URI = https://nexusflow-eta.vercel.app/api/auth/google/callback` is saved and the service restarted. Check: `GET /api/auth/google?client_challenge=<43 chars>` must redirect with that `redirect_uri`. Then sign in once with Google and connect GitHub once.

Operator follow-ups (not blockers):

2. **Rollback IDs:** record the previous Render deploy and Vercel deployment.
3. **Deploy settings:** both platforms deployed on push to `main` although reported disabled. Confirm the intended policy before the next push.
4. **Synthetic acceptance data:** `release-acceptance-mxpm7tv3@example.org` (no workspaces) and `release-acceptance-mxpm92f3@example.org` (3 workspaces, 2 tasks, 1 AI conversation). Keep or remove; nothing was deleted without approval.
5. **Owner-less teams:** 5 teams; assign owners by human decision only.

## Known limitations

- **Free-tier hosting:** a single Render instance that sleeps when idle (slow first request; sockets reconnect). The AI providers' free quotas apply, and OpenRouter `:free` was rate-limited (429) in the 2026-12-10 smoke test.
- **Mixed-origin requests:** the web app uses same-origin `/api` through Vercel; sockets go directly to Render.
- **No e-mail:** password recovery by e-mail is unavailable (excluded from scope).
- **Native sign-in** (Android / iOS) has not been verified on devices.
- **Later work, not in this release:** index `--apply-drop`, removal of `GITHUB_TOKEN_LEGACY_KEY` / `ENCRYPTION_KEY`.

## Security risks (separate, see SECURITY.md)

1. **Retained credentials:** the previously shared values were kept by operator decision and are treated as potentially compromised. Public-production security is **not certified** until they are rotated.
2. **Excessive MongoDB privileges:** the application's database user has `atlasAdmin`. It should have `readWrite` on `nexusflow` only.

## Phase 5.1 freeze

Phase 5.1 is closed at the commit tagged `phase5.1-final`. Production runs `b05c9c7`; the commits after it on `branch5.1` are documentation only. No Phase 6 work has started.
