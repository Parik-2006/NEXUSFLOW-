/**
 * scripts/checkSyntax.js — NEXUSFLOW Phase 5 (Task 15)
 * `node --check` on every server JavaScript file (excluding node_modules),
 * in parallel batches. Exit 1 if any file fails to parse.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(m?js|cjs)$/.test(e.name)) files.push(p);
  }
};
walk(root);

const check = (f) => new Promise((resolve) => {
  const c = spawn(process.execPath, ["--check", f], { stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  c.stderr.on("data", (d) => { err += d; });
  c.on("close", (code) => resolve({ f, code, err }));
});
const failures = [];
const width = Math.max(2, os.cpus().length);
for (let i = 0; i < files.length; i += width) {
  for (const r of await Promise.all(files.slice(i, i + width).map(check))) if (r.code !== 0) failures.push(r);
}
for (const f of failures) console.error(`SYNTAX ${path.relative(root, f.f)}\n${f.err.split("\n").slice(0, 5).join("\n")}`);
console.log(`syntax: ${files.length - failures.length}/${files.length} files OK`);
process.exit(failures.length ? 1 : 0);
