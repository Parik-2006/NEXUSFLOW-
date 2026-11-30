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
| Rate limiting | Login (per IP + per account, failure slot reserved before verification), signup, forgot/reset password, OAuth — **shared across instances** via MongoDB; store outage → 503, never unlimited |
| OAuth | Server-side state, PKCE-style verifier, verified Google identity, one-time exchange code (no JWT in URLs), native callback bound to the configured scheme |
| Authorization | Immutable user ids, role permissions, `requireTeamAccess` on all workspace routes, project→workspace resolution, archived-resource restrictions, outsider sweep over every route (security test suite) |
| Tenant isolation | All queries scoped by workspace/project; cross-workspace references rejected; AI cache keys scoped and epoch-invalidated on membership/archive/project changes |
| Real-time | JWT socket handshake, authorized room joins, revocation broadcast to every instance, payload structure checks |
| Input | 2 MB default body limit (8 MB on attachment/import routes), `$`-operator and prototype-pollution rejection in request bodies, query strings and socket payloads; malformed ObjectId route params rejected (400) on the team and project routers, mass-assignment allowlists |
| Errors | No stack traces, driver messages, connection strings or secret-like text in responses; request correlation ids |
| AI | Verified free-model registry, zero-cost assertion before every provider request, no paid fallback, bounded deadlines/attempts, secret redaction, untrusted-content delimiting, strict output schemas, truthful provenance |
| GitHub | AES-256-GCM owner-bound token encryption with key rotation; only the requesting user's credential is ever used |
| Supply chain | `npm audit` in CI (server: no high/critical; client: no critical), gitleaks secret scanning, SHA-pinned GitHub Actions, least-privilege workflow tokens |

## Secret management

- Secrets live only in server environment variables (`server/.env` locally, host
  secret settings in deployment). `.env*` files are git-ignored except
  `*.env.example`, which contain placeholders only.
- Never put provider keys, JWT secrets, SMTP credentials or encryption keys in
  `EXPO_PUBLIC_*` variables: they are embedded in the client bundle.
- `GITHUB_TOKEN_ENCRYPTION_KEY` must be 32 random bytes and is never derived
  from other secrets; rotation uses `GITHUB_TOKEN_PREVIOUS_KEYS`.

## Known vulnerability status (2026-11-30)

- Server: `npm audit` — 0 vulnerabilities.
- Client: 3 high advisories, one chain: `expo-router@57` → `query-string@7` →
  `decode-uri-component@0.2.2` (DoS on crafted percent-encoded input). Exposure:
  client-side URL parsing in the user's own browser/app (self-DoS); no server
  impact. The patched `decode-uri-component@0.5.1` is ESM-only and cannot be
  forced under `query-string@7`; the supported fix is Expo SDK 58
  (`expo-router@58.0.33+`). Tracked for the next SDK upgrade.

See `MD FILES/NEXUSFLOW_FINAL_ENGINEERING_AUDIT.md` for the full assessment.
