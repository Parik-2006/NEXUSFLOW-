/**
 * scripts/refactor/splitRouter.cjs — NEXUSFLOW Phase 5 (Tasks 8–10) refactoring tool.
 *
 * Splits a monolithic Express router file into domain modules WITHOUT editing
 * any handler body: every top-level statement is moved verbatim.
 *   - route registrations (router.get/post/...)  → <outDir>/<domain>Routes.js, inside
 *     `export function register(router) { ... }` in their original relative order;
 *   - helpers / handler consts used by exactly one domain → that domain module;
 *   - helpers used by several domains → <outDir>/shared.js (exported);
 *   - router.use(...) guards → <outDir>/index.js at their original position;
 *   - the original file becomes a facade re-exporting the router and every
 *     previously exported name, so existing imports keep working.
 * Imports are copied per module, filtered to the names each module references.
 *
 * Usage: node scripts/refactor/splitRouter.cjs <teams|projects|scrum>
 * (parser: @babel/parser from client/node_modules — a dev-time tool only)
 */
const fs = require("fs");
const path = require("path");
const { parse } = require(path.resolve(__dirname, "../../../client/node_modules/@babel/parser"));

const RULES = {
  teams: {
    describe: "Workspace (team) API",
    classify(method, p) {
      if (/^\/(invitations|notifications)/.test(p) || /\/invitations/.test(p)) return "invitation";
      if (/\/members|\/leave$/.test(p)) return "member";
      if (/\/dependencies|\/dependency-graph/.test(p)) return "dependency";
      if (/\/(sprint-optimize|assign|decide|project-guidance)/.test(p)) return "planning";
      if (/\/(generate-tasks|ai-suggest)$/.test(p)) return "aiPlanning";
      if (/\/tasks|^\/tasks\/|restore-backlog/.test(p)) return "task";
      return "workspace";
    },
  },
  projects: {
    describe: "Project API",
    classify(method, p) {
      const seg = p.replace(/^\/(projects\/:projectId|:projectId)/, "").split("/")[1] || "";
      if (/^\/methodologies|^\/projects\/?$|^\/faculty/.test(p) || p === "/projects/:projectId") return "project";
      const map = {
        requirements: "requirement", artifacts: "artifact", "phase-gates": "phaseGate", waterfall: "phaseGate",
        plan: "plan", "methodology-select": "project", summary: "project", tools: "project",
        "project-health": "health", "team-health": "health", insights: "health", intelligence: "intelligence",
        risks: "risk", decisions: "decision", "decision-feedback": "decision", recommendations: "decision", opinions: "decision",
        retrospectives: "retrospective", memory: "memory", brain: "memory", events: "memory", context: "memory", conversations: "aiAssistant",
        ai: "aiAssistant", analyze: "intelligence", "change-impact": "intelligence", domain: "intelligence", architecture: "knowledge",
        resources: "knowledge", research: "knowledge", tasks: "project", health: "health",
        "academic-evaluation": "academic", "teacher-reviews": "academic", "contribution-analysis": "academic", "contribution-disputes": "academic",
        "digital-twin": "intelligence", simulation: "intelligence", "process-mining": "intelligence", "workflow-conformance": "intelligence",
        "methodology-drift": "intelligence", "domain-intelligence": "intelligence", "methodology-recommendation": "intelligence", "resolved-environment": "intelligence",
        "temporary-contexts": "aiAssistant", attachments: "aiAssistant", copilot: "aiAssistant",
      };
      return map[seg] || "project";
    },
  },
  scrum: {
    describe: "Scrum API",
    classify(method, p) {
      const s = p.replace(/\(\[0-9a-fA-F\]\{24\}\)/g, "").replace(/^\/:projectId/, "").replace(/^\/config\/:id/, "/config");
      const seg = s.split("/")[1] || "";
      if (["sprints", "task", "tasks"].includes(seg)) return /\/review/.test(s) ? "retrospective" : "sprint";
      if (["backlog"].includes(seg)) return "backlog";
      if (["planning", "plan"].includes(seg)) return "planning";
      if (["capacity", "capability", "assignment"].includes(seg)) return "capacity";
      if (["dependencies"].includes(seg)) return "dependency";
      if (["retrospective"].includes(seg)) return "retrospective";
      if (["insights", "analytics", "health", "risks", "timeline", "overview"].includes(seg)) return "analytics";
      if (["copilot", "copilot-context", "standup"].includes(seg)) return "copilot";
      return "setup";
    },
  },
  // Phase 5.1 (Task 9): Kanban (feature-gated methodology; gates live in the mount, unchanged).
  kanban: {
    describe: "Kanban API",
    // Unconstrained sibling params (/x/:id vs /:projectId/y): keep the exact
    // original registration sequence across modules.
    preserveOrder: true,
    classify(method, p) {
      const seg = p.replace(/^\/:projectId/, "").split("/")[1] || "";
      if (["overview", "board", "pull", "move", "backlog", "tasks"].includes(seg)) return "board";
      if (["blockers"].includes(seg)) return "blocker";
      if (["flow-metrics", "flow", "health", "continuous-improvement", "continuous-delivery", "events", "change-impact"].includes(seg)) return "flow";
      if (["team", "policies", "copilot-context"].includes(seg)) return "policy";
      return "board";
    },
  },
};

