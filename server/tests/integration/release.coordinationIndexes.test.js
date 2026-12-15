/**
 * Release blocker 2026-12-16: production startup failed with
 * startup:coordination_failed (MongoServerError 85 IndexOptionsConflict,
 * "Index already exists with a different name: expiresAt_1") because the Phase 5
 * index migration had built the coordination TTL indexes under their default
 * names while startup requested "ttl_expiresAt". Reproduced here with the exact
 * production index metadata, in an isolated in-memory replica set.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { assertSafeTestUri } from "../helpers/dbTargetGuard.js";

let rs, S, M, db;
const COORD = ["coord_windows", "coord_leases", "coord_breakers", "coord_ai_cache", "coord_ai_inflight"];
const snapshot = async () => Object.fromEntries(await Promise.all(COORD.map(async (c) => [c, await db.collection(c).indexes().catch(() => [])])));

before(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = rs.getUri("nexusflow_coord_index_test");
  assertSafeTestUri(uri, { productionUri: "" });
  mongoose.set("autoIndex", false);
  await mongoose.connect(uri);
  db = mongoose.connection.db;
  S = await import("../../services/coordination/sharedState.js");
  M = await import("../../scripts/migrations/phase5IndexMigration.js");
});
after(async () => { await mongoose.disconnect(); await rs?.stop(); });
beforeEach(async () => { await db.dropDatabase(); });

/** Production state found on 2026-12-16 (read-only listIndexes). */
async function seedProductionState() {
  for (const c of COORD) await db.collection(c).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // → "expiresAt_1"
  await db.collection("coord_ai_cache").createIndex({ teamId: 1 });
}

test("the pre-fix startup call fails exactly as in production (code 85)", async () => {
  await seedProductionState();
  await assert.rejects(
    db.collection("coord_windows").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "ttl_expiresAt" }),
    (err) => err.code === 85 && err.codeName === "IndexOptionsConflict",
  );
});

test("startup accepts equivalent indexes under another name and changes nothing", async () => {
  await seedProductionState();
  const before = await snapshot();
  await S.ensureCoordinationIndexes(db);
  await S.ensureCoordinationIndexes(db); // idempotent across restarts
  assert.deepEqual(await snapshot(), before, "no index created, renamed or dropped");
});

test("a genuine conflict (same key, no TTL) still fails startup loudly and is reported by the migration plan", async () => {
  await db.collection("coord_leases").createIndex({ expiresAt: 1 }); // no expireAfterSeconds
  await assert.rejects(S.ensureCoordinationIndexes(db), (err) => err.code === 85 || err.code === 86);
  const plan = await M.planIndexMigration(db);
  assert.ok(plan.conflicts.some((c) => c.collection === "coord_leases" && c.existing === "expiresAt_1"));
  assert.ok(!plan.create.some((c) => c.collection === "coord_leases"));
});

test("fresh database: startup builds the named contract; the migration then plans nothing for coordination", async () => {
  await S.ensureCoordinationIndexes(db);
  const snap = await snapshot();
  for (const c of COORD) {
    const ttl = snap[c].find((i) => JSON.stringify(i.key) === JSON.stringify({ expiresAt: 1 }));
    assert.equal(ttl.name, "ttl_expiresAt");
    assert.equal(ttl.expireAfterSeconds, 0);
  }
  const plan = await M.planIndexMigration(db);
  assert.ok(!plan.create.some((c) => COORD.includes(c.collection)));
  assert.ok(!plan.conflicts.some((c) => COORD.includes(c.collection)));
});

test("migration first, startup second: the migration now uses startup's names and startup succeeds", async () => {
  const plan = await M.planIndexMigration(db);
  const coord = { ...plan, create: plan.create.filter((c) => COORD.includes(c.collection)) };
  assert.equal(coord.create.length, 6);
  await M.applyIndexMigration(coord, { create: true }, db);
  const snap = await snapshot();
  for (const c of COORD) assert.ok(snap[c].some((i) => i.name === "ttl_expiresAt"), `${c} built with the runtime name`);
  await S.ensureCoordinationIndexes(db);
  assert.deepEqual(await snapshot(), snap);
});
