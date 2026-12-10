// Cross-browser web-session check (release engineering): Chromium, Firefox and
// WebKit (Safari's engine — NOT Safari itself) against the local demo server
// with the production CSP headers. Local only; synthetic data.
//
// Per engine: UI login → no credential in localStorage / sessionStorage /
// IndexedDB / document.cookie → nf_rt cookie attributes → reload restores the
// session → deep link (SPA fallback) → Socket.IO WebSocket opens → refresh
// without the CSRF header is refused → logout → refresh refused and protected
// route returns to login. Counts page errors and CSP violations.
import path from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
// Chromium: reuse the cached headless shell (as the other harness scripts do).
const chromiumExe = path.join(process.env.LOCALAPPDATA || "", "ms-playwright", "chromium_headless_shell-1243", "chrome-headless-shell-win64", "chrome-headless-shell.exe");

const WEB = "http://localhost:8081";
const email = process.env.DEMO_EMAIL;
const teamId = process.env.DEMO_TEAM;
if (!email || !teamId) throw new Error("set DEMO_EMAIL and DEMO_TEAM (printed by visualDemoServer.js)");

async function check(engineName, engine) {
  const r = { engine: engineName };
  const browser = await engine.launch({ headless: true, ...(engineName === "chromium" ? { executablePath: chromiumExe } : {}) });
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = [], csp = [], sockets = [];
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 160)));
    page.on("console", (m) => { if (/Content[- ]Security[- ]Policy|CSP/i.test(m.text())) csp.push(m.text().slice(0, 160)); });
    page.on("websocket", (ws) => { if (ws.url().includes("socket.io")) sockets.push(ws.url().replace(/token=[^&]+/, "token=…")); });
    r.version = browser.version();

    await page.goto(`${WEB}/login`, { waitUntil: "networkidle" });
    await page.locator("input").nth(0).fill(email);
    await page.locator("input").nth(1).fill("test-password-123");
    await page.keyboard.press("Enter");
    await page.waitForURL(/dashboard/, { timeout: 30000 });
    r.login = "ok";

    r.storage = await page.evaluate(async () => {
      const dbs = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : "unsupported";
      return { localStorage: Object.keys(localStorage), sessionStorage: Object.keys(sessionStorage), indexedDB: dbs, documentCookie: document.cookie };
    });
    const rt = (await ctx.cookies()).find((c) => c.name === "nf_rt");
    r.cookie = rt ? { httpOnly: rt.httpOnly, sameSite: rt.sameSite, path: rt.path, secure: rt.secure, days: Math.round((rt.expires * 1000 - Date.now()) / 86400000) } : null;

    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    r.reloadKeepsSession = /dashboard/.test(page.url());

    await page.goto(`${WEB}/team/${teamId}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(2500);
    r.deepLink = page.url().includes(`/team/${teamId}`);
    r.socketOpened = sockets.length > 0;

    r.refreshWithoutCsrf = await page.evaluate(async () => (await fetch("http://localhost:4000/api/auth/refresh", { method: "POST", credentials: "include" })).status);

    r.logout = await page.evaluate(async () => (await fetch("http://localhost:4000/api/auth/logout", { method: "POST", credentials: "include", headers: { "X-NexusFlow-CSRF": "1" } })).status);
    r.refreshAfterLogout = await page.evaluate(async () => (await fetch("http://localhost:4000/api/auth/refresh", { method: "POST", credentials: "include", headers: { "X-NexusFlow-CSRF": "1" } })).status);
    await page.goto(`${WEB}/dashboard`, { waitUntil: "networkidle" });
    await page.waitForTimeout(2500);
    r.protectedRouteAfterLogout = page.url().replace(WEB, "");

    r.pageErrors = errors;
    r.cspViolations = csp;
  } catch (e) {
    r.error = String(e.message).slice(0, 300);
  } finally {
    await browser.close();
  }
  return r;
}

for (const [name, engine] of [["chromium", chromium], ["firefox", firefox], ["webkit", webkit]]) {
  console.log(JSON.stringify(await check(name, engine)));
}
