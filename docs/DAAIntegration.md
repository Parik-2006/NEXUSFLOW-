# NEXUSFLOW — DAA Technical Reference (current)

All algorithms are deterministic, run server-side (`server/algorithms/`), and are
covered by reference-correctness tests (`server/tests/unit/phase3.daa.test.js`,
seeded randomized comparisons against exhaustive or reference solvers) and
reproducible benchmarks (`npm run bench`). AI never replaces these engines; AI
output can only become data through validated schemas.

## 1. Inventory and application integration

| Algorithm | File | Used by |
|---|---|---|
| Greedy priority | `greedyScheduler.js` | task create/update hooks → `taskGraphService` atomic recompute; Task Intelligence; Scrum/Kanban engines |
| Task Intelligence (7-factor) | `taskPriorityEngine.js` | decision engine (`POST /teams/:id/decide`), requirement service |
| Merge sort (stable) | `greedyScheduler.js`, `taskOptimiser.js`, `client/utils/taskSort.ts` | priority lists, sprint display, client task lists |
| DFS / BFS / Kahn / execution waves / Tarjan SCC | `graphTraversal.js` | dependency graph & execution-order routes, socket topo order, Scrum dependency engine, task decomposer |
| 0/1 Knapsack (exact, fractional effort) | `knapsack.js` | sprint-optimize (REST + socket), recommendations, decision/guidance engines |
| Branch and Bound assignment | `branchAndBound.js` | `/teams/:id/assign`, socket auto-assign, decision engine |
| Boyer–Moore–Horspool | `stringSearch.js`, `client/utils/boyerMoore.ts` | socket `task:search`, AI duplicate detection, decomposer, client search |
| Evidence-weighted health | `healthScoring.js` | unified project health, health v2 |

## 2. Formulas

**Greedy priority**
- `u = (clamp(urgency,1,5) − 1)/4`, `i = (clamp(impact,1,5) − 1)/4`, `d = min(dependents, 20)/20` (dependents = direct out-degree in the workspace task graph).
- `score = round(100·(0.50u + 0.35i + 0.15d) + 1e-9)`; weights validated (finite, ≥ 0, Σ > 0) and normalised; exactly `⌊(50(U−1) + 35(I−1) + 3D + 2)/4⌋`.

**Task Intelligence** — `raw = Σ w_k·s_k`, `s_k ∈ [0,100]`, Σw = 1 over greedy .35, deadline .20, value .15, risk .10, depth .10 (`min(downstreamReach,20)/20·100`), skillGap .05, overload .05. Ordering: eligible first → score → greedy raw → title → id. Decision modes re-weight (fast_delivery: deadline .30; high_impact: value .30; unblock_dependencies: depth .25; reduce_risk: risk .35) and are passed into the computation. Eligibility constraints: unmet prerequisites, Waterfall phase gates, hard Kanban WIP.

**Dependency levels (execution waves)** — `level(v) = 0` without prerequisites, else `max_{u→v}(level(u)+1)`, computed in topological order (longest path, not BFS shortest hop). Cycles produce no schedule; Tarjan SCC separates cycle members from blocked descendants.

**0/1 Knapsack** — maximise `Σ v_i x_i` s.t. `Σ ⌈100·e_i⌉ x_i ≤ ⌊100·C⌋`, `x_i ∈ {0,1}` (0.01 h units: effort rounded up, capacity down — never exceeds capacity). DP `dp[w] = max(dp[w], dp[w−w_i] + v_i)`; ties keep smaller total effort. Only dependency-ready tasks are candidates.

**Branch and Bound assignment** — cost `Σ_k max(0, demand_jk − skill_ik)`; minimise `cost + BIG·unassigned`; hard capacity `Σ hours ≤ capacity_i − load_i`; optional fairness cap `⌈n/m⌉` (opt-in); admissible bound `costSoFar + Σ_remaining min_feasible cost`; greedy incumbent; unknown effort uses a disclosed 4 h assumption (or exclusion policy).

**Health** — `Health = Σ_{d∈A} (w_d / Σ_A w)·s_d` over applicable and evidence-backed dimensions (delivery .16, schedule .13, capacity .13, dependencies .12, risk .11, skill .09, requirements .10, process .08, quality .08); confidence `Σ_A w / Σ_applicable w`; caps (45/48/54) applied after weighting and reported; dimensions without data are labelled excluded, never scored as perfect.

**Horspool** — `Map`-based shift table (no 8-bit overflow), NFC → lowercase → NFC normalisation, query ≤ 512 code units; identical client/server fixture (27 cases).

## 3. Complexity and guarantees

| Algorithm | Time | Guarantee |
|---|---|---|
| Kahn (heap) | O(E + V log V); FIFO O(V + E) | exact, deterministic smallest-id order |
| Execution waves | O(E + V log V) | exact longest-path levels; cycle → no schedule |
| DFS / BFS | O(V + E), iterative DFS | exact |
| Task Intelligence | O(V+E) + O(V·(V+E)) reach (≤ 2,000 tasks); above that, reach counted up to the factor cap (20) per vertex — O(V·min(V+E, 20·Δ)) + O(n log n) | exact (Phase 5.1: the depth factor uses min(reach, 20), which bounded reach computes exactly; the former neutral fallback is gone) |
| Knapsack | O(n·W), W = 100·C (pseudo-polynomial) | exact when n·(W+1) ≤ 20M cells; else greedy/best-single, labelled approximation with ≥ ½·OPT for the implemented formulation (verified on 400 forced-approximation brute-force instances) |
| Branch and Bound | O(mⁿ) worst | exact when ≤ 16 tasks and ≤ 200k nodes (80 seeded exhaustive comparisons with/without fairness cap); otherwise labelled incumbent/local search |
| Horspool | O(n·m) worst, ≈ n/m typical | exact on code units (not grapheme-aware) |
| Merge sort | O(n log n) | stable |

