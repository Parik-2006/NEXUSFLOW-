# NEXUSFLOW — Production Release Handover and Phase 5.1 Closure (2026-12-16)

## Final references

| Item | Value |
|---|---|
| Production code | `main` (= `version4.0`): Phase 5.1 release `07bcd7b` plus the post-acceptance updates below |
| Freeze tag | **`phase5.1-final-07bcd7b`** → `07bcd7b`. The earlier tag `phase5.1-final` (→ `142b285`, before both authentication fixes) is superseded. It was left in place, not moved, because moving a published tag would need a force-push |
| Branches | `main`, `version4.0` (identical to `main`), `version3.0` and `version2.0` (unchanged). Every other branch was retired after a verified backup (see *Repository cleanup*); no force-push at any point |
| Pre-release `main` | `69a5f9a`, tag `archive/preserve/main-before-release` |
| Database backup | `C:\Users\DELL\NexusFlowBackups\2026-12-16\nexusflow-2026-12-15T19-40-27-924Z` (outside the repository; keep) |
| Git backup | `C:\Users\DELL\NexusFlowBackups\2026-12-16\git\nexusflow-all-refs-2026-12-16.bundle` (every branch, tag, remote ref and the stash before cleanup; SHA-256 alongside) |

### Releases during cutover

| Commit | Change | CI | Security | Release validation |
|---|---|---|---|---|
| `5f181e7` | release candidate | 49607091732 ✓ | 49607091665 ✓ | 49607102300 ✓ |
| `b05c9c7` | coordination index startup fix | 49639442531 ✓ | 49639442549 ✓ | 49639454934 ✓ |
| `15109e3` | test only: two-domain Google OAuth | 49722197343 ✓ | 49722197313 ✓ | 49722223054 ✓ |
| `07bcd7b` | web Google sign-in initialisation fix | 49725343929 ✓ | 49725343843 ✓ | 49725355484 ✓ |

## Deployment status

| Component | State |
|---|---|
| Backend, Render `nexusflow-nxeg` | `07bcd7b`, `/health/live` 200, `/health/ready` 200 (startup complete, database connected, AI configured) |
| Frontend, Vercel `nexusflow-eta.vercel.app` | `07bcd7b` build (`entry-c943fa3f…`), live since 2026-12-16 05:23 UTC; CSP, `X-Frame-Options: DENY`, COOP; `/api` rewrite to Render; sockets direct to Render |
| Google OAuth | `redirect_uri` = `https://nexusflow-eta.vercel.app/api/auth/google/callback` (live, verified) |
| GitHub OAuth | `redirect_uri` = `https://nexusflow-nxeg.onrender.com/api/github/auth/callback` (as configured), scope `repo read:user` |
| Database, Atlas `nexusflow` | migrated (below) |

## Rollback identifiers

| Platform | Previous production | Identifier |
|---|---|---|
| Git | `69a5f9a` | tag `archive/preserve/main-before-release` |
| Render | build of `69a5f9a` | deploy ID **not recorded** (no Render access from the release session): Render → Events |
| Vercel | bundle `entry-036250f8…` | deployment ID **not recorded** (connector refused for the `parikshith18` scope): Vercel → Deployments |

Database changes are additive and no GitHub credential was converted, so the old backend can run on the migrated database (deployment guide §11).

## Migration results (production)

| Step | Result |
|---|---|
| Backup + restore check | 42 collections, 1,861 documents, 270 indexes; 0 writes during the dump (change stream); second dump byte-identical; isolated restore 42/42 identical |
| Phase 1 member identity | 3 placeholder members flagged; 0 duplicates; **5 owner-less teams reported, not assigned** |
| Phase 2 requirement references | 58 projects, 0 issues |
| Phase 3 task-graph backfill | 67 workspaces, 495 task updates, 0 failures; second run 0 changes |
| Phase 4 GitHub tokens | 0 stored credentials (0 migrated, 0 errors) |
| Phase 5 indexes | 24 created; 9 redundant indexes kept (no drop); 0 conflicts |
| Integrity | no collection with fewer or more documents than the backup |

## Acceptance results (production)

| Area | Result | How |
|---|---|---|
| Google sign-in → dashboard | **pass** (confirmed again by the operator on `07bcd7b`, ledger 80) | operator, real Google account, hosted browser |
| Google session: reload, sign-out | **pass** | operator, hosted browser (ledger 81) |
| E-mail login, reload, logout, signed out after reload | pass | Chrome (Playwright) on production, synthetic account |
| Signup, CSRF, 401 without token, refresh-cookie flags | pass | hosted API checks |
| Classic / Waterfall / Scrum; Kanban / Hybrid blocked | pass / pass (403 `METHODOLOGY_UNAVAILABLE`) | hosted API checks |
| DAA dependency graph | pass (`graphConsistency.consistent`) | hosted API checks |
| Socket.IO | pass; foreign origin refused | hosted |
| Free-tier AI | pass: Gemini `gemini-2.5-flash-lite` | one hosted request |
| GitHub integration (server side) | pass: configuration valid; authorize redirect with state, `redirect_uri` = Render callback, scope `repo read:user`; 401 without token; forged state 400; unconnected account reports `connected:false` | hosted API checks (ledger 80) |
| GitHub connect (interactive) | **pass** | operator, own GitHub account (ledger 81) |
| Password recovery | reported unavailable (no e-mail transport, by design) | hosted |
| Security headers / CSP | pass, 0 violations | hosted browser |

