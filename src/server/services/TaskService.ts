import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CreateTaskInputSchema,
  MoveTaskInputSchema,
  UpdateTaskInputSchema,
  type ChecklistOperation,
  type CreateTaskInput,
  type MoveTaskInput,
  type MoveTaskResult,
  type Task,
  type TaskChecklistItem,
  type UpdateTaskInput,
  type WipWarning,
} from "../../shared/schemas/index.js";
import {
  ConflictError,
  DoneGateViolationError,
  ForbiddenApprovalError,
  InvariantViolationError,
  NotFoundError,
  ValidationError,
} from "../../shared/errors.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { LinkRepository } from "../storage/repositories/LinkRepository.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { asRow, requireNumber } from "../storage/repositories/rowHelpers.js";
import {
  TaskRepository,
  type TaskRowRecord,
} from "../storage/repositories/TaskRepository.js";
import { WorkflowRepository } from "../storage/repositories/WorkflowRepository.js";
import { EntityLinkService } from "./EntityLinkService.js";
import { type TimelineService } from "./TimelineService.js";
import {
  assertProjectWritable,
  parseInput,
  truncateSummary,
} from "./validation.js";

function mergeStringArray(
  current: ReadonlyArray<string>,
  replace: ReadonlyArray<string> | undefined,
  add: ReadonlyArray<string> | undefined,
  remove: ReadonlyArray<string> | undefined,
): string[] {
  let result = replace !== undefined ? [...replace] : [...current];
  if (remove !== undefined && remove.length > 0) {
    const removeSet = new Set(remove);
    result = result.filter((item) => !removeSet.has(item));
  }
  if (add !== undefined && add.length > 0) {
    const existingSet = new Set(result);
    for (const item of add) {
      if (!existingSet.has(item)) {
        result.push(item);
        existingSet.add(item);
      }
    }
  }
  return result;
}

function toTaskRowRecord(task: Task): TaskRowRecord {
  return {
    id: task.id,
    projectId: task.projectId,
    columnId: task.columnId,
    sortOrder: task.sortOrder,
    title: task.title,
    description: task.description,
    acceptanceCriteria: task.acceptanceCriteria,
    priority: task.priority,
    tags: task.tags,
    linkedFiles: task.linkedFiles,
    assignee: task.assignee,
    dueDate: task.dueDate,
    blocked: task.blocked,
    blockerReason: task.blockerReason,
    legacyColumnTitle: task.legacyColumnTitle,
    legacyColumnRole: task.legacyColumnRole,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    archivedAt: task.archivedAt,
  };
}

export class TaskService {
  private readonly txManager: SqliteTransactionManager;
  private readonly timelineService: TimelineService;
  private readonly projectRepo: ProjectRepository;
  private readonly workflowRepo: WorkflowRepository;
  private readonly taskRepo: TaskRepository;
  private readonly linkRepo: LinkRepository;
  private readonly entityLinkService: EntityLinkService;

  public constructor(
    txManager: SqliteTransactionManager,
    timelineService: TimelineService,
    projectRepo: ProjectRepository = new ProjectRepository(),
    workflowRepo: WorkflowRepository = new WorkflowRepository(),
    taskRepo: TaskRepository = new TaskRepository(),
    linkRepo: LinkRepository = new LinkRepository(),
    entityLinkService?: EntityLinkService,
  ) {
    this.txManager = txManager;
    this.timelineService = timelineService;
    this.projectRepo = projectRepo;
    this.workflowRepo = workflowRepo;
    this.taskRepo = taskRepo;
    this.linkRepo = linkRepo;
    this.entityLinkService =
      entityLinkService ??
      new EntityLinkService(txManager, timelineService, projectRepo, linkRepo);
  }

