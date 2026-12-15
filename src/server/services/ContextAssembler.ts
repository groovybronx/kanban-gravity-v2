import { createHash, randomUUID } from "node:crypto";
import { ArchivedProjectError, NotFoundError } from "../../shared/errors.js";
import {
  AssembleContextInputSchema,
  RecordAgentReportedReferencesInputSchema,
  RecordSystemRetrievalInputSchema,
  type AssembleContextInput,
  type ContextAttributionConfidence,
  type ContextAvailableCounts,
  type ContextProvidedEntityType,
  type ContextProvidedItem,
  type ContextRetrievalEvent,
  type ContextSnapshot,
  type ContextTriggerType,
  type MemoryEntry,
  type RecordAgentReportedReferencesInput,
  type RecordSystemRetrievalInput,
  type SessionCheckpoint,
  type Task,
} from "../../shared/schemas/index.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { ContextSnapshotRepository } from "../storage/repositories/ContextSnapshotRepository.js";
import { MemoryRepository } from "../storage/repositories/MemoryRepository.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { SessionCheckpointRepository } from "../storage/repositories/SessionCheckpointRepository.js";
import { TaskRepository } from "../storage/repositories/TaskRepository.js";
import { parseInput } from "./validation.js";

export const CONTEXT_TOKEN_ESTIMATOR_CONTRACT =
  "utf8_bytes_div_4_ceil" as const;

export function estimateContextTokens(serialized: string): number {
  return Math.ceil(Buffer.byteLength(serialized, "utf8") / 4);
}

export function hashContextContent(serialized: string): string {
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

const GOVERNED_THEMES = new Set<string>([
  "architecture",
  "domain_rule",
  "convention",
  "requirement",
  "constraint",
]);

const STAGE_ROLE_RANK: Record<string, number> = {
  active: 0,
  review: 1,
  backlog: 2,
  done: 3,
};

const PRIORITY_RANK: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export interface ProvidedContextBundleItem {
  readonly entityType: ContextProvidedEntityType;
  readonly entityId: string;
  readonly revisionNumber?: number;
  readonly contentHash: string;
  readonly section: string;
  readonly tokens: number;
  readonly serializedContent: string;
}

export interface AssembledContextBundle {
  readonly projectId: string;
  readonly triggerType: ContextTriggerType;
  readonly estimatorContract: typeof CONTEXT_TOKEN_ESTIMATOR_CONTRACT;
  readonly tokenBudget: number;
  readonly tokenEstimate: number;
  readonly truncated: boolean;
  readonly omittedCount: number;
  readonly availableCounts: ContextAvailableCounts;
  readonly items: ReadonlyArray<ProvidedContextBundleItem>;
}

export interface AssembleContextResult {
  readonly snapshot: ContextSnapshot;
  readonly bundle: AssembledContextBundle;
}

export interface ContextAuditTrail {
  readonly snapshots: ReadonlyArray<ContextSnapshot>;
  readonly systemObservedRetrievals: ReadonlyArray<ContextRetrievalEvent>;
  readonly agentReportedReferences: ReadonlyArray<ContextRetrievalEvent>;
}

interface RankedCandidate {
  readonly entityType: ContextProvidedEntityType;
  readonly entityId: string;
  readonly revisionNumber?: number;
  readonly section: string;
  readonly serializedContent: string;
}

function compareMemoryEntriesDeterministically(
  a: MemoryEntry,
  b: MemoryEntry,
): number {
  if (a.pinned !== b.pinned) {
    return a.pinned ? -1 : 1;
  }
  const relA = a.reliability === "approved" ? 0 : 1;
  const relB = b.reliability === "approved" ? 0 : 1;
  if (relA !== relB) {
    return relA - relB;
  }
  const govA = GOVERNED_THEMES.has(a.themeId) ? 0 : 1;
  const govB = GOVERNED_THEMES.has(b.themeId) ? 0 : 1;
  if (govA !== govB) {
    return govA - govB;
  }
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt > b.updatedAt ? -1 : 1;
  }
  return a.id.localeCompare(b.id);
}

function compareTasksDeterministically(a: Task, b: Task): number {
  const roleA = STAGE_ROLE_RANK[a.stageRole] ?? 99;
  const roleB = STAGE_ROLE_RANK[b.stageRole] ?? 99;
  if (roleA !== roleB) {
    return roleA - roleB;
  }
  const prioA = PRIORITY_RANK[a.priority] ?? 99;
  const prioB = PRIORITY_RANK[b.priority] ?? 99;
  if (prioA !== prioB) {
    return prioA - prioB;
  }
  if (a.sortOrder !== b.sortOrder) {
    return a.sortOrder - b.sortOrder;
  }
  return a.id.localeCompare(b.id);
}

