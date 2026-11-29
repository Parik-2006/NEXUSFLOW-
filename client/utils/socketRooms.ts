/**
 * client/utils/socketRooms.ts — NEXUSFLOW Phase 5
 *
 * After any reconnect (network drop, server restart, failover to another
 * backend instance) the server sees a NEW socket with no rooms. Hooks only
 * emit "room:join" on mount, so without this registry room-scoped events
 * silently stopped until the screen remounted. The registry remembers which
 * rooms the app asked for and re-requests them on every reconnect; the server
 * re-authorizes each join (membership may have been revoked meanwhile).
 *
 * Joins are reference-counted so one component leaving does not drop a room
 * another mounted component still needs.
 */
export type RoomEvent = "room:join" | "room:join:project" | "chat:join_team";
export type LeaveEvent = "room:leave" | "room:leave:project" | "chat:leave_team";
const LEAVE_TO_JOIN: Record<LeaveEvent, RoomEvent> = {
  "room:leave": "room:join",
  "room:leave:project": "room:join:project",
  "chat:leave_team": "chat:join_team",
};

type Payload = { teamId?: string; projectId?: string };
const keyOf = (event: RoomEvent, p: Payload) => `${event}|${p.teamId ?? ""}|${p.projectId ?? ""}`;

export class RoomRegistry {
  private rooms = new Map<string, { event: RoomEvent; payload: Payload; refs: number }>();

  /** Record an outgoing emit. Returns false when a leave should NOT be sent (room still referenced). */
  track(event: string, payload: unknown): boolean {
    if (!payload || typeof payload !== "object") return true;
    const p = payload as Payload;
    if (event === "room:join" || event === "room:join:project" || event === "chat:join_team") {
      const k = keyOf(event, p);
      const cur = this.rooms.get(k);
      if (cur) cur.refs += 1;
      else this.rooms.set(k, { event, payload: { teamId: p.teamId, projectId: p.projectId }, refs: 1 });
      return true;
    }
    if (event in LEAVE_TO_JOIN) {
      const k = keyOf(LEAVE_TO_JOIN[event as LeaveEvent], p);
      const cur = this.rooms.get(k);
      if (!cur) return true;
      cur.refs -= 1;
      if (cur.refs > 0) return false; // another consumer still needs this room
      this.rooms.delete(k);
      return true;
    }
    return true;
  }

  /** Joins to re-send after a reconnect. */
  rejoins(): { event: RoomEvent; payload: Payload }[] {
    return [...this.rooms.values()].map(({ event, payload }) => ({ event, payload }));
  }

  clear() { this.rooms.clear(); }
  size() { return this.rooms.size; }
}