  /**
   * Synchronous helper usable inside an existing BEGIN IMMEDIATE transaction (e.g. IdeaService.promoteIdea).
   */
  public createTaskInTx(
    db: DatabaseSync,
    projectId: string,
    rawInput: CreateTaskInput,
    options?: { readonly emitTimeline?: boolean },
  ): Task {
    const input = parseInput(
      CreateTaskInputSchema,
      rawInput,
      "CreateTaskInput",
    );
    assertProjectWritable(db, this.projectRepo, projectId);

    if (input.idempotencyKey !== undefined) {
      const existing = this.taskRepo.findByIdempotencyKey(
        db,
        projectId,
        input.idempotencyKey,
      );
      if (existing !== null) {
        return existing;
      }
    }

    const targetColumn =
      input.columnId !== undefined
        ? this.workflowRepo.requireById(db, projectId, input.columnId)
        : this.workflowRepo.findFirstByRole(db, projectId, "backlog");

    if (targetColumn === null) {
      throw new InvariantViolationError(
        `Project "${projectId}" has no backlog workflow column.`,
        { projectId },
      );
    }
    if (targetColumn.role === "done") {
      throw new InvariantViolationError(
        `Tasks must be created in a non-terminal column (got done column "${targetColumn.id}").`,
        { projectId, columnId: targetColumn.id },
      );
    }

    const taskId = this.projectRepo.allocateTaskId(db, projectId);
    const sortOrder = this.taskRepo.getNextSortOrder(
      db,
      projectId,
      targetColumn.id,
    );
    const now = new Date().toISOString();

    const rowRecord: TaskRowRecord = {
      id: taskId,
      projectId,
      columnId: targetColumn.id,
      sortOrder,
      title: input.title,
      description: input.description,
      acceptanceCriteria: input.acceptanceCriteria,
      priority: input.priority,
      tags: [...new Set(input.tags)],
      linkedFiles: [...new Set(input.linkedFiles)],
      assignee: input.assignee,
      dueDate: input.dueDate,
      blocked: false,
      blockerReason: null,
      legacyColumnTitle: null,
      legacyColumnRole: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      idempotencyKey: input.idempotencyKey ?? null,
    };

    this.taskRepo.insert(db, rowRecord);

    const checklist: TaskChecklistItem[] = [];
    for (let index = 0; index < input.checklist.length; index += 1) {
      const draft = input.checklist[index];
      if (!draft) {
        continue;
      }
      const item: TaskChecklistItem = {
        id: `chk_${randomUUID()}`,
        projectId,
        taskId,
        text: draft.text,
        done: draft.done,
        sortOrder: index,
      };
      this.taskRepo.insertChecklistItem(db, item);
      checklist.push(item);
    }

    if (
      input.linkedMemoryIds !== undefined &&
      input.linkedMemoryIds.length > 0
    ) {
      const uniqueMemoryIds = [...new Set(input.linkedMemoryIds)];
      for (const memoryId of uniqueMemoryIds) {
        this.entityLinkService.createLinkInTx(db, projectId, {
          sourceType: "task",
          sourceId: taskId,
          targetType: "memory",
          targetId: memoryId,
          relation: "relates_to",
          actorType: input.actorType,
          actorId: input.actorId,
        });
      }
    }

    if (options?.emitTimeline !== false) {
      this.timelineService.recordInTx(db, {
        projectId,
        category: "task",
        eventType: "TaskCreated",
        significance: "normal",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Task ${taskId} "${rowRecord.title}" created in "${targetColumn.title}".`,
        entityType: "task",
        entityId: taskId,
        payload: {
          columnId: targetColumn.id,
          stageRole: targetColumn.role,
          priority: rowRecord.priority,
        },
      });
    }

    return {
      ...rowRecord,
      tags: [...rowRecord.tags],
      linkedFiles: [...rowRecord.linkedFiles],
      stageRole: targetColumn.role,
      checklist,
    };
  }

  public async createTask(
    projectId: string,
    rawInput: CreateTaskInput,
  ): Promise<Task> {
    return this.txManager.runInTransaction((db) =>
      this.createTaskInTx(db, projectId, rawInput),
    );
  }

  public getTask(projectId: string, taskId: string): Task {
    return this.txManager.runReadOnly((db) =>
      this.taskRepo.requireById(db, projectId, taskId),
    );
  }

  public listTasks(
    projectId: string,
    options?: {
      readonly includeArchived?: boolean;
      readonly columnId?: string;
    },
  ): ReadonlyArray<Task> {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      return this.taskRepo.listByProject(db, projectId, options);
    });
  }

  public searchTasks(
    projectId: string,
    options?: {
      readonly query?: string;
      readonly columnId?: string;
      readonly stageRole?: Task["stageRole"];
      readonly blocked?: boolean;
      readonly priority?: Task["priority"];
      readonly tag?: string;
      readonly assignee?: string;
      readonly includeArchived?: boolean;
      readonly limit?: number;
      readonly offset?: number;
    },
  ): { readonly total: number; readonly tasks: ReadonlyArray<Task> } {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      const all = this.taskRepo.listByProject(db, projectId, {
        includeArchived: options?.includeArchived,
        columnId: options?.columnId,
      });

      const q = options?.query?.trim().toLowerCase();
      const tagNeedle = options?.tag?.trim().toLowerCase();
      const assigneeNeedle = options?.assignee?.trim().toLowerCase();

      const filtered = all.filter((task) => {
        if (
          options?.stageRole !== undefined &&
          task.stageRole !== options.stageRole
        ) {
          return false;
        }
        if (
          options?.blocked !== undefined &&
          task.blocked !== options.blocked
        ) {
          return false;
        }
        if (
          options?.priority !== undefined &&
          task.priority !== options.priority
        ) {
          return false;
        }
        if (
          tagNeedle !== undefined &&
          tagNeedle.length > 0 &&
          !task.tags.some((t) => t.toLowerCase() === tagNeedle)
        ) {
          return false;
        }
        if (
          assigneeNeedle !== undefined &&
          assigneeNeedle.length > 0 &&
          (task.assignee?.toLowerCase() ?? "") !== assigneeNeedle
        ) {
          return false;
        }
        if (q !== undefined && q.length > 0) {
          const haystack = [
            task.id,
            task.title,
            task.description,
            task.acceptanceCriteria,
            task.blockerReason ?? "",
            ...task.tags,
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(q)) {
            return false;
          }
        }
        return true;
      });

      const offset = options?.offset ?? 0;
      const limit = options?.limit ?? filtered.length;
      return {
        total: filtered.length,
        tasks: filtered.slice(offset, offset + limit),
      };
    });
  }

  public async updateTask(
    projectId: string,
    taskId: string,
    rawInput: UpdateTaskInput,
  ): Promise<Task> {
    const input = parseInput(
      UpdateTaskInputSchema,
      rawInput,
      "UpdateTaskInput",
    );

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const existing = this.taskRepo.requireById(db, projectId, taskId);
      if (existing.archivedAt !== null) {
        throw new InvariantViolationError(
          `Archived task "${taskId}" is read-only. Restore it first.`,
          { projectId, taskId },
        );
      }
      const now = new Date().toISOString();

      const updatedRow: TaskRowRecord = {
        ...toTaskRowRecord(existing),
        title: input.title ?? existing.title,
        description: input.description ?? existing.description,
        acceptanceCriteria:
          input.acceptanceCriteria ?? existing.acceptanceCriteria,
        priority: input.priority ?? existing.priority,
        tags: mergeStringArray(
          existing.tags,
          input.tags,
          input.addTags,
          input.removeTags,
        ),
        linkedFiles: mergeStringArray(
          existing.linkedFiles,
          input.linkedFiles,
          input.addLinkedFiles,
          input.removeLinkedFiles,
        ),
        assignee:
          input.assignee !== undefined ? input.assignee : existing.assignee,
        dueDate: input.dueDate !== undefined ? input.dueDate : existing.dueDate,
        updatedAt: now,
      };

      this.taskRepo.update(db, updatedRow);

      if (input.checklistOps !== undefined && input.checklistOps.length > 0) {
        this.applyChecklistOps(db, projectId, taskId, input.checklistOps);
      }

      let removedLinkCount = 0;
      if (input.removeLinks !== undefined && input.removeLinks.length > 0) {
        const uniqueRemoveIds = [...new Set(input.removeLinks)];
        for (const linkId of uniqueRemoveIds) {
          this.entityLinkService.deleteLinkInTx(db, projectId, linkId, {
            actorType: input.actorType,
            actorId: input.actorId,
            expectedEntity: { entityType: "task", entityId: taskId },
          });
          removedLinkCount += 1;
        }
      }

      let addedLinkCount = 0;
      if (input.addLinks !== undefined && input.addLinks.length > 0) {
        for (const linkSpec of input.addLinks) {
          this.entityLinkService.createLinkInTx(db, projectId, {
            sourceType: "task",
            sourceId: taskId,
            targetType: linkSpec.targetType,
            targetId: linkSpec.targetId,
            relation: linkSpec.relation,
            actorType: input.actorType,
            actorId: input.actorId,
          });
          addedLinkCount += 1;
        }
      }

      this.timelineService.recordInTx(db, {
        projectId,
        category: "task",
        eventType: "TaskUpdated",
        significance: "normal",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Task ${taskId} updated.`,
        entityType: "task",
        entityId: taskId,
        payload: {
          checklistOpCount: input.checklistOps?.length ?? 0,
          tagCount: updatedRow.tags.length,
          addedLinkCount,
          removedLinkCount,
        },
      });

      return this.taskRepo.requireById(db, projectId, taskId);
    });
  }

  private applyChecklistOps(
    db: DatabaseSync,
    projectId: string,
    taskId: string,
    ops: ReadonlyArray<ChecklistOperation>,
  ): void {
    for (const op of ops) {
      const current = this.taskRepo.listChecklist(db, projectId, taskId);

      if (op.op === "add") {
        const nextOrder =
          op.sortOrder ??
          current.reduce((max, item) => Math.max(max, item.sortOrder + 1), 0);
        this.taskRepo.insertChecklistItem(db, {
          id: op.id ?? `chk_${randomUUID()}`,
          projectId,
          taskId,
          text: op.text,
          done: op.done ?? false,
          sortOrder: nextOrder,
        });
      } else if (op.op === "toggle") {
        const target = current.find((item) => item.id === op.itemId);
        if (!target) {
          throw new NotFoundError(
            `Checklist item "${op.itemId}" not found on task "${taskId}".`,
            { projectId, taskId, itemId: op.itemId },
          );
        }
        this.taskRepo.updateChecklistItem(db, {
          ...target,
          done: op.done !== undefined ? op.done : !target.done,
        });
      } else if (op.op === "updateText") {
        const target = current.find((item) => item.id === op.itemId);
        if (!target) {
          throw new NotFoundError(
            `Checklist item "${op.itemId}" not found on task "${taskId}".`,
            { projectId, taskId, itemId: op.itemId },
          );
        }
        this.taskRepo.updateChecklistItem(db, {
          ...target,
          text: op.text,
        });
      } else if (op.op === "remove") {
        this.taskRepo.deleteChecklistItem(db, projectId, taskId, op.itemId);
      } else if (op.op === "reorder") {
        const byId = new Map(current.map((item) => [item.id, item]));
        if (op.orderedItemIds.length !== current.length) {
          throw new ValidationError(
            "Checklist reorder must include every existing checklist item ID exactly once.",
            {
              expectedCount: current.length,
              providedCount: op.orderedItemIds.length,
            },
          );
        }
        const seen = new Set<string>();
        for (let idx = 0; idx < op.orderedItemIds.length; idx += 1) {
          const itemId = op.orderedItemIds[idx];
          if (!itemId || seen.has(itemId)) {
            throw new ValidationError(
              "Duplicate or missing itemId in checklist reorder.",
            );
          }
          const existing = byId.get(itemId);
          if (!existing) {
            throw new NotFoundError(
              `Checklist item "${itemId}" not found on task "${taskId}".`,
              { projectId, taskId, itemId },
            );
          }
          seen.add(itemId);
          this.taskRepo.updateChecklistItem(db, {
            ...existing,
            sortOrder: idx,
          });
        }
      }
    }
  }

  public async moveTask(
    projectId: string,
    taskId: string,
    rawInput: MoveTaskInput,
  ): Promise<MoveTaskResult> {
    const input = parseInput(MoveTaskInputSchema, rawInput, "MoveTaskInput");

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const existing = this.taskRepo.requireById(db, projectId, taskId);
      if (existing.archivedAt !== null) {
        throw new InvariantViolationError(
          `Archived task "${taskId}" cannot be moved across columns. Restore it first.`,
          { projectId, taskId },
        );
      }

      const targetColumn = this.workflowRepo.requireById(
        db,
        projectId,
        input.targetColumnId,
      );

      // Done Gate (non-negotiable): entering OR exiting a terminal "done" column
      // requires explicit human action AND confirmation.
      const isEnteringDone = targetColumn.role === "done";
      const isReopeningFromDone =
        existing.stageRole === "done" && targetColumn.role !== "done";
      if (
        (isEnteringDone || isReopeningFromDone) &&
        (input.actorType !== "human" || !input.confirmDoneMove)
      ) {
        throw new DoneGateViolationError(taskId, targetColumn.id);
      }

      const nextSortOrder =
        input.sortOrder !== undefined
          ? this.taskRepo.resequenceColumnForMove(
              db,
              projectId,
              targetColumn.id,
              taskId,
              input.sortOrder,
            )
          : targetColumn.id === existing.columnId
            ? existing.sortOrder
            : this.taskRepo.getNextSortOrder(db, projectId, targetColumn.id);

      const now = new Date().toISOString();
      this.taskRepo.update(db, {
        ...toTaskRowRecord(existing),
        columnId: targetColumn.id,
        sortOrder: nextSortOrder,
        updatedAt: now,
      });

      const activeInTarget = this.workflowRepo.countActiveTasks(
        db,
        projectId,
        targetColumn.id,
      );
      const wipWarning: WipWarning | null =
        targetColumn.wipLimit !== null && activeInTarget > targetColumn.wipLimit
          ? {
              columnId: targetColumn.id,
              columnTitle: targetColumn.title,
              currentCount: activeInTarget,
              wipLimit: targetColumn.wipLimit,
            }
          : null;

      this.timelineService.recordInTx(db, {
        projectId,
        category: "task",
        eventType: isReopeningFromDone ? "TaskReopened" : "TaskMoved",
        significance:
          targetColumn.role === "done" || isReopeningFromDone
            ? "milestone"
            : "normal",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: isReopeningFromDone
          ? `Task ${taskId} reopened from done to "${targetColumn.title}" (${targetColumn.role}).`
          : `Task ${taskId} moved to "${targetColumn.title}" (${targetColumn.role}).`,
        entityType: "task",
        entityId: taskId,
        payload: {
          fromColumnId: existing.columnId,
          toColumnId: targetColumn.id,
          fromRole: existing.stageRole,
          toRole: targetColumn.role,
          reopenedFromDone: isReopeningFromDone,
          wipWarning: wipWarning !== null,
        },
      });

      const updated = this.taskRepo.requireById(db, projectId, taskId);
      return { task: updated, wipWarning };
    });
  }

  public async setBlocked(
    projectId: string,
    taskId: string,
    blocked: boolean,
    blockerReason: string | null,
    actor?: {
      readonly actorType?: "human" | "agent" | "system";
      readonly actorId?: string;
    },
  ): Promise<Task> {
    if (
      blocked &&
      (blockerReason === null || blockerReason.trim().length === 0)
    ) {
      throw new ValidationError(
        "A non-empty blockerReason is required when blocking a task.",
      );
    }

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const existing = this.taskRepo.requireById(db, projectId, taskId);
      if (existing.archivedAt !== null) {
        throw new InvariantViolationError(
          `Archived task "${taskId}" is read-only. Restore it first.`,
          { projectId, taskId },
        );
      }
      const now = new Date().toISOString();
      const normalizedReason = blocked ? (blockerReason?.trim() ?? null) : null;

      this.taskRepo.update(db, {
        ...toTaskRowRecord(existing),
        blocked,
        blockerReason: normalizedReason,
        updatedAt: now,
      });

      this.timelineService.recordInTx(db, {
        projectId,
        category: "task",
        eventType: blocked ? "TaskBlocked" : "TaskUnblocked",
        significance: "normal",
        actorType: actor?.actorType ?? "human",
        actorId: actor?.actorId ?? "human",
        summary: truncateSummary(
          blocked
            ? `Task ${taskId} blocked: ${normalizedReason ?? ""}`
            : `Task ${taskId} unblocked.`,
        ),
        entityType: "task",
        entityId: taskId,
        payload: { blocked, blockerReason: normalizedReason },
      });

      return this.taskRepo.requireById(db, projectId, taskId);
    });
  }

  public async setArchived(
    projectId: string,
    taskId: string,
    archived: boolean,
    actor?: {
      readonly actorType?: "human" | "agent" | "system";
      readonly actorId?: string;
    },
  ): Promise<Task> {
    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const existing = this.taskRepo.requireById(db, projectId, taskId);
      const now = new Date().toISOString();

      this.taskRepo.update(db, {
        ...toTaskRowRecord(existing),
        archivedAt: archived ? now : null,
        updatedAt: now,
      });

      this.timelineService.recordInTx(db, {
        projectId,
        category: "task",
        eventType: archived ? "TaskArchived" : "TaskRestored",
        significance: "normal",
        actorType: actor?.actorType ?? "human",
        actorId: actor?.actorId ?? "human",
        summary: archived
          ? `Task ${taskId} archived.`
          : `Task ${taskId} restored.`,
        entityType: "task",
        entityId: taskId,
        payload: { archived },
      });

      return this.taskRepo.requireById(db, projectId, taskId);
    });
  }

  public async deleteTask(
    projectId: string,
    taskId: string,
    actor?: {
      readonly actorType?: "human" | "agent" | "system";
      readonly actorId?: string;
    },
  ): Promise<{
    readonly deletedTaskId: string;
    readonly removedLinkIds: ReadonlyArray<string>;
  }> {
    return this.txManager.runInTransaction((db) => {
      if (actor?.actorType !== "human") {
        throw new ForbiddenApprovalError(
          `Permanently deleting task "${taskId}" requires an explicit human actor.`,
          { projectId, taskId, actorType: actor?.actorType ?? "missing" },
        );
      }
      assertProjectWritable(db, this.projectRepo, projectId);
      const existing = this.taskRepo.requireById(db, projectId, taskId);

      // Continuity records (sessions, runs, checkpoints, snapshots) reference
      // tasks with ON DELETE RESTRICT and are append-only, so a task with that
      // history cannot be hard-deleted. Reject before any link cleanup so the
      // whole operation fails cleanly; callers should archive instead.
      const continuityRaw = db
        .prepare(
          `SELECT (
            (SELECT COUNT(*) FROM agent_sessions WHERE project_id = ? AND active_task_id = ?) +
            (SELECT COUNT(*) FROM execution_runs WHERE project_id = ? AND task_id = ?) +
            (SELECT COUNT(*) FROM session_checkpoints WHERE project_id = ? AND task_id = ?) +
            (SELECT COUNT(*) FROM context_snapshots WHERE project_id = ? AND task_id = ?)
          ) AS cnt;`,
        )
        .get(
          projectId,
          taskId,
          projectId,
          taskId,
          projectId,
          taskId,
          projectId,
          taskId,
        );
      const continuityCount = requireNumber(
        asRow(continuityRaw, "tasks.deleteContinuityCount"),
        "cnt",
        "tasks.deleteContinuityCount",
      );
      if (continuityCount > 0) {
        throw new ConflictError(
          `Task ${taskId} has ${continuityCount} session continuity record(s) and cannot be permanently deleted. Archive the task instead.`,
          { taskId, continuityRecordCount: continuityCount },
        );
      }

      // Explicit link deletion + audit logging in same transaction (backed by AFTER DELETE trigger).
      const removedLinks = this.linkRepo.deleteByEntity(
        db,
        projectId,
        "task",
        taskId,
      );
      const removedLinkIds = removedLinks.map((link) => link.id);

      this.taskRepo.delete(db, projectId, taskId);

      this.timelineService.recordInTx(db, {
        projectId,
        category: "task",
        eventType: "TaskDeleted",
        significance: "audit",
        actorType: actor.actorType,
        actorId: actor.actorId ?? "human",
        summary: `Task ${taskId} ("${existing.title}") permanently deleted (${removedLinkIds.length} link(s) removed).`,
        entityType: "task",
        entityId: taskId,
        payload: {
          title: existing.title,
          removedLinkIds,
        },
      });

      return { deletedTaskId: taskId, removedLinkIds };
    });
  }
}
