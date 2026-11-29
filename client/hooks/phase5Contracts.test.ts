/**
 * NEXUSFLOW Phase 5 — client contracts: runtime-validated auth responses and
 * reconnect room re-join registry.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseAuthSession, parseUser, apiErrorMessage, ApiError } from "../types/api";
import { RoomRegistry } from "../utils/socketRooms";

const JWT = "aaa.bbb.ccc";

describe("auth response validation", () => {
  test("accepts a well-formed session and keeps only relative redirect paths", () => {
    const s = parseAuthSession({ token: JWT, user: { _id: "u1", email: "a@b.c", name: "A" }, redirectPath: "/team/1" });
    assert.equal(s?.user.id, "u1");
    assert.equal(s?.redirectPath, "/team/1");
    assert.equal(parseAuthSession({ token: JWT, user: { id: "u1", email: "a@b.c" }, redirectPath: "//evil.example" })?.redirectPath, undefined);
    assert.equal(parseAuthSession({ token: JWT, user: { id: "u1", email: "a@b.c" }, redirectPath: "https://evil.example" })?.redirectPath, undefined);
  });

  test("rejects missing / malformed tokens and users without id or email", () => {
    assert.equal(parseAuthSession(null), null);
    assert.equal(parseAuthSession({ token: "not-a-jwt", user: { id: "u", email: "e" } }), null);
    assert.equal(parseAuthSession({ token: JWT, user: { email: "e" } }), null);
    assert.equal(parseAuthSession({ token: JWT, user: { id: "u" } }), null);
    assert.equal(parseUser({ id: 5, email: "e" }), null);
  });

  test("user parsing drops non-string skills and unknown fields", () => {
    const u = parseUser({ id: "u", email: "e", skills: ["ts", 3, null], isAdmin: true });
    assert.deepEqual(u?.skills, ["ts"]);
    assert.equal((u as Record<string, unknown>).isAdmin, undefined);
  });

  test("error messages come from the body or fall back", () => {
    assert.equal(apiErrorMessage({ error: "Nope" }, "x"), "Nope");
    assert.equal(apiErrorMessage({ error: 42 }, "fallback"), "fallback");
    const e = new ApiError(429, { error: "Slow down", code: "RATE_LIMITED", requestId: "r1" }, "x");
    assert.equal(e.code, "RATE_LIMITED");
    assert.equal(e.requestId, "r1");
  });
});

describe("room re-join registry", () => {
  test("remembers joins and re-requests them after reconnect", () => {
    const r = new RoomRegistry();
    r.track("room:join", { teamId: "t1" });
    r.track("room:join:project", { projectId: "p1" });
    r.track("task:update", { teamId: "t1" });
    assert.deepEqual(r.rejoins().map((x) => x.event).sort(), ["room:join", "room:join:project"]);
  });

  test("reference counting: a leave is suppressed while another consumer still needs the room", () => {
    const r = new RoomRegistry();
    r.track("room:join", { teamId: "t1" });
    r.track("room:join", { teamId: "t1" });
    assert.equal(r.track("room:leave", { teamId: "t1" }), false, "first leave suppressed");
    assert.equal(r.size(), 1);
    assert.equal(r.track("room:leave", { teamId: "t1" }), true, "last leave sent");
    assert.equal(r.size(), 0);
  });

  test("clear() forgets every room (logout / identity change)", () => {
    const r = new RoomRegistry();
    r.track("chat:join_team", { teamId: "t" });
    r.clear();
    assert.equal(r.rejoins().length, 0);
  });
});
