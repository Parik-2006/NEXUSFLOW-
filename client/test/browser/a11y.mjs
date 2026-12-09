// Phase 5.1 final accessibility + responsive + keyboard sweep (local only, synthetic data).
// axe-core WCAG 2.0/2.1/2.2 A+AA on every listed screen/tab; overflow + auth checks at
// 7 widths; keyboard-only login. Automated checks only — NOT a screen-reader test.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url);
const axeSrc = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const API = "http://localhost:4000", WEB = "http://localhost:8081";
const { DEMO_EMAIL: email, DEMO_TEAM: waterfallTeam, RESET_TOKEN: resetToken } = process.env;
const DESC = fs.readFileSync(new URL("./graphcheck.mjs", import.meta.url), "utf8").match(/const DESC = "([^"]*)"/)[1];
const post = async (p, body, token) => {
  const r = await fetch(API + p, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${p} ${r.status} ${JSON.stringify(j).slice(0, 160)}`);
  return j;
};
const { token } = await post("/api/auth/login", { email, password: "test-password-123" });
const mk = async (name, methodology) => { const t = await post("/api/teams", { name, methodology, projectDescription: DESC }, token); return t.team?._id || t._id || t.teamId; };
const classicTeam = await mk("A11y Classic", "CLASSIC");
let scrumTeam = null;
try { scrumTeam = await mk("A11y Scrum", "SCRUM"); } catch (e) { console.log("scrum workspace not creatable here:", e.message); }

const exe = path.join(process.env.LOCALAPPDATA, "ms-playwright", "chromium_headless_shell-1243", "chrome-headless-shell-win64", "chrome-headless-shell.exe");
const browser = await chromium.launch({ executablePath: exe, headless: true });
const results = { axe: {}, responsive: [], keyboard: null, pageErrors: [] };
const runAxe = async (page, label) => {
  await page.evaluate(axeSrc);
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } })).violations
    .map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.map((n) => `${n.html.slice(0, 120)} :: ${n.failureSummary.split("\n").slice(1).join(" ").slice(0, 160)}`) })));
  results.axe[label] = v;
};
const settle = (page) => page.waitForLoadState("networkidle").then(() => page.waitForTimeout(1200));
try {
  // Public screens + keyboard-only login.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => results.pageErrors.push(`${page.url()} ${String(e.message).slice(0, 160)}`));
  for (const [label, url] of [["landing", "/"], ["login", "/login"], ["signup", "/signup"], ["forgotPassword", "/forgot-password"], ["resetPassword", `/reset-password?token=${resetToken}`], ["docs", "/docs"], ["notFound", "/definitely-not-a-route"]]) {
    await page.goto(WEB + url); await settle(page); await runAxe(page, label);
  }
  await page.goto(WEB + "/login"); await settle(page);
  const focusTrail = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    focusTrail.push(await page.evaluate(() => { const a = document.activeElement; const cs = a && getComputedStyle(a); return a ? `${a.tagName.toLowerCase()}${a.getAttribute("type") ? "[" + a.getAttribute("type") + "]" : ""}|${(a.getAttribute("aria-label") || a.textContent || "").trim().slice(0, 24)}|outline:${cs.outlineStyle !== "none" && cs.outlineWidth !== "0px" ? "yes" : "no"}` : "none"; }));
  }
  // Keyboard-only sign in: focus the e-mail field by tabbing, type, Tab, type, Enter.
  await page.goto(WEB + "/login"); await settle(page);
  let guard = 0;
  while (guard++ < 15 && !(await page.evaluate(() => document.activeElement?.tagName === "INPUT"))) await page.keyboard.press("Tab");
  await page.keyboard.type(email); await page.keyboard.press("Tab"); await page.keyboard.type("test-password-123"); await page.keyboard.press("Enter");
  const signedIn = await page.waitForURL(/dashboard/, { timeout: 20000 }).then(() => true).catch(() => false);
  results.keyboard = { focusTrail, keyboardOnlySignIn: signedIn };

  // Authenticated screens.
  for (const [label, url] of [["dashboard", "/dashboard"], ["profile", "/profile"], ["daaInsights", "/daa-insights"], ["globalChat", "/global-chat"], ["skillGraph", "/skill-graph"], ["skillVerification", "/skill-verification"]]) {
    await page.goto(WEB + url); await settle(page); await runAxe(page, label);
  }
  // Every tab of each workspace.
  for (const [kind, id] of [["waterfall", waterfallTeam], ["classic", classicTeam], ["scrum", scrumTeam]]) {
    if (!id) continue;
    await page.goto(`${WEB}/team/${id}`); await settle(page);
    const wanted = ["Overview", "Project AI", "Team", "Tasks", "Timeline", "Insights", "Chat", "Chats", "GitHub", "Retrospective", "Sprint", "Graph", "Members"];
    const tabs = [];
    for (const w of wanted) if (await page.getByText(w, { exact: true }).first().isVisible().catch(() => false)) tabs.push(w);
    results.axe[`${kind}:tabsFound`] = [];
    console.log(kind, "tabs:", tabs.join(", "));
    for (const tab of tabs) {
      await page.getByText(tab, { exact: true }).first().click().catch(() => {});
      await settle(page);
      await runAxe(page, `${kind}:${tab}`);
    }
  }
  // Trash (lifecycle) if reachable from profile/dashboard.
  await page.goto(WEB + "/profile"); await settle(page);
  if (await page.getByText(/trash/i).first().isVisible().catch(() => false)) { await page.getByText(/trash/i).first().click().catch(() => {}); await settle(page); await runAxe(page, "trash"); }

  // Responsive: overflow + still authenticated at each width.
  for (const width of [320, 375, 390, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 860 });
    for (const url of ["/dashboard", `/team/${waterfallTeam}`, `/team/${classicTeam}`, "/daa-insights", "/profile"]) {
      await page.goto(WEB + url); await settle(page);
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, path: location.pathname }));
      results.responsive.push({ width, url: url.replace(/[0-9a-f]{24}/, ":id"), overflowPx: Math.max(0, m.sw - m.iw), authBounce: m.path.startsWith("/login") });
    }
    await page.setViewportSize({ width, height: 860 });
    const pub = await ctx.browser().newPage({ viewport: { width, height: 860 } });
    for (const url of ["/login", "/signup"]) {
      await pub.goto(WEB + url); await settle(pub);
      const m = await pub.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      results.responsive.push({ width, url, overflowPx: Math.max(0, m.sw - m.iw), authBounce: false });
    }
    await pub.close();
  }
  await ctx.close();
} finally {
  await browser.close();
}
const screens = Object.keys(results.axe);
const failing = Object.entries(results.axe).filter(([, v]) => v.length);
console.log(`axe screens: ${screens.length}; screens with violations: ${failing.length}; violating nodes: ${failing.reduce((a, [, v]) => a + v.reduce((b, x) => b + x.nodes.length, 0), 0)}`);
for (const [k, v] of failing) for (const x of v) console.log(`  ${k}: ${x.id} (${x.impact}) x${x.nodes.length}\n     ${x.nodes.slice(0, 3).join("\n     ")}`);
console.log("screens:", screens.join(", "));
const bad = results.responsive.filter((r) => r.overflowPx > 1 || r.authBounce);
console.log(`responsive checks: ${results.responsive.length}; failing: ${bad.length}`, bad.length ? JSON.stringify(bad) : "");
console.log("keyboard:", JSON.stringify(results.keyboard));
console.log("pageErrors:", results.pageErrors.length, results.pageErrors.slice(0, 5).join(" | "));
fs.writeFileSync(new URL("./a11y-result.json", import.meta.url), JSON.stringify(results, null, 1));
