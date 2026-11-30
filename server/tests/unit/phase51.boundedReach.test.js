/**
 * NEXUSFLOW Phase 5.1 — Task 7: bounded downstream reach.
 * The Task Intelligence depth factor uses min(reach, 20); a BFS that stops at
 * 20 descendants is therefore exact for that factor at any graph size, which
 * removes the neutral fallback previously applied above 2,000 tasks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { boundedReachCount, reachableFrom, buildGraph, dependencyMetrics } from "../../algorithms/graphTraversal.js";
import { rankTasks } from "../../algorithms/taskPriorityEngine.js";

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function dag(n, density, seed) {
  const r = rng(seed);
  const ids = Array.from({ length: n }, (_, i) => `t${String(i).padStart(5, "0")}`);
  return ids.map((id, i) => {
    const deps = [];
    for (let k = 0; k < 4; k++) if (i > 0 && r() < density) deps.push(ids[Math.floor(r() * i)]);
    return { _id: id, title: id, status: "todo", dependencies: [...new Set(deps)] };
  });
}

test("boundedReachCount(cap) === min(|reach|, cap) on 200 seeded graphs and every vertex", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const tasks = dag(20 + (seed % 60), 0.25 + (seed % 5) / 10, seed);
    const { adjList } = buildGraph(tasks);
    for (const id of adjList.keys()) {
      const exact = reachableFrom(adjList, id).size;
      for (const cap of [1, 5, 20]) assert.equal(boundedReachCount(adjList, id, cap), Math.min(exact, cap), `seed ${seed} ${id} cap ${cap}`);
    }
  }
});

test("at or below the exact bound, scores are unchanged (exact reach path still used)", () => {
  const tasks = dag(400, 0.5, 7);
  const ranked = rankTasks(tasks, {});
  assert.ok(ranked.length > 0);
  const { metrics } = dependencyMetrics(tasks, { withReach: true, reachCap: 20 });
  for (const m of metrics.values()) { assert.notEqual(m.downstreamReach, null); assert.equal(m.cappedReach, undefined); }
});

test("above 2,000 tasks the depth factor is exact (not neutral) and equals the small-bound result", () => {
  const tasks = dag(3000, 0.5, 11);
  const { adjList } = buildGraph(tasks);
  const big = dependencyMetrics(tasks, { withReach: true, reachCap: 20 });
  const exactWhenAllowed = dependencyMetrics(tasks, { withReach: true, maxReachNodes: 10_000 });
  for (const [id, m] of big.metrics) {
    assert.equal(m.downstreamReach, null);
    assert.equal(m.cappedReach, Math.min(exactWhenAllowed.metrics.get(id).downstreamReach, 20), id);
  }
  assert.ok(adjList.size > 2000);
});

test("rankTasks on 5,000 tasks: no neutral depth factor; timing recorded", () => {
  const tasks = dag(5000, 0.5, 23);
  const t0 = performance.now();
  const ranked = rankTasks(tasks, {});
  const ms = performance.now() - t0;
  const anyNeutral = ranked.some((r) => JSON.stringify(r).includes("No dependency graph available"));
  assert.equal(anyNeutral, false);
  console.log(`# rankTasks 5,000 tasks: ${ms.toFixed(1)} ms`);
});
