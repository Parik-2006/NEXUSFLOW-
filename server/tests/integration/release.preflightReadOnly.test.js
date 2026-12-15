/**
 * Release preflight: the authorised production-read path performs NO writes.
 * Runs readProductionDb() against an isolated in-memory replica set (database
 * named like production, synthetic content) and compares a full snapshot of
 * collections, options, indexes and document counts before and after.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { MongoClient } from "mongodb";
import { readProductionDb, results } from "../../scripts/ops/releasePreflight.js";

let rs, client, uri;
before(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  uri = rs.getUri("nexusflow");
  if (!/127\.0\.0\.1|localhost/.test(uri)) throw new Error("refusing: not a local in-memory server");
  client = await MongoClient.connect(uri);
  const db = client.db("nexusflow");
  await db.collection("tasks").insertMany([{ title: "a", teamId: 1 }, { title: "b", teamId: 1 }]);
  await db.collection("teams").insertOne({ name: "t" });
  await db.collection("teams").createIndex({ name: 1 }, { name: "legacy_name_1" }); // an "extra" index
});
after(async () => { await client?.close(); await rs?.stop(); });

async function snapshot() {
  const out = {};
  const dbs = (await client.db().admin().listDatabases()).databases.map((d) => d.name).filter((n) => !["admin", "local", "config"].includes(n)).sort();
  for (const name of dbs) {
    const db = client.db(name);
    const cols = (await db.listCollections().toArray()).map((c) => ({ name: c.name, options: c.options })).sort((a, b) => a.name.localeCompare(b.name));
    out[name] = [];
    for (const c of cols) out[name].push({ ...c, indexes: await db.collection(c.name).indexes(), count: await db.collection(c.name).countDocuments() });
  }
  return out;
}

test("readProductionDb leaves every database, collection, index and count unchanged", async () => {
  const before = await snapshot();
  results.length = 0;
  await readProductionDb(uri);
  const afterSnap = await snapshot();
  assert.deepEqual(afterSnap, before);
  const plan = results.find((r) => r.check === "index plan (read-only)");
  assert.ok(plan, "plan reported");
  assert.match(plan.detail, /^create \d+, drop-candidates \d+ \(not dropped\), extra 1, conflicts 0$/);
  assert.ok(results.some((r) => r.check === "githubcredentials count" && r.detail === "0"));
  assert.ok(results.some((r) => r.check === "replica set (transactions, change streams)" && r.status === "PASS"));
});
