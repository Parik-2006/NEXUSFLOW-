/**
 * server/utils/socketCluster.js — NEXUSFLOW Phase 5 (Task 7)
 *
 * Multi-instance Socket.IO through @socket.io/mongo-adapter (MongoDB change
 * streams; no Redis). Opt-in: SOCKET_ADAPTER=mongo. Without it the server runs
 * in the supported single-instance mode with the default in-memory adapter.
 *
 * Requirements (verified against the adapter README, v0.4.0):
 *  - MongoDB must be a replica set or sharded cluster (change streams).
 *    Atlas clusters are replica sets; confirm change-stream availability for
 *    your tier before relying on it.
 *  - Events are stored in SOCKET_ADAPTER_COLLECTION (default "socket_io_events")
 *    and reclaimed by a TTL index on createdAt (no capped-collection privilege needed).
 *  - The adapter relays broadcasts AND server-side room operations
 *    (socketsJoin / socketsLeave / disconnectSockets), which the authorization
 *    code uses for revocation — so a member removed on instance A loses rooms on B.
 *  - HTTP long-polling needs sticky sessions at the load balancer; the client
 *    uses the WebSocket transport first. Without stickiness, force
 *    transports: ["websocket"] on clients.
 */
import mongoose from "mongoose";
import { logger } from "./logger.js";

const state = { mode: "single", pending: false };

export function socketAdapterMode(env = process.env) {
  return String(env.SOCKET_ADAPTER || "").toLowerCase() === "mongo" ? "mongo" : "single";
}

/** Call at startup BEFORE attaching: refuses socket handshakes until the adapter is live. */
export function markSocketClusterPending(env = process.env) {
  state.pending = socketAdapterMode(env) === "mongo";
}
export function isSocketClusterPending() { return state.pending; }
export function socketClusterState() { return { ...state }; }

export async function attachSocketAdapter(io, env = process.env) {
  if (socketAdapterMode(env) !== "mongo") {
    state.mode = "single";
    state.pending = false;
    return state;
  }
  if (mongoose.connection.readyState !== 1) throw new Error("Socket adapter requires a connected MongoDB.");
  const { createAdapter } = await import("@socket.io/mongo-adapter");
  const name = String(env.SOCKET_ADAPTER_COLLECTION || "socket_io_events").replace(/[^\w.-]/g, "").slice(0, 64) || "socket_io_events";
  const collection = mongoose.connection.db.collection(name);
  await collection.createIndex({ createdAt: 1 }, { expireAfterSeconds: 3600, name: "ttl_createdAt" });
  io.adapter(createAdapter(collection, { addCreatedAtField: true }));
  state.mode = "mongo";
  state.pending = false;
  logger.info("socket:adapter_attached", { adapter: "mongo" });
  return state;
}
