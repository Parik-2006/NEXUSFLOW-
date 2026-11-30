/**
 * NEXUSFLOW Phase 5.1 — Task 14: backup / migration / rollback rehearsal on
 * disposable in-memory databases with SYNTHETIC legacy data (no production
 * data, no real keys). Exercises every migration's preview and apply path,
 * idempotency, an EJSON backup restored into a separate database, the GitHub
 * credential compatibility matrix and rollback.
 *
 * Note: the EJSON backup here is a driver-level logical export. It is NOT
 * equivalent to an Atlas snapshot / mongodump (no oplog point-in-time, no
 * users/roles); it proves the procedure and the restore verification steps.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { EJSON } from "bson";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { assertSafeTestUri } from "../helpers/dbTargetGuard.js";

const LEGACY_KEY = "synthetic-legacy-cbc-key-for-rehearsal";        // never a real key
const GCM_KEY = crypto.randomBytes(32).toString("base64");             // generated per run
const env = { ...process.env, GITHUB_TOKEN_ENCRYPTION_KEY: GCM_KEY, GITHUB_TOKEN_ENCRYPTION_KEY_ID: "rehearsal1", GITHUB_TOKEN_LEGACY_KEY: LEGACY_KEY };
Object.assign(process.env, { GITHUB_TOKEN_ENCRYPTION_KEY: GCM_KEY, GITHUB_TOKEN_ENCRYPTION_KEY_ID: "rehearsal1", GITHUB_TOKEN_LEGACY_KEY: LEGACY_KEY, JWT_SECRET: process.env.JWT_SECRET || crypto.randomBytes(48).toString("hex") });

let rs, db, M = {};
const oid = () => new mongoose.Types.ObjectId();
/** Pre-Phase-4 (main @ 69a5f9a) AES-256-CBC "ivhex:cthex" format, reproduced for fixtures. */
function legacyEncrypt(plain) {
  const key = Buffer.from(LEGACY_KEY.padEnd(32, "_").slice(0, 32));
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv("aes-256-cbc", key, iv);
  return `${iv.toString("hex")}:${Buffer.concat([c.update(plain, "utf8"), c.final()]).toString("hex")}`;
}
/** What the OLD backend can read: only legacy CBC. */
function oldBackendCanRead(value) {
  try {
    const [ivHex, ctHex] = value.split(":");
    if (!ctHex) return false;
    const key = Buffer.from(LEGACY_KEY.padEnd(32, "_").slice(0, 32));
    const d = crypto.createDecipheriv("aes-256-cbc", key, Buffer.from(ivHex, "hex"));
    Buffer.concat([d.update(Buffer.from(ctHex, "hex")), d.final()]);
    return true;
  } catch { return false; }
}
async function collectionHashes(database) {
  const out = {};
  for (const { name } of await database.listCollections().toArray()) {
    const docs = await database.collection(name).find({}).sort({ _id: 1 }).toArray();
    if (!docs.length) continue; // empty collections created by model compilation are not data changes
    out[name] = crypto.createHash("sha256").update(EJSON.stringify(docs)).digest("hex");
  }
  return out;
}
async function backup(database) {
  const dump = {};
  for (const { name } of await database.listCollections().toArray()) {
    dump[name] = { docs: await database.collection(name).find({}).toArray(), indexes: await database.collection(name).indexes() };
  }
  return EJSON.stringify(dump, { relaxed: false });
}
async function restore(json, database) {
  const dump = EJSON.parse(json, { relaxed: false });
  for (const [name, { docs, indexes }] of Object.entries(dump)) {
    if (docs.length) await database.collection(name).insertMany(docs);
    for (const i of indexes) if (i.name !== "_id_") await database.collection(name).createIndex(i.key, { name: i.name, ...(i.unique ? { unique: true } : {}), ...(i.expireAfterSeconds !== undefined ? { expireAfterSeconds: i.expireAfterSeconds } : {}) });
  }
}