export class ContextAssembler {
  private readonly txManager: SqliteTransactionManager;
  private readonly projectRepo: ProjectRepository;
  private readonly taskRepo: TaskRepository;
  private readonly memoryRepo: MemoryRepository;
  private readonly checkpointRepo: SessionCheckpointRepository;
  private readonly contextRepo: ContextSnapshotRepository;
  private readonly nowFn: () => Date;

  public constructor(
    txManager: SqliteTransactionManager,
    repos?: {
      readonly projectRepo?: ProjectRepository;
      readonly taskRepo?: TaskRepository;
      readonly memoryRepo?: MemoryRepository;
      readonly checkpointRepo?: SessionCheckpointRepository;
      readonly contextRepo?: ContextSnapshotRepository;
    },
    options?: { readonly now?: () => Date },
  ) {
    this.txManager = txManager;
    this.projectRepo = repos?.projectRepo ?? new ProjectRepository();
    this.taskRepo = repos?.taskRepo ?? new TaskRepository();
    this.memoryRepo = repos?.memoryRepo ?? new MemoryRepository();
    this.checkpointRepo =
      repos?.checkpointRepo ?? new SessionCheckpointRepository();
    this.contextRepo = repos?.contextRepo ?? new ContextSnapshotRepository();
    this.nowFn = options?.now ?? (() => new Date());
  }

