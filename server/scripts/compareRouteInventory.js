/**
 * scripts/compareRouteInventory.js — NEXUSFLOW Phase 5 (Tasks 8–10)
 * Compares two route inventories produced by dumpRouteInventory.js:
 *  1. identical multiset of (method, path, middleware chain) — no endpoint,
 *     guard or handler lost, added or re-ordered within its chain;
 *  2. precedence: for every pair of same-method routes that can match the same
 *     URL, their relative registration order is unchanged (no new shadowing).
 * Exit code 1 on any difference.  Usage: node compareRouteInventory.js before.json after.json
 */
import fs from "node:fs";

const [a, b] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const sig = (r) => `${r.method} ${r.path} :: ${r.middleware.join(" > ")}`;
const count = (list) => list.reduce((m, r) => m.set(sig(r), (m.get(sig(r)) || 0) + 1), new Map());
const ca = count(a), cb = count(b);
const missing = [...ca].filter(([k, n]) => (cb.get(k) || 0) < n).map(([k]) => k);
const added = [...cb].filter(([k, n]) => (ca.get(k) || 0) < n).map(([k]) => k);

const segs = (p) => p.split("/").filter(Boolean);
const isParam = (s) => s.startsWith(":") || s === "*";
// A constrained param (":id([0-9a-f]{24})") only overlaps a literal it accepts.
function paramAccepts(param, literal) {
  const m = param.match(/^:[\w$]+\((.*)\)$/);
  if (!m) return true;
  try { return new RegExp("^(?:" + m[1] + ")$").test(literal); } catch { return true; }
}
function segOverlap(s, t) {
  if (s === t) return true;
  if (isParam(s) && isParam(t)) return true;
  if (isParam(s)) return paramAccepts(s, t);
  if (isParam(t)) return paramAccepts(t, s);
  return false;
}
function overlap(p, q) {
  const x = segs(p), y = segs(q);
  if (x.length !== y.length) return false;
  return x.every((s, i) => segOverlap(s, y[i]));
}

const key = (r) => `${r.method} ${r.path}`;
const posB = new Map();
b.forEach((r, i) => { if (!posB.has(key(r))) posB.set(key(r), i); });
const flips = [];
for (let i = 0; i < a.length; i++) {
  for (let j = i + 1; j < a.length; j++) {
    const r = a[i], s = a[j];
    if (r.method !== s.method || key(r) === key(s) || !overlap(r.path, s.path)) continue;
    const bi = posB.get(key(r)), bj = posB.get(key(s));
    if (bi === undefined || bj === undefined) continue;
    if (bi > bj) flips.push(`${key(r)}  now AFTER  ${key(s)}`);
  }
}
console.log(JSON.stringify({ before: a.length, after: b.length, missing: missing.length, added: added.length, precedenceChanges: flips.length }, null, 1));
for (const m of missing.slice(0, 40)) console.log("MISSING", m);
for (const m of added.slice(0, 40)) console.log("ADDED  ", m);
for (const f of flips.slice(0, 60)) console.log("ORDER  ", f);
process.exit(missing.length || added.length || flips.length ? 1 : 0);
