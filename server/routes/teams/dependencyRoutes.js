/**
 * routes/teams/dependencyRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/teams.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Team from "../../models/Team.js";
import { getGraphConsistency } from "../../services/graphReconciler.js";
import Task from "../../models/Task.js";
import { requireAuth } from "../../auth.js";
import { buildGraph, dfs, bfs, topologicalSort as topoSortGraph, executionWaves } from "../../algorithms/graphTraversal.js";
import { isValidId } from "../../utils/identity.js";
import { topologicalSort, buildEdgeList } from "./shared.js";
import { logger } from "../../utils/logger.js";

// ── Pure algorithm helpers ────────────────────────────────────────────────────

function buildAdjacencyList(tasks) {
  const adj = {};
  for (const t of tasks) {
    const id = t._id.toString();
    adj[id] = adj[id] ?? [];
    for (const dep of t.dependencies ?? []) {
      const depId = dep.toString();
      adj[depId] = adj[depId] ?? [];
      adj[depId].push(id);
    }
  }
  return adj;
}

// DFS 3-colour cycle detection. Time: O(V + E)
function hasCycle(adj, nodes) {
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const colour = {};
  for (const n of nodes) colour[n] = WHITE;
  function visit(u) {
    colour[u] = GRAY;
    for (const v of adj[u] ?? []) {
      if (colour[v] === GRAY) return true;
      if (colour[v] === WHITE && visit(v)) return true;
    }
    colour[u] = BLACK;
    return false;
  }
  for (const n of nodes) {
    if (colour[n] === WHITE && visit(n)) return true;
  }
  return false;
}

/** Registers 3 Workspace (team) API route(s) on `router` (original relative order). */
export function register(router) {
  // ── GET /api/teams/:teamId/dependency-graph ───────────────────────────────────  
  // Full DFS + BFS + Topological Sort over the task dependency DAG.  
  // Powers the DependencyGraphPanel visualization. Time: O(V + E)  
  router.get("/teams/:teamId/dependency-graph", requireAuth, async (req, res) => {  
    try {  
      const [tasks, team] = await Promise.all([  
        Task.find({ teamId: req.params.teamId }).lean(),  
        Team.findById(req.params.teamId).lean(),  
      ]);  
      const memberName = Object.fromEntries((team?.members ?? []).map((m) => [m.userId.toString(), m.name]));  
    
      const { adjList, inDegree, selfLoops, missingRefs } = buildGraph(tasks);  
      const dfsResult  = dfs(adjList);  
      const bfsResult  = bfs(adjList, inDegree);        // reachability / shortest-hop levels  
      const topoResult = topoSortGraph(adjList, inDegree, { selfLoops });  
      // Phase 3 (D-25): dependency-safe execution waves (longest prerequisite depth).  
      const wavesResult = executionWaves(adjList, inDegree, { selfLoops });  
    
      const nodes = tasks.map((t) => ({  
        id            : t._id.toString(),  
        title         : t.title,  
        status        : t.status,  
        priority      : t.priorityScore ?? 0,  
        priorityLabel : t.priorityLabel ?? null,  
        estimatedHours: t.estimatedHours ?? 0,  
        assignee      : t.assignedTo ? (memberName[t.assignedTo.toString()] ?? "Member") : null,  
        dueDate       : t.dueDate ?? t.deadline ?? null,  
        dependencies  : (t.dependencies ?? []).map((d) => d.toString()),  
      }));  
      const edges = buildEdgeList(tasks);  
    
      res.json({  
        nodes, edges, dfsResult, bfsResult, topoResult,  
        wavesResult: { valid: wavesResult.valid, waves: wavesResult.waves, levels: wavesResult.levels, cycles: wavesResult.cycles ?? [] },  
        graphConvention: "A → B means task A must finish before task B can execute.",  
        graphDiagnostics: { selfLoops, missingRefs: missingRefs.length },
        // Phase 5.1: derived dependency counts are eventually consistent across instances.
        graphConsistency: await getGraphConsistency(req.params.teamId).catch(() => ({ consistent: null })),  
      });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/dependencyRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/teams/:teamId/tasks/:taskId/dependencies ────────────────────────  
  // Add a dependency edge. Runs DFS cycle check before persisting.  
  // Time: O(V + E)  
  router.post("/teams/:teamId/tasks/:taskId/dependencies", requireAuth, async (req, res) => {  
    try {  
      const { teamId, taskId } = req.params;  
      const { dependsOn }      = req.body;  
      if (!dependsOn) return res.status(400).json({ error: "dependsOn required" });  
      if (taskId === dependsOn) return res.status(400).json({ error: "self_dependency_not_allowed" });  
    
      const tasks = await Task.find({ teamId }).lean();  
      if (!tasks.length) return res.status(404).json({ error: "team_not_found" });  
    
      const target = tasks.find((t) => t._id.toString() === taskId);  
      if (!target) return res.status(404).json({ error: "task_not_found" });  
      const dep    = tasks.find((t) => t._id.toString() === dependsOn);  
      if (!dep)    return res.status(404).json({ error: "dependency_task_not_found" });  
    
      if (target.dependencies?.some((d) => d.toString() === dependsOn))  
        return res.status(409).json({ error: "dependency_already_exists" });  
    
      const adj = buildAdjacencyList(tasks);  
      adj[dependsOn] = adj[dependsOn] ?? [];  
      adj[dependsOn].push(taskId);  
    
      if (hasCycle(adj, tasks.map((t) => t._id.toString())))  
        return res.status(422).json({ error: "cycle_detected", message: "Adding this dependency would create a circular chain." });  
    
      // Both ends were verified above to belong to this team (no cross-workspace edges).  
      await Task.updateOne({ _id: taskId, teamId }, { $addToSet: { dependencies: dependsOn } });  
    
      const updated = await Task.find({ teamId }).lean();  
      const order   = topologicalSort(updated);  
      const bulk    = order.map((id, idx) => ({  
        updateOne: { filter: { _id: id }, update: { $set: { topoOrder: idx } } },  
      }));  
      if (bulk.length) await Task.bulkWrite(bulk);  
    
      const result = await Task.find({ teamId }).sort({ topoOrder: 1 }).lean();  
      res.json({ executionOrder: result });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/dependencyRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── DELETE /api/teams/:teamId/tasks/:taskId/dependencies/:depId ───────────────  
  router.delete("/teams/:teamId/tasks/:taskId/dependencies/:depId", requireAuth, async (req, res) => {  
    try {  
      const { teamId, taskId, depId } = req.params;  
      if (!isValidId(taskId) || !isValidId(depId)) return res.status(400).json({ error: "Invalid task ID." });  
      const upd = await Task.updateOne({ _id: taskId, teamId }, { $pull: { dependencies: depId } });  
      if (!upd.matchedCount) return res.status(404).json({ error: "task_not_found" });  
      const tasks = await Task.find({ teamId }).lean();  
      const order = topologicalSort(tasks);  
      const bulk  = order.map((id, idx) => ({  
        updateOne: { filter: { _id: id }, update: { $set: { topoOrder: idx } } },  
      }));  
      if (bulk.length) await Task.bulkWrite(bulk);  
      const result = await Task.find({ teamId }).sort({ topoOrder: 1 }).lean();  
      res.json({ executionOrder: result });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/dependencyRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });
}
