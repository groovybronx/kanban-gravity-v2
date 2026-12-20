import type { ProjectSummary } from "./mcpClient";

export type WorkflowColumnRole = "backlog" | "active" | "review" | "done";

export type TaskPriority = "low" | "medium" | "high" | "critical";

export type IdeaStatus = "captured" | "exploring" | "promoted" | "archived";

export type TimelineCategory =
  | "project"
  | "task"
  | "idea"
  | "memory"
  | "decision"
  | "session"
  | "git"
  | "shell";

export type TimelineSignificance = "milestone" | "normal" | "audit";

export type ActorType = "human" | "agent" | "system";

export type ColumnAction =
  | {
      readonly type: "agent_prompt";
      readonly promptTemplate: string;
      readonly description?: string;
    }
  | {
      readonly type: "shell_command";
      readonly command: string;
      readonly timeoutMs?: number;
      readonly description?: string;
    };

export interface WorkflowColumn {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly role: WorkflowColumnRole;
  readonly color: string;
  readonly sortOrder: number;
  readonly wipLimit: number | null;
  readonly action: ColumnAction | null;
}

export interface WorkspaceGitSnapshot {
  readonly workspacePath: string;
  readonly workspaceAccessible: boolean;
  readonly isGitRepo: boolean;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly error: string | null;
}

export interface AttentionBlockedTask {
  readonly id: string;
  readonly title: string;
  readonly blockerReason: string | null;
}

export interface AttentionAwaitingReviewRun {
  readonly id: string;
  readonly taskId: string;
  readonly sessionId: string;
  readonly updatedAt: string;
}

export interface AttentionInstruction {
  readonly id: string;
  readonly projectId: string;
  readonly conversationId: string;
  readonly taskId: string | null;
  readonly sessionId: string | null;
  readonly content: string;
  readonly state: string;
  readonly attemptCount: number;
  readonly lastError: string | null;
  readonly updatedAt: string;
}

export interface AttentionQueueData {
  readonly blockedTasks: ReadonlyArray<AttentionBlockedTask>;
  readonly awaitingReviewRuns: ReadonlyArray<AttentionAwaitingReviewRun>;
  readonly proposedMemoryCount: number;
  readonly proposedMemoryIds: ReadonlyArray<string>;
  readonly openConflictCount: number;
  readonly openConflictIds: ReadonlyArray<string>;
  readonly attentionInstructions: ReadonlyArray<AttentionInstruction>;
}

export interface ProjectOverviewData {
  readonly project: ProjectSummary | null;
  readonly columns: ReadonlyArray<WorkflowColumn>;
  readonly gitSnapshot: WorkspaceGitSnapshot | null;
  readonly counts: {
    readonly tasks: number;
    readonly ideas: number;
    readonly blockedTasks: number;
  };
  readonly attention: AttentionQueueData;
}

export interface TimelineCursor {
  readonly createdAt: string;
  readonly id: string;
}

export interface TimelineEvent {
  readonly id: string;
  readonly projectId: string;
  readonly category: TimelineCategory;
  readonly eventType: string;
  readonly significance: TimelineSignificance;
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly summary: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly createdAt: string;
}

export interface TimelineQueryResponse {
  readonly items: ReadonlyArray<TimelineEvent>;
  readonly nextCursor: TimelineCursor | null;
}

export interface TaskChecklistItem {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly text: string;
  readonly done: boolean;
  readonly sortOrder: number;
}

