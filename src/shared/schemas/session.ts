import { z } from "zod";
import { IsoTimestampSchema } from "./common.js";

export const AgentSessionStatusSchema = z.enum([
  "active",
  "paused",
  "completed",
  "abandoned",
]);
export type AgentSessionStatus = z.infer<typeof AgentSessionStatusSchema>;

export const ExecutionRunStatusSchema = z.enum([
  "queued",
  "running",
  "blocked",
  "interrupted",
  "awaiting_review",
  "approved",
  "failed",
]);
export type ExecutionRunStatus = z.infer<typeof ExecutionRunStatusSchema>;

export const CheckpointFreshnessSchema = z.enum([
  "valid",
  "stale",
  "unverified",
]);
export type CheckpointFreshness = z.infer<typeof CheckpointFreshnessSchema>;

export const CheckpointStalenessReasonSchema = z.enum([
  "git_head_changed",
  "stale_path_missing",
  "stale_path_modified",
  "task_column_changed",
  "task_blocked",
  "task_archived",
  "memory_revision_changed",
  "workspace_inaccessible",
]);
export type CheckpointStalenessReason = z.infer<
  typeof CheckpointStalenessReasonSchema
>;

export const ContextTriggerTypeSchema = z.enum([
  "session_start",
  "context_request",
  "resume",
]);
export type ContextTriggerType = z.infer<typeof ContextTriggerTypeSchema>;

export const ContextAttributionConfidenceSchema = z.enum([
  "system_observed_retrieval",
  "agent_reported_reference",
]);
export type ContextAttributionConfidence = z.infer<
  typeof ContextAttributionConfidenceSchema
>;

export const ContextProvidedEntityTypeSchema = z.enum([
  "project",
  "instruction",
  "task",
  "idea",
  "memory",
  "checkpoint",
  "run",
  "timeline",
]);
export type ContextProvidedEntityType = z.infer<
  typeof ContextProvidedEntityTypeSchema
>;

export const CheckpointMemoryRefSchema = z.object({
  entryId: z.string().min(1),
  revisionNumber: z.number().int().positive(),
});
export type CheckpointMemoryRef = z.infer<typeof CheckpointMemoryRefSchema>;

export const CheckpointStalePathSchema = z.object({
  path: z.string().min(1),
  mtimeMs: z.number().nonnegative().optional(),
  sha256: z.string().min(1).optional(),
});
export type CheckpointStalePath = z.infer<typeof CheckpointStalePathSchema>;

export const CheckpointActionSchema = z.object({
  action: z.string().min(1),
  outcome: z.string(),
  timestamp: IsoTimestampSchema,
});
export type CheckpointAction = z.infer<typeof CheckpointActionSchema>;

export const CheckpointDecisionSchema = z.object({
  summary: z.string().min(1),
  memoryEntryId: z.string().min(1).optional(),
});
export type CheckpointDecision = z.infer<typeof CheckpointDecisionSchema>;

/**
 * Normalizes an ISO-8601 timestamp to fixed-width UTC with millisecond
 * precision (e.g. 2026-12-15T01:00:00.000Z). Stored M3 timestamps must use
 * this form so that TEXT ordering matches chronological ordering.
 */