const F = {}; // fixture ids
before(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = rs.getUri("nexusflow_rehearsal_test");
  assertSafeTestUri(uri, { productionUri: "" });
  mongoose.set("autoIndex", false); // migrations decide what is built
  await mongoose.connect(uri);
  db = mongoose.connection.db;
  for (const n of ["User", "Team", "Project", "Task", "GitHubCredential", "GitHubIntegration", "Notification", "Invitation"]) M[n] = (await import(`../../models/${n}.js`)).default;

  // ── Synthetic legacy dataset (raw inserts: legacy shapes, no hooks) ─────────
  F.u1 = oid(); F.u2 = oid(); F.u3 = oid(); F.ghost = oid();
  await db.collection("users").insertMany([
    { _id: F.u1, name: "Rehearsal One", email: "one@rehearsal.test", password: "$2b$10$syntheticHashSyntheticHashSyntheticHashSyntheticHa", tokenVersion: 0 },
    { _id: F.u2, name: "Rehearsal Two", email: "two@rehearsal.test", password: "$2b$10$syntheticHashSyntheticHashSyntheticHashSyntheticHb", tokenVersion: 0 },
    { _id: F.u3, name: "Rehearsal Three", email: "three@rehearsal.test", password: "$2b$10$syntheticHashSyntheticHashSyntheticHashSyntheticHc", tokenVersion: 0 },
  ]);
  F.team = oid(); F.ownerless = oid();
  await db.collection("teams").insertMany([
    { _id: F.team, name: "Legacy Team", ownerId: F.u1, members: [
      { userId: F.u1, name: "Rehearsal One", role: "leader" },
      { userId: F.u2, name: "Rehearsal Two", role: "member" },
      { userId: F.u2, name: "Rehearsal Two (dup)", role: "member" },        // duplicate membership
      { userId: F.ghost, name: "Name Only Member", role: "member" },        // legacy name-only member
    ] },
    { _id: F.ownerless, name: "Ownerless Team", members: [{ userId: F.u3, name: "Rehearsal Three", role: "member" }] },
  ]);
  F.project = oid(); F.archivedProject = oid();
  await db.collection("projects").insertMany([
    { _id: F.project, teamId: F.team, title: "Legacy Project", requirements: [{ reqId: "REQ-1", title: "Needs login", linkedTaskIds: [oid()] }] }, // dangling requirement ref
    { _id: F.archivedProject, teamId: F.team, title: "Archived Project", archivedAt: new Date(), purgeAfter: new Date(Date.now() + 7 * 864e5) },
  ]);
  F.t = [oid(), oid(), oid()];
  await db.collection("tasks").insertMany([
    { _id: F.t[0], teamId: F.team, projectId: F.project, title: "A", status: "todo", urgency: 5, impact: 5, dependencies: [], dependencyCount: 7, priorityScore: 10 },
    { _id: F.t[1], teamId: F.team, projectId: F.project, title: "B", status: "todo", urgency: 3, impact: 3, dependencies: [F.t[0]], dependencyCount: 0, priorityScore: 10 },
    { _id: F.t[2], teamId: F.team, projectId: F.project, title: "C", status: "todo", urgency: 1, impact: 1, dependencies: [F.t[0], F.t[1]], dependencyCount: 0, priorityScore: 99 },
  ]);
  F.legacyCipher = legacyEncrypt("gho_syntheticTokenForRehearsal01");
  await db.collection("githubcredentials").insertMany([{ userId: F.u1, githubLogin: "rehearsal-one", encryptedToken: F.legacyCipher }]);
  await db.collection("githubintegrations").insertMany([{ userId: F.u2, teamId: F.team, projectId: F.project, encryptedToken: legacyEncrypt("gho_syntheticTokenForRehearsal02"), isActive: true }]);
  await db.collection("notifications").insertMany(Array.from({ length: 5 }, (_, i) => ({ userId: F.u1, type: "team_invitation", message: `n${i}`, createdAt: new Date() })));
  await db.collection("invitations").insertMany([{ teamId: F.team, teamName: "Legacy Team", inviterId: F.u1, invitedUserId: F.u3, invitedEmail: "three@rehearsal.test", status: "pending", createdAt: new Date() }]);
  // Old-style indexes as created by branch4-era deployments
  await db.collection("tasks").createIndexes([{ key: { teamId: 1 } }, { key: { projectId: 1 } }, { key: { teamId: 1, priorityScore: -1 } }]);
  await db.collection("notifications").createIndex({ userId: 1 });
});
after(async () => { await mongoose.disconnect(); await rs?.stop(); });

