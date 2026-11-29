/**
 * scripts/dumpRouteInventory.js — NEXUSFLOW Phase 5 (Tasks 8–10)
 *
 * Prints the complete Express route table in REGISTRATION ORDER: global order,
 * method, full path and the ordered middleware/handler names. Used to prove that
 * modularising teams / projects / scrum routers preserved every endpoint, its
 * middleware chain and its precedence (route shadowing).
 *
 * Imports app.js only — never connects to any database.
 * Usage: node scripts/dumpRouteInventory.js [out.json]
 */
import fs from "node:fs";
import mongoose from "mongoose";

process.env.JWT_SECRET ||= "x".repeat(64); // import-time config only; no tokens are issued
mongoose.set("bufferCommands", false);
const { app } = await import("../app.js");

function mountPath(layer) {
  if (layer.path !== undefined && layer.path !== "") return layer.path;
  const src = layer.regexp?.source || "";
  if (src === "^\\/?$" || src === "^\\/?(?=\\/|$)") return "";
  const m = src.match(/^\^\\(\/.*?)\\\/\?\(\?=\\\/\|\$\)$/) || src.match(/^\^\\(\/.*?)\\\/\?\$$/);
  return m ? m[1].replace(/\\\//g, "/") : `<${src}>`;
}

const out = [];
// chain items: { name, prefix, regexp } — a router-level middleware applies to a
// later route only if its mount regexp matches the route path below its prefix.
function applies(item, fullPath) {
  if (!item.regexp || item.global) return true;
  const rest = fullPath.slice(item.prefix.length) || "/";
  return item.regexp.test(rest);
}
function walk(stack, prefix, chain) {
  for (const layer of stack) {
    if (layer.route) {
      const methods = Object.keys(layer.route.methods).filter((m) => layer.route.methods[m]).map((m) => m.toUpperCase());
      const full = prefix + layer.route.path;
      for (const method of methods) {
        out.push({
          order: out.length,
          method,
          path: full,
          middleware: [...chain.filter((c) => applies(c, full)).map((c) => c.name), ...layer.route.stack.map((l) => l.name || "<anonymous>")],
        });
      }
    } else if (layer.name === "router" && layer.handle?.stack) {
      walk(layer.handle.stack, prefix + mountPath(layer), chain);
    } else {
      const global = layer.regexp?.fast_slash || mountPath(layer) === "";
      chain = [...chain, { name: `use:${layer.name || "<anonymous>"}`, prefix, regexp: layer.regexp, global }];
    }
  }
}
walk(app._router.stack, "", []);

const file = process.argv[2];
const json = JSON.stringify(out, null, 1);
if (file) fs.writeFileSync(file, json);
else process.stdout.write(json);
console.error(`routes: ${out.length}`);
process.exit(0);
