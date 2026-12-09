// Phase 5.1 bundle + browser-storage measurement harness (local only).
// Usage: node measure.mjs <exportDir> <label>
// Expects visualDemoServer running: web :8081 (serving <exportDir>), API :4000.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "playwright-core";

const [exportDir, label = "run"] = process.argv.slice(2);
const email = process.env.DEMO_EMAIL;
const teamId = process.env.DEMO_TEAM || "";
const exe = path.join(process.env.LOCALAPPDATA, "ms-playwright", "chromium_headless_shell-1243", "chrome-headless-shell-win64", "chrome-headless-shell.exe");
const jsDir = path.join(exportDir, "_expo", "static", "js", "web");

const sizes = {};
for (const f of fs.readdirSync(jsDir)) {
  const b = fs.readFileSync(path.join(jsDir, f));
  sizes[f] = { raw: b.length, gz: zlib.gzipSync(b, { level: 9 }).length };
}
const total = Object.values(sizes).reduce((a, s) => ({ raw: a.raw + s.raw, gz: a.gz + s.gz }), { raw: 0, gz: 0 });
const kb = (n) => (n / 1024).toFixed(1) + " KB";

const browser = await chromium.launch({ executablePath: fs.existsSync(exe) ? exe : undefined, headless: true });
const out = { label, totalJs: { files: Object.keys(sizes).length, raw: total.raw, gz: total.gz }, routes: {}, storage: null, csp: [] };
try {
  const ctx = await browser.newContext();
  async function coldLoad(url, { waitFor } = {}) {
    const page = await ctx.newPage();
    const js = new Set();
    let apiCalls = [];
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.pathname.endsWith(".js")) js.add(path.basename(u.pathname));
      if (u.port === "4000") apiCalls.push(`${r.method()} ${u.pathname}`);
    });
    page.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) out.csp.push(m.text().slice(0, 200)); });
    await page.goto(url, { waitUntil: "networkidle" });
    if (waitFor) await page.waitForURL(waitFor, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const files = [...js].filter((f) => sizes[f]);
    const t = files.reduce((a, f) => ({ raw: a.raw + sizes[f].raw, gz: a.gz + sizes[f].gz }), { raw: 0, gz: 0 });
    const canvases = await page.locator("canvas").count();
    const lazy = files.filter((f) => /^(ThreeCanvases|DependencyFlowGraph|WaterfallPhaseCanvas|ScrumDigitalTwinCanvas|KanbanDigitalTwinCanvas)-/.test(f));
    const crit = files.filter((f) => !lazy.includes(f)).reduce((a, f) => ({ raw: a.raw + sizes[f].raw, gz: a.gz + sizes[f].gz }), { raw: 0, gz: 0 });
    const res = { finalPath: new URL(page.url()).pathname, files: files.sort(), raw: t.raw, gz: t.gz, critical: crit, lazy, canvases, errors, apiCalls };
    await page.close();
    return res;
  }

  out.routes.login = await coldLoad("http://localhost:8081/login");

  // Real UI login (cookie session on web).
  const page = await ctx.newPage();
  await page.goto("http://localhost:8081/login", { waitUntil: "networkidle" });
  await page.locator("input").nth(0).fill(email);
  await page.locator("input").nth(1).fill("test-password-123");
  await page.keyboard.press("Enter");
  await page.waitForURL(/dashboard/, { timeout: 20000 });
  await page.waitForTimeout(1500);
  out.storage = await page.evaluate(async () => {
    const ls = Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]));
    const ss = Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)]));
    const idb = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : "n/a";
    return { localStorage: ls, sessionStorage: ss, indexedDB: idb, documentCookie: document.cookie };
  });
  const jwtLike = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./;
  out.storage.jwtInWebStorage = jwtLike.test(JSON.stringify([out.storage.localStorage, out.storage.sessionStorage]));
  out.storage.cookies = (await ctx.cookies()).map((c) => ({ name: c.name, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite, path: c.path, expires: c.expires > 0 ? Math.round((c.expires * 1000 - Date.now()) / 86400000) + "d" : "session" }));
  // Reload restores the session from the HttpOnly cookie only.
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  out.storage.afterReloadPath = new URL(page.url()).pathname;
  await page.close();

  out.routes.dashboard = await coldLoad("http://localhost:8081/dashboard");
  if (teamId) out.routes.workspace = await coldLoad(`http://localhost:8081/team/${teamId}`);
  out.routes.daaInsights = await coldLoad("http://localhost:8081/daa-insights");
  await ctx.close();
} finally {
  await browser.close();
}

console.log(`== ${label}: total JS ${out.totalJs.files} files, raw ${kb(out.totalJs.raw)}, gzip ${kb(out.totalJs.gz)}`);
for (const [r, v] of Object.entries(out.routes)) console.log(`   ${r} -> ${v.finalPath}: ${v.files.length} JS files, raw ${kb(v.raw)}, gzip ${kb(v.gz)} | before-deferred raw ${kb(v.critical.raw)}, gzip ${kb(v.critical.gz)}; deferred ${JSON.stringify(v.lazy)}; canvases ${v.canvases}; pageErrors ${v.errors.length}; API calls ${v.apiCalls.length}`);
console.log("   storage:", JSON.stringify(out.storage));
console.log("   CSP violations:", out.csp.length);
fs.writeFileSync(new URL(`./${label}.json`, import.meta.url), JSON.stringify({ sizes, ...out }, null, 2));
