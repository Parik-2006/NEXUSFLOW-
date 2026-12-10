// Local development never silently uses a remote (possibly production) database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveDatabaseUri, isLocalUri, LOCAL_DEV_DEFAULT_URI } from "../../utils/devDatabaseGuard.js";

const quiet = { warn() {} };
const REMOTE = "mongodb+srv://user:pw@cluster0.example.mongodb.net/nexusflow";

test("hosting (no NEXUSFLOW_LOCAL_DEV): MONGO_URI is used unchanged", () => {
  assert.equal(resolveDatabaseUri({ MONGO_URI: REMOTE }, quiet), REMOTE);
});
test("local dev + remote MONGO_URI: local dev database instead", () => {
  assert.equal(resolveDatabaseUri({ NEXUSFLOW_LOCAL_DEV: "1", MONGO_URI: REMOTE }, quiet), LOCAL_DEV_DEFAULT_URI);
  assert.equal(resolveDatabaseUri({ NEXUSFLOW_LOCAL_DEV: "1", MONGO_URI: REMOTE, MONGO_URI_DEV: "mongodb://localhost:27018/x" }, quiet), "mongodb://localhost:27018/x");
});
test("local dev: explicit opt-in is required for a remote database", () => {
  assert.equal(resolveDatabaseUri({ NEXUSFLOW_LOCAL_DEV: "1", MONGO_URI: REMOTE, ALLOW_REMOTE_DB_IN_DEV: "1" }, quiet), REMOTE);
  assert.equal(resolveDatabaseUri({ NEXUSFLOW_LOCAL_DEV: "1", MONGO_URI: REMOTE, ALLOW_REMOTE_DB_IN_DEV: "true" }, quiet), LOCAL_DEV_DEFAULT_URI);
});
test("local dev: a remote MONGO_URI_DEV is refused; local URIs pass through", () => {
  assert.throws(() => resolveDatabaseUri({ NEXUSFLOW_LOCAL_DEV: "1", MONGO_URI: REMOTE, MONGO_URI_DEV: REMOTE }, quiet));
  assert.equal(resolveDatabaseUri({ NEXUSFLOW_LOCAL_DEV: "1", MONGO_URI: "mongodb://127.0.0.1:27017/a" }, quiet), "mongodb://127.0.0.1:27017/a");
  assert.equal(isLocalUri("mongodb://localhost.evil.com/x"), false);
  assert.equal(isLocalUri("mongodb+srv://localhost/x"), false);
});
test("the decision is logged without the URI", () => {
  const lines = [];
  resolveDatabaseUri({ NEXUSFLOW_LOCAL_DEV: "1", MONGO_URI: REMOTE }, { warn: (...a) => lines.push(JSON.stringify(a)) });
  assert.ok(lines.length === 1 && !lines[0].includes("pw") && !lines[0].includes("example.mongodb.net"));
});
