/**
 * scripts/migrations/phase5IndexMigration.js — NEXUSFLOW Phase 5 (Task 13)
 *
 * Controlled index migration. Compares the indexes declared by every Mongoose
 * schema (plus the Phase 5 coordination / Socket.IO collections) with the
 * indexes that actually exist in the target database.
 *
 *   node scripts/migrations/phase5IndexMigration.js                    # dry run (read-only)
 *   node scripts/migrations/phase5IndexMigration.js --apply-create     # build MISSING indexes only
 *   node scripts/migrations/phase5IndexMigration.js --apply-drop       # drop ONLY the redundant
 *                                                                      # indexes listed in REDUNDANT
 *
 * Safety:
 *  - Dry run by default; never drops anything that is not explicitly listed in
 *    REDUNDANT below (extra indexes created by operators are only reported).
 *  - Unique indexes are pre-checked for duplicate keys before creation; a
 *    conflicting unique index is skipped and reported (fix data first).
 *  - Drops require --apply-drop AND that the covering compound index exists,
 *    so a query never loses index support.
 *  - Index builds on a live replica set use MongoDB's online build; schedule
 *    large collections in a quiet window. Rollback = recreate a dropped index
 *    with the definition printed in the dry-run report.
 * Not executed against any real database during Phase 5.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Indexes made redundant in Phase 5: { collection: [[droppedKey, coveringKey]] }. */
export const REDUNDANT = {
  tasks: [
    [{ teamId: 1 }, { teamId: 1, priorityScore: -1, createdAt: 1 }],
    [{ projectId: 1 }, { projectId: 1, priorityScore: -1, createdAt: 1 }],
    [{ sprintId: 1 }, { sprintId: 1, status: 1 }],
    [{ teamId: 1, priorityScore: -1 }, { teamId: 1, priorityScore: -1, createdAt: 1 }],
    [{ projectId: 1, priorityScore: -1 }, { projectId: 1, priorityScore: -1, createdAt: 1 }],
  ],
  sprints: [
    [{ projectId: 1 }, { projectId: 1, status: 1 }],
    [{ teamId: 1 }, { teamId: 1, status: 1 }],
  ],
  notifications: [[{ userId: 1 }, { userId: 1, createdAt: -1 }]],
  invitations: [[{ invitedUserId: 1 }, { invitedUserId: 1, status: 1, createdAt: -1 }]],
};

const sameKey = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function loadModels() {
  const dir = path.join(here, "..", "..", "models");
  const models = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    const m = (await import(`../../models/${f}`)).default;
    if (m?.schema) models.push(m);
  }
  return models;
}

/** → { create: [...], drop: [...], extra: [...], conflicts: [...] } (read-only). */
export async function planIndexMigration(db = mongoose.connection.db) {
  const plan = { create: [], drop: [], extra: [], conflicts: [] };
  // Coordination indexes come from the runtime contract (same names and options
  // as server startup builds them), so the two can never diverge again.
  const { COORDINATION_INDEXES, indexSatisfies } = await import("../../services/coordination/sharedState.js");
  const desired = [];
  for (const m of await loadModels()) {
    for (const [key, opts] of m.schema.indexes()) desired.push({ collection: m.collection.collectionName, key, options: opts || {} });
  }
  for (const s of COORDINATION_INDEXES) desired.push({ collection: s.collection, key: { ...s.key }, options: { ...s.options }, contract: true });

  const existingByCol = new Map();
  const existing = async (c) => {
    if (!existingByCol.has(c)) existingByCol.set(c, await db.collection(c).indexes().catch(() => []));
    return existingByCol.get(c);
  };
  for (const d of desired) {
    const have = await existing(d.collection);
    const sameKeyIdx = have.find((i) => sameKey(i.key, d.key));
    if (sameKeyIdx && d.contract && !indexSatisfies(sameKeyIdx, d)) {
      // Startup would fail on this (IndexOptionsConflict); never rebuilt automatically.
      plan.conflicts.push({ collection: d.collection, key: d.key, options: d.options, existing: sameKeyIdx.name, reason: "existing index has the same key but different options than server startup requires" });
      continue;
    }
    if (sameKeyIdx) continue;
    if (d.options.unique) {
      const groupKey = Object.fromEntries(Object.keys(d.key).map((k) => [k.replace(/\./g, "_"), `$${k}`]));
      const match = d.options.partialFilterExpression || {};
      const dup = await db.collection(d.collection).aggregate([{ $match: match }, { $group: { _id: groupKey, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $limit: 1 }], { allowDiskUse: true }).toArray().catch(() => []);
      if (dup.length) { plan.conflicts.push({ ...d, reason: "duplicate keys exist; resolve data before creating this unique index" }); continue; }
    }
    plan.create.push(d);
  }
  for (const [collection, pairs] of Object.entries(REDUNDANT)) {
    const have = await existing(collection);
    for (const [key, covering] of pairs) {
      const idx = have.find((i) => sameKey(i.key, key));
      if (!idx) continue;
      const covered = have.some((i) => sameKey(i.key, covering)) || plan.create.some((c) => c.collection === collection && sameKey(c.key, covering));
      plan.drop.push({ collection, name: idx.name, key, coveredBy: covering, safeToDrop: covered });
    }
  }
  for (const [collection, have] of existingByCol) {
    for (const i of have) {
      if (i.name === "_id_") continue;
      const declared = desired.some((d) => d.collection === collection && sameKey(d.key, i.key));
      const planned = plan.drop.some((p) => p.collection === collection && p.name === i.name);
      if (!declared && !planned) plan.extra.push({ collection, name: i.name, key: i.key, action: "report only (never dropped automatically)" });
    }
  }
  return plan;
}

export async function applyIndexMigration(plan, { create = false, drop = false } = {}, db = mongoose.connection.db) {
  const done = { created: [], dropped: [], skipped: [] };
  if (create) {
    for (const c of plan.create) {
      const { background, ...opts } = c.options; // background is ignored by MongoDB >= 4.2
      try {
        await db.collection(c.collection).createIndex(c.key, opts);
        done.created.push({ collection: c.collection, key: c.key });
      } catch (err) {
        done.skipped.push({ collection: c.collection, key: c.key, reason: err.codeName || err.message.slice(0, 120) });
      }
    }
  }
  if (drop) {
    const fresh = new Map();
    for (const d of plan.drop) {
      if (!fresh.has(d.collection)) fresh.set(d.collection, await db.collection(d.collection).indexes());
      const coveringNow = fresh.get(d.collection).some((i) => sameKey(i.key, d.coveredBy));
      if (!coveringNow) { done.skipped.push({ ...d, reason: "covering index missing — run --apply-create first" }); continue; }
      await db.collection(d.collection).dropIndex(d.name);
      done.dropped.push({ collection: d.collection, name: d.name, recreateWith: d.key });
    }
  }
  return done;
}

async function main() {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set.");
  const create = process.argv.includes("--apply-create");
  const drop = process.argv.includes("--apply-drop");
  mongoose.set("autoIndex", false); // this script, not model compilation, decides what is built
  await mongoose.connect(process.env.MONGO_URI);
  const plan = await planIndexMigration();
  console.log(JSON.stringify({ mode: create || drop ? { create, drop } : "dry-run", plan }, null, 2));
  if (create || drop) console.log(JSON.stringify({ applied: await applyIndexMigration(plan, { create, drop }) }, null, 2));
  await mongoose.disconnect();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => { console.error(`[phase5IndexMigration] ${err.message}`); process.exit(1); });
}
