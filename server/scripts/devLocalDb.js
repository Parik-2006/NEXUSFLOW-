/**
 * Local development database (no installation needed): a persistent MongoDB
 * single-node replica set on 127.0.0.1:27017, data in server/.local-db/.
 * Uses the MongoDB binary already cached by mongodb-memory-server (devDependency).
 *
 *   node scripts/devLocalDb.js        (start.bat runs it in its own window)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const dbPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".local-db");
fs.mkdirSync(dbPath, { recursive: true });
const rs = await MongoMemoryReplSet.create({
  replSet: { count: 1, name: "nexusflow-dev", storageEngine: "wiredTiger" },
  instanceOpts: [{ port: 27017, dbPath, ip: "127.0.0.1" }],
});
console.log(`Local dev MongoDB ready: mongodb://127.0.0.1:27017/nexusflow_dev (data: ${dbPath})`);
console.log("Leave this window open while developing. Ctrl+C to stop (data is kept).");
const stop = async () => { await rs.stop({ doCleanup: false }); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
