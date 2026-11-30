/**
 * tests/distributed/instance.mjs — NEXUSFLOW Phase 5 two-instance test node.
 *
 * Runs the REAL app (app.js: routes, auth, Socket.IO, OmniRoute) as an
 * independent OS process, the way index.js does, but:
 *  - never loads server/.env (index.js uses dotenv override, which would load
 *    the runtime MONGO_URI) — the URI comes from NF_TEST_MONGO_URI only and is
 *    checked by assertSafeTestUri before any connection;
 *  - blocks every non-local outbound request;
 *  - uses a MOCKED AI provider (aiDeps.fetch). Every mocked provider call is
 *    recorded in the shared test database (collection test_provider_calls) so
 *    the parent can count calls across instances. No real provider is reached.
 *
 * Env: NF_TEST_MONGO_URI, PORT, JWT_SECRET, NF_INSTANCE, NF_PROD_URI (for the guard),
 *      NF_MOCK_DELAY_MS, NF_MOCK_STATUS, plus normal app settings.
 */
import mongoose from "mongoose";
import { assertSafeTestUri } from "../helpers/dbTargetGuard.js";
import { blockExternalNetwork } from "../helpers/testEnv.js";

const uri = process.env.NF_TEST_MONGO_URI;
assertSafeTestUri(uri, { productionUri: process.env.NF_PROD_URI || "" });
process.env.NODE_ENV = "test";
process.env.MONGO_URI = "";
blockExternalNetwork();
mongoose.set("bufferCommands", false);

const { markSocketClusterPending, attachSocketAdapter } = await import("../../utils/socketCluster.js");
markSocketClusterPending();
const { server, io } = await import("../../app.js");
await mongoose.connect(uri);
await attachSocketAdapter(io);
const { coordinationMode, ensureCoordinationIndexes } = await import("../../services/coordination/sharedState.js");
if (coordinationMode() === "mongo") await ensureCoordinationIndexes();

{
  const { startGraphReconciler } = await import("../../services/graphReconciler.js");
  const { reconcileRecompute } = await import("../../services/taskGraphService.js");
  startGraphReconciler(reconcileRecompute);
}
const R = await import("../../services/omniRoute.js");
const calls = mongoose.connection.db.collection("test_provider_calls");
R.aiDeps.fetch = async (url, init = {}) => {
  await calls.insertOne({ instance: process.env.NF_INSTANCE, at: new Date(), url: String(url).split("?")[0] });
  const delay = Number(process.env.NF_MOCK_DELAY_MS || 0);
  if (delay) {
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, delay);
      init.signal?.addEventListener?.("abort", () => { clearTimeout(t); reject(init.signal.reason || new DOMException("aborted", "AbortError")); }, { once: true });
    });
  }
  const status = Number(process.env.NF_MOCK_STATUS || 200);
  if (status !== 200) return { ok: false, status, headers: { get: () => null }, json: async () => ({}), text: async () => "mock failure" };
  return {
    ok: true, status: 200, headers: { get: () => null },
    json: async () => ({ candidates: [{ content: { parts: [{ text: `Mocked answer from ${process.env.NF_INSTANCE}` }] } }], usageMetadata: { totalTokenCount: 2 } }),
    text: async () => "",
  };
};

server.listen(Number(process.env.PORT), "127.0.0.1", () => {
  process.stdout.write(`READY ${process.env.NF_INSTANCE} ${process.env.PORT}\n`);
});

const stop = async () => {
  R.stopAiBackground();
  await new Promise((r) => io.close(() => r()));
  await mongoose.disconnect().catch(() => {});
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.on("message", (m) => { if (m === "stop") stop(); });
