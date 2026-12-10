# Browser verification harness (Phase 5.1)

Local-only scripts used for the Phase 5.1 bundle, browser-storage, accessibility,
responsive and keyboard evidence. They are **not** part of `npm test` and are not
dependencies of the app.

Prerequisites (install outside the repo, e.g. in a temp folder, and run from there):

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install playwright-core axe-core
npx playwright install chromium-headless-shell   # or reuse an existing cache
```

1. Export the web build: `cd client && npx expo export --platform web --output-dir <dir>`
   (`EXPO_PUBLIC_API_URL` must point at `http://localhost:4000`).
2. Start the isolated API + static server (in-memory MongoDB, synthetic data, external
   network blocked, production CSP headers):
   `cd server && SCRUM_PRODUCTION_ENABLED=true DEMO_VERCEL_HEADERS=1 node tests/helpers/visualDemoServer.js <dir>`
   (`vercel.json` must sit next to `<dir>`). Note the printed `DEMO_EMAIL`, `DEMO_TEAM`, `RESET_TOKEN`.
3. Run with those values in the environment:
   - `node measure.mjs <dir> <label>` — total / per-route JavaScript (raw + gzip level 9),
     deferred chunks, canvases, page errors, CSP violations, and web-storage inspection
     after a real UI login (localStorage, sessionStorage, IndexedDB, cookie flags, reload).
   - `node graphcheck.mjs` — Classic workspace: the deferred dependency-graph chunk loads only
     when the Graph tab opens and renders; axe on overview + graph.
   - `node a11y.mjs` — axe-core WCAG 2.0/2.1/2.2 A+AA on public, authenticated and every
     workspace tab (Waterfall, Classic, Scrum), overflow/auth at 320–1920 px, keyboard-only login.

   - `node crossbrowser.mjs` — the web session in Chromium, Firefox and WebKit
     (`npx playwright install firefox webkit`): UI login, no credential in web storage,
     cookie attributes, reload restore, deep link, Socket.IO, CSRF refusal, logout.
     WebKit is Safari's engine, not Safari; Playwright's WebKit on Windows does not
     report SameSite reliably.

Automated checks only: they are not a screen-reader test and do not prove WCAG conformance.

`../countExplicitAny.cjs` counts explicit `any` keyword nodes in the client with the
TypeScript AST (run from `client/`).
