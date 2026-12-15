/**
 * Final release hardening (2026-12-15) — unit regressions.
 *  1. Decision Intelligence sprint recommendation honours prerequisite
 *     readiness (same contract as the canonical sprint optimizer); before the
 *     fix a task whose prerequisite was still open could be selected.
 *  2. A role-denied privileged operation emits a structured security event
 *     without secrets.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { evaluateDecision } from "../../algorithms/decisionEngine.js";
import { requirePermission } from "../../middleware/authorization.js";
import { mulberry32, randInt } from "../helpers/seededRandom.js";

const ctx = { projectTitle: "Synthetic", domain: "software", taskCount: 0, members: [] };
const sprint = (tasks, capacity) =>
  evaluateDecision({ decisionType: "sprint", ctx, tasks, preferences: { capacity } }).sprintSelection;

describe("decision sprint recommendation — dependency readiness", () => {
  test("a task with an open prerequisite is never selected and says why", () => {
    const tasks = [
      { _id: "a", title: "A", status: "todo", estimatedHours: 2, businessValue: 1 },
      { _id: "b", title: "B", status: "todo", estimatedHours: 2, businessValue: 100, dependencies: ["a"] },
    ];
    const s = sprint(tasks, 10);
    assert.deepEqual(s.selected.map((t) => t.taskId), ["a"]);
    const b = s.rejected.find((t) => t.taskId === "b");
    assert.match(b.reason, /waiting on 1 unfinished prerequisite/);
  });

  test("done prerequisites, unknown (archived/foreign) references and self-references do not block", () => {
    const tasks = [
      { _id: "a", title: "A", status: "done", estimatedHours: 2, businessValue: 1 },
      { _id: "b", title: "B", status: "todo", estimatedHours: 2, businessValue: 5, dependencies: ["a", "zz-missing", "b"] },
    ];
    assert.deepEqual(sprint(tasks, 10).selected.map((t) => t.taskId), ["b"]);
  });

  test("seeded random DAGs: no selected task has an unfinished known prerequisite; capacity respected", () => {
    const rnd = mulberry32(20261215);
    for (let trial = 0; trial < 200; trial++) {
      const n = randInt(rnd, 1, 12);
      const tasks = Array.from({ length: n }, (_, i) => ({
        _id: `t${i}`, title: `T${i}`,
        status: rnd() < 0.25 ? "done" : rnd() < 0.5 ? "in-progress" : "todo",
        estimatedHours: randInt(rnd, 1, 8), businessValue: randInt(rnd, 1, 20),
        dependencies: Array.from({ length: i }, (_, j) => `t${j}`).filter(() => rnd() < 0.3),
      }));
      const cap = randInt(rnd, 1, 30);
      const s = sprint(tasks, cap);
      const byId = new Map(tasks.map((t) => [t._id, t]));
      for (const sel of s.selected) {
        for (const d of byId.get(sel.taskId).dependencies) {
          assert.equal(byId.get(d).status, "done", `trial ${trial}: ${sel.taskId} selected before prerequisite ${d}`);
        }
      }
      assert.ok(s.effortUsed <= cap + 1e-9, `trial ${trial}: capacity`);
      const all = [...s.selected, ...s.rejected].map((t) => t.taskId).sort();
      assert.deepEqual(all, tasks.filter((t) => t.status !== "done").map((t) => t._id).sort(), "every open task reported once");
    }
  });
});

describe("security event: rejected privileged operation", () => {
  test("INSUFFICIENT_ROLE is logged as security:privileged_denied without secrets", () => {
    const owner = new mongoose.Types.ObjectId(), dev = new mongoose.Types.ObjectId();
    const team = { _id: new mongoose.Types.ObjectId(), ownerId: owner, members: [{ userId: owner, role: "leader" }, { userId: dev, role: "Backend Developer" }] };
    const req = { method: "DELETE", requestId: "rid-1", headers: { authorization: "Bearer secret.jwt.value" }, teamAccess: { team, userId: dev } };
    let status = 0, body = null;
    const res = { status(s) { status = s; return this; }, json(b) { body = b; return this; } };
    const lines = [];
    const orig = console.warn;
    console.warn = (l) => lines.push(String(l));
    try { requirePermission("team:delete")(req, res, () => assert.fail("must not call next")); }
    finally { console.warn = orig; }
    assert.equal(status, 403);
    assert.equal(body.code, "INSUFFICIENT_ROLE");
    const ev = lines.map((l) => JSON.parse(l)).find((e) => e.message === "security:privileged_denied");
    assert.ok(ev, "event emitted");
    assert.equal(ev.permission, "team:delete");
    assert.equal(ev.userId, String(dev));
    assert.equal(lines.join("").includes("secret.jwt.value"), false, "no credential in the log");
  });
});
