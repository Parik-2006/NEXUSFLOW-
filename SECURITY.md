# Security policy — NEXUSFLOW

## Reporting a vulnerability

Please report suspected vulnerabilities **privately** using GitHub's
"Report a vulnerability" (Security → Advisories) on this repository, or contact
the maintainer listed on the GitHub profile. Do not open public issues for
security problems and do not include real credentials or personal data in
reports. You will receive an acknowledgement; fixes are prioritised by severity.

## Security architecture (summary)

| Area | Control |
|---|---|
| Authentication | Startup refuses weak `JWT_SECRET`; `tokenVersion` revocation (password reset ends every session and socket); bcrypt passwords; hashed single-use reset tokens |
| Web sessions (Phase 5.1) | No token in `localStorage`/`sessionStorage`: 15-min access JWT held in memory; rotating refresh token in an `HttpOnly`, `Secure` (production), `SameSite=Lax` cookie scoped to `/api/auth`, stored server-side only as a hash; atomic rotation with reuse detection (replay revokes the token family); logout and password reset revoke server-side across instances; CSRF: custom header + exact `Origin` allowlist on cookie-authenticated endpoints; socket handshake `Origin` check. Native apps keep the bearer token in SecureStore |
| HTTP headers (Phase 5.1) | API: `nosniff`, `X-Frame-Options: DENY`, `default-src 'none'` CSP, `Referrer-Policy: no-referrer`, HSTS in production, `no-store` on refresh/logout, no `X-Powered-By`. Web host (`client/vercel.json`): CSP with `script-src 'self'` (no inline scripts), restricted `connect-src`, `frame-ancestors 'none'`, Referrer-Policy, Permissions-Policy, COOP |
| Rate limiting | Login (per IP + per account, failure slot reserved before verification), signup, forgot/reset password, OAuth — **shared across instances** via MongoDB; store outage → 503, never unlimited |
| OAuth | Server-side state, PKCE-style verifier, verified Google identity, one-time exchange code (no JWT in URLs), native callback bound to the configured scheme |
| Authorization | Immutable user ids, role permissions, `requireTeamAccess` on all workspace routes, project→workspace resolution, archived-resource restrictions, outsider sweep over every route (security test suite) |
| Tenant isolation | All queries scoped by workspace/project; cross-workspace references rejected; AI cache keys scoped and epoch-invalidated on membership/archive/project changes |
| Real-time | JWT socket handshake, authorized room joins, revocation broadcast to every instance, payload structure checks |
| Input | 2 MB default body limit (8 MB on attachment/import routes), `$`-operator and prototype-pollution rejection in request bodies, query strings and socket payloads; malformed ObjectId route params rejected (400) on the team and project routers, mass-assignment allowlists |
| Errors | No stack traces, driver messages, connection strings or secret-like text in responses; Phase 5.1: no raw exception message in any 5xx response or socket acknowledgement (logged server-side instead); request correlation ids |
| AI | Verified free-model registry, zero-cost assertion before every provider request, no paid fallback, bounded deadlines/attempts, secret redaction, untrusted-content delimiting, strict output schemas, truthful provenance. Phase 5.1: membership re-checked **after** generation (fresh, coalesced or cached) — a user removed mid-request receives no AI output and no private fallback context; repository indexing excludes credential files, key stores, DB dumps/backups and credential directories |
| GitHub | AES-256-GCM owner-bound token encryption with key rotation; only the requesting user's credential is ever used |
| Supply chain | `npm audit` in CI (server production and client: no high/critical), gitleaks secret scanning, SHA-pinned GitHub Actions, least-privilege workflow tokens |

## Secret management

- Secrets live only in server environment variables (`server/.env` locally, host
  secret settings in deployment). `.env*` files are git-ignored except
  `*.env.example`, which contain placeholders only.
- Never put provider keys, JWT secrets, SMTP credentials or encryption keys in
  `EXPO_PUBLIC_*` variables: they are embedded in the client bundle.
