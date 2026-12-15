import { randomUUID } from "node:crypto";
import {
  CaptureIdeaInputSchema,
  PromoteIdeaInputSchema,
  UpdateIdeaInputSchema,
  type CaptureIdeaInput,
  type EntityLink,
  type Idea,
  type PromoteIdeaInput,
  type PromoteIdeaResult,
  type Task,
  type UpdateIdeaInput,
} from "../../shared/schemas/index.js";
import {
  InvariantViolationError,
  ValidationError,
} from "../../shared/errors.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { IdeaRepository } from "../storage/repositories/IdeaRepository.js";
import { LinkRepository } from "../storage/repositories/LinkRepository.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { type TaskService } from "./TaskService.js";
import { type TimelineService } from "./TimelineService.js";
import {
  assertProjectWritable,
  parseInput,
  truncateSummary,
} from "./validation.js";

export interface PromoteIdeaExecutionHooks {
  /** Optional seam for deterministic mid-transaction fault-injection testing (Acceptance #13). */
  readonly onAfterTaskCreatedInTx?: (task: Task, index: number) => void;
}

export class IdeaService {
  private readonly txManager: SqliteTransactionManager;
  private readonly timelineService: TimelineService;
  private readonly taskService: TaskService;
  private readonly projectRepo: ProjectRepository;
  private readonly ideaRepo: IdeaRepository;
  private readonly linkRepo: LinkRepository;

  public constructor(
    txManager: SqliteTransactionManager,
    timelineService: TimelineService,
    taskService: TaskService,
    projectRepo: ProjectRepository = new ProjectRepository(),
    ideaRepo: IdeaRepository = new IdeaRepository(),
    linkRepo: LinkRepository = new LinkRepository(),
  ) {
    this.txManager = txManager;
    this.timelineService = timelineService;
    this.taskService = taskService;
    this.projectRepo = projectRepo;
    this.ideaRepo = ideaRepo;
    this.linkRepo = linkRepo;
  }

