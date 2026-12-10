/**
 * routes/teams/aiPlanningRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/teams.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Team from "../../models/Team.js";
import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import Notification from "../../models/Notification.js";
import { requireAuth } from "../../auth.js";
import { computePriorityScore } from "../../algorithms/greedyScheduler.js";
import { decomposeProject, extractFeatures } from "../../algorithms/projectDecomposer.js";
import { boyerMooreSearch, mergeSort } from "../../algorithms/taskOptimiser.js";
import { decomposeTasksWithContext } from "../../services/taskDecomposer.js";
import { buildCompactProjectContext } from "../../utils/projectContextBuilder.js";
import { tierFromScore, callOmniRouteStructured, createSeededTasks } from "./shared.js";
import { logger } from "../../utils/logger.js";

// ── POST /api/teams/:teamId/generate-tasks ────────────────────────────────────
// Append more AI tasks via the EXISTING decomposer (no new decomposition logic).
// Optionally targets a single phase when the prompt names one. Append-only:
// never deletes or overwrites existing tasks.
const PHASE_MATCH = [
  { re: /\b(test|qa|quality)\b/i, cat: "Testing" },
  { re: /\b(deploy|devops|ci\/?cd|release|monitor)\b/i, cat: "Deployment" },
  { re: /\b(front|ui|ux|dashboard|screen)\b/i, cat: "Frontend" },
  { re: /\b(back|api|database|server|service)\b/i, cat: "Backend" },
  { re: /\b(ai|ml|model|machine learning|prediction)\b/i, cat: "AI / ML" },
  { re: /\b(plan|requirement|scope)\b/i, cat: "Planning" },
  { re: /\b(research|feasibility)\b/i, cat: "Research" },
  { re: /\b(hardware|iot|sensor|device)\b/i, cat: "Hardware" },
  { re: /\b(integrat|realtime|notification|alert)\b/i, cat: "Integration" },
];

// ── POST /api/teams/:teamId/ai-suggest ────────────────────────────────────────
// PHASE 4 — Team-aware AI Project Assistant.
//
// Reuses existing DAA building blocks (NO new algorithms created):
//   • projectDecomposer  → deterministic project-related candidate pool
//   • computePriorityScore (Greedy) → priority scoring
//   • boyerMooreSearch   → duplicate detection against existing backlog
//   • mergeSort          → candidate ranking
//   • Topological reasoning → dependency awareness
//   • buildCompactProjectContext → lean team-aware context object
//
//   "project-plan" → Structured project plan: tech stack, research, risks, effort
//   "architecture" → Architecture-level implementation tasks
//   "research"     → Research spike tasks for the project domain
//
// Returns an autofill payload + explanation.
// Does NOT persist — the existing task:create socket / REST pipeline saves the task.
// AI calls go through OmniRoute ($0 policy enforced).

const SUBTASKS = {
  Planning:    ["Define success metrics", "Create project timeline", "Risk assessment"],
  Research:    ["Competitive analysis", "Technology spike", "Feasibility report"],
  Backend:     ["Create Express server & routing", "Design database schema", "JWT authentication", "API request validation", "Error handling & logging"],
  Frontend:    ["Build component library", "Implement primary screens", "Wire API integration", "Responsive & accessibility pass"],
  "AI / ML":   ["Collect & clean dataset", "Feature engineering", "Train baseline model", "Evaluate & tune model", "Deploy inference endpoint"],
  Hardware:    ["Wire sensors", "Flash firmware", "Calibrate readings", "Power management"],
  Integration: ["Define event contracts", "Implement realtime channel", "Notification delivery"],
  Testing:     ["Write unit tests", "Build integration test suite", "Set up CI", "Manual QA pass"],
  Deployment:  ["Containerize app", "Configure CI/CD pipeline", "Provision cloud hosting", "Monitoring & alerts"],
  Security:    ["JWT validation audit", "Input sanitization", "Role-based access control", "Penetration test checklist"],
  General:     ["Break down requirements", "Implement core logic", "Add tests", "Write documentation"],
};

// Build an autofill task payload with Greedy priorityScore + derived dates.
// AI proposes values; Greedy computePriorityScore computes the final score.
function buildTaskPayload(seed, dependentCount = 0) {
  // A task being created has no dependents yet (dependents are derived later).
  const greedy = computePriorityScore({ urgency: seed.urgency, impact: seed.impact, dependentCount });
  const dueInDays = Math.max(2, Math.round((seed.estimatedHours || 4) / 2));
  const start    = new Date();
  const due      = new Date(Date.now() + dueInDays * 86_400_000);
  const reminder = new Date(due.getTime() - 86_400_000);
  reminder.setHours(9, 0, 0, 0);
  return {
    task: {
      title:          seed.title,
      description:    seed.description || "",
      category:       seed.category,
      priorityLabel:  tierFromScore(greedy),
      urgency:        seed.urgency,
      impact:         seed.impact,
      estimatedHours: seed.estimatedHours,
      businessValue:  seed.businessValue,
      startDate:      start.toISOString(),
      dueDate:        due.toISOString(),
      reminderAt:     reminder.toISOString(),
    },
    greedy,
  };
}

// ── Build the compact system prompt shared across most modes ─────────────────
function buildBaseSystemPrompt(ctx, mode) {
  const taskLines = ctx.existingTasks.length > 0
    ? ctx.existingTasks.map((t) => `  • [${t.category}] ${t.title} (${t.status})`).join("\n")
    : "  (none yet)";
  const memberLines = ctx.members.length > 0
    ? ctx.members.map((m) => `  • ${m.name} (${m.role})`).join("\n")
    : "  (none listed)";

  return `You are an expert Technical Project Advisor embedded in NEXUSFLOW — a student hackathon project management platform.

PROJECT CONTEXT:
  Team: ${ctx.teamName}
  Project Title: ${ctx.projectTitle}
  Description: ${ctx.projectDescription || "(not provided)"}
  Domain: ${ctx.domain}
  Requires Hardware/IoT: ${ctx.needsHardware}
  Requires AI/ML: ${ctx.needsAiMl}
  Requires Realtime: ${ctx.needsRealtime}
  Existing Task Count: ${ctx.taskCount} (${ctx.doneCount} done)
  Current Categories: ${ctx.categories.join(", ") || "none"}

EXISTING BACKLOG (DO NOT DUPLICATE):
${taskLines}

TEAM MEMBERS:
${memberLines}

MODE: ${mode}

CRITICAL RULES:
1. Ground ALL suggestions specifically in this project ("${ctx.projectTitle}").
2. NEVER suggest tasks unrelated to the project domain (e.g., do not suggest payment/e-commerce tasks for an IoT irrigation project).
3. Return ONLY a valid JSON object. No prose, no markdown fences.
4. AI proposes — keep urgency/impact/estimatedHours as reasonable estimates only.`;
}

/** Registers 2 Workspace (team) API route(s) on `router` (original relative order). */
export function register(router) {
  router.post("/teams/:teamId/generate-tasks", requireAuth, async (req, res) => {  
    try {  
      const { teamId } = req.params;  
      const { prompt = "" } = req.body ?? {};  
      const team = await Team.findById(teamId).lean();  
      if (!team) return res.status(404).json({ error: "team_not_found" });  
    
      // NEXUSFLOW 2.0: If team has an active project, use project-aware task decomposition  
      if (team.activeProjectId) {  
        const match = PHASE_MATCH.find((p) => p.re.test(prompt));  
        const mode = match ? "missing_phases" : "project";  
        const result = await decomposeTasksWithContext({  
          projectId: team.activeProjectId,  
          teamId,  
          mode,  
          prompt: String(prompt).trim(),  
          phase: match?.cat,  
          user: req.user,  
        });  
        return res.json(result);  
      }  
    
      // Legacy fallback when no active project exists  
      const text = String(prompt).trim() || team.projectDescription || team.projectTitle || team.name;  
      let seeds = decomposeProject(team.projectTitle || team.name, text);  
    
      // Targeted phase generation when the prompt names a phase.  
      const match = PHASE_MATCH.find((p) => p.re.test(prompt));  
      if (match) {  
        const filtered = seeds.filter((s) => s.category === match.cat).map((s) => ({ ...s, phaseIndex: 0 }));  
        if (filtered.length) seeds = filtered;  
      }  
      if (!seeds.length) return res.json({ added: 0, tasks: [] });  
    
      const added = await createSeededTasks(teamId, seeds, team.activeProjectId);     // APPEND (no delete) + wire + topo  
      await Team.updateOne({ _id: teamId }, { $inc: { taskCount: added } });  
    
      const tasks = await Task.find({ teamId }).sort({ priorityScore: -1, createdAt: 1 }).lean();  
      res.json({ added, tasks });  
    } catch (e) {
      logger.error("http:handler_error", { at: "routes/teams/aiPlanningRoutes.js", name: e?.name, message: String(e?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  router.post("/teams/:teamId/ai-suggest", requireAuth, async (req, res) => {  
    try {  
      const { teamId } = req.params;  
      const { mode = "related", taskId } = req.body ?? {};  
    
      // --- Security: verify team exists and belongs to authenticated scope ---  
      const team = await Team.findById(teamId).lean();  
      if (!team) return res.status(404).json({ error: "team_not_found" });  
    
      // Build compact context (works without a formal Project document)  
      const ctx = await buildCompactProjectContext(teamId);  
      const tasks  = ctx._rawTasks;  
      const seeds  = decomposeProject(ctx.projectTitle, ctx.projectDescription); // deterministic base  
      const keywords = extractFeatures(`${ctx.projectTitle} ${ctx.projectDescription}`).slice(0, 6);  
      const existingCats = new Set(ctx.categories);  
    
      let chosen, missingPhase = null, dependencyReasoning = "", alternatives = [];  
      let plan = null; // only populated for project-plan mode  
    
      // ════════════════════════════════════════════════════════════════════════  
      // MODE: project-plan  (NEW in Phase 4)  
      // Returns a structured project plan + one representative task to pre-fill  
      // ════════════════════════════════════════════════════════════════════════  
      if (mode === "project-plan") {  
        let aiResult = null;  
    
        const sysPrompt = buildBaseSystemPrompt(ctx, "project-plan") + `  
    
  Return a JSON object with this exact shape:  
  {  
    "plan": {  
      "summary": "One paragraph describing the project.",  
      "domain": "Domain/category of the project",  
      "coreGoal": "The primary goal in one sentence.",  
      "technicalAreas": ["area1", "area2"],  
      "recommendations": {  
        "frontend": ["Technology / framework suggestion with brief reason"],  
        "backend":  ["Technology / framework suggestion with brief reason"],  
        "database": ["Database suggestion with brief reason"],  
        "aiMl":     ["AI/ML framework/model suggestion — only if project needs AI"],  
        "hardware": ["Hardware component suggestion — only if project needs hardware"],  
        "apis":     ["External API/service suggestion — only if relevant"],  
        "tools":    ["Dev tool/platform suggestion"]  
      },  
      "researchTopics": [  
        { "topic": "Topic title", "why": "Why the student should research this" }  
      ],  
      "risks": [  
        { "risk": "Risk description", "mitigation": "How to mitigate" }  
      ],  
      "nextSteps": ["Ordered list of immediate next actions"],  
      "estimatedEffort": "e.g. 4–6 weeks for a 2-person team",  
      "missingPhases": ["Phase names missing from the existing backlog"]  
    },  
    "task": {  
      "title": "Most important immediate task title (imperative, 3–7 words)",  
      "description": "What needs to be done and why",  
      "category": "Planning",  
      "urgency": 5,  
      "impact": 4,  
      "estimatedHours": 4,  
      "businessValue": 8,  
      "reason": "Why this is the most critical first task",  
      "dependsOn": []  
    }  
  }`;  
    
        aiResult = await callOmniRouteStructured(  
          sysPrompt,  
          `Generate a structured project plan for: "${ctx.projectTitle}" — ${ctx.projectDescription || "(no description provided)"}`  
        );  
    
        // Heuristic fallback for project-plan  
        if (!aiResult || !aiResult.plan) {  
          const missingPhasesList = [];  
          const wantedPhases = [...new Set(seeds.map((s) => s.category))];  
          for (const p of wantedPhases) {  
            if (!existingCats.has(p)) missingPhasesList.push(p);  
          }  
          aiResult = {  
            plan: {  
              summary: `${ctx.projectTitle} is a ${ctx.domain} project. ${ctx.projectDescription ? ctx.projectDescription.slice(0, 200) : ""}`,  
              domain: ctx.domain,  
              coreGoal: `Build and deploy ${ctx.projectTitle}.`,  
              technicalAreas: [...new Set(seeds.map((s) => s.category))],  
              recommendations: {  
                frontend:  ["React / React Native — component-based UI"],  
                backend:   ["Node.js + Express — familiar JS stack"],  
                database:  ["MongoDB — flexible schema for rapid iteration"],  
                aiMl:      ctx.needsAiMl  ? ["scikit-learn / TensorFlow Lite — lightweight inference"] : [],  
                hardware:  ctx.needsHardware ? ["ESP32 — WiFi-capable microcontroller for IoT"] : [],  
                apis:      [],  
                tools:     ["Git + GitHub — version control", "Postman — API testing"],  
              },  
              researchTopics: [  
                { topic: `${ctx.domain} architecture patterns`, why: "Understand best practices before coding" },  
                { topic: "MVP scoping for hackathon projects", why: "Focus on core features under time pressure" },  
              ],  
              risks: [  
                { risk: "Scope creep", mitigation: "Define MVP features and freeze scope early" },  
                { risk: "Integration failures between components", mitigation: "Test interfaces incrementally" },  
              ],  
              nextSteps: [  
                "Finalize project requirements and technology decisions",  
                "Set up development environment and repository",  
                "Build the core backend API first",  
                "Iterate on frontend once data layer is stable",  
              ],  
              estimatedEffort: "4–6 weeks for a 2–3 person team",  
              missingPhases: missingPhasesList,  
            },  
            task: {  
              title: seeds[0]?.title || "Define Project Requirements & Architecture",  
              description: seeds[0]?.description || "Establish technical specifications before implementation begins.",  
              category: seeds[0]?.category || "Planning",  
              urgency: 5, impact: 4, estimatedHours: 4, businessValue: 8,  
              reason: "Planning tasks must be completed before any implementation begins.",  
              dependsOn: [],  
            },  
          };  
        }  
    
        plan = aiResult.plan;  
        const taskSeed = aiResult.task || seeds[0] || { title: "Define Project Requirements", category: "Planning", urgency: 4, impact: 4, estimatedHours: 4, businessValue: 8 };  
        chosen = buildTaskPayload(taskSeed, 0);  
        // Merge AI reason into the task description  
        if (aiResult.task?.reason && !chosen.task.description) {  
          chosen.task.description = aiResult.task.reason;  
        }  
        dependencyReasoning = aiResult.task?.reason || "Foundation task for the project.";  
        alternatives = (plan.nextSteps || []).slice(0, 3);  
        missingPhase = (plan.missingPhases || [])[0] || null;  
      }  
    
      // ════════════════════════════════════════════════════════════════════════  
      // MODE: missing-phase  
      // ════════════════════════════════════════════════════════════════════════  
      else if (mode === "missing-phase") {  
        let aiResult = null;  
    
        const sysPrompt = buildBaseSystemPrompt(ctx, "missing-phase") + `  
    
  Analyze the existing backlog and identify the MOST IMPORTANT missing project phase.  
    
  Return a JSON object:  
  {  
    "missingPhase": "Phase name (e.g. Testing, Deployment, AI / ML, Hardware)",  
    "why": "One sentence explaining why this phase is critical for the project.",  
    "task": {  
      "title": "First task for the missing phase (imperative, 3–7 words)",  
      "description": "What needs to be done in this task",  
      "category": "<same as missingPhase>",  
      "urgency": 3,  
      "impact": 4,  
      "estimatedHours": 5,  
      "businessValue": 8,  
      "reason": "Why this task addresses the gap",  
      "dependsOn": ["Title of an existing task this depends on, if any"]  
    },  
    "alternatives": ["Other task titles for this phase"]  
  }`;  
    
        aiResult = await callOmniRouteStructured(  
          sysPrompt,  
          `Identify missing phase for "${ctx.projectTitle}". Current categories: ${ctx.categories.join(", ") || "none"}.`  
        );  
    
        // Deterministic fallback (existing logic)  
        if (!aiResult || !aiResult.task) {  
          const wanted = [...new Set(seeds.map((s) => s.category))];  
          missingPhase = wanted.find((c) => !existingCats.has(c)) ?? null;  
          const pool  = missingPhase ? seeds.filter((s) => s.category === missingPhase) : seeds;  
          const fresh = pool.filter((s) => boyerMooreSearch(tasks, s.title).length === 0);  
          chosen = buildTaskPayload(fresh[0] ?? pool[0], 0);  
          dependencyReasoning = missingPhase  
            ? `Phase "${missingPhase}" is missing from the roadmap; it should follow the existing phases.`  
            : "All standard phases already exist — suggested the highest-value remaining task.";  
          alternatives = pool.slice(1, 4).map((s) => s.title);  
        } else {  
          missingPhase = aiResult.missingPhase || null;  
          chosen = buildTaskPayload(aiResult.task, aiResult.task.dependsOn?.length > 0 ? 1 : 0);  
          if (aiResult.task.reason) chosen.task.description = chosen.task.description || aiResult.task.reason;  
          dependencyReasoning = aiResult.why  
            ? `Phase "${missingPhase}" is missing. ${aiResult.why}`  
            : `Phase "${missingPhase}" is missing from the roadmap.`;  
          alternatives = Array.isArray(aiResult.alternatives) ? aiResult.alternatives.slice(0, 4) : [];  
        }  
      }  
    
      // ════════════════════════════════════════════════════════════════════════  
      // MODE: subtasks  
      // ════════════════════════════════════════════════════════════════════════  
      else if (mode === "subtasks") {  
        const parent = tasks.find((t) => t._id.toString() === String(taskId));  
        let aiResult = null;  
    
        if (parent) {  
          aiResult = await callOmniRouteStructured(  
            buildBaseSystemPrompt(ctx, "subtasks") + `  
    
  Break the following task into concrete, specific subtasks for this project.  
  Parent task: "${parent.title}" (Category: ${parent.category || "General"})  
    
  Return a JSON object:  
  {  
    "subtasks": [  
      {  
        "title": "Subtask title (imperative, 3–7 words)",  
        "description": "What specifically needs to happen",  
        "category": "${parent.category || "General"}",  
        "urgency": 3,  
        "impact": 4,  
        "estimatedHours": 3,  
        "businessValue": 6,  
        "reason": "Why this subtask is needed",  
        "dependsOn": ["Previous subtask title if sequential"]  
    }  
  }`  
          );  
        }  
    
        if (!aiResult || !Array.isArray(aiResult.subtasks) || aiResult.subtasks.length === 0) {  
          // Deterministic fallback using SUBTASKS map  
          const cat = parent?.category && SUBTASKS[parent.category] ? parent.category : "General";  
          const subs = SUBTASKS[cat];  
          const existingLower = tasks.map((t) => (t.title || "").toLowerCase());  
          const freshTitle = subs.find((t) => !existingLower.some((e) => e.includes(t.toLowerCase()))) ?? subs[0];  
          const seed = {  
            title:          parent ? `${parent.title}: ${freshTitle}` : freshTitle,  
            description:    `Subtask of ${parent?.title ?? "the selected task"}.`,  
            category:       cat,  
            urgency:        parent?.urgency ?? 3,  
            impact:         parent?.impact  ?? 3,  
            estimatedHours: Math.max(1, Math.round((parent?.estimatedHours ?? 4) / 2)),  
            businessValue:  parent?.businessValue ?? 6,  
          };  
          chosen = buildTaskPayload(seed, parent ? 1 : 0);  
          dependencyReasoning = parent  
            ? `Subtask of "${parent.title}" — Topological Sort places it after its parent.`  
            : "Standalone subtask.";  
          alternatives = subs.slice(1, 5).map((t) => (parent ? `${parent.title}: ${t}` : t));  
        } else {  
          // Pick the first fresh subtask from the AI response  
          const existingLower = tasks.map((t) => (t.title || "").toLowerCase());  
          const freshSub = aiResult.subtasks.find(  
            (s) => !existingLower.some((e) => e.includes((s.title || "").toLowerCase()))  
          ) || aiResult.subtasks[0];  
    
          const seed = {  
            title:          freshSub.title,  
            description:    freshSub.description || `Subtask of ${parent?.title}.`,  
            category:       freshSub.category || parent?.category || "General",  
            urgency:        Math.min(5, Math.max(1, Number(freshSub.urgency) || 3)),  
            impact:         Math.min(5, Math.max(1, Number(freshSub.impact)  || 3)),  
            estimatedHours: Math.max(1, Number(freshSub.estimatedHours) || 3),  
            businessValue:  Math.max(1, Number(freshSub.businessValue)   || 6),  
          };  
          chosen = buildTaskPayload(seed, (freshSub.dependsOn?.length || 0) > 0 ? 1 : 0);  
          if (freshSub.reason) chosen.task.description = chosen.task.description || freshSub.reason;  
          dependencyReasoning = parent  
            ? `Subtask of "${parent.title}" (${ctx.projectTitle}) — Topological Sort places it after its parent.`  
            : "Subtask suggested for this project.";  
          alternatives = aiResult.subtasks.slice(1, 5).map((s) => s.title).filter(Boolean);  
        }  
      }  
    
      // ════════════════════════════════════════════════════════════════════════  
      // MODE: related  (default)  
      // ════════════════════════════════════════════════════════════════════════  
      else {  
        let aiResult = null;  
    
        const sysPrompt = buildBaseSystemPrompt(ctx, "related") + `  
    
  Suggest ONE new task that is genuinely related to this specific project and not already in the backlog.  
    
  Return a JSON object:  
  {  
    "task": {  
      "title": "Task title (imperative, 3–7 words)",  
      "description": "What needs to be done and why — specific to this project",  
      "category": "Backend|Frontend|Planning|Research|Hardware|AI / ML|Integration|Testing|Deployment|Security",  
      "urgency": 3,  
      "impact": 4,  
      "estimatedHours": 5,  
      "businessValue": 8,  
      "reason": "Why this task is important for THIS specific project",  
      "dependsOn": ["Existing task title this depends on, if applicable"]  
    },  
    "alternatives": ["Other possible related task titles"]  
  }`;  
    
        aiResult = await callOmniRouteStructured(  
          sysPrompt,  
          `Suggest a related task for "${ctx.projectTitle}" (${ctx.domain}). Existing: ${ctx.existingTasks.slice(0, 10).map((t) => t.title).join(", ")}.`  
        );  
    
        if (!aiResult || !aiResult.task) {  
          // Deterministic fallback: Boyer-Moore dedup + Merge Sort ranking  
          const fresh  = seeds.filter((s) => boyerMooreSearch(tasks, s.title).length === 0);  
          const pool   = fresh.length ? fresh : seeds;  
          const ranked = mergeSort(pool.map((s) => ({  
            ...s, status: "todo", effort: s.estimatedHours,  
            priority: computePriorityScore({ urgency: s.urgency, impact: s.impact, dependentCount: 0 }),  
          })));  
          const pick = ranked[0];  
          chosen = buildTaskPayload(pick, 0);  
          dependencyReasoning = (pick.phaseIndex ?? 0) > 0  
            ? `Belongs to the "${pick.category}" phase, which usually follows earlier phases.`  
            : `Independent ${pick.category} task — no prerequisites.`;  
          alternatives = ranked.slice(1, 4).map((s) => s.title);  
        } else {  
          // Validate AI suggestion against existing backlog using Boyer-Moore  
          const bmHit = boyerMooreSearch(tasks, aiResult.task.title);  
          const seed  = bmHit.length > 0  
            ? // Duplicate detected — fall back to deterministic result  
              (() => { const r = mergeSort(seeds.filter((s) => boyerMooreSearch(tasks, s.title).length === 0)); return r[0] || seeds[0]; })()  
            : {  
                title:          aiResult.task.title,  
                description:    aiResult.task.description || "",  
                category:       aiResult.task.category    || "General",  
                urgency:        Math.min(5, Math.max(1, Number(aiResult.task.urgency)        || 3)),  
                impact:         Math.min(5, Math.max(1, Number(aiResult.task.impact)         || 3)),  
                estimatedHours: Math.max(1,              Number(aiResult.task.estimatedHours) || 5),  
                businessValue:  Math.max(1,              Number(aiResult.task.businessValue)  || 8),  
              };  
    
          chosen = buildTaskPayload(seed, (aiResult.task.dependsOn?.length || 0) > 0 ? 1 : 0);  
          if (aiResult.task.reason) chosen.task.description = chosen.task.description || aiResult.task.reason;  
          dependencyReasoning = aiResult.task.reason  
            ? `${aiResult.task.reason}${aiResult.task.dependsOn?.length ? " Depends on: " + aiResult.task.dependsOn.join(", ") + "." : ""}`  
            : `Related ${chosen.task.category} task for ${ctx.projectTitle}.`;  
          alternatives = Array.isArray(aiResult.alternatives) ? aiResult.alternatives.slice(0, 4) : [];  
        }  
      }  
    
      res.json({  
        task: chosen.task,  
        ...(plan ? { plan } : {}),  
        explanation: {  
          mode,  
          keywords,  
          missingPhase,  
          greedyScore:         chosen.greedy,  
          businessValue:       chosen.task.businessValue,  
          effort:              chosen.task.estimatedHours,  
          priority:            chosen.task.priorityLabel,  
          dependencyReasoning,  
          alternatives,  
          // Phase 4 additions:  
          projectTitle:        ctx.projectTitle,  
          domain:              ctx.domain,  
          reason:              chosen.task.description,  
        },  
      });  
    } catch (e) {  
      console.error("[ai-suggest] error:", e.message);  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });
}