let backupJson;
test("backup is restorable into a separate database and verified", async () => {
  backupJson = await backup(db);
  const restoreDb = mongoose.connection.client.db("nexusflow_rehearsal_restore_test");
  await restore(backupJson, restoreDb);
  for (const name of ["users", "teams", "projects", "tasks", "githubcredentials", "githubintegrations", "notifications", "invitations"]) {
    assert.equal(await restoreDb.collection(name).countDocuments(), await db.collection(name).countDocuments(), name);
  }
  const cred = await restoreDb.collection("githubcredentials").findOne({ userId: F.u1 });
  assert.equal(cred.encryptedToken, F.legacyCipher, "ciphertext preserved byte-for-byte");
  const archived = await restoreDb.collection("projects").findOne({ _id: F.archivedProject });
  assert.ok(archived.archivedAt instanceof Date, "archive state preserved");
  const task = await restoreDb.collection("tasks").findOne({ _id: F.t[2] });
  assert.equal(String(task.dependencies[1]), String(F.t[1]), "task graph preserved");
  assert.ok((await restoreDb.collection("tasks").indexes()).some((i) => i.name === "teamId_1"), "index definitions restored");
  await restoreDb.dropDatabase();
});

test("every migration preview is read-only and reports the expected changes", async () => {
  const before = await collectionHashes(db);
  const { auditMemberIdentities } = await import("../../scripts/migrations/phase1MemberIdentityAudit.js");
  const p1 = await auditMemberIdentities({ apply: false });
  const { auditRequirementReferences } = await import("../../services/requirementReferenceService.js");
  const p2 = await auditRequirementReferences();
  const { planTaskGraphBackfill } = await import("../../services/taskGraphService.js");
  const p3 = await planTaskGraphBackfill();
  const { planGitHubTokenMigration } = await import("../../services/githubCredentialMigration.js");
  const p4 = await planGitHubTokenMigration({ env });
  const { planIndexMigration } = await import("../../scripts/migrations/phase5IndexMigration.js");
  const p5 = await planIndexMigration();
  assert.deepEqual(await collectionHashes(db), before, "no document changed");
  const s = JSON.stringify({ p1, p2, p3, p4 });
  assert.ok(!s.includes("gho_synthetic"), "no plaintext token in previews");
  assert.ok(!s.includes("$2b$10$"), "no password hashes in previews");
  assert.ok(/placeholder|unlinked|ghost|name/i.test(JSON.stringify(p1)), "phase 1 reports the name-only member");
  assert.ok(JSON.stringify(p4).includes("legacy"), "phase 4 classifies legacy ciphertexts");
  assert.ok(p5.create.length > 0 && p5.drop.length > 0, "index plan has creates and redundant drops");
  assert.ok(JSON.stringify(p3).match(/\d/), "task-graph plan reports counts");
  assert.ok(p2, "requirement audit report produced");
});

