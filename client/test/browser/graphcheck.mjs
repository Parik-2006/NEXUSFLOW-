// Classic workspace -> Graph tab: verifies the deferred @xyflow/react chunk loads and
// renders, then runs axe (WCAG 2.0/2.1/2.2 A+AA) on workspace views. Local only.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url);
const axeSrc = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const DESC = "This synthetic verification project builds an inventory tracking service for a small library. Members catalogue books, record loans and returns, send reminder notices for overdue items, and produce monthly circulation reports for the librarian. The backend exposes a REST interface over a document database, validates every request, and keeps an audit trail of each change. The web client lets staff search the catalogue by title, author or subject, check availability across branches, and register new members with consent records. Accessibility matters because volunteers use screen readers and keyboard navigation, so every form needs labels and visible focus. The team will design the data model first, then implement the loan workflow, notifications, reporting, and finally load testing with realistic volumes before a staged rollout to two pilot branches. Risks include data migration from spreadsheets, privacy obligations for member records, and limited volunteer time during school holidays, which the schedule must accommodate with buffer weeks.";
const API = "http://localhost:4000";
const email = process.env.DEMO_EMAIL;
const post = async (p, body, token) => {
  const r = await fetch(API + p, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${p} ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  return j;
};
const { token } = await post("/api/auth/login", { email, password: "test-password-123" });
const team = await post("/api/teams", { name: "Classic Graph Check", methodology: "CLASSIC", projectDescription: DESC }, token);
const teamId = team.team?._id || team._id || team.teamId;
const t1 = await post(`/api/teams/${teamId}/tasks`, { title: "Design schema" }, token);
const t2 = await post(`/api/teams/${teamId}/tasks`, { title: "Build API" }, token);
const id = (t) => t.task?._id || t._id;
await post(`/api/teams/${teamId}/tasks/${id(t2)}/dependencies`, { dependsOn: id(t1) }, token);

const exe = path.join(process.env.LOCALAPPDATA, "ms-playwright", "chromium_headless_shell-1243", "chrome-headless-shell-win64", "chrome-headless-shell.exe");
const browser = await chromium.launch({ executablePath: exe, headless: true });
const result = {};
try {
  const page = await browser.newPage();
  const js = [];
  const errors = [];
  page.on("request", (r) => { if (r.url().endsWith(".js")) js.push(path.basename(new URL(r.url()).pathname)); });
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
  await page.goto("http://localhost:8081/login", { waitUntil: "networkidle" });
  await page.locator("input").nth(0).fill(email);
  await page.locator("input").nth(1).fill("test-password-123");
  await page.keyboard.press("Enter");
  await page.waitForURL(/dashboard/, { timeout: 20000 });
  await page.goto(`http://localhost:8081/team/${teamId}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  const axe = async (label) => {
    await page.evaluate(axeSrc);
    const r = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } })).violations.map((v) => ({ id: v.id, n: v.nodes.length })));
    result[`axe_${label}`] = r;
  };
  await axe("classicOverview");
  const beforeGraph = js.filter((f) => f.startsWith("DependencyFlowGraph-")).length;
  await page.getByText("Graph", { exact: true }).first().click();
  await page.waitForSelector(".react-flow", { timeout: 20000 });
  await page.waitForTimeout(1000);
  result.graphChunkBeforeTab = beforeGraph;
  result.graphChunkAfterTab = js.filter((f) => f.startsWith("DependencyFlowGraph-")).length;
  result.reactFlowNodes = await page.locator(".react-flow__node").count();
  result.reactFlowEdges = await page.locator(".react-flow__edge").count();
  await axe("classicGraph");
  result.pageErrors = errors;
} finally {
  await browser.close();
}
console.log(JSON.stringify(result, null, 1));