const name = process.argv[2];
const rules = RULES[name];
if (!rules) throw new Error("usage: splitRouter.cjs <teams|projects|scrum>");
const routesDir = path.resolve(__dirname, "../../routes");
const srcFile = path.join(routesDir, `${name}.js`);
const outDir = path.join(routesDir, name);
const src = fs.readFileSync(srcFile, "utf8");
const ast = parse(src, { sourceType: "module", plugins: ["topLevelAwait"], attachComment: false });

// ── chunks: [prevEnd, stmt.end) so leading comments travel with their statement
const chunks = [];
let prev = 0;
for (const st of ast.program.body) {
  let start = prev;
  while (start < st.start && /\s/.test(src[start])) start++;
  const text = src.slice(start, st.end);
  prev = st.end;
  const c = { st, text, kind: "decl", names: [] };
  if (st.type === "ImportDeclaration") {
    c.kind = "import";
    c.source = st.source.value;
    c.specs = st.specifiers.map((s) => ({ local: s.local.name, text: src.slice(s.start, s.end), type: s.type }));
  } else if (st.type === "ExportDefaultDeclaration") {
    c.kind = "drop";
  } else if (st.type === "VariableDeclaration" && st.declarations.length === 1 && /Router\(\)$/.test(src.slice(st.declarations[0].init?.start ?? 0, st.declarations[0].init?.end ?? 0))) {
    c.kind = "drop";
  } else if (st.type === "ExpressionStatement" && st.expression.type === "CallExpression" && st.expression.callee.type === "MemberExpression" && st.expression.callee.object.name === "router") {
    const method = st.expression.callee.property.name;
    const a0 = st.expression.arguments[0];
    const lit = (n) => (n?.type === "StringLiteral" ? n.value : n?.type === "TemplateLiteral" ? n.quasis.map((q) => q.value.raw).join("${}") : null);
    const p = lit(a0) ?? (a0?.type === "ArrayExpression" ? lit(a0.elements[0]) : null) ?? "<dynamic>";
    if (method === "use") { c.kind = "use"; c.path = p; }
    else { c.kind = "route"; c.method = method.toUpperCase(); c.path = p; c.module = rules.classify(method, p); }
  } else {
    const decl = st.type === "ExportNamedDeclaration" ? st.declaration : st;
    c.exported = st.type === "ExportNamedDeclaration";
    if (!decl) throw new Error(`unsupported export form at ${st.start}`);
    if (decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") c.names = [decl.id.name];
    else if (decl.type === "VariableDeclaration") c.names = decl.declarations.map((d) => d.id.name);
    else throw new Error(`unsupported top-level ${decl.type} at line ${st.loc.start.line}`);
  }
  chunks.push(c);
}

const refs = (text, id) => new RegExp(`(^|[^\\w$.])${id.replace(/\$/g, "\\$")}(?![\\w$])`).test(text);
const routeChunks = chunks.filter((c) => c.kind === "route");
const decls = chunks.filter((c) => c.kind === "decl");
const useChunks = chunks.filter((c) => c.kind === "use");

// Place each declaration: single-domain use → that domain; otherwise shared.
for (const d of decls) {
  const users = new Set();
  let declUsers = 0;
  for (const r of routeChunks) if (d.names.some((n) => refs(r.text, n))) users.add(r.module);
  for (const o of decls) if (o !== d && d.names.some((n) => refs(o.text, n))) declUsers++;
  for (const u of useChunks) if (d.names.some((n) => refs(u.text, n))) declUsers++;
  d.module = users.size === 1 && declUsers === 0 && !d.exported ? [...users][0] : "shared";
}
for (const d of decls) if (/(^|[^\w.])router\./.test(d.text)) throw new Error(`declaration ${d.names} references router`);

const imports = chunks.filter((c) => c.kind === "import");
const rel = (s) => (s.startsWith(".") ? (s.startsWith("./") ? `../${s.slice(2)}` : `../${s}`) : s);
// Dynamic import("../x") inside moved code must also go one directory deeper.
const fixDynamic = (text) => text.replace(/import\(\s*(["'`])(\.{1,2}\/)/g, (m, q, p) => `import(${q}${p === "./" ? "../" : "../../"}`);
for (const c of chunks) if (c.kind !== "import") c.text = fixDynamic(c.text);
function importBlock(text, exclude = new Set()) {
  const out = [];
  for (const im of imports) {
    const used = im.specs.filter((s) => !exclude.has(s.local) && refs(text, s.local));
    if (!used.length) continue;
    const def = used.find((s) => s.type === "ImportDefaultSpecifier");
    const ns = used.find((s) => s.type === "ImportNamespaceSpecifier");
    const named = used.filter((s) => s.type === "ImportSpecifier").map((s) => s.text);
    const parts = [def?.local, ns?.text, named.length ? `{ ${named.join(", ")} }` : null].filter(Boolean);
    out.push(`import ${parts.join(", ")} from "${rel(im.source)}";`);
  }
  return out.join("\n");
}
const sharedDecls = decls.filter((d) => d.module === "shared");
const sharedNames = sharedDecls.flatMap((d) => d.names);
const exportify = (d) => (d.exported ? d.text : d.text.replace(/^((?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)*)(async function|function|const|let|class)\b/, "$1export $2"));
function sharedImportLine(text) {
  const used = sharedNames.filter((n) => refs(text, n));
  return used.length ? `import { ${used.join(", ")} } from "./shared.js";` : "";
}

fs.mkdirSync(outDir, { recursive: true });
const header = (what) => `/**\n * routes/${name}/${what} — NEXUSFLOW Phase 5 modularisation of routes/${name}.js.\n * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and\n * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).\n */\n`;
const written = [];
if (sharedDecls.length) {
  const body = sharedDecls.map(exportify).join("\n\n");
  fs.writeFileSync(path.join(outDir, "shared.js"), `${header("shared.js")}${importBlock(body)}\n\n${body}\n`);
  written.push("shared.js");
}
const order = [];
for (const r of routeChunks) if (!order.includes(r.module)) order.push(r.module);
for (const m of order) {
  const local = decls.filter((d) => d.module === m);
  const routes = routeChunks.filter((r) => r.module === m);
  const localText = local.map((d) => d.text).join("\n\n");
  const routeText = routes.map((r) => r.text.replace(/^/gm, "  ")).join("\n\n");
  const all = `${localText}\n${routeText}`;
  const file = `${m}Routes.js`;
  const ordered = rules.preserveOrder
    ? [`/** ${routes.length} ${rules.describe} route registration(s), tagged with their original position (index.js registers all modules' routes in that exact order). */`,
      "export const registrations = [",
      ...routes.map((rc) => `  [${chunks.indexOf(rc)}, (router) => {\n${rc.text.replace(/^/gm, "    ")}\n  }],`),
      "];"]
    : [`/** Registers ${routes.length} ${rules.describe} route(s) on \`router\` (original relative order). */`,
      "export function register(router) {", routeText, "}"];
  const parts = [header(file), importBlock(all), sharedImportLine(all), "", localText, localText ? "" : null,
    ...ordered, ""].filter((x) => x !== null);
  fs.writeFileSync(path.join(outDir, file), parts.join("\n").replace(/\n{3,}/g, "\n\n"));
  written.push(file);
}
// index.js: guards and module registrations in order of first appearance.
// A guard must precede EVERY route that originally followed it, so it is placed
// before the first module owning any later route (routes of that module that
// originally preceded the guard then also pass through it — the inventory
// comparison proves whether that changes any route's middleware chain).
const seq = order.map((m) => ({ module: m }));
for (const u of useChunks) {
  const ui = chunks.indexOf(u);
  const firstModule = order.find((m) => routeChunks.some((r) => r.module === m && chunks.indexOf(r) > ui));
  const at = firstModule ? seq.findIndex((s) => s.module === firstModule) : seq.length;
  seq.splice(at, 0, { use: u });
}
const useText = useChunks.map((u) => u.text).join("\n");
const idx = rules.preserveOrder ? [header("index.js"),
  `import { Router } from "express";`,
  ...order.map((m) => `import { registrations as ${m}Registrations } from "./${m}Routes.js";`),
  "", "const router = Router();", "",
  "// Exact original registration order across modules (route precedence preserved).",
  `for (const [, register] of [${order.map((m) => `...${m}Registrations`).join(", ")}].sort((a, b) => a[0] - b[0])) register(router);`,
  "", "export default router;", ""] : [header("index.js"),
  `import { Router } from "express";`,
  importBlock(useText, new Set(["Router", "express"])),
  sharedImportLine(useText),
  ...order.map((m) => `import { register as register${m[0].toUpperCase()}${m.slice(1)} } from "./${m}Routes.js";`),
  "", "const router = Router();", "",
  ...seq.map((s) => (s.use ? s.use.text : `register${s.module[0].toUpperCase()}${s.module.slice(1)}(router);`)),
  "", "export default router;", ""].filter((x) => x !== "" || true);
fs.writeFileSync(path.join(outDir, "index.js"), idx.join("\n").replace(/\n{3,}/g, "\n\n"));
written.push("index.js");

// Facade: previous public exports keep their import path.
const exported = chunks.filter((c) => c.kind === "decl" && c.exported);
const facade = [`/**\n * routes/${name}.js — facade (NEXUSFLOW Phase 5). The ${rules.describe} now lives in\n * routes/${name}/ (one module per domain); this file keeps every existing import path working.\n */`,
  `export { default } from "./${name}/index.js";`];
const byFile = {};
for (const d of exported) (byFile[d.module === "shared" ? "shared.js" : `${d.module}Routes.js`] ||= []).push(...d.names);
for (const [f, ns] of Object.entries(byFile)) facade.push(`export { ${ns.join(", ")} } from "./${name}/${f}";`);
fs.writeFileSync(srcFile, facade.join("\n") + "\n");

const sizes = written.map((f) => `${f}:${fs.readFileSync(path.join(outDir, f), "utf8").split("\n").length}`);
console.log(JSON.stringify({ routes: routeChunks.length, uses: useChunks.length, modules: order, shared: sharedNames.length, sizes }, null, 1));