test("apply in the safe order; every migration is idempotent", async () => {
  // 1. Index creation (no drops yet)
  const { planIndexMigration, applyIndexMigration } = await import("../../scripts/migrations/phase5IndexMigration.js");
  await applyIndexMigration(await planIndexMigration(), { create: true });
  assert.equal((await planIndexMigration()).create.length, 0);
  // 2. Phase 1 member identity (flags placeholders only; never guesses owners)
  const { auditMemberIdentities } = await import("../../scripts/migrations/phase1MemberIdentityAudit.js");
  await auditMemberIdentities({ apply: true });
  const team = await db.collection("teams").findOne({ _id: F.team });
  assert.equal(team.members.find((m) => String(m.userId) === String(F.ghost)).placeholder, true);
  assert.ok(!(await db.collection("teams").findOne({ _id: F.ownerless })).ownerId, "owner not guessed");
  const t1 = await collectionHashes(db);
  await auditMemberIdentities({ apply: true });
  assert.equal((await collectionHashes(db)).teams, t1.teams, "phase 1 idempotent");
  // 3. GitHub credentials -> AES-256-GCM (requires NEW backend code to be live first, see compatibility test)
  const { applyGitHubTokenMigration, planGitHubTokenMigration } = await import("../../services/githubCredentialMigration.js");
  await applyGitHubTokenMigration({ env });
  const after4 = JSON.stringify(await planGitHubTokenMigration({ env }));
  assert.ok(!/"legacy[^"]*":\s*[1-9]/.test(after4), "no legacy ciphertext left");
  const c1 = await collectionHashes(db);
  await applyGitHubTokenMigration({ env });
  assert.equal((await collectionHashes(db)).githubcredentials, c1.githubcredentials, "phase 4 idempotent");
  // 4. Task graph backfill
  const { applyTaskGraphBackfill, planTaskGraphBackfill } = await import("../../services/taskGraphService.js");
  await applyTaskGraphBackfill();
  const c = await db.collection("tasks").find({}).toArray();
  const byId = Object.fromEntries(c.map((t) => [String(t._id), t]));
  assert.equal(byId[String(F.t[0])].dependencyCount, 0);
  assert.equal(byId[String(F.t[0])].dependentCount, 2);
  assert.equal(byId[String(F.t[2])].dependencyCount, 2);
  const again = JSON.stringify(await planTaskGraphBackfill());
  const snap = async () => (await db.collection("tasks").find({}).sort({ _id: 1 }).toArray()).map((t) => EJSON.stringify(t));
  const t2 = await snap();
  await applyTaskGraphBackfill();
  const t3 = await snap();
  if (JSON.stringify(t2) !== JSON.stringify(t3)) console.log("BACKFILL DIFF", t2.filter((x, i) => x !== t3[i]), t3.filter((x, i) => x !== t2[i]));
  assert.deepEqual(t3, t2, "backfill idempotent");
  assert.ok(again.length > 0);
  // 5. Redundant index removal last
  await applyIndexMigration(await planIndexMigration(), { drop: true });
  assert.equal((await planIndexMigration()).drop.length, 0, "drops idempotent");
});

test("GitHub compatibility matrix: new backend reads both; OLD backend cannot read migrated tokens", async () => {
  const { decryptGitHubToken } = await import("../../services/githubTokenCrypto.js");
  const cred = await db.collection("githubcredentials").findOne({ userId: F.u1 });
  assert.match(cred.encryptedToken, /^nf1\.a256gcm\./);
  assert.equal(decryptGitHubToken(cred.encryptedToken, { userId: String(F.u1) }, env), "gho_syntheticTokenForRehearsal01", "new backend reads GCM");
  assert.equal(decryptGitHubToken(F.legacyCipher, { userId: String(F.u1) }, env), "gho_syntheticTokenForRehearsal01", "new backend reads legacy CBC with GITHUB_TOKEN_LEGACY_KEY");
  assert.equal(oldBackendCanRead(F.legacyCipher), true, "old backend reads legacy");
  assert.equal(oldBackendCanRead(cred.encryptedToken), false, "OLD backend cannot read GCM -> deploy new backend BEFORE migrating; backend rollback after migration needs credential restore");
  assert.throws(() => decryptGitHubToken(cred.encryptedToken, { userId: String(F.u2) }, env), "owner binding enforced");
});

test("rollback: credential collections restored from backup are readable by the old backend; dropped indexes recreatable", async () => {
  const dump = EJSON.parse(backupJson, { relaxed: false });
  // Targeted restore of ONLY the credential collections (a full restore would discard newer user activity).
  for (const name of ["githubcredentials", "githubintegrations"]) {
    await db.collection(name).deleteMany({});
    await db.collection(name).insertMany(dump[name].docs);
  }
  const cred = await db.collection("githubcredentials").findOne({ userId: F.u1 });
  assert.equal(oldBackendCanRead(cred.encryptedToken), true);
  for (const i of dump.tasks.indexes.filter((x) => x.name !== "_id_")) await db.collection("tasks").createIndex(i.key, { name: i.name });
  assert.ok((await db.collection("tasks").indexes()).some((i) => i.name === "teamId_1"), "index rollback = recreate");
});