  public async captureIdea(
    projectId: string,
    rawInput: CaptureIdeaInput,
  ): Promise<Idea> {
    const input = parseInput(
      CaptureIdeaInputSchema,
      rawInput,
      "CaptureIdeaInput",
    );

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const ideaId = this.projectRepo.allocateIdeaId(db, projectId);
      const now = new Date().toISOString();

      const idea: Idea = {
        id: ideaId,
        projectId,
        title: input.title,
        summary: input.summary,
        explorationNotes: input.explorationNotes,
        status: "captured",
        priority: input.priority,
        tags: [...new Set(input.tags)],
        pinned: input.pinned,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };

      this.ideaRepo.insert(db, idea);
      this.timelineService.recordInTx(db, {
        projectId,
        category: "idea",
        eventType: "IdeaCaptured",
        significance: "normal",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Idea ${ideaId} "${idea.title}" captured.`,
        entityType: "idea",
        entityId: ideaId,
        payload: { priority: idea.priority },
      });

      return idea;
    });
  }

  public getIdea(projectId: string, ideaId: string): Idea {
    return this.txManager.runReadOnly((db) =>
      this.ideaRepo.requireById(db, projectId, ideaId),
    );
  }

  public listIdeas(
    projectId: string,
    options?: {
      readonly includeArchived?: boolean;
      readonly status?: Idea["status"];
    },
  ): ReadonlyArray<Idea> {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      return this.ideaRepo.listByProject(db, projectId, options);
    });
  }

  public searchIdeas(
    projectId: string,
    options?: {
      readonly query?: string;
      readonly status?: Idea["status"];
      readonly tag?: string;
      readonly pinnedOnly?: boolean;
      readonly includeArchived?: boolean;
      readonly limit?: number;
      readonly offset?: number;
    },
  ): { readonly total: number; readonly ideas: ReadonlyArray<Idea> } {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      const all = this.ideaRepo.listByProject(db, projectId, {
        includeArchived:
          options?.includeArchived ?? options?.status === "archived",
        status: options?.status,
      });

      const q = options?.query?.trim().toLowerCase();
      const tagNeedle = options?.tag?.trim().toLowerCase();

      const filtered = all.filter((idea) => {
        if (options?.pinnedOnly === true && !idea.pinned) {
          return false;
        }
        if (
          tagNeedle !== undefined &&
          tagNeedle.length > 0 &&
          !idea.tags.some((t) => t.toLowerCase() === tagNeedle)
        ) {
          return false;
        }
        if (q !== undefined && q.length > 0) {
          const haystack = [
            idea.id,
            idea.title,
            idea.summary,
            idea.explorationNotes,
            ...idea.tags,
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
        ideas: filtered.slice(offset, offset + limit),
      };
    });
  }

  public async updateIdea(
    projectId: string,
    ideaId: string,
    rawInput: UpdateIdeaInput,
  ): Promise<Idea> {
    const input = parseInput(
      UpdateIdeaInputSchema,
      rawInput,
      "UpdateIdeaInput",
    );

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const existing = this.ideaRepo.requireById(db, projectId, ideaId);
      const now = new Date().toISOString();

      const nextExplorationNotes =
        input.explorationNotes !== undefined
          ? input.explorationNotes
          : existing.explorationNotes;

      let nextStatus: Idea["status"] = existing.status;
      let nextArchivedAt: string | null = existing.archivedAt;

      if (input.status !== undefined && input.archived !== undefined) {
        if ((input.status === "archived") !== input.archived) {
          throw new ValidationError(
            `Conflicting status ("${input.status}") and archived (${String(input.archived)}) flags.`,
            { ideaId, status: input.status, archived: input.archived },
          );
        }
      }

      const hasDerivedTasks = this.ideaRepo.hasDerivedTasks(
        db,
        projectId,
        ideaId,
      );

      if (input.status !== undefined) {
        if (input.status === "promoted" && existing.status !== "promoted") {
          if (existing.status === "archived" && hasDerivedTasks) {
            nextStatus = "promoted";
            nextArchivedAt = null;
          } else {
            throw new ValidationError(
              'Idea status cannot be set to "promoted" directly; use idea_promote instead.',
              { ideaId, status: input.status },
            );
          }
        } else if (input.status === "archived") {
          nextStatus = "archived";
          nextArchivedAt = existing.archivedAt ?? now;
        } else {
          if (existing.status === "promoted" || hasDerivedTasks) {
            throw new ValidationError(
              `Promoted idea "${ideaId}" cannot be demoted to "${input.status}".`,
              { ideaId, currentStatus: existing.status, status: input.status },
            );
          }
          nextStatus = input.status;
          nextArchivedAt = null;
        }
      } else if (input.archived === true) {
        nextStatus = "archived";
        nextArchivedAt = existing.archivedAt ?? now;
      } else if (input.archived === false && existing.status === "archived") {
        nextArchivedAt = null;
        if (hasDerivedTasks) {
          nextStatus = "promoted";
        } else if (nextExplorationNotes.trim().length > 0) {
          nextStatus = "exploring";
        } else {
          nextStatus = "captured";
        }
      } else if (
        existing.status === "captured" &&
        input.explorationNotes !== undefined &&
        input.explorationNotes.trim().length > 0
      ) {
        nextStatus = "exploring";
      }

      const updated: Idea = {
        ...existing,
        title: input.title ?? existing.title,
        summary: input.summary ?? existing.summary,
        explorationNotes: nextExplorationNotes,
        status: nextStatus,
        priority: input.priority ?? existing.priority,
        tags:
          input.tags !== undefined ? [...new Set(input.tags)] : existing.tags,
        pinned: input.pinned !== undefined ? input.pinned : existing.pinned,
        updatedAt: now,
        archivedAt: nextArchivedAt,
      };

      const archivedNow =
        existing.status !== "archived" && nextStatus === "archived";
      const restoredNow =
        existing.status === "archived" && nextStatus !== "archived";

      this.ideaRepo.update(db, updated);
      this.timelineService.recordInTx(db, {
        projectId,
        category: "idea",
        eventType: archivedNow
          ? "IdeaArchived"
          : restoredNow
            ? "IdeaRestored"
            : "IdeaUpdated",
        significance: "normal",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Idea ${ideaId} updated (status: ${updated.status}).`,
        entityType: "idea",
        entityId: ideaId,
        payload: { previousStatus: existing.status, status: updated.status },
      });

      return updated;
    });
  }

  /**
   * Atomically promotes an Idea into 1..N Tasks in a non-terminal column,
   * creates EntityLink(task, "derived_from", idea) for each task, and sets idea.status = "promoted".
   * Repeatable across phases (POD-05).
   */
  public async promoteIdea(
    projectId: string,
    ideaId: string,
    rawInput: PromoteIdeaInput,
    hooks?: PromoteIdeaExecutionHooks,
  ): Promise<PromoteIdeaResult> {
    const input = parseInput(
      PromoteIdeaInputSchema,
      rawInput,
      "PromoteIdeaInput",
    );

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const existing = this.ideaRepo.requireById(db, projectId, ideaId);
      if (existing.status === "archived") {
        throw new InvariantViolationError(
          `Archived idea "${ideaId}" cannot be promoted. Restore it first.`,
          { projectId, ideaId },
        );
      }

      const now = new Date().toISOString();
      const createdTasks: Task[] = [];
      const createdLinks: EntityLink[] = [];

      for (let index = 0; index < input.tasks.length; index += 1) {
        const draft = input.tasks[index];
        if (!draft) {
          continue;
        }
        const task = this.taskService.createTaskInTx(
          db,
          projectId,
          {
            columnId: input.targetColumnId,
            title: draft.title,
            description: draft.description,
            acceptanceCriteria: draft.acceptanceCriteria,
            priority: draft.priority ?? existing.priority,
            tags: draft.tags ?? existing.tags,
            linkedFiles: draft.linkedFiles,
            checklist: draft.checklist,
            actorType: input.actorType,
            actorId: input.actorId,
          },
          { emitTimeline: false },
        );

        const link: EntityLink = {
          id: `lnk_${randomUUID()}`,
          projectId,
          sourceType: "task",
          sourceId: task.id,
          targetType: "idea",
          targetId: ideaId,
          relation: "derived_from",
          createdBy: input.actorId,
          createdAt: now,
        };
        this.linkRepo.insert(db, link);

        createdTasks.push(task);
        createdLinks.push(link);

        hooks?.onAfterTaskCreatedInTx?.(task, index);
      }

      const promotedIdea: Idea = {
        ...existing,
        status: "promoted",
        updatedAt: now,
      };
      this.ideaRepo.update(db, promotedIdea);

      this.timelineService.recordInTx(db, {
        projectId,
        category: "idea",
        eventType: "IdeaPromoted",
        significance: "milestone",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: truncateSummary(
          `Idea ${ideaId} promoted into ${createdTasks.length} task(s): ${createdTasks.map((t) => t.id).join(", ")}.`,
        ),
        entityType: "idea",
        entityId: ideaId,
        payload: {
          taskIds: createdTasks.map((t) => t.id),
          linkIds: createdLinks.map((l) => l.id),
        },
      });

      return {
        idea: promotedIdea,
        tasks: createdTasks,
        links: createdLinks,
      };
    });
  }
}
