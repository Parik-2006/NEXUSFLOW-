/**
 * client/types/domain.ts — NEXUSFLOW Phase 5 (Task 11)
 * Canonical frontend domain contracts. Hooks and components import from here
 * (the original hook modules re-export these names for backward compatibility).
 * Fields mirror the server models; optional fields are genuinely optional in
 * API responses and must be handled as such.
 */

// ── Identity ────────────────────────────────────────────────────────────────
export type User = {
  id: string;
  _id?: string;
  email: string;
  name: string;
  avatar?: string;
  bio?: string;
  role?: string;
  experience?: string;
  skills?: string[];
  createdAt?: string;
  updatedAt?: string;
};

export type MemberRole = "owner" | "leader" | "manager" | "member" | "viewer" | (string & {});

// ── Workspace (team) ────────────────────────────────────────────────────────
export type TeamMember = {
  userId: string;
  /** Legacy subdocument id some API responses still carry. */
  _id?: string;
  name?: string;
  avatar?: string;
  role?: MemberRole;
  skills?: Record<string, number>;
  placeholder?: boolean;
};

export type TeamSettings = {
  sprintCapacity?: number;
  defaultReminder?: string;
  aiPreferences?: string;
  defaultPriority?: string;
  themeColor?: string;
};

export type OpenRole = {
  _id: string;
  roleName: string;
  roleDescription?: string;
  requiredSkills: string[];
  preferredSkills?: string[];
  minVerificationScore?: number;
  expectations?: string;
  availableSlots: number;
  filledSlots: number;
  status: string;
};

export type Team = {
  _id: string;
  name: string;
  ownerId?: string;
  logo?: string;
  settings?: TeamSettings;
  projectTitle?: string;
  projectDescription?: string;
  activeProjectId?: string;
  deadline?: string;
  methodology?: string;
  taskCount: number;
  doneCount: number;
  members?: TeamMember[];
  aiGeneratedTasks?: { title: string }[];
  isDiscoverable?: boolean;
  discoverySettings?: {
    domain?: string;
    methodology?: string;
    projectStage?: string;
    academicCategory?: string;
    difficulty?: string;
    deadline?: string;
    expectations?: string;
    generalInfo?: string;
  };
  openRoles?: OpenRole[];
  archivedAt?: string | null;
};

export type InvitationSkills = Record<string, number> | string[];

export type NewTeamInput = {
  name: string;
  logo?: string;
  creatorImage?: string;
  projectTitle?: string;
  projectDescription?: string;
  domain?: string;
  methodology?: string;
  deadline?: string;
  clientRequirements?: string;
  role?: string;
  invitations?: { email: string; role?: string; skills?: InvitationSkills }[];
  members?: { name: string; userId?: string; email?: string; role?: string; skills?: Record<string, number> }[];
  tasks?: { title: string; description?: string; urgency?: number; impact?: number; businessValue?: number; estimatedHours?: number; priorityLabel?: string }[];
};

// ── Tasks ───────────────────────────────────────────────────────────────────
export type TaskStatus = "todo" | "in_progress" | "done";
export type PriorityLabel = "critical" | "high" | "medium" | "low";

export type Task = {
  _id: string;
  id?: string;
  teamId: string;
  projectId?: string;
  title: string;
  description?: string;
  status: TaskStatus;
  updatedAt?: string;
  createdAt?: string;
  // Greedy Scheduler
  urgency?: number;
  impact?: number;
  dependencyCount?: number;
  priorityScore?: number;
  rank?: number;
  // Merge Sort secondary keys
  deadline?: string;
  startDate?: string | null;
  dueDate?: string | null;
  progress?: number;
  // Topological Sort / DAG
  dependencies?: string[];
  topoOrder?: number | null;
  // Knapsack
  estimatedHours?: number | null;
  businessValue?: number | null;
  // Branch & Bound
  assignedTo?: string | null;
  assignmentCost?: number | null;
  // Provenance / display
  source?: "ai" | "manual" | "deterministic";
  priorityLabel?: PriorityLabel | null;
  category?: string;
  phase?: string;
  requirementId?: string;
  requiredSkills?: string[];
  reminderAt?: string | null;
};

export type TaskFields = Partial<
  Pick<Task, "title" | "description" | "progress" | "deadline" | "startDate" | "dueDate"
    | "priorityLabel" | "estimatedHours" | "businessValue" | "assignedTo" | "category" | "phase" | "requirementId" | "requiredSkills" | "reminderAt" | "status">
>;

export type DependencyEdge = { from: string; to: string };

// ── Projects, sprints, requirements, risks ──────────────────────────────────
export type Project = {
  _id: string;
  teamId: string;
  title: string;
  description?: string;
  methodology?: string;
  status?: string;
  domain?: string;
  archivedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export type SprintStatus = "PLANNING" | "ACTIVE" | "COMPLETED" | "CANCELLED" | (string & {});
export type Sprint = {
  _id: string;
  projectId?: string;
  teamId?: string;
  name: string;
  sprintNumber?: number;
  status: SprintStatus;
  startDate?: string;
  endDate?: string;
  totalCapacityHours?: number;
  goal?: string;
};

export type Requirement = {
  _id?: string;
  reqId?: string;
  title: string;
  description?: string;
  status?: string;
  priority?: string;
};

export type RiskSeverity = "low" | "medium" | "high" | "critical";
export type Risk = {
  _id: string;
  title: string;
  description?: string;
  severity?: RiskSeverity | (string & {});
  probability?: number;
  impact?: number;
  status?: string;
};

export type Invitation = {
  _id: string;
  teamId: string;
  teamName?: string;
  email?: string;
  role?: string;
  status: "pending" | "accepted" | "rejected" | "expired" | (string & {});
  expiresAt?: string;
};

// ── Health, AI, GitHub, lifecycle ───────────────────────────────────────────
export type HealthDimension = { key?: string; label: string; score: number | null; excluded?: boolean; reason?: string };
export type ProjectHealth = {
  score: number | null;
  grade?: string;
  dimensions?: HealthDimension[];
  summary?: string;
  computedAt?: string;
};

/** Provenance of a result shown as "AI": only `provider` means a model produced it. */
export type AiSource = "provider" | "cache" | "deterministic" | "unavailable";
export type AiStatus = "ok" | "unavailable" | "rate_limited" | "quota_exhausted" | "deadline" | "canceled" | "invalid_request" | "policy_rejected";
export type AiResult<T = string> =
  | { source: "provider" | "cache"; status: "ok"; data: T; provider?: string; model?: string; requestId?: string }
  | { source: "deterministic" | "unavailable"; status: AiStatus; data?: T; message?: string; requestId?: string };

export type GitHubSyncState = "idle" | "syncing" | "synced" | "rate_limited" | "reconnect_required" | "error" | (string & {});
export type GitHubIntegration = {
  connected: boolean;
  repoFullName?: string;
  syncState?: GitHubSyncState;
  lastIndexedAt?: string | null;
  lastIndexedCommitSha?: string | null;
};

export type LifecycleState = "active" | "archived" | "purged";