  public async assembleContext(
    projectId: string,
    rawInput: AssembleContextInput,
  ): Promise<AssembleContextResult> {
    const input = parseInput(
      AssembleContextInputSchema,
      rawInput,
      "AssembleContext",
    );

    return this.txManager.runInTransaction((db) => {
      this.assertWritableProject(db, projectId);
      const project = this.projectRepo.findById(db, projectId)!;

      const sessionId = input.sessionId ?? null;
      const runId = input.runId ?? null;
      const taskId = input.taskId ?? null;
      const nowIso = this.nowFn().toISOString();

      // 1. Gather available sources deterministically
      const allActiveTasks = this.taskRepo.listByProject(db, projectId, {
        includeArchived: false,
      });

      const eligibleMemory = [
        ...this.memoryRepo.listEntries(db, projectId, {
          statuses: ["active"],
          reliabilities: ["approved", "verified"],
        }),
      ].sort(compareMemoryEntriesDeterministically);

      // Null-prototype accumulator so custom theme ids (e.g. "constructor") are counted as own keys.
      const memoryEntriesByTheme: Record<string, number> = Object.create(
        null,
      ) as Record<string, number>;
      for (const entry of eligibleMemory) {
        memoryEntriesByTheme[entry.themeId] =
          (memoryEntriesByTheme[entry.themeId] ?? 0) + 1;
      }

      let latestCheckpoint: SessionCheckpoint | null = null;
      if (runId !== null) {
        latestCheckpoint = this.checkpointRepo.findLatestByRun(db, runId);
      }
      if (latestCheckpoint === null && taskId !== null) {
        latestCheckpoint = this.checkpointRepo.findLatestByTask(
          db,
          projectId,
          taskId,
        );
      }
      if (latestCheckpoint === null && sessionId !== null) {
        latestCheckpoint = this.checkpointRepo.findLatestBySession(
          db,
          sessionId,
        );
      }

      const checkpointCount =
        sessionId !== null
          ? this.checkpointRepo.listBySession(db, sessionId).length
          : latestCheckpoint !== null
            ? 1
            : 0;

      const availableCounts: ContextAvailableCounts = {
        activeTasks: allActiveTasks.length,
        memoryEntriesByTheme,
        checkpoints: checkpointCount,
        totalMemoryEntries: eligibleMemory.length,
      };

      // 2. Build deterministic ranked candidate list
      const candidates: RankedCandidate[] = [];

      // Priority 1: Project overview / instructions
      candidates.push({
        entityType: "project",
        entityId: project.id,
        section: "project_instructions",
        serializedContent: JSON.stringify({
          id: project.id,
          name: project.name,
          keyPrefix: project.keyPrefix,
          description: project.description,
          workspacePath: project.workspacePath,
        }),
      });

      // Priority 2: Latest resumable SessionCheckpoint
      if (input.includeCheckpoint && latestCheckpoint !== null) {
        candidates.push({
          entityType: "checkpoint",
          entityId: latestCheckpoint.id,
          section: "session_checkpoint",
          serializedContent: JSON.stringify({
            id: latestCheckpoint.id,
            objective: latestCheckpoint.objective,
            currentState: latestCheckpoint.currentState,
            completedWork: latestCheckpoint.completedWork,
            decisions: latestCheckpoint.decisions,
            assumptions: latestCheckpoint.assumptions,
            blockers: latestCheckpoint.blockers,
            memoryRefs: latestCheckpoint.memoryRefs,
            nextAction: latestCheckpoint.nextAction,
            freshness: latestCheckpoint.freshness,
            stalenessReasons: latestCheckpoint.stalenessReasons,
          }),
        });
      }

      // Priority 3: Focused Task
      const focusedTask =
        taskId !== null
          ? (allActiveTasks.find((t) => t.id === taskId) ?? null)
          : null;
      if (focusedTask !== null) {
        candidates.push({
          entityType: "task",
          entityId: focusedTask.id,
          section: "focused_task",
          serializedContent: JSON.stringify({
            id: focusedTask.id,
            title: focusedTask.title,
            description: focusedTask.description,
            acceptanceCriteria: focusedTask.acceptanceCriteria,
            stageRole: focusedTask.stageRole,
            priority: focusedTask.priority,
            blocked: focusedTask.blocked,
            blockerReason: focusedTask.blockerReason,
            tags: focusedTask.tags,
            linkedFiles: focusedTask.linkedFiles,
          }),
        });
      }

      // Priority 4: Eligible Active Memory Entries (approved / verified only)
      if (input.includeMemory) {
        const selectedMemory = eligibleMemory.slice(0, input.maxMemoryEntries);
        for (const entry of selectedMemory) {
          candidates.push({
            entityType: "memory",
            entityId: entry.id,
            revisionNumber: entry.currentRevision,
            section: "project_memory",
            serializedContent: JSON.stringify({
              id: entry.id,
              themeId: entry.themeId,
              title: entry.title,
              canonicalKey: entry.canonicalKey,
              reliability: entry.reliability,
              revisionNumber: entry.currentRevision,
              pinned: entry.pinned,
              tags: entry.tags,
              payload: entry.payload,
            }),
          });
        }
      }

      // Priority 5: Other Active Tasks
      if (input.includeActiveTasks) {
        const otherTasks = allActiveTasks
          .filter((t) => t.id !== focusedTask?.id)
          .sort(compareTasksDeterministically)
          .slice(0, input.maxActiveTasks);

        for (const task of otherTasks) {
          candidates.push({
            entityType: "task",
            entityId: task.id,
            section: "active_tasks",
            serializedContent: JSON.stringify({
              id: task.id,
              title: task.title,
              stageRole: task.stageRole,
              priority: task.priority,
              blocked: task.blocked,
              tags: task.tags,
            }),
          });
        }
      }

      // 3. Pack under strict tokenBudget
      let tokenEstimate = 0;
      let omittedCount = 0;
      const bundleItems: ProvidedContextBundleItem[] = [];
      const providedItems: ContextProvidedItem[] = [];

      for (const candidate of candidates) {
        const tokens = estimateContextTokens(candidate.serializedContent);
        if (tokenEstimate + tokens > input.tokenBudget) {
          omittedCount += 1;
          continue;
        }

        const contentHash = hashContextContent(candidate.serializedContent);
        const providedItem: ContextProvidedItem = {
          entityType: candidate.entityType,
          entityId: candidate.entityId,
          ...(candidate.revisionNumber !== undefined
            ? { revisionNumber: candidate.revisionNumber }
            : {}),
          contentHash,
          section: candidate.section,
          tokens,
        };
        providedItems.push(providedItem);
        bundleItems.push({
          ...providedItem,
          serializedContent: candidate.serializedContent,
        });
        tokenEstimate += tokens;
      }

      const truncated = omittedCount > 0;
      const snapshot: ContextSnapshot = {
        id: `ctx_${randomUUID()}`,
        projectId,
        sessionId,
        runId,
        taskId,
        triggerType: input.triggerType,
        tokenBudget: input.tokenBudget,
        tokenEstimate,
        truncated,
        availableCounts,
        providedItems,
        createdAt: nowIso,
      };

      this.contextRepo.insertSnapshot(db, snapshot);

      const bundle: AssembledContextBundle = {
        projectId,
        triggerType: input.triggerType,
        estimatorContract: CONTEXT_TOKEN_ESTIMATOR_CONTRACT,
        tokenBudget: input.tokenBudget,
        tokenEstimate,
        truncated,
        omittedCount,
        availableCounts,
        items: bundleItems,
      };

      return { snapshot, bundle };
    });
  }