export interface Task {
  readonly id: string;
  readonly projectId: string;
  readonly columnId: string;
  readonly stageRole: WorkflowColumnRole;
  readonly sortOrder: number;
  readonly title: string;
  readonly description: string;
  readonly acceptanceCriteria: string;
  readonly priority: TaskPriority;
  readonly tags: ReadonlyArray<string>;
  readonly linkedFiles: ReadonlyArray<string>;
  readonly assignee: string | null;
  readonly dueDate: string | null;
  readonly blocked: boolean;
  readonly blockerReason: string | null;
  readonly legacyColumnTitle: string | null;
  readonly legacyColumnRole: WorkflowColumnRole | null;
  readonly checklist: ReadonlyArray<TaskChecklistItem>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface TaskSearchResponse {
  readonly total: number;
  readonly tasks: ReadonlyArray<Task>;
}

export interface EntityLink {
  readonly id: string;
  readonly projectId: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly relation: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface ExecutionRun {
  readonly id: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly taskId: string | null;
  readonly status: string;
  readonly startedAt: string;
  readonly lastActivityAt: string;
  readonly completedAt: string | null;
  readonly summary: string | null;
  readonly result: string | null;
  readonly error: string | null;
  readonly blockerReason: string | null;
  readonly touchedFiles: ReadonlyArray<string>;
  readonly gitBranch: string | null;
  readonly gitCommitSha: string | null;
}

export interface SessionCheckpoint {
  readonly id: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly taskId: string | null;
  readonly runId: string | null;
  readonly objective: string;
  readonly currentState: string;
  readonly nextAction: string;
  readonly freshness: string;
  readonly stalenessReasons: ReadonlyArray<string>;
  readonly gitBranch: string | null;
  readonly gitHeadSha: string | null;
  readonly createdAt: string;
}

export interface TaskGitLink {
  readonly id: string;
  readonly eventType: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly payload: Record<string, unknown>;
}

export interface TaskDetailData {
  readonly task: Task;
  readonly stageRole: WorkflowColumnRole;
  readonly checklist: ReadonlyArray<TaskChecklistItem>;
  readonly entityLinks: ReadonlyArray<EntityLink>;
  readonly activeRun: ExecutionRun | null;
  readonly runs: ReadonlyArray<ExecutionRun>;
  readonly latestCheckpoint: SessionCheckpoint | null;
  readonly gitLinks: ReadonlyArray<TaskGitLink>;
}

export interface Idea {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly summary: string;
  readonly explorationNotes: string;
  readonly status: IdeaStatus;
  readonly priority: TaskPriority;
  readonly tags: ReadonlyArray<string>;
  readonly pinned: boolean;
  readonly entityLinks?: ReadonlyArray<EntityLink>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface IdeaSearchResponse {
  readonly total: number;
  readonly ideas: ReadonlyArray<Idea>;
}

export interface ShellActionResult {
  readonly ok: boolean;
  readonly command: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type MemoryStatus =
  "proposed" | "active" | "deprecated" | "superseded" | "rejected";

export type MemoryReliability = "observed" | "verified" | "approved";

export type MemoryApprovalPolicy = "approval_required" | "verify_with_evidence";

export type MemoryChangeType =
  | "create"
  | "enrich"
  | "correct"
  | "approve"
  | "reject"
  | "deprecate"
  | "supersede"
  | "restore";

export type MemoryConflictType =
  "duplicate_candidate" | "semantic_contradiction" | "canonical_key_collision";

export type MemoryConflictStatus = "open" | "resolved" | "dismissed";

export type MemoryConflictResolution =
  "supersede_a" | "supersede_b" | "merge" | "dismiss_false_positive";

export interface MemoryThemeRecord {
  readonly projectId: string;
  readonly themeId: string;
  readonly schemaVersion: number;
  readonly displayName: string;
  readonly description: string;
  readonly jsonSchema: string;
  readonly canonicalKeyFields: ReadonlyArray<string>;
  readonly contradictionCheckFields: ReadonlyArray<string>;
  readonly approvalPolicy: MemoryApprovalPolicy;
  readonly isActive: boolean;
  readonly createdAt: string;
}

export interface MemoryThemesResponse {
  readonly themes: ReadonlyArray<MemoryThemeRecord>;
}

export interface MemoryProvenance {
  readonly sourceType: string;
  readonly sourceId: string;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly runId?: string;
  readonly commitSha?: string;
  readonly evidencePaths: ReadonlyArray<string>;
  readonly excerpt?: string;
}

export interface MemoryEntry {
  readonly id: string;
  readonly projectId: string;
  readonly themeId: string;
  readonly schemaVersion: number;
  readonly canonicalKey: string;
  readonly title: string;
  readonly payload: Record<string, unknown>;
  readonly tags: ReadonlyArray<string>;
  readonly affectedPaths: ReadonlyArray<string>;
  readonly status: MemoryStatus;
  readonly reliability: MemoryReliability;
  readonly approvedBy: string | null;
  readonly approvedAt: string | null;
  readonly supersededById: string | null;
  readonly currentRevision: number;
  readonly pinned: boolean;
  readonly legacyId: string | null;
  readonly createdBy: string;
  readonly updatedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MemoryRevision {
  readonly id: string;
  readonly projectId: string;
  readonly entryId: string;
  readonly revisionNumber: number;
  readonly schemaVersion: number;
  readonly title: string;
  readonly payload: Record<string, unknown>;
  readonly previousPayload: Record<string, unknown> | null;
  readonly statusAtRevision: MemoryStatus;
  readonly reliabilityAtRevision: MemoryReliability;
  readonly changeType: MemoryChangeType;
  readonly changeReason: string;
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly provenance: MemoryProvenance;
  readonly createdAt: string;
}

export interface MemoryConflict {
  readonly id: string;
  readonly projectId: string;
  readonly entryAId: string;
  readonly entryBId: string;
  readonly conflictType: MemoryConflictType;
  readonly reason: string;
  readonly status: MemoryConflictStatus;
  readonly resolutionNote: string | null;
  readonly resolvedBy: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

export interface MemoryIndexItem {
  readonly id: string;
  readonly themeId: string;
  readonly canonicalKey: string;
  readonly title: string;
  readonly status: MemoryStatus;
  readonly reliability: MemoryReliability;
  readonly tags: ReadonlyArray<string>;
  readonly affectedPaths: ReadonlyArray<string>;
  readonly currentRevision: number;
  readonly oneLineSummary: string;
  readonly openConflictCount: number;
  readonly pinned: boolean;
  readonly score: number;
}

export interface MemoryFullItem extends MemoryIndexItem {
  readonly entry: MemoryEntry;
  readonly latestProvenance: MemoryProvenance | null;
}

export interface MemoryQueryResponse {
  readonly detail: "index" | "entry";
  readonly items: ReadonlyArray<MemoryIndexItem | MemoryFullItem>;
  readonly revisions?: ReadonlyArray<MemoryRevision>;
  readonly openConflicts: ReadonlyArray<MemoryConflict>;
  readonly totalMatched: number;
  readonly estimatedTokens: number;
  readonly truncated: boolean;
}

export type ConversationScopeType = "project" | "task" | "idea" | "memory";

export type InstructionDispatchState =
  | "queued"
  | "sending"
  | "delivered"
  | "delivery_unknown"
  | "acknowledged"
  | "failed";

export interface Conversation {
  readonly id: string;
  readonly projectId: string;
  readonly scopeType: ConversationScopeType;
  readonly scopeId: string | null;
  readonly title: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ConversationMessage {
  readonly id: string;
  readonly projectId: string;
  readonly conversationId: string;
  readonly authorType: ActorType;
  readonly authorId: string;
  readonly content: string;
  readonly metadataJson: string;
  readonly idempotencyKey: string | null;
  readonly createdAt: string;
}

export interface InstructionDispatch {
  readonly id: string;
  readonly projectId: string;
  readonly conversationId: string;
  readonly taskId: string | null;
  readonly sessionId: string | null;
  readonly content: string;
  readonly state: InstructionDispatchState;
  readonly attemptCount: number;
  readonly lastError: string | null;
  readonly createdBy: string;
  readonly acknowledgedBy: string | null;
  readonly acknowledgedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ConversationThreadsResponse {
  readonly threads: ReadonlyArray<Conversation>;
  readonly instructions?: ReadonlyArray<InstructionDispatch>;
}

export interface ConversationReadResponse {
  readonly conversation: Conversation | null;
  readonly total: number;
  readonly messages: ReadonlyArray<ConversationMessage>;
  readonly instructions?: ReadonlyArray<InstructionDispatch>;
}

export interface WorkspacePickResult {
  readonly supported: boolean;
  readonly cancelled: boolean;
  readonly fallbackRequired: boolean;
  readonly path: string | null;
  readonly reason: string | null;
}

export interface ProjectCreateResponse {
  readonly project: ProjectSummary;
  readonly columns: ReadonlyArray<WorkflowColumn>;
}

export interface ProjectUpdateResponse {
  readonly project: ProjectSummary;
}

export interface ProjectDeleteResponse {
  readonly deletedProjectId: string;
  readonly deletedProjectName: string;
}
