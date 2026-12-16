# NEXUSFLOW — Production Release Handover (2026-12-16)

Released commit: **`b05c9c7`** on `main` (= `branch5.1`). Previous `main`: `69a5f9a`, kept as `preserve/main-before-release`. No force-push; every branch is intact.

## Live state

| Component | State | Evidence |
|---|---|---|
| Backend (Render `nexusflow-nxeg`) | `b05c9c7`, healthy | `/health/live` 200, `/health/ready` 200 (startup complete, database connected) |
| Frontend (Vercel `nexusflow-eta.vercel.app`) | Phase 5.1 web build (`entry-d012981a…`) | CSP / `X-Frame-Options: DENY` / COOP headers served; `/api` rewrite reaches the new backend; deep links 200 |
| Database (Atlas `nexusflow`) | migrated | runbook steps 2–11 done (ledger 68, 73) |
| Methodologies | Classic, Waterfall, Scrum enabled; Kanban, Hybrid blocked (403 `METHODOLOGY_UNAVAILABLE`) | ledger 74 |

## What was done

1. Preflight: 0 FAIL; read-only production metadata (MongoDB 8.0.40, 3-member replica set).
2. Backup: `C:\Users\DELL\NexusFlowBackups\2026-12-16\nexusflow-2026-12-15T19-40-27-924Z` (outside the repository). A change stream proved 0 writes during the dump, and a second dump was byte-identical. The isolated local restore matched 42/42 collections.
3. Migrations: 24 additive indexes, 3 placeholder members flagged, 0 GitHub credentials to convert, task-graph backfill for 67 workspaces (495 updates, idempotent). Nothing dropped or deleted. Counts match the backup.
4. Hosted acceptance: 22/22 checks passed with a synthetic account (ledger 74).

## Incidents

- **Vercel built `main` on push** although automatic builds were reported disabled. The new frontend ran against the old backend (web sign-in unavailable) until the backend was redeployed.
- **Backend start-up loop on `5f181e7`** (`startup:coordination_failed`, MongoDB 85 `IndexOptionsConflict`): coordination TTL indexes built by the Phase 5 migration under default names. Fixed in `b05c9c7` with a single index contract; the existing production indexes are accepted as they are (deployment guide §6.4 incident note, ledger 70–71).
- **Render served `b05c9c7` right after the push** to `main`, so Auto-Deploy appears to be on.

## Open items (operator)

1. **Google callback switch:** set Render `GOOGLE_REDIRECT_URI` to `https://nexusflow-eta.vercel.app/api/auth/google/callback` and let the service restart. Then sign in once with Google on the web app.
2. **GitHub connect:** connect a test repository once from the web app.
3. **Deployment settings:** Render *Auto-Deploy* and Vercel *Ignored Build Step* both deployed on push. The normal policy after the release is automatic deploys from `main`, so confirm that is now intended. Record the previous Render deploy and the previous Vercel deployment for rollback.
4. **Synthetic acceptance accounts** to keep or remove (not deleted without approval): `release-acceptance-mxpm7tv3@example.org`, `release-acceptance-mxpm92f3@example.org` (3 workspaces).
5. **Owner-less teams:** 5 teams reported by the Phase 1 audit need an owner decided by a person. They are inaccessible until then.
6. **Credential rotation:** credentials were retained by operator decision; the residual exposure risk stands (SECURITY.md).
7. **Later, not in this release:** index `--apply-drop` (9 redundant indexes), removal of `GITHUB_TOKEN_LEGACY_KEY` / `ENCRYPTION_KEY`.

## Rollback

See the deployment guide §11. Database changes are additive. The GitHub credential migration converted nothing, so the old backend can read every stored credential. Data restore source: the backup above.