export function toCanonicalUtcTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid timestamp: ${value}`);
  }
  return date.toISOString();
}

export const ContextAvailableCountsSchema = z.object({
  activeTasks: z.number().int().nonnegative(),
  memoryEntriesByTheme: z.record(z.string(), z.number().int().nonnegative()),
  checkpoints: z.number().int().nonnegative(),
  totalMemoryEntries: z.number().int().nonnegative().optional(),
});
export type ContextAvailableCounts = z.infer<
  typeof ContextAvailableCountsSchema
>;

export const ContextProvidedItemSchema = z.object({
  entityType: ContextProvidedEntityTypeSchema,
  entityId: z.string().min(1),
  revisionNumber: z.number().int().positive().optional(),
  contentHash: z.string().min(1),
  section: z.string().min(1),
  tokens: z.number().int().nonnegative(),
});
export type ContextProvidedItem = z.infer<typeof ContextProvidedItemSchema>;

export const AgentSessionSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    agentIdentity: z.string().trim().min(1).max(200),
    externalConversationId: z.string().min(1).nullable(),
    status: AgentSessionStatusSchema,
    activeTaskId: z.string().min(1).nullable(),
    bootId: z.string().trim().min(1),
    ownerPid: z.number().int().positive().nullable(),
    ownerProcessStartIdentity: z.string().trim().min(1).nullable(),
    startedAt: IsoTimestampSchema,
    lastHeartbeatAt: IsoTimestampSchema,
    endedAt: IsoTimestampSchema.nullable(),
  })
  .superRefine((val, ctx) => {
    const isTerminal = val.status === "completed" || val.status === "abandoned";
    if (isTerminal && val.endedAt === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endedAt"],
        message: "endedAt is required when AgentSession status is terminal",
      });
    }
    if (!isTerminal && val.endedAt !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endedAt"],
        message: "endedAt must be null when AgentSession is active or paused",
      });
    }
  });
export type AgentSession = z.infer<typeof AgentSessionSchema>;

export const ExecutionRunSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    sessionId: z.string().min(1),
    taskId: z.string().min(1),
    parentRunId: z.string().min(1).nullable(),
    status: ExecutionRunStatusSchema,
    ownerBootId: z.string().trim().min(1),
    ownerPid: z.number().int().positive(),
    ownerProcessStartIdentity: z.string().trim().min(1).nullable(),
    leaseExpiresAt: IsoTimestampSchema,
    heartbeatSeq: z.number().int().nonnegative(),
    fencingToken: z.number().int().positive(),
    startedAt: IsoTimestampSchema,
    lastActivityAt: IsoTimestampSchema,
    completedAt: IsoTimestampSchema.nullable(),
    summary: z.string().nullable(),
    result: z.string().nullable(),
    error: z.string().nullable(),
    blockerReason: z.string().nullable(),
    interruptionReason: z.string().nullable(),
    touchedFiles: z.array(z.string().min(1)),
    gitBranch: z.string().nullable(),
    gitCommitSha: z.string().nullable(),
  })
  .superRefine((val, ctx) => {
    if (val.parentRunId !== null && val.parentRunId === val.id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["parentRunId"],
        message: "parentRunId cannot reference the run itself",
      });
    }
    const isTerminal = val.status === "approved" || val.status === "failed";
    if (isTerminal && val.completedAt === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["completedAt"],
        message: "completedAt is required when ExecutionRun status is terminal",
      });
    }
  });
export type ExecutionRun = z.infer<typeof ExecutionRunSchema>;

export const SessionCheckpointSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  sessionId: z.string().min(1),
  taskId: z.string().min(1).nullable(),
  runId: z.string().min(1).nullable(),
  objective: z.string(),
  currentState: z.string(),
  completedWork: z.array(z.string()),
  recentActions: z.array(CheckpointActionSchema),
  decisions: z.array(CheckpointDecisionSchema),
  assumptions: z.array(z.string()),
  blockers: z.array(z.string()),
  memoryRefs: z.array(CheckpointMemoryRefSchema),
  nextAction: z.string(),
  gitBranch: z.string().nullable(),
  gitHeadSha: z.string().nullable(),
  staleIfPaths: z.array(CheckpointStalePathSchema),
  freshness: CheckpointFreshnessSchema,
  stalenessReasons: z.array(CheckpointStalenessReasonSchema),
  idempotencyKey: z.string().trim().min(1).nullable(),
  createdAt: IsoTimestampSchema,
});
export type SessionCheckpoint = z.infer<typeof SessionCheckpointSchema>;

export const ContextSnapshotSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    sessionId: z.string().min(1).nullable(),
    runId: z.string().min(1).nullable(),
    taskId: z.string().min(1).nullable(),
    triggerType: ContextTriggerTypeSchema,
    tokenBudget: z.number().int().positive(),
    tokenEstimate: z.number().int().nonnegative(),
    truncated: z.boolean(),
    availableCounts: ContextAvailableCountsSchema,
    providedItems: z.array(ContextProvidedItemSchema),
    createdAt: IsoTimestampSchema,
  })
  .superRefine((val, ctx) => {
    if (val.tokenEstimate > val.tokenBudget) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["tokenEstimate"],
        message: "tokenEstimate must not exceed tokenBudget",
      });
    }
  });
export type ContextSnapshot = z.infer<typeof ContextSnapshotSchema>;

export const ContextRetrievalEventSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  sessionId: z.string().min(1).nullable(),
  runId: z.string().min(1).nullable(),
  snapshotId: z.string().min(1).nullable(),
  toolName: z.string().trim().min(1),
  queryParamsJson: z.string(),
  returnedEntityIds: z.array(z.string().min(1)),
  agentReportedUsedIds: z.array(z.string().min(1)),
  attributionConfidence: ContextAttributionConfidenceSchema,
  createdAt: IsoTimestampSchema,
});
export type ContextRetrievalEvent = z.infer<typeof ContextRetrievalEventSchema>;

export const SessionEndOutcomeSchema = z.enum([
  "awaiting_review",
  "paused",
  "blocked",
  "failed",
]);
export type SessionEndOutcome = z.infer<typeof SessionEndOutcomeSchema>;

export const StartSessionInputSchema = z
  .object({
    agentIdentity: z.string().trim().min(1).max(200),
    externalConversationId: z.string().min(1).nullable().optional(),
    taskId: z.string().min(1).nullable().optional(),
    resumeSessionId: z.string().min(1).optional(),
    parentRunId: z.string().min(1).optional(),
    unblockExistingRun: z.boolean().optional(),
    gitBranch: z.string().nullable().optional(),
    gitCommitSha: z.string().nullable().optional(),
  })
  .strict();
export type StartSessionInput = z.infer<typeof StartSessionInputSchema>;

export const SessionHeartbeatInputSchema = z
  .object({
    sessionId: z.string().min(1),
    runId: z.string().min(1).optional(),
    expectedFencingToken: z.number().int().positive().optional(),
    touchedFiles: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type SessionHeartbeatInput = z.infer<typeof SessionHeartbeatInputSchema>;

export const CreateCheckpointInputSchema = z
  .object({
    sessionId: z.string().min(1),
    runId: z.string().min(1).optional(),
    taskId: z.string().min(1).optional(),
    expectedFencingToken: z.number().int().positive().optional(),
    objective: z.string().trim().min(1),
    currentState: z.string().trim().min(1),
    completedWork: z.array(z.string()).default([]),
    recentActions: z.array(CheckpointActionSchema).default([]),
    decisions: z.array(CheckpointDecisionSchema).default([]),
    assumptions: z.array(z.string()).default([]),
    blockers: z.array(z.string()).default([]),
    memoryRefs: z.array(CheckpointMemoryRefSchema).default([]),
    nextAction: z.string().trim().min(1),
    gitBranch: z.string().nullable().optional(),
    gitHeadSha: z.string().nullable().optional(),
    staleIfPaths: z.array(CheckpointStalePathSchema).default([]),
    touchedFiles: z.array(z.string().min(1)).optional(),
    idempotencyKey: z.string().trim().min(1).optional(),
  })
  .strict();
export type CreateCheckpointInput = z.input<typeof CreateCheckpointInputSchema>;

export const EndSessionInputSchema = z
  .object({
    sessionId: z.string().min(1),
    runId: z.string().min(1).optional(),
    keepSessionActive: z.boolean().optional(),
    expectedFencingToken: z.number().int().positive().optional(),
    outcome: SessionEndOutcomeSchema,
    summary: z.string().trim().min(1),
    result: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
    blockerReason: z.string().nullable().optional(),
    objective: z.string().trim().min(1).optional(),
    completedWork: z.array(z.string()).optional(),
    recentActions: z.array(CheckpointActionSchema).optional(),
    decisions: z.array(CheckpointDecisionSchema).optional(),
    assumptions: z.array(z.string()).optional(),
    blockers: z.array(z.string()).optional(),
    memoryRefs: z.array(CheckpointMemoryRefSchema).optional(),
    nextAction: z.string().trim().min(1).optional(),
    gitBranch: z.string().nullable().optional(),
    gitHeadSha: z.string().nullable().optional(),
    staleIfPaths: z.array(CheckpointStalePathSchema).optional(),
    touchedFiles: z.array(z.string().min(1)).optional(),
    idempotencyKey: z.string().trim().min(1).optional(),
  })
  .strict();
export type EndSessionInput = z.input<typeof EndSessionInputSchema>;

export const AssembleContextInputSchema = z
  .object({
    triggerType: ContextTriggerTypeSchema,
    tokenBudget: z.number().int().positive().max(200_000).optional(),
    sessionId: z.string().min(1).nullable().optional(),
    runId: z.string().min(1).nullable().optional(),
    taskId: z.string().min(1).nullable().optional(),
    includeActiveTasks: z.boolean().default(true),
    includeMemory: z.boolean().default(true),
    includeCheckpoint: z.boolean().default(true),
    maxActiveTasks: z.number().int().nonnegative().max(100).default(20),
    maxMemoryEntries: z.number().int().nonnegative().max(200).default(50),
  })
  .strict();
export type AssembleContextInput = z.input<typeof AssembleContextInputSchema>;

export const RecordSystemRetrievalInputSchema = z
  .object({
    sessionId: z.string().min(1).nullable().optional(),
    runId: z.string().min(1).nullable().optional(),
    snapshotId: z.string().min(1).nullable().optional(),
    toolName: z.string().trim().min(1),
    queryParams: z.record(z.string(), z.unknown()).default({}),
    returnedEntityIds: z.array(z.string().min(1)).default([]),
  })
  .strict();
export type RecordSystemRetrievalInput = z.input<
  typeof RecordSystemRetrievalInputSchema
>;

export const RecordAgentReportedReferencesInputSchema = z
  .object({
    sessionId: z.string().min(1).nullable().optional(),
    runId: z.string().min(1).nullable().optional(),
    snapshotId: z.string().min(1).nullable().optional(),
    toolName: z.string().trim().min(1),
    agentReportedUsedIds: z.array(z.string().min(1)).min(1),
  })
  .strict();
export type RecordAgentReportedReferencesInput = z.input<
  typeof RecordAgentReportedReferencesInputSchema
>;
