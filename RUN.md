# Running NEXUSFLOW locally

## Prerequisites

| Tool | Version |
|---|---|
| Node.js | 24.x (`server/package.json` engines; the toolchain minimum is 20.19.4, but only 24.x is tested) |
| npm | 10+ |
| MongoDB | **4.4 or newer** (MongoDB Node driver 7), as a **replica set** (transactions are used for archive/purge). Local: `mongod --replSet rs0` then `rs.initiate()` once; or a MongoDB Atlas cluster |
| Expo | `npx expo` (no global install needed). Native runs need Android Studio / Xcode and a development build |

On Windows, `start.bat` launches both apps (it pins `PORT=4000`; a user-level
`PORT` variable would otherwise override `server/.env`). It also starts a
persistent **local development database** (`server/scripts/devLocalDb.js`,
data in `server/.local-db`) and sets `NEXUSFLOW_LOCAL_DEV=1`, so the server
never uses a remote `MONGO_URI` (e.g. production) from `.env` unless you set
`ALLOW_REMOTE_DB_IN_DEV=1` explicitly.

## 1. Server

```bash
cd server
cp .env.example .env      # set MONGO_URI and JWT_SECRET (>= 32 random bytes); everything else is optional
npm ci
npm run dev               # http://localhost:4000  (health: /health/ready)
```

Optional features and their variables (see `server/.env.example`):

| Feature | Variables |
|---|---|
| Password-reset e-mail (optional; off in the current production release) | `EMAIL_TRANSPORT` + `BREVO_API_KEY` / `RESEND_API_KEY` + `MAIL_FROM`, or `SMTP_*` (not on Render free); without one, recovery reports unavailable |
| Google sign-in | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` |
| GitHub integration | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_REDIRECT_URI`, `GITHUB_TOKEN_ENCRYPTION_KEY` (32 bytes) + `_ID` |
| AI assistance (free tiers only) | `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` — without keys, AI features report "unavailable" and every deterministic (DAA) feature keeps working |
| Multiple backend instances | `COORDINATION_STORE=mongo` (default) and `SOCKET_ADAPTER=mongo` |

Demo data (local database only): `npm run seed:demo`.

## 2. Client

```bash
cd client
cp .env.example .env      # set EXPO_PUBLIC_API_URL=http://localhost:4000 for a local backend
npm ci
npx expo start --web      # web at http://localhost:8081
npx expo start            # Expo Go / simulators (native Google sign-in needs a development build)
```

Sign up with an e-mail and password (or Google when configured). There is no
mock authentication.

Web sessions (Phase 5.1): the web app keeps the access token in memory and a
rotating refresh token in an HttpOnly cookie, so a reload restores the session
without any token in browser storage. Locally, `http://localhost:8081` is
allowed automatically; any other web origin must be listed in `FRONTEND_URL` or
`SESSION_ALLOWED_ORIGINS`. Expo SDK 58 is required (`npx expo install --check`).

## 3. Tests

All automated tests use throw-away in-memory MongoDB replica sets, blank AI
keys and blocked outbound network — never your `MONGO_URI`.

| Command (in `server/`) | Scope |
|---|---|
| `npm run check:syntax` | `node --check` on every server file |
| `npm run test:unit` | DAA reference correctness, AI routing, module resolution |
| `npm run test:jest-compat` | legacy Jest-style suites |
| `npm run test:security` | authentication, authorization sweep, OAuth, reset, limits, validation, GitHub crypto |
| `npm run test:integration` | transactions, lifecycle, dashboard, DAA integration, AI backend, index migration |
| `npm run test:distributed` | two real app processes sharing one database (limits, quotas, breakers, cache, Socket.IO) |
| `npm run test:logic` | DAA / methodology logic suites |
| `npm run test:all` / `npm run verify` | everything above (verify adds the syntax check) |
| `npm run test:legacy:isolated` | 81 legacy scripts on isolated databases (`--mock-ai`, `--with-server`, `--experimental-methodologies` options in `tests/helpers/runLegacyIsolated.js`) |
| `npm run bench`, `npm run bench:queries` | synthetic DAA and query-plan benchmarks |
| `node benchmarks/httpWorkload.js` | synthetic HTTP median/p95 for 100–5,000-task workspaces (in-memory stack, this machine only) |
| `node scripts/ops/releasePreflight.js [--env-file <file>]` | read-only release preflight (Git ancestry, workflow results, configuration names/formats, methodology gates, CSP, index inventory); deployment guide §6.6 |

| Command (in `client/`) | Scope |
|---|---|
| `npx tsc --noEmit` | type check |
| `npm test` | client unit tests |
| `npx expo install --check`, `npx expo-doctor` | Expo compatibility |
| `npx expo export --platform web` | production web build → `dist/` |

Live provider / OAuth / SMTP checks are **opt-in only** — see
`MD FILES/NEXUSFLOW_DEPLOYMENT_AND_MIGRATION_GUIDE.md` §9.