- `GITHUB_TOKEN_ENCRYPTION_KEY` must be 32 random bytes and is never derived
  from other secrets; rotation uses `GITHUB_TOKEN_PREVIOUS_KEYS`.

### Residual exposure: retained credentials (operator decision, 2026-12-10)

The operator chose to keep the existing credentials (AI provider keys, OAuth
client secrets, `ENCRYPTION_KEY`, `JWT_SECRET`, database user) instead of
rotating them before release, although some have been present on developer
machines and in local tooling. Residual risk until rotation: anyone who
obtained a copy could call the AI providers on the project's free quota
(exhausting it; no billing is linked, so no charge), impersonate the OAuth
clients' token exchange, forge sessions (`JWT_SECRET`), decrypt legacy GitHub
tokens (`ENCRYPTION_KEY`) or read/write the database. Nothing was revoked or
replaced automatically and no value was printed, committed or transmitted
during release work. Recommended order when rotating: database user →
`JWT_SECRET` (signs everyone out) → OAuth client secrets → AI keys; the
AES-256-GCM GitHub token migration (deployment guide §6 step 7) stays required
and is what allows `ENCRYPTION_KEY` to be retired afterwards.

**Status (2026-12-15): unresolved operational risk.** Code readiness does not
cover it; public-production security is not certified until the operator has
rotated these credentials. Treat every previously shared value as potentially
compromised.

**Status at release (2026-12-16): still open.** Production went live on
`b05c9c7` with these credentials retained by explicit operator decision.
Exposure has not been reduced. Only the GitHub token storage changed: the new
AES-256-GCM key is in place and no legacy-encrypted token exists, because the
collections were empty.

### Excessive database privileges (found 2026-12-16, separate risk)

The MongoDB user in the production `MONGO_URI` (the same value as the local
`server/.env`) authenticates with the built-in role **`atlasAdmin`**
(`connectionStatus`, read-only check during the release). That is
cluster-administrator scope: it can manage every database on the cluster,
users and indexes. The application needs only `readWrite` on `nexusflow` (plus
`listIndexes` / `createIndex`, which `readWrite` includes). Combined with the
retained, possibly exposed credentials above, a leaked URI grants full control
of the cluster rather than of one database.

Remedy (operator, free tier, no code change): Atlas → Database Access → add a
new user with `readWrite@nexusflow` only → set it in Render `MONGO_URI` →
restart → `/health/ready` 200 → delete or downgrade the old user (procedure
row 1 below). Keep an administrator user for migrations and backups, outside
the application environment. Not done in this release: the operator retained
the existing credentials.

### Credential rotation procedure (operator-run; nothing is rotated automatically)

Generate new values on the operator machine, paste them only into the provider
console and the Render/Vercel dashboards, never into chat, tickets or the
repository. After each step: Render redeploys/restarts, then check
`/health/ready` = 200 and the matching smoke check.

