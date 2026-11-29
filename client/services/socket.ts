import { io, Socket } from "socket.io-client";
import type { ServerToClientEvents, ClientToServerEvents } from "../types/socket";
import { API_BASE_URL } from "../utils/api";
import { RoomRegistry } from "../utils/socketRooms";

/** Phase 5: typed event contract (types/socket.ts). */
export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const API = API_BASE_URL;
let socket: AppSocket | null = null;
let socketToken: string | null = null;
const rooms = new RoomRegistry();

/**
 * Singleton socket. Auth token is sent in the handshake so the server can
 * authorize room joins and attribute messages/tasks to a user.
 *
 * Phase 2: the socket is bound to the token it was created with. A different
 * token (new login, password reset, account switch) replaces the connection,
 * so a previous user's identity and room memberships are never reused.
 *
 * Phase 5: joined rooms are remembered (reference-counted) and re-requested on
 * every reconnect — the server re-authorizes each join.
 */
export function getSocket(token: string | null): AppSocket {
  if (socket && socketToken !== token) {
    disconnectSocket();
  }
  if (!socket) {
    socketToken = token;
    const s: AppSocket = io(API, {
      transports: ["websocket"],
      auth: { token },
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
  socketToken = null;
  rooms.clear();
}
