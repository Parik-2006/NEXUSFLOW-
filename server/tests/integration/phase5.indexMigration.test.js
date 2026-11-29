/**
 * NEXUSFLOW Phase 5 — Task 13 / Task 19: controlled index migration, verified
 * against an isolated in-memory replica set seeded with the branch4 index set.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { assertSafeTestUri } from "../helpers/dbTargetGuard.js";

let rs, M;
before(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = rs.getUri("nexusflow_index_migration_test");
  assertSafeTestUri(uri, { productionUri: "" });
  mongoose.set("autoIndex", false); // the migration decides what is built
  await mongoose.connect(uri);
  M = await import("../../scripts/migrations/phase5IndexMigration.js");
  const db = mongoose.connection.db;
  // branch4-era indexes (subset) + data
  await db.collection("tasks").createIndexes([{ key: { teamId: 1 } }, { key: { projectId: 1 } }, { key: { sprintId: 1 } }, { key: { teamId: 1, priorityScore: -1 } }]);
  await db.collection("notifications").createIndex({ userId: 1 });
  await db.collection("tasks").insertMany([{ teamId: new mongoose.Types.ObjectId(), title: "a" }, { teamId: new mongoose.Types.ObjectId(), title: "b" }]);
  await db.collection("notifications").createIndex({ legacyOperatorIndex: 1 }); // created by an operator
  // duplicate e-mails: the unique users.email index must NOT be built blindly
  await db.collection("users").insertMany([{ email: "dup@test.local" }, { email: "dup@test.local" }]);
});
after(async () => { await mongoose.disconnect(); await rs?.stop(); });

test("dry run is read-only and reports create / drop / extra / conflicts", async () => {
  const before = await mongoose.connection.db.collection("tasks").indexes();
  const plan = await M.planIndexMigration();
  assert.deepEqual(await mongoose.connection.db.collection("tasks").indexes(), before, "nothing changed");
  assert.ok(plan.create.some((c) => c.collection === "tasks" && JSON.stringify(c.key) === JSON.stringify({ teamId: 1, priorityScore: -1, createdAt: 1 })));
  assert.ok(plan.create.some((c) => c.collection === "notifications" && JSON.stringify(c.key) === JSON.stringify({ userId: 1, createdAt: -1 })));
  assert.ok(plan.create.some((c) => c.collection === "coord_windows"), "coordination TTL indexes are part of the plan");
  assert.ok(plan.drop.some((d) => d.collection === "tasks" && d.name === "teamId_1"));
  assert.ok(plan.extra.some((e) => e.name === "legacyOperatorIndex_1"), "operator indexes are reported, never dropped");
  assert.ok(plan.conflicts.some((c) => c.collection === "users" && c.key.email === 1), "unique conflict detected before build");
  assert.ok(!plan.create.some((c) => c.collection === "users" && c.key.email === 1));
});

test("drop is refused until the covering index exists; create then drop succeeds", async () => {
  const plan = await M.planIndexMigration();
  const early = await M.applyIndexMigration(plan, { drop: true });
  assert.ok(early.skipped.some((s) => /covering index missing/.test(s.reason)));
  assert.ok((await mongoose.connection.db.collection("tasks").indexes()).some((i) => i.name === "teamId_1"), "not dropped");

  const created = await M.applyIndexMigration(plan, { create: true });
  assert.ok(created.created.length > 5);
  const plan2 = await M.planIndexMigration();
  assert.equal(plan2.create.length, 0, "idempotent: nothing left to create");
  const dropped = await M.applyIndexMigration(plan2, { drop: true });
  const names = dropped.dropped.map((d) => `${d.collection}.${d.name}`);
  assert.ok(names.includes("tasks.teamId_1") && names.includes("notifications.userId_1"));
  const after = await mongoose.connection.db.collection("notifications").indexes();
  assert.ok(after.some((i) => i.name === "legacyOperatorIndex_1"), "unlisted index untouched");
  const plan3 = await M.planIndexMigration();
  assert.equal(plan3.drop.length, 0, "idempotent drops");
});
