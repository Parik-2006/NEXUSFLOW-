/**
 * routes/scrum/setupRoutes.js — NEXUSFLOW Phase 5 modularisation of routes/scrum.js.
 * Code moved verbatim by scripts/refactor/splitRouter.cjs; paths, middleware and
 * handler behaviour are unchanged (verified by scripts/compareRouteInventory.js).
 */

import Project from "../../models/Project.js";
import Task from "../../models/Task.js";
import { isMethodologyAllowedForNewProjects, getMethodologyAvailability } from "../../config/methodologyAvailability.js";
import { recordProjectEvent } from "../../services/eventService.js";
import { logger } from "../../utils/logger.js";
import { verifyProjectAccess } from "./shared.js";

/**
 * GET /api/scrum/config/:id or /api/scrum/:projectId/config
 */
const handleGetConfig = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;
    const { project } = access;
    res.json({
      config: project.scrumConfig || {
        sprintDuration: 14,
        preferredStartDay: "monday",
        defaultCapacityPerMember: 30,
        workingDaysPerWeek: 5,
        definitionOfDone: ["Code complete", "Tests passing", "Code reviewed", "Documentation updated"],
        estimationUnit: "both",
      },
    });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/setupRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/**
 * PUT /api/scrum/config/:id or /api/scrum/:projectId/config
 */
const handlePutConfig = async (req, res) => {
  try {
    const access = await verifyProjectAccess(req, res, req.params.id || req.params.projectId);
    if (!access) return;
    const { project } = access;
    project.scrumConfig = {
      ...(project.scrumConfig || {}),
      ...req.body,
    };
    await project.save();
    res.json({ config: project.scrumConfig });
  } catch (err) {
      logger.error("http:handler_error", { at: "routes/scrum/setupRoutes.js", name: err?.name, message: String(err?.message || "").slice(0, 300) }); // Phase 5.1: logged, never returned
    res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });
  }
};

/** Registers 5 Scrum API route(s) on `router` (original relative order). */
export function register(router) {
  // ══════════════════════════════════════════════════════════════════════════════  
  // SETUP & CONFIG  
  // ══════════════════════════════════════════════════════════════════════════════  
    
  /**  
   * POST /api/scrum/setup  
   */  
  router.post("/setup", async (req, res) => {  
    try {  
      if (!isMethodologyAllowedForNewProjects("SCRUM")) {  
        const meta = getMethodologyAvailability("SCRUM");  
        return res.status(403).json({  
          error: "METHODOLOGY_UNAVAILABLE",  
          message: `${meta?.name || "Scrum"} is currently in development and is not available in this environment.`,  
          methodology: "SCRUM",  
          status: meta?.status || "IN_PROGRESS",  
          reason: meta?.reason || "In development.",  
        });  
      }  
    
      const {  
        projectId,  
        teamId,  
        sprintDuration = 14,  
        preferredStartDay = "monday",  
        defaultCapacityPerMember = 30,  
        workingDaysPerWeek = 5,  
        definitionOfDone = [],  
        estimationUnit = "both",  
        productOwner = null,  
        scrumMaster = null,  
        initialBacklog = [],  
      } = req.body;  
    
      const access = await verifyProjectAccess(req, res, projectId || teamId);  
      if (!access) return;  
      let { project, team } = access;  
    
      const userId = req.user?._id?.toString() || req.user?.id?.toString();  
    
      if (!project) {  
        project = await Project.create({  
          teamId: team._id,  
          title: team.projectTitle || team.name,  
          description: team.projectDescription || "",  
          methodology: "SCRUM",  
          status: "planning",  
          scrumConfig: {  
            sprintDuration,  
            defaultSprintLength: sprintDuration,  
            preferredStartDay,  
            defaultCapacityPerMember,  
            workingDaysPerWeek,  
            definitionOfDone: definitionOfDone.length > 0 ? definitionOfDone : ["Code complete", "Tests passing", "Code reviewed", "Documentation updated"],  
            estimationUnit,  
            productOwner: productOwner || null,  
            scrumMaster: scrumMaster || null,  
            velocityHistory: [],  
          },  
        });  
        team.activeProjectId = project._id;  
      } else {  
        project.methodology = "SCRUM";  
        project.scrumConfig = {  
          sprintDuration,  
          defaultSprintLength: sprintDuration,  
          preferredStartDay,  
          defaultCapacityPerMember,  
          workingDaysPerWeek,  
          definitionOfDone: definitionOfDone.length > 0 ? definitionOfDone : ["Code complete", "Tests passing", "Code reviewed", "Documentation updated"],  
          estimationUnit,  
          productOwner: productOwner || null,  
          scrumMaster: scrumMaster || null,  
          velocityHistory: [],  
        };  
        project.status = "planning";  
        await project.save();  
      }  
    
      team.methodology = "SCRUM";  
      await team.save();  
    
      if (initialBacklog.length > 0) {  
        for (const item of initialBacklog) {  
          await Task.create({  
            teamId: project.teamId,  
            projectId: project._id,  
            title: item.title || "Backlog Item",  
            description: item.description || "",  
            userStory: item.userStory || "",  
            acceptanceCriteria: item.acceptanceCriteria || [],  
            estimatedHours: item.estimatedHours || null,  
            storyPoints: item.storyPoints || 1,  
            businessValue: item.businessValue || 5,  
            urgency: item.urgency || 1,  
            scrumStatus: "BACKLOG",  
            status: "todo",  
            source: item.source || "manual",  
            requiredSkills: item.requiredSkills || [],  
            createdBy: userId,  
          });  
        }  
      }  
    
      await recordProjectEvent({  
        projectId: project._id.toString(),  
        teamId: project.teamId.toString(),  
        actorId: userId,  
        actorName: req.user?.name || "User",  
        eventType: "METHODOLOGY_CHANGED",  
        entityType: "project",  
        entityId: project._id.toString(),  
        title: "Scrum Setup completed",  
        description: `Project configured for Scrum with ${sprintDuration}-day sprints`,  
        newValue: { sprintDuration, estimationUnit, initialBacklogCount: initialBacklog.length },  
        source: "user",  
      });  
    
      res.json({  
        success: true,  
        project,  
        message: "Scrum project setup complete",  
      });  
    } catch (err) {  
      logger.error("[scrum/setup] Error:", { error: err.message });  
      res.status(500).json({ error: "Internal server error.", code: "INTERNAL_ERROR" });  
    }  
  });

  router.get("/config/:id([0-9a-fA-F]{24})", handleGetConfig);

  router.get("/:projectId([0-9a-fA-F]{24})/config", handleGetConfig);

  router.put("/config/:id([0-9a-fA-F]{24})", handlePutConfig);

  router.put("/:projectId([0-9a-fA-F]{24})/config", handlePutConfig);
}