## Incidents during cutover (all resolved)

1. **Vercel and Render deployed on push to `main`,** although automatic deploys were reported disabled. The new frontend briefly ran against the old backend.
2. **Backend start-up loop on `5f181e7`** (MongoDB 85 `IndexOptionsConflict`): fixed in `b05c9c7`. Startup and the migration now share one index contract, and existing equivalent indexes are accepted as they are.
3. **Google "started in a different browser":** `GOOGLE_REDIRECT_URI` pointed at Render while the flow starts on Vercel. Fixed by configuration; covered by the two-domain test (`15109e3`).
4. **Google sign-in returned silently to /login:** a route guard navigated away before the one-time code was redeemed. Fixed in `07bcd7b` by redeeming the code during authentication initialisation, with browser-level regression coverage.

## Security risks (open, see SECURITY.md)

1. **Retained credentials.** The previously shared values (database user, `JWT_SECRET`, OAuth client secrets, AI keys, legacy `ENCRYPTION_KEY`) were kept by operator decision and must be treated as potentially compromised. **Public-production security is not certified** until they are rotated (rotation procedure in SECURITY.md).
2. **Excessive MongoDB privileges.** The application's database user has `atlasAdmin` (cluster-wide). It needs only `readWrite` on `nexusflow`. Combined with risk 1, a leaked URI grants control of the whole cluster.

## Known limitations

- Free tiers only: a single Render instance that sleeps when idle (slow first request; sockets reconnect). The AI providers' free quotas apply, and OpenRouter `:free` was rate-limited in testing.
- Password recovery by e-mail is unavailable (no e-mail transport, by decision).
- Native (Android / iOS) Google sign-in has not been verified on devices.
- Automatic deploys are active on both platforms: every push to `main` deploys, so documentation stays on `branch5.1`.
- Not in this release: index `--apply-drop`, removal of `GITHUB_TOKEN_LEGACY_KEY` / `ENCRYPTION_KEY`.

## Operator follow-ups

1. Record the previous Render deploy and Vercel deployment IDs for rollback.
2. Assign owners to the 5 owner-less teams (human decision only).
3. Keep or remove the synthetic accounts `release-acceptance-mxpm7tv3@example.org` and `release-acceptance-mxpm92f3@example.org` (3 workspaces, 2 tasks, 1 AI conversation). Nothing was deleted without approval.
4. Rotate the credentials and reduce the database user to `readWrite@nexusflow`.

## Post-acceptance updates (on `main`)

| Commit | Change | CI | Security | Release validation |
|---|---|---|---|---|
| `8d696b9` | branding: new logos and favicon | 49727969262 ✓ | 49727969278 ✓ | 49727976819 ✓ |
| `872203f` | login logo alignment; Classic / Waterfall / Scrum tutorials restored (auto-open once after creation, header Guide button) | 49733063931 ✓ | 49733063950 ✓ | 49733075154 ✓ |
| final cleanup | Waterfall guide "8 tabs"; 12 unreferenced workspace components removed; docs consolidated | ledger 84 | | |

## Repository cleanup (2026-12-16)

1. Full backup first: `git bundle create --all`, `git bundle verify` OK, mirror-restored into a scratch clone (53 refs, `fsck` 0 errors). Ref list before cleanup saved next to the bundle.
2. Every retired branch tip kept as an annotated tag `archive/<branch>` (only `sparkling-felidae` had a commit not already in `main`; the local stash is tagged `archive/stash-version3.0-wip`).
3. Retained branches: `main`, `version4.0` (fast-forwarded to `main`, identical SHA), `version3.0` and `version2.0` (unchanged).
4. Release tags kept: `phase5.1-final`, `phase5.1-final-07bcd7b`, `v3.0-pre-integration`, all `rv-*`.

## Closure

**Phase 5.1 functional production acceptance is complete** (ledger 81): every interactive check passed in the hosted browser (Google sign-in, Google session after reload, Google logout, GitHub connection). The application is frozen at `07bcd7b` (`phase5.1-final-07bcd7b`). The security risks and operator follow-ups above remain **open**; they are not resolved by this acceptance. Phase 5.1 is concluded. No Phase 6 work has started.
