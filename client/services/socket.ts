import { io, Socket } from "socket.io-client";
import type { ServerToClientEvents, ClientToServerEvents } from "../types/socket";
import { API_BASE_URL } from "../utils/api";
import { RoomRegistry } from "../utils/socketRooms";

/** Phase 5: typed event contract (types/socket.ts). */
export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

// Phase 5.1: the web host proxies REST (/api) same-origin so the refresh cookie is
// first-party, but WebSocket proxying through host rewrites is not documented —
// sockets connect to the backend directly (Bearer token, no cookie needed).
const API = (process.env.EXPO_PUBLIC_SOCKET_URL || "").replace(/\/+$/, "") || API_BASE_URL;
let socket: AppSocket | null = null;
let socketIdentity: string | null = null;
let currentToken: string | null = null;
const rooms = new RoomRegistry();

/** User id from a JWT payload (no verification — the server verifies). */
function identityOf(token: string | null): string | null {
  if (!token) return null;
  try {
    const json = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof json.id === "string" ? json.id : null;
  } catch {
    return null;
  }
}

/**
 * Singleton socket. Auth token is sent in the handshake so the server can
 * authorize room joins and attribute messages/tasks to a user.
 *
 * Phase 2: a different identity (new login, account switch) replaces the
 * connection, so a previous user's identity and room memberships are never reused.
 * Phase 5: joined rooms are remembered (reference-counted) and re-requested on
 * every reconnect — the server re-authorizes each join.
 * Phase 5.1: the socket is keyed by user identity, not by token string: web
 * access tokens are renewed every few minutes and must not drop the
 * connection. Reconnects present the CURRENT token via the auth callback.
 */
export function getSocket(token: string | null): AppSocket {
  const identity = identityOf(token);
  if (socket && socketIdentity !== identity) {
    disconnectSocket();
  }
  currentToken = token;
  if (!socket) {
    socketIdentity = identity;
    const s: AppSocket = io(API, {
      transports: ["websocket"],
      auth: (cb) => cb({ token: currentToken }),
      autoConnect: true,
      reconnection: true,
      forceNew: true, // never share a Manager (and its listeners) across identities
    });
    const rawEmit = s.emit.bind(s) as (event: string, ...args: unknown[]) => AppSocket;
    const trackedEmit = (event: string, ...args: unknown[]) => {
      if (!rooms.track(event, args[0])) return s; // room still used elsewhere: keep it
      return rawEmit(event, ...args);
    };
    s.emit = trackedEmit as AppSocket["emit"];
    let connectedOnce = false;
    s.on("connect", () => {
      if (connectedOnce) for (const r of rooms.rejoins()) rawEmit(r.event, r.payload);
      connectedOnce = true;
    });
    socket = s;
  }
  return socket;
}

export function disconnectSocket() {
  socket?.removeAllListeners();
  socket?.io.removeAllListeners();
  socket?.disconnect();
  socket = null;
  socketIdentity = null;
  currentToken = null;
  rooms.clear();
}
