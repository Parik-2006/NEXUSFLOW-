/**
 * Keeps local development away from remote (possibly production) databases.
 * Active only when NEXUSFLOW_LOCAL_DEV=1 (set by the local launcher, never by
 * hosting). Logs the decision without the URI or credentials.
 */
export const LOCAL_DEV_DEFAULT_URI = "mongodb://127.0.0.1:27017/nexusflow_dev";

export function isLocalUri(uri) {
  try {
    const u = new URL(String(uri).replace(/^mongodb(\+srv)?:/, "http:"));
    return /^mongodb:/.test(uri) && ["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname);
  } catch { return false; }
}

export function resolveDatabaseUri(env = process.env, logger = console) {
  const configured = env.MONGO_URI ?? "mongodb://localhost:27017/nexusflow";
  if (env.NEXUSFLOW_LOCAL_DEV !== "1") return configured;
  if (isLocalUri(configured)) return configured;
  if (env.ALLOW_REMOTE_DB_IN_DEV === "1") {
    logger.warn?.("db:local_dev_remote_allowed", { note: "ALLOW_REMOTE_DB_IN_DEV=1: local development is using the remote database from MONGO_URI" });
    return configured;
  }
  const dev = env.MONGO_URI_DEV || LOCAL_DEV_DEFAULT_URI;
  if (!isLocalUri(dev)) throw new Error("MONGO_URI_DEV must point at a local database (localhost / 127.0.0.1) in local development.");
  logger.warn?.("db:local_dev_isolated", { note: "MONGO_URI is remote; local development uses the local dev database instead (set ALLOW_REMOTE_DB_IN_DEV=1 to override)" });
  return dev;
}
