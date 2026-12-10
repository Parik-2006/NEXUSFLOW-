/**
 * Logical backup of one MongoDB database (read-only on the source).
 *
 *   BACKUP_SOURCE_URI=<uri> node scripts/ops/backupDatabase.js --out <dir outside the repo> [--db <name>]
 *
 * Writes <out>/<db>-<timestamp>/:
 *   <collection>.ejson.gz   one canonical-EJSON document per line (types preserved)
 *   manifest.json           collections, document counts before/after, indexes,
 *                           SHA-256 of every file, server version, timings
 * Not point-in-time consistent unless writes are paused: counts are taken
 * before and after each collection and any change is reported as
 * "changedDuringDump" (then repeat the backup in a quiet window).
 * The URI, credentials and documents are never printed.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

// Driver and BSON from mongoose (the server's own dependency).
const { MongoClient, BSON: { EJSON } } = mongoose.mongo;

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const uri = process.env.BACKUP_SOURCE_URI;
const outBase = arg("--out");
if (!uri) throw new Error("Set BACKUP_SOURCE_URI (the source is never taken from MONGO_URI implicitly).");
if (!outBase) throw new Error("--out <directory> is required.");
const outAbs = path.resolve(outBase);
if (outAbs.toLowerCase().startsWith(repoRoot.toLowerCase() + path.sep) || outAbs.toLowerCase() === repoRoot.toLowerCase()) {
  throw new Error("Refusing to write a backup inside the repository (it must never be committed).");
}

const client = new MongoClient(uri, { readPreference: "primary", readConcern: { level: "majority" } });
await client.connect();
const db = client.db(arg("--db") || undefined);
const started = new Date();
const stamp = started.toISOString().replace(/[:.]/g, "-");
const dir = path.join(outAbs, `${db.databaseName}-${stamp}`);
fs.mkdirSync(dir, { recursive: true });
const build = await db.admin().command({ buildInfo: 1 }).catch(() => ({}));
const manifest = { database: db.databaseName, startedAt: started.toISOString(), serverVersion: build.version || null, format: "canonical EJSON lines, gzip", collections: [] };

for (const info of (await db.listCollections({}, { nameOnly: false }).toArray()).filter((c) => c.type !== "view" && !c.name.startsWith("system."))) {
  const coll = db.collection(info.name);
  const before = await coll.countDocuments();
  const file = path.join(dir, `${info.name}.ejson.gz`);
  const gz = zlib.createGzip();
  const out = fs.createWriteStream(file);
  gz.pipe(out);
  let written = 0;
  for await (const doc of coll.find({}).sort({ _id: 1 })) {
    if (!gz.write(EJSON.stringify(doc, { relaxed: false }) + "\n")) await new Promise((r) => gz.once("drain", r));
    written++;
  }
  gz.end();
  await new Promise((r) => out.on("finish", r));
  const after = await coll.countDocuments();
  manifest.collections.push({
    name: info.name, options: info.options || {}, indexes: await coll.indexes(),
    countBefore: before, written, countAfter: after, changedDuringDump: before !== after || written !== after,
    file: path.basename(file), sha256: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
  });
  console.log(`  ${info.name}: ${written} documents${before !== after ? " (CHANGED during dump)" : ""}`);
}
manifest.finishedAt = new Date().toISOString();
manifest.consistent = manifest.collections.every((c) => !c.changedDuringDump);
fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
await client.close();
console.log(`Backup written: ${dir}`);
console.log(`Collections: ${manifest.collections.length}, documents: ${manifest.collections.reduce((s, c) => s + c.written, 0)}, no change during dump: ${manifest.consistent}`);
