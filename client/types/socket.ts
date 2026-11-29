/**
 * client/types/socket.ts — NEXUSFLOW Phase 5 (Task 11)
 * Typed Socket.IO contract for every event the client listens to or emits,
 * matching the server emitters (server/socket/*, routes and services using io).
 * Reserved lifecycle events ("connect", "disconnect", "connect_error") are typed
 * by socket.io-client; "reconnect" belongs to the Manager (socket.io.on).
 */
import type { Task, Team, TeamMember, DependencyEdge } from "./domain";
import type { ChatMessage } from "../hooks/useChat";
import type { RecommendationResult, SearchResult } from "../hooks/useRecommendation";

export type AckResponse<T = object> = { ok: boolean; error?: string; code?: string } & Partial<T>;
export type Ack<T = object> = (response: AckResponse<T>) => void;

type TeamScoped = { teamId: string; team?: Team };
type ProjectScoped = { projectId?: string; teamId?: string; [k: string]: unknown };

export interface ServerToClientEvents {
  // Tasks (team rooms)
  "task:created": (task: Task) => void;
  "task:updated": (task: Task) => void;
  "task:deleted": (payload: { taskId: string; teamId?: string }) => void;
  "tasks:updated": (payload?: ProjectScoped) => void;
  "task:assigned": (payload: { taskId: string; memberId: string; cost: number; totalCost?: number; [k: string]: unknown }) => void;
  "task:priority_refreshed": (payload: { teamId: string; count: number }) => void;
  "task:execution-order": (payload: { tasks: Task[]; edges: DependencyEdge[] }) => void;
  "task:searchResult": (payload: SearchResult) => void;
  "assign:warning": (payload: { message: string; [k: string]: unknown }) => void;
  // Workspace membership (user / team rooms)
  "team:updated": (payload: TeamScoped) => void;
  "team:deleted": (payload: { teamId: string }) => void;
  "team:restored": (payload: { teamId: string }) => void;
  "member:added": (payload: TeamScoped & { member: TeamMember }) => void;
  "member:removed": (payload: TeamScoped & { userId: string }) => void;
  "member:updated": (payload: TeamScoped & { userId: string }) => void;
  "member:skills_updated": (payload: TeamScoped & { userId: string; skills: Record<string, number>; member?: TeamMember }) => void;
  "invitation:received": (payload?: Record<string, unknown>) => void;
  "invitation:updated": (payload?: Record<string, unknown>) => void;
  "team:member_left": (payload: TeamScoped & { userId?: string }) => void;
  // Sprint / plan lifecycle (team and project rooms)
  "sprint:started": (payload?: ProjectScoped) => void;
  "sprint:completed": (payload?: ProjectScoped) => void;
  "scrum:sprint_deleted": (payload?: ProjectScoped) => void;
  "scrum:plan:finalized": (payload?: ProjectScoped) => void;
  "waterfall:plan:updated": (payload?: ProjectScoped) => void;
  // Project rooms
  "project:updated": (payload?: ProjectScoped) => void;
  "project:archived": (payload?: ProjectScoped) => void;
  "project:restored": (payload?: ProjectScoped) => void;
  "project:health:updated": (payload?: ProjectScoped) => void;
  "project:risk:updated": (payload?: ProjectScoped) => void;
  "project:retrospective:updated": (payload?: ProjectScoped) => void;
  "waterfall:plan:finalized": (payload?: ProjectScoped) => void;
  "waterfall:phase:updated": (payload?: ProjectScoped) => void;
  "waterfall:lifecycle:updated": (payload?: ProjectScoped) => void;
  // Workstreams 21–25 (dotted names, project rooms)
  "capability.updated": (payload?: ProjectScoped) => void;
  "assignment.accepted": (payload?: ProjectScoped) => void;
  "decision.updated": (payload?: ProjectScoped) => void;
  "health.updated": (payload?: ProjectScoped) => void;
  "warning.opened": (payload?: ProjectScoped) => void;
  "warning.acknowledged": (payload?: ProjectScoped) => void;
  "warning.resolved": (payload?: ProjectScoped) => void;
  "lesson.created": (payload?: ProjectScoped) => void;
  "lesson.validated": (payload?: ProjectScoped) => void;
  "lesson.applied": (payload?: ProjectScoped) => void;
  "lesson.archived": (payload?: ProjectScoped) => void;
  // Recommendations / chat
  "recommend:result": (payload: RecommendationResult) => void;
  "recommend:error": (payload: { message: string }) => void;
  "chat:team:new": (msg: ChatMessage) => void;
  "chat:global:new": (msg: ChatMessage) => void;
}

export interface ClientToServerEvents {
  "room:join": (payload: { teamId: string }, ack?: Ack) => void;
  "room:leave": (payload: { teamId: string }) => void;
  "room:join:project": (payload: { projectId: string }) => void;
  "room:leave:project": (payload: { projectId: string }) => void;
  "task:create": (payload: { teamId: string; title: string; [field: string]: unknown }, ack?: Ack<{ task: Task }>) => void;
  "task:update": (payload: { teamId: string; taskId: string; [field: string]: unknown }, ack?: Ack<{ task: Task }>) => void;
  "task:delete": (payload: { teamId: string; taskId: string }, ack?: Ack) => void;
  "task:search": (payload: { teamId: string; query: string; [k: string]: unknown }, ack?: Ack) => void;
  "recommend:request": (payload: Record<string, unknown>, ack?: Ack) => void;
  "chat:join_team": (payload: { teamId: string }) => void;
  "chat:leave_team": (payload: { teamId: string }) => void;
  "chat:global:send": (payload: { message: string; replyTo?: string }, ack?: Ack<{ message: ChatMessage }>) => void;
  "chat:team:send": (payload: { teamId: string; message: string; replyTo?: string }, ack?: Ack<{ message: ChatMessage }>) => void;
}

export type ServerEventName = keyof ServerToClientEvents;