| # | Credential | Rotate at | Update | Effect on users | Verify |
|---|---|---|---|---|---|
| 1 | MongoDB database user | Atlas → Database Access: create a new user (least privilege: readWrite on `nexusflow`), then delete the old user | Render `MONGO_URI` | none (brief restart) | `/health/ready` 200; old user absent in Atlas |
| 2 | `JWT_SECRET` | `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"` | Render | outstanding access JWTs (15 min web, longer native bearer tokens) stop verifying; web users renew silently through the refresh cookie (refresh tokens are random values stored as hashes, not JWTs); native users sign in again | sign in, reload, log out on the web app |
| 3 | Google OAuth client secret | Google Cloud Console → Credentials → web client → add secret, then disable the old one | Render `GOOGLE_CLIENT_SECRET` | none | Google sign-in on the web app |
| 4 | GitHub OAuth client secret | GitHub → Developer settings → OAuth Apps → Generate a new client secret, then delete the old one | Render `GITHUB_CLIENT_SECRET` | none; stored user tokens stay valid | connect a test repository |
| 5 | Gemini API key | Google AI Studio → API keys: create, then delete the old key (keep the project without billing) | Render `GEMINI_API_KEY` | none | AI notice shows an answer or an honest unavailable reason |
| 6 | Groq API key | Groq console → API Keys: create, then revoke the old key | Render `GROQ_API_KEY` | none | as above |
| 7 | OpenRouter API key | OpenRouter → Keys: create (no credits), then delete the old key | Render `OPENROUTER_API_KEY` | none | as above (rate limits may still apply) |
| 8 | Legacy `ENCRYPTION_KEY` / `GITHUB_TOKEN_LEGACY_KEY` (AES-CBC) | not rotated — **retired**: after the AES-GCM migration reports 0 legacy credentials (runbook step 9; production had 0 GitHub credentials on 2026-12-10), remove both variables from Render | Render | none once 0 legacy records remain; earlier removal marks legacy tokens "reconnect required" | `phase4GitHubTokenMigration.js` preview → 0 legacy |

`GITHUB_TOKEN_ENCRYPTION_KEY` (AES-256-GCM) is **not** one of the exposed
credentials: it is newly generated for this release, exists only in Render and
the operator's secure copy, and must not be reused from any older value. Its
own later rotation is non-destructive: set the new key and id, move the old one
to `GITHUB_TOKEN_PREVIOUS_KEYS` (`id:key`, decrypt-only), and keep it there
for as long as any stored token carries its key id (a token is re-encrypted
under the active key only when its owner reconnects GitHub; this release has
no bulk re-encryption tool for GCM-to-GCM rotation). Never delete a key that
still decrypts stored tokens.

### AI data handling

Only zero-priced models are routable (`server/services/ai/modelRegistry.js`,
re-verified 2026-12-10). On the Gemini free tier, Google's pricing page states
prompts are "Used to improve our products: Yes"; project text sent to AI
features may therefore be processed under the free-tier terms. Do not enter
confidential data in AI features, or disable a provider with `AI_DISABLED_MODELS`.

## Known vulnerability status (2026-12-09, branch `branch5.1`)

- Server: `npm audit --omit=dev` — 0 vulnerabilities. The critical MongoDB Node
  driver advisories published 2026-12-08 were resolved by Mongoose 9.13 / driver
  7.9.1 (requires MongoDB server ≥ 4.4). Dev-only: 3 entries from the test
  harness `mongodb-memory-server` 11 — resolved 2026-12-10 by the upgrade to 12
  (`npm audit` server all = 0).
  A `ws` override for `engine.io-client` keeps the socket client on a fixed `ws`.
- Client: `npm audit` — 0 vulnerabilities. The former `expo-router@57` →
  `query-string@7` → `decode-uri-component@0.2.2` chain was resolved by the
  Expo SDK 58 upgrade (`expo-router@58.0.33`); malformed percent-encoded URLs
  are covered by tests (client routes and API, 22 cases). The `minimatch`
  override is still required (removing it re-introduces 3 moderate advisories).
- Refresh cookie: always `Secure` when `NODE_ENV=production` (Phase 5.1 closure;
  `SESSION_COOKIE_SECURE` can only enable it elsewhere — regression test
  `tests/unit/phase51.sessionCookie.test.js`).
- Error bodies: no handler or socket event returns internal exception text
  (HTTP 5xx, chat acknowledgements and `recommend:error` return fixed messages
  with `INTERNAL_ERROR`; detail is logged server-side).
- Residual web-session risk: an XSS on the web origin could still use the
  in-memory access token for up to 15 minutes; the CSP (`script-src 'self'`)
  is the mitigation. Not verified on a live deployment.

See `MD FILES/NEXUSFLOW_FINAL_ENGINEERING_AUDIT.md` for the full assessment.
