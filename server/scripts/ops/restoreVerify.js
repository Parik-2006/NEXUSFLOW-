/**
 * Restores a backup made by backupDatabase.js into a LOCAL, EMPTY database and
 * verifies it: file SHA-256, document counts, a content hash per collection
 * (canonical EJSON in _id order) and index names.
 *
 *   node scripts/ops/restoreVerify.js --backup <backup dir> [--target mongodb://127.0.0.1:27017/nexusflow_restore_check]
 *
 * Refuses non-local targets and non-empty target databases. Prints only
 * names, counts and pass/fail — never documents.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import readline from "node:readline";
import mongoose from "mongoose";

// Driver and BSON from mongoose (the server's own dependency).
const { MongoClient, BSON: { EJSON } } = mongoose.mongo;
import { isLocalUri } from "../../utils/devDatabaseGuard.js";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const dir = arg("--backup");
const target = arg("--target") || "mongodb://127.0.0.1:27017/nexusflow_restore_check";
if (!dir) throw new Error("--backup <dir> is required.");
if (!isLocalUri(target)) throw new Error("Restore target must be a local database (localhost / 127.0.0.1).");
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
const client = new MongoClient(target);
await client.connect();
const db = client.db();
if ((await db.listCollections().toArray()).length) throw new Error(`Target database ${db.databaseName} is not empty; choose an empty one.`);

const lines = async function* (file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  for await (const l of rl) if (l) yield l;
};
let failures = 0;
const report = [];
for (const c of manifest.collections) {
  const file = path.join(dir, c.file);
  const fileOk = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") === c.sha256;
  await db.createCollection(c.name, Object.fromEntries(Object.entries(c.options || {}).filter(([k]) => ["capped", "size", "max", "validator", "validationLevel", "validationAction", "collation", "timeseries", "expireAfterSeconds", "clusteredIndex"].includes(k))));
  const coll = db.collection(c.name);
  const srcHash = crypto.createHash("sha256");
  let batch = [];
  for await (const l of lines(file)) {
    srcHash.update(l + "\n");
    batch.push(EJSON.parse(l, { relaxed: false }));
    if (batch.length === 1000) { await coll.insertMany(batch, { ordered: true }); batch = []; }
  }
  if (batch.length) await coll.insertMany(batch, { ordered: true });
  for (const ix of c.indexes.filter((i) => i.name !== "_id_")) {
    const { key, name, v, ns, ...opts } = ix;
    await coll.createIndex(key, { name, ...opts });
  }
  const restoredHash = crypto.createHash("sha256");
  for await (const d of coll.find({}).sort({ _id: 1 })) restoredHash.update(EJSON.stringify(d, { relaxed: false }) + "\n");
  const count = await coll.countDocuments();
  const idx = (await coll.indexes()).map((i) => i.name).sort().join(",") === c.indexes.map((i) => i.name).sort().join(",");
  const ok = fileOk && count === c.written && srcHash.digest("hex") === restoredHash.digest("hex") && idx;
  if (!ok) failures++;
  report.push({ collection: c.name, documents: count, expected: c.written, fileHash: fileOk, contentHash: ok || count !== c.written ? undefined : "MISMATCH", indexes: idx, ok });
}
await client.close();
for (const r of report) console.log(`  ${r.ok ? "PASS" : "FAIL"} ${r.collection}: ${r.documents}/${r.expected} documents, file ${r.fileHash ? "ok" : "CORRUPT"}, indexes ${r.indexes ? "ok" : "DIFFER"}`);
console.log(`Restore verification: ${report.length - failures}/${report.length} collections identical. Backup taken without changes during dump: ${manifest.consistent}`);
process.exit(failures ? 1 : 0);