  public async recordSystemRetrieval(
    projectId: string,
    rawInput: RecordSystemRetrievalInput,
  ): Promise<ContextRetrievalEvent> {
    const input = parseInput(
      RecordSystemRetrievalInputSchema,
      rawInput,
      "RecordSystemRetrieval",
    );

    return this.txManager.runInTransaction((db) => {
      this.assertWritableProject(db, projectId);

      const event: ContextRetrievalEvent = {
        id: `cre_${randomUUID()}`,
        projectId,
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        snapshotId: input.snapshotId ?? null,
        toolName: input.toolName,
        queryParamsJson: JSON.stringify(input.queryParams),
        returnedEntityIds: [...input.returnedEntityIds],
        agentReportedUsedIds: [],
        attributionConfidence: "system_observed_retrieval",
        createdAt: this.nowFn().toISOString(),
      };
      this.contextRepo.insertRetrievalEvent(db, event);
      return event;
    });
  }

  public async recordAgentReportedReferences(
    projectId: string,
    rawInput: RecordAgentReportedReferencesInput,
  ): Promise<ContextRetrievalEvent> {
    const input = parseInput(
      RecordAgentReportedReferencesInputSchema,
      rawInput,
      "RecordAgentReportedReferences",
    );

    return this.txManager.runInTransaction((db) => {
      this.assertWritableProject(db, projectId);

      const event: ContextRetrievalEvent = {
        id: `cre_${randomUUID()}`,
        projectId,
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        snapshotId: input.snapshotId ?? null,
        toolName: input.toolName,
        queryParamsJson: "{}",
        returnedEntityIds: [],
        agentReportedUsedIds: [...input.agentReportedUsedIds],
        attributionConfidence: "agent_reported_reference",
        createdAt: this.nowFn().toISOString(),
      };
      this.contextRepo.insertRetrievalEvent(db, event);
      return event;
    });
  }

  /** Context writes are read-only for archived projects; audit reads stay available. */
  private assertWritableProject(
    db: Parameters<ProjectRepository["findById"]>[0],
    projectId: string,
  ): void {
    const project = this.projectRepo.findById(db, projectId);
    if (project === null) {
      throw new NotFoundError(`Project "${projectId}" was not found.`, {
        projectId,
      });
    }
    if (project.status === "archived") {
      throw new ArchivedProjectError(projectId);
    }
  }

  public getSnapshot(projectId: string, snapshotId: string): ContextSnapshot {
    const snapshot = this.txManager.runReadOnly((db) =>
      this.contextRepo.findSnapshotById(db, snapshotId),
    );
    if (snapshot === null || snapshot.projectId !== projectId) {
      throw new NotFoundError(
        `ContextSnapshot "${snapshotId}" was not found in project "${projectId}".`,
        { projectId, snapshotId },
      );
    }
    return snapshot;
  }

  public listSnapshots(
    projectId: string,
    options?: {
      readonly sessionId?: string;
      readonly runId?: string;
      readonly taskId?: string;
      readonly limit?: number;
    },
  ): ContextSnapshot[] {
    return this.txManager.runReadOnly((db) =>
      this.contextRepo.listSnapshotsByProject(db, projectId, options),
    );
  }

  public listRetrievalEvents(
    projectId: string,
    options?: {
      readonly sessionId?: string;
      readonly runId?: string;
      readonly snapshotId?: string;
      readonly attributionConfidence?: ContextAttributionConfidence;
      readonly limit?: number;
    },
  ): ContextRetrievalEvent[] {
    return this.txManager.runReadOnly((db) =>
      this.contextRepo.listRetrievalEvents(db, projectId, options),
    );
  }

  public getContextAuditTrail(
    projectId: string,
    options?: {
      readonly sessionId?: string;
      readonly runId?: string;
      readonly limit?: number;
    },
  ): ContextAuditTrail {
    return this.txManager.runReadOnly((db) => {
      const snapshots = this.contextRepo.listSnapshotsByProject(
        db,
        projectId,
        options,
      );
      const systemObservedRetrievals = this.contextRepo.listRetrievalEvents(
        db,
        projectId,
        {
          ...options,
          attributionConfidence: "system_observed_retrieval",
        },
      );
      const agentReportedReferences = this.contextRepo.listRetrievalEvents(
        db,
        projectId,
        {
          ...options,
          attributionConfidence: "agent_reported_reference",
        },
      );
      return {
        snapshots,
        systemObservedRetrievals,
        agentReportedReferences,
      };
    });
  }
}