## 4. Benchmarks (synthetic, seeded; Node 24, Windows 11, i5-1345U)

| Algorithm | Size | Median |
|---|---|---|
| Task Intelligence `rankTasks` (Phase 5.1, bounded reach) | 5,000 tasks | 311 ms (single run in `tests/unit/phase51.boundedReach.test.js`; previously not computed — neutral factor) |
| Kahn | V=5,000, E=14,045 | 10.08 ms (pre-Phase-3 code: 189.3 ms) |
| Execution waves | V=10,000 | 60.9 ms, 0 precedence violations |
| Knapsack (fractional) | n=500, C=200 h | 81.5 ms (10,000,500 cells) |
| B&B | 8 tasks × 8 members | 0.34 ms |
| Horspool | 1M chars, m=255 | 0.34 ms |

Full results: `server/benchmarks/results/`. These are synthetic measurements on
one machine, not production latency.

**HTTP workload (2026-12-15, first measurement of this kind; `node benchmarks/httpWorkload.js`)** —
real Express app + in-memory replica set on one Windows laptop, one workspace per
size, seeded DAG (≈1.5 prerequisites per task), 20 measured requests each.
Median / p95 in ms:

| Endpoint | 100 tasks | 500 | 1,000 | 5,000 | 1k→5k |
|---|---|---|---|---|---|
| GET tasks | 34 / 66 | 66 / 99 | 87 / 143 | 254 / 417 | 2.9× |
| GET dependency-graph | 35 / 54 | 78 / 120 | 127 / 209 | 374 / 502 | 3.0× |
| GET execution-order | 31 / 50 | 72 / 95 | 97 / 174 | 294 / 381 | 3.0× |
| GET tasks/analytics | 35 / 50 | 77 / 132 | 100 / 158 | 415 / 550 | 4.2× |
| POST sprint-optimize (80 h) | 38 / 54 | 63 / 93 | 133 / 208 | 439 / 584 | 3.3× |
| GET dashboard/summary ¹ | 41 / 75 | 62 / 82 | 78 / 146 | 179 / 218 | 2.3× |

In-process at 5,000 tasks: priority ranking 321 ms (4.4× the 1,000-task time),
Horspool over all titles 1.5 ms, graph reconcile 320 ms when counts are current
(6.5×) and 4.8 s for the one-time full backfill that rewrites every task's counts
(≈1 ms per changed document; DB-bound, not an algorithmic bottleneck). Process
RSS 167 → 310 MB. Every endpoint grows at most linearly (≤ 4.2× for 5× tasks), so
no code change was made for performance. ¹ The dashboard is per user, and the
benchmark user owns every earlier workspace too, so the 5,000 column covers
≈ 6,600 tasks. Results: `server/benchmarks/results/release-http-workload.json`.

## 5. Practical limitations

- Knapsack is not precedence-constrained (readiness filter only). The readiness filter (a task is a candidate only when every known prerequisite is done; references to archived/foreign tasks and self-references do not block) is applied by every sprint-selection path: REST `sprint-optimize`, socket `recommend` (`computeRecommendation`) and — since 2026-12-15 — the Decision Intelligence `sprint` decision (`decisionEngine.evaluateSprint`), which previously let a task be selected before its unfinished prerequisite (regression: `tests/unit/release.finalHardening.test.js`, 200 seeded DAGs). Blocked tasks are listed as rejected with the reason "waiting on N unfinished prerequisite tasks". The Hackathon roadmap slicer (`projectGuidanceEngine.sliceHackathonRoadmap`) plans generated guidance items that carry no dependency data; it is outside this contract and unchanged.
- Assignment fairness cap is opt-in; tasks without estimates use a disclosed assumption.
- Derived graph counts (`dependencyCount`, `dependentCount`, `priorityScore`) are recomputed after each mutation under a per-workspace **MongoDB lease with fencing** (`services/graphReconciler.js`, collection `coord_graph_state`: `revision`, `reconciledRevision`, lease token/expiry). Every mutation bumps `revision`; the lease holder recomputes until `reconciledRevision` catches up; a stale holder's writes are rejected by the fence. A periodic sweep (`GRAPH_RECONCILE_INTERVAL_MS`, default 60 s) re-marks workspaces whose tasks changed (`updatedAt`) — covering a crash between a mutation and its recompute — and takes over abandoned leases after `GRAPH_LEASE_MS`. **Guarantee: bounded eventual consistency** (≈ one interval + one lease after the last mutation), verified with two real server processes (`tests/distributed`). `GET /api/teams/:teamId/dependency-graph` reports `graphConsistency` (`{ consistent: true|false|null, revision, reconciledRevision, reconciledAt }`; `null` when the database is unavailable).
- Re-running the backfill / a recompute on an unchanged graph writes nothing (Phase 5.1), so it never re-triggers the sweep.
- Kanban/Scrum-specific health services keep their own formulas.
