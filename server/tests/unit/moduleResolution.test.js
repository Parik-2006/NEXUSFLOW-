/**
 * NEXUSFLOW Phase 5 — every relative module specifier (static and dynamic
 * import) in server source resolves to an existing file. Guards refactors that
 * move code between directories (Tasks 8–10): dynamic imports are only
 * resolved when the code path runs, so route tests alone may miss them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIRS = ["routes", "services", "socket", "utils", "middleware", "algorithms", "models", "config"];
const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(m?js)$/.test(e.name)) files.push(p);
  }
};
for (const d of DIRS) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
for (const f of ["app.js", "index.js", "auth.js"]) files.push(path.join(root, f));

test("all relative static and dynamic imports resolve", () => {
  const bad = [];
  const re = /(?:from\s*|import\s*\(\s*|import\s+)["'`](\.{1,2}\/[^"'`$]+)["'`]/g;
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(re)) {
      const target = path.resolve(path.dirname(f), m[1]);
      if (!fs.existsSync(target)) bad.push(`${path.relative(root, f)} -> ${m[1]}`);
    }
  }
  assert.deepEqual(bad, [], `unresolvable imports:\n${bad.join("\n")}`);
  assert.ok(files.length > 100);
});
