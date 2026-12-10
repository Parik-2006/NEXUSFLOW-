/**
 * routes/teams/planningRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/teams.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Team from "../../models/Team.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import User from "../../models/User.js";
import { requireAuth } from "../../auth.js";
import { greedySortTasks, computePriorityScore } from "../../algorithms/greedyScheduler.js";
import { assignTasksToMembers } from "../../algorithms/branchAndBound.js";
import { solveKnapsack } from "../../algorithms/knapsack.js";
import { getWaterfallPhaseStates } from "../../services/phaseGateService.js";
import { buildCompactProjectContext } from "../../utils/projectContextBuilder.js";
import { evaluateDecision, listDecisionTypes } from "../../algorithms/decisionEngine.js";
import { generateProjectGuidance } from "../../algorithms/projectGuidanceEngine.js";
import { callOmniRouteStructured } from "./shared.js";
import { logger } from "../../utils/logger.js";

// Knapsack safety: cap sprint capacity so the DP table (W = hours × 10) cannot
// blow up memory. 200h → capacity 2000 columns, comfortably bounded.
const MAX_SPRINT_HOURS = 200;

/** Registers 5 Workspace (team) API route(s) on `router` (original relative order). */
export function register(router) {
  // ── POST /api/teams/:teamId/decide ────────────────────────────────────────────  
  // Phase 5: Decision & Recommendation Engine  
  //  
  // Centralized decision endpoint that evaluates options using existing DAA  
  // algorithms (Greedy, Knapsack, Branch & Bound, Merge Sort, Topo Sort).  
  // AI (free providers via OmniRoute) is ONLY called for qualitative text explanation — it does NOT  
  // calculate any scores. All numerical scores are deterministic.  
  //  
  // Decision Types:  
  //   task-priority → greedySortTasks() + computePriorityScore()  
  //   sprint        → knapsackSprint() via computeRecommendation()  
  //   assignment    → assignTasksToMembers() via Branch & Bound  
  //   technology    → weighted factor scoring + Merge Sort ranking  
  //  
  // Body: { decisionType, question?, options?, preferences? }  
  // Response: { success, decision: { recommendation, alternatives, factors, matrix,  
  //              tradeoffs, risks, reason, nextAction, confidence, daaAlgorithmsUsed } }  
  router.post("/teams/:teamId/decide", requireAuth, async (req, res) => {  
    const TIMEOUT_MS = 12000;  
    let timedOut = false;
    const aiOutcome = {}; // receives the reason when the optional AI layer gives no answer  
    const timer = setTimeout(() => {  
      timedOut = true;  
      if (!res.headersSent) {  
        res.status(504).json({  
          success: false,  
          error: "Decision engine timed out. Try again or simplify the request.",  
        });  
      }  
    }, TIMEOUT_MS);  
    
    try {  
      const { teamId } = req.params;  
      const {  
        decisionType,  
        question = "",  
        options = [],  
        preferences = {},  
      } = req.body ?? {};  
    
      // ── Validate inputs ────────────────────────────────────────────────────  
      if (!decisionType) {  
        clearTimeout(timer);  
        return res.status(400).json({  
          success: false,  
          error: `decisionType is required. Valid types: ${listDecisionTypes().map((t) => t.key).join(", ")}.`,  
        });  
      }  
    
      // ── Build compact project context (existing utility) ───────────────────  
      let ctx;  
      try {  
        ctx = await buildCompactProjectContext(teamId);  
      } catch (ctxErr) {  
        clearTimeout(timer);  
        return res.status(404).json({ success: false, error: ctxErr.message === "team_not_found" ? "Team not found." : ctxErr.message });  
      }  
    
      // ── Load tasks + members for DAA algorithms ────────────────────────────  
      const [allTasks, team] = await Promise.all([  
        Task.find({ teamId }).lean(),  
        Team.findById(teamId).lean(),  
      ]);  
      const members = team?.members ?? [];  
    
      // Attach sprint capacity from team settings if not in preferences  
      if (!preferences.capacity && team?.settings?.sprintCapacity) {  
        preferences.capacity = team.settings.sprintCapacity;  
      }  
    
      // ── Build TaskPriorityEngine context ───────────────────────────────────  
      // Derive riskTaskIds from open risk fingerprints that embed task IDs.  
      const Risk = (await import("../../models/Risk.js")).default;  
      const openRisks = await Risk.find({ teamId, status: "open" }).lean();  
      const riskTaskIds = new Set();  
      for (const r of openRisks) {  
        const fp = r.fingerprint || "";  
        const m = fp.match(/^(overdue|blocked|cascade|unassigned):([a-f\d]{24})$/i);  
        if (m) riskTaskIds.add(m[2]);  
      }  
    
      // Build teamSkills from member skill profiles  
      const teamSkills = {};  
      for (const m of members) {  
        const uid = String(m.userId?._id || m.userId || "");  
        if (!uid) continue;  
        const profile = m.skills || {};  
        const skillMap = {};  
        for (const [key, val] of Object.entries(profile)) {  
          if (typeof val === "number" && val > 0) skillMap[key] = val;  
        }  
        if (Object.keys(skillMap).length > 0) teamSkills[uid] = skillMap;  
      }  
    
      // Build memberWorkload from member capacity and assignedLoad  
      const memberWorkload = {};  
      for (const m of members) {  
        const uid = String(m.userId?._id || m.userId || "");  
        if (!uid) continue;  
        memberWorkload[uid] = {  
          load: Number(m.assignedLoad || 0),  
          capacity: Number(m.capacity || 40),  
        };  
      }  
    
      // Phase 3 (D-23): methodology hard constraints for the eligibility layer.  
      // Waterfall: tasks outside the active phase are not executable regardless  
      // of score. (Unfinished prerequisites are always derived from allTasks.)  
      let waterfallPhase;  
      if (String(team?.methodology || "").toUpperCase() === "WATERFALL" && team?.activeProjectId) {  
        const wf = await getWaterfallPhaseStates(team.activeProjectId, team._id).catch(() => null);  
        waterfallPhase = wf?.currentPhase || undefined;  
      }  
    
      // Phase 4 (15.1): Kanban mandatory ("hard") WIP limit → new work is not  
      // executable while the pull column is saturated (priority ≠ permission).  
      let wipBlocked = false;  
      let wipConstraint = null;  
      if (String(team?.methodology || "").toUpperCase() === "KANBAN" && team?.activeProjectId) {  
        const proj = await Project.findById(team.activeProjectId).select("kanbanConfig").lean().catch(() => null);  
        if (proj) {  
          const { wipPullConstraint } = await import("../../services/kanbanWipService.js");  
          wipConstraint = wipPullConstraint(proj, allTasks.filter((t) => String(t.projectId || "") === String(team.activeProjectId)));  
          wipBlocked = wipConstraint.blocked;  
        }  
      }  
    
      const priorityContext = {  
        riskTaskIds: riskTaskIds.size > 0 ? riskTaskIds : undefined,  
        teamSkills: Object.keys(teamSkills).length > 0 ? teamSkills : undefined,  
        memberWorkload,  
        waterfallPhase,  
        wipBlocked,  
      };  
    
      // ── Deterministic engine evaluation ───────────────────────────────────  
      // This runs BEFORE the AI call so the page can degrade gracefully  
      // if no free AI provider answers.  
      const engineResult = evaluateDecision({  
        decisionType,  
        question,  
        options: Array.isArray(options) ? options : [],  
        preferences,  
        ctx,  
        tasks: allTasks,  
        members,  
        aiQualitative: null, // filled in below if a free AI provider answers  
        priorityContext,  
      });  
    
      if (engineResult.error) {  
        clearTimeout(timer);  
        return res.status(400).json({ success: false, error: engineResult.error });  
      }  
    
      // ── AI qualitative layer (optional — only for explanation text) ────────  
      // AI DOES NOT override scores. It only provides:  
      //   - reason (natural-language explanation)  
      //   - nextAction  
      //   - tradeoff prose per option  
      //   - risk narrative  
      // If AI fails, the deterministic result stands as-is.  
      if (decisionType === "technology" && options.length > 0) {  
        try {  
          const systemPrompt = `You are a project advisor for NEXUSFLOW, a student project management tool.  
  Your role is to EXPLAIN a decision recommendation — you do NOT calculate scores (those are deterministic).  
    
  Project: "${ctx.projectTitle}" (${ctx.domain})  
  Description: ${ctx.projectDescription ? ctx.projectDescription.slice(0, 200) : "(none provided)"}  
  Team size: ${members.length} members  
  Existing tasks: ${ctx.taskCount}  
    
  Decision: ${question || `Which option best fits this project?`}  
  Options being compared: ${options.join(" vs ")}  
  Deterministic scores: ${engineResult.alternatives  
    ? [engineResult.recommendation?.option, ...engineResult.alternatives.map((a) => a.option)]  
        .map((o, i) => `${o}: ${i === 0 ? engineResult.recommendation?.score : engineResult.alternatives?.[i - 1]?.score}`)  
        .join(", ")  
    : "N/A"}  
    
  Return a JSON object:  
  {  
    "reason": "2-3 sentence explanation of WHY the top option was recommended. Mention the project domain. Do NOT invent capabilities or benchmarks. If unsure, say 'Needs verification'.",  
    "nextAction": "One concrete next step the team should take.",  
    "tradeoffs": {  
      "<OptionName>": { "pros": ["benefit1", "benefit2"], "cons": ["concern1"] }  
    },  
    "risks": [  
      { "option": "<OptionName>", "risk": "specific risk", "severity": "low|medium|high", "mitigation": "mitigation step" }  
    ],  
    "alternativeReasons": {  
      "<AlternativeOptionName>": "One sentence about when this alternative makes sense."  
    }  
  }`;  
    
            const aiResult = await callOmniRouteStructured(  
              systemPrompt,  
              `Explain the decision recommendation for the technology choice.`, undefined, aiOutcome  
            );  
    
            if (aiResult) {  
              const aiQualitative = aiResult;  
              if (!timedOut) {  
                const enrichedResult = evaluateDecision({  
                  decisionType, question,  
                  options: Array.isArray(options) ? options : [],  
                  preferences, ctx, tasks: allTasks, members,  
                  aiQualitative,  
                  priorityContext,  
                });  
                if (!enrichedResult.error) {  
                  clearTimeout(timer);  
                  if (!res.headersSent) {  
                    return res.json({  
                      success: true,  
                      decision: { ...enrichedResult, aiEnhanced: true },  
                    });  
                  }  
                  return;  
                }  
              }  
            }  
        } catch (aiErr) {  
          // AI failure is non-fatal — deterministic result stands  
          console.warn("[decide] AI qualitative layer unavailable:", aiErr.message);  
        }  
      }  
    
      // ── Return deterministic result (AI unavailable or not needed) ─────────  
      clearTimeout(timer);  
      if (!res.headersSent) {  
        res.json({  
          success: true,  
          decision: { ...engineResult, aiEnhanced: false, aiUnavailableReason: aiOutcome.reason ?? null },  
        });  
      }  
    } catch (e) {  
      clearTimeout(timer);  
      console.error("[decide] error:", e.message);  
      if (!res.headersSent) {  
        res.status(500).json({ success: false, error: "Internal server error.", code: "INTERNAL_ERROR" });  
      }  
    }  
  });

  // ── GET /api/teams/:teamId/decide/types ───────────────────────────────────────  
  // Returns metadata about supported decision types for UI rendering.  
  router.get("/teams/:teamId/decide/types", requireAuth, (_req, res) => {  
    res.json({ types: listDecisionTypes() });  
  });

  // ── POST /api/teams/:teamId/project-guidance ─────────────────────────────────  
  // Phase 6: Student Project Guidance & Project Copilot  
  //  
  // Centralized guidance endpoint answering:  
  // "I have this project idea. What exactly do I need to do?"  
  //  
  // Combines deterministic domain inference, hardware & AI/ML detection,  
  // TopoSort phase dependency ordering, 0/1 Knapsack Hackathon Mode slicing,  
  // team skill gap analysis, explainable readiness score, and next action advice.  
  //  
  // AI (free providers via OmniRoute) only provides qualitative semantic summaries; all scores,  
  // algorithms, and optimization remain deterministic.  
  router.post("/teams/:teamId/project-guidance", requireAuth, async (req, res) => {  
    const TIMEOUT_MS = 12000;  
    let timedOut = false;
    const aiOutcome = {}; // receives the reason when the optional AI layer gives no answer  
    const timer = setTimeout(() => {  
      timedOut = true;  
      if (!res.headersSent) {  
        res.status(504).json({  
          success: false,  
          error: "Project guidance engine timed out. Try again or check server logs.",  
        });  
      }  
    }, TIMEOUT_MS);  
    
    try {  
      const { teamId } = req.params;  
      const { hackathonHours = 24 } = req.body ?? {};  
    
      // 1. Build compact project context  
      let ctx;  
      try {  
        ctx = await buildCompactProjectContext(teamId);  
      } catch (ctxErr) {  
        clearTimeout(timer);  
        return res.status(404).json({  
          success: false,  
          error: ctxErr.message === "team_not_found" ? "Team not found." : ctxErr.message,  
        });  
      }  
    
      // 2. Fetch tasks and team members  
      const [allTasks, team] = await Promise.all([  
        Task.find({ teamId }).lean(),  
        Team.findById(teamId).lean(),  
      ]);  
      const members = team?.members ?? [];  
    
      // 3. Generate deterministic guidance baseline  
      const baselineGuidance = generateProjectGuidance({  
        ctx,  
        tasks: allTasks,  
        members,  
        hackathonHours: Number(hackathonHours) || 24,  
        aiNarrative: null,  
      });  
    
      // 4. Optional AI Qualitative Enrichment (OmniRoute $0)  
      if (ctx.projectTitle) {  
        try {  
          const systemPrompt = `You are a Project Advisor in NEXUSFLOW helping a student understand their project.  
  Project Title: "${ctx.projectTitle}"  
  Description: ${ctx.projectDescription || "(none provided)"}  
  Domain: ${ctx.domain}  
    
  Provide a concise JSON object summarizing project understanding:  
  {  
    "summary": "One or two clear sentences describing what this project is and its purpose.",  
    "problemStatement": "One sentence stating the exact problem this project solves.",  
    "targetUsers": ["User group 1", "User group 2"]  
  }  
  Do NOT invent fake features or mention technologies not relevant to this project. Return ONLY valid JSON.`;  
    
          const aiResult = await callOmniRouteStructured(  
            systemPrompt,  
            `Explain the project scope and problem for: ${ctx.projectTitle}`,  
            8000, aiOutcome  
          );  
    
          if (aiResult && !timedOut) {  
            const aiNarrative = aiResult;  
            const enriched = generateProjectGuidance({  
              ctx,  
              tasks: allTasks,  
              members,  
              hackathonHours: Number(hackathonHours) || 24,  
              aiNarrative,  
            });  
    
            clearTimeout(timer);  
            if (!res.headersSent) {  
              return res.json({  
                success: true,  
                guidance: { ...enriched, aiEnhanced: true },  
              });  
            }  
            return;  
          }  
        } catch (aiErr) {  
          console.warn("[project-guidance] AI qualitative layer skipped/failed:", aiErr.message);  
        }  
      }  
    
      // 5. Return deterministic guidance if AI unavailable or completed  
      clearTimeout(timer);  
      if (!res.headersSent) {  
        res.json({  
          success: true,  
          guidance: { ...baselineGuidance, aiEnhanced: false, aiUnavailableReason: aiOutcome.reason ?? null },  
        });  
      }  
    } catch (err) {  
      clearTimeout(timer);  
      console.error("[project-guidance] Error:", err.message);  
      if (!res.headersSent) {  
        res.status(500).json({ success: false, error: "Internal server error.", code: "INTERNAL_ERROR" });  
      }  
    }  
  });

  // ── POST /api/teams/:teamId/sprint-optimize ───────────────────────────────────  
  // 0/1 Knapsack Sprint Optimizer. Body: { sprintHours: number }  
  // Time: O(n * W)  Space: O(n * W)  
  //  
  // SAFETY: the DP table is (n+1) × (W+1) with W = sprintHours × SCALE. To keep  
  // the table bounded we clamp sprintHours to MAX_SPRINT_HOURS and report a  
  // `warning` so the UI can tell the user the value was capped.  
  router.post("/teams/:teamId/sprint-optimize", requireAuth, async (req, res) => {  
    try {  
      let { sprintHours } = req.body;  
      if (!sprintHours || typeof sprintHours !== "number" || !Number.isFinite(sprintHours) || sprintHours <= 0)  
        return res.status(400).json({ error: "sprintHours must be a positive number." });  
    
      let capacityWarning = null;  
      if (sprintHours > MAX_SPRINT_HOURS) {  
        capacityWarning = `Capacity capped at ${MAX_SPRINT_HOURS}h (requested ${sprintHours}h) to keep the Knapsack DP table within safe memory limits.`;  
        sprintHours = MAX_SPRINT_HOURS;  
      }  
    
      // Fetch ALL backlog tasks (every status) so we can explain — per task — why it  
      // is or isn't a Knapsack candidate, instead of silently filtering in the query.  
      const allTasks = await Task.find({ teamId: req.params.teamId })  
        .select("title status estimatedHours businessValue dependencies")  
        .lean();  
      const statusById = new Map(allTasks.map((t) => [String(t._id), t.status]));  
    
      // ── Eligibility classification (with human-readable reasons) ──────────────  
      // A task is a Knapsack candidate iff: status==="todo" AND estimatedHours>0  
      // AND businessValue>0. Anything else is reported with the exact reason.  
      const eligible = [];  
      const ineligible = [];  
      for (const t of allTasks) {  
        const reasons = [];  
        if (t.status === "done")        reasons.push("Already completed");  
        else if (t.status === "in_progress") reasons.push("In progress (only backlog/To-Do tasks are planned)");  
        if (!(t.estimatedHours > 0))    reasons.push("Missing estimated hours (weight)");  
        if (!(t.businessValue > 0))     reasons.push("Missing business value");  
        // Phase 3: dependency readiness — knapsack optimises only over tasks whose  
        // prerequisites are complete (this is NOT a precedence-constrained knapsack).  
        const openPrereqs = [...new Set((t.dependencies ?? []).map(String))]  
          .filter((d) => d !== String(t._id) && statusById.has(d) && statusById.get(d) !== "done");  
        if (t.status === "todo" && openPrereqs.length) reasons.push(`Waiting on ${openPrereqs.length} unfinished prerequisite task${openPrereqs.length !== 1 ? "s" : ""}`);  
    
        if (reasons.length === 0) eligible.push(t);  
        else ineligible.push({  
          _id: String(t._id), title: t.title, status: t.status,  
          estimatedHours: t.estimatedHours ?? null, businessValue: t.businessValue ?? null,  
          reason: reasons.join(" · "),  
        });  
      }  
    
      if (eligible.length === 0)  
        return res.json({  
          selectedTasks: [], eligible: [], ineligible,  
          totalValue: 0, totalHours: 0, sprintCapacity: sprintHours,  
          utilizationPct: 0, algorithm: "0/1 Knapsack (bottom-up DP)",  
          warning: capacityWarning,  
          message: allTasks.length === 0  
            ? "No tasks yet. Add backlog tasks with estimated hours and business value."  
            : "No eligible tasks. Each task below needs status To-Do plus estimated hours and business value.",  
        });  
    
      // ── 0/1 Knapsack (canonical exact solver, Phase 3 D-26) ─────────────────  
      // Effort is discretised to 0.01 h: task hours rounded UP, capacity rounded  
      // DOWN, so the selected total never exceeds the requested capacity.  
      const knap = solveKnapsack(  
        eligible.map((t) => ({ id: String(t._id), effort: t.estimatedHours, value: t.businessValue })),  
        sprintHours  
      );  
      const selectedIds = new Set(knap.selectedIds);  
      const capacityUnits = knap.capacityUnits;  
      const unitsById = new Map(knap.candidates.map((c) => [c.id, c.units]));  
    
      const selectedTasks = [];  
      const eligibleReport = eligible.map((t) => {  
        const picked = selectedIds.has(String(t._id));  
        const ratio  = +(t.businessValue / t.estimatedHours).toFixed(2);  
        const row = {  
          _id: String(t._id), title: t.title, status: t.status,  
          estimatedHours: t.estimatedHours, businessValue: t.businessValue,  
          ratio, selected: picked,  
          reason: picked  
            ? `Selected — value ${t.businessValue} for ${t.estimatedHours}h (ratio ${ratio}) is part of the ${knap.exact ? "optimal" : "approximate"} subset`  
            : ((unitsById.get(String(t._id)) ?? 0) > capacityUnits  
                ? `Not selected — ${t.estimatedHours}h alone exceeds the ${sprintHours}h capacity`  
                : `Not selected — a higher-value combination used the remaining capacity`),  
        };  
        if (picked) selectedTasks.push(t);  
        return row;  
      });  
    
      const totalHours = selectedTasks.reduce((s, t) => s + t.estimatedHours, 0);  
    
      res.json({  
        selectedTasks,  
        eligible      : eligibleReport,  
        ineligible,  
        totalValue    : knap.totalValue,  
        totalHours    : Math.round(totalHours * 100) / 100,  
        exact         : knap.exact,  
        optimality    : knap.exact ? "exact optimum (0/1 Knapsack DP)" : "approximate — workload limit exceeded (≥ 50% of optimum guaranteed)",  
        effortUnit    : "0.01 h (task effort rounded up, capacity rounded down)",  
        dpCells       : knap.meta.cells,  
        totalEligible : eligible.length,  
        sprintCapacity: sprintHours,  
        utilizationPct: Math.round((totalHours / sprintHours) * 100),  
        algorithm     : knap.meta.algorithm,  
        complexity    : { time: "O(n * W)", space: "O(W) + O(n * W) bits", W: knap.capacityUnits },  
        warning       : capacityWarning,  
      });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/planningRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  // ── POST /api/teams/:teamId/assign ────────────────────────────────────────────  
  // Branch & Bound: optimal task-member assignment.  
  // Body: { taskIds?: string[], persist?: boolean }  
  router.post("/teams/:teamId/assign", requireAuth, async (req, res) => {  
    try {  
      const { teamId }                  = req.params;  
      const { taskIds, persist = true } = req.body ?? {};  
    
      const team = await Team.findById(teamId).lean();  
      if (!team) return res.status(404).json({ error: "Team not found." });  
      const members = team.members ?? [];  
      if (!members.length) return res.status(400).json({ error: "Team has no members with skill profiles." });  
    
      // B&B needs differentiated skills; a uniform default matrix is meaningless.  
      const hasSkillData = members.some((m) => Object.values(m.skills ?? {}).some((v) => v !== 5));  
      if (!hasSkillData)  
        return res.status(409).json({ error: "Assignment engine requires skill profiles. Set member skills (not all default 5) so Branch & Bound can compute a cost matrix." });  
    
      const taskQuery = { $or: [{ teamId }, { projectId: team.activeProjectId }], status: { $ne: "done" } };  
      if (Array.isArray(taskIds) && taskIds.length > 0) {  
        taskQuery._id = { $in: taskIds };  
      }  
      let tasks = await Task.find(taskQuery).lean();  
      if (!tasks.length) return res.status(400).json({ error: "No eligible tasks." });  
    
      // Waterfall Phase Awareness: prioritize and assign active-phase work  
      const wfState = await getWaterfallPhaseStates(team.activeProjectId, teamId).catch(() => null);  
      if (wfState && !taskIds) {  
        const activeTasks = tasks.filter((t) => (t.phase || "requirements").toLowerCase() === wfState.currentPhase);  
        if (activeTasks.length > 0) {  
          tasks = activeTasks;  
        }  
      }  
    
      // Scrum Sprint Awareness: prioritize active sprint tasks if Scrum  
      const isScrumTeam = team.methodology === "SCRUM" || team.methodology === "Scrum" || team.discoverySettings?.methodology === "SCRUM";  
      if (isScrumTeam && !taskIds) {  
        const SprintModel = (await import("../../models/Sprint.js")).default;  
        const activeSprint = await SprintModel.findOne({  
          $or: [{ projectId: team.activeProjectId }, { teamId: team._id }],  
          status: "ACTIVE",  
        }).lean();  
        if (activeSprint) {  
          const sprintTasks = tasks.filter((t) => t.sprintId?.toString() === activeSprint._id.toString());  
          if (sprintTasks.length > 0) {  
            tasks = sprintTasks;  
          }  
        }  
      }  
    
      // Phase 3 (D-33): existing workload of tasks OUTSIDE this batch reduces each  
      // member's remaining hour capacity (hard constraint in the solver).  
      const batchIds = new Set(tasks.map((t) => String(t._id)));  
      const existingLoadHours = {};  
      for (const t of await Task.find({ teamId, status: { $ne: "done" }, assignedTo: { $ne: null } }).select("assignedTo estimatedHours").lean()) {  
        if (batchIds.has(String(t._id))) continue;  
        const k = String(t.assignedTo);  
        existingLoadHours[k] = (existingLoadHours[k] ?? 0) + (Number(t.estimatedHours) > 0 ? Number(t.estimatedHours) : 0);  
      }  
      const { assignments, unassigned = [], totalCost, costMatrix, meta } = assignTasksToMembers(members, tasks, { existingLoadHours });  
    
      if (persist && assignments.length) {  
        const memberMap = Object.fromEntries(members.map((m) => [m.userId.toString(), m]));  
        await Task.bulkWrite(assignments.map(({ taskId, memberId, cost }) => ({  
          updateOne: {  
            filter: { _id: taskId, teamId },  
            update: {  
              $set: {  
                assignedTo: memberId,  
                assignedName: memberMap[memberId?.toString()]?.name || "Team Member",  
                assignmentCost: cost,  
              },  
            },  
          },  
        })));  
    
        if (team.activeProjectId) {  
          try {  
            const { computeScrumHealth } = await import("../../services/scrumHealthService.js");  
            const { scanScrumRisks } = await import("../../services/scrumRiskEngine.js");  
            computeScrumHealth(team.activeProjectId).catch(() => null);  
            scanScrumRisks(team.activeProjectId).catch(() => null);  
          } catch (_) {}  
        }  
      }  
    
      const memberMap = Object.fromEntries(members.filter((m) => m.userId).map((m) => [m.userId.toString(), m]));  
      const taskMap   = Object.fromEntries(tasks.map((t)  => [t._id.toString(), t]));  
      const enriched  = assignments.map(({ taskId, memberId, cost, explanation }) => ({  
        taskId, taskTitle: taskMap[taskId]?.title ?? taskId,  
        memberId, memberName: memberMap[memberId]?.name ?? memberId, cost, explanation,  
      }));  
      const unassignedOut = unassigned.map((u) => ({ ...u, taskTitle: taskMap[u.taskId]?.title ?? u.taskId }));  
    
      res.json({ assignments: enriched, unassigned: unassignedOut, totalCost, costMatrix,  
        memberLabels: members.map((m) => m.name ?? (m.userId ? m.userId.toString() : "Member")),  
        taskLabels  : tasks.map((t) => t.title), meta });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/planningRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });
}
