import { randomUUID } from "node:crypto";
import {
  CreateWorkflowColumnInputSchema,
  DeleteWorkflowColumnInputSchema,
  UpdateWorkflowColumnInputSchema,
  type CreateWorkflowColumnInput,
  type DeleteWorkflowColumnInput,
  type UpdateWorkflowColumnInput,
  type WorkflowColumn,
  type WorkflowRole,
} from "../../shared/schemas/index.js";
import {
  ColumnNotEmptyError,
  DoneGateViolationError,
  InvariantViolationError,
  RoleChangeConfirmationRequiredError,
  ValidationError,
} from "../../shared/errors.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { WorkflowRepository } from "../storage/repositories/WorkflowRepository.js";
import { type TimelineService } from "./TimelineService.js";
import { assertProjectWritable, parseInput } from "./validation.js";

const REQUIRED_MIN_ROLES: ReadonlyArray<WorkflowRole> = [
  "backlog",
  "active",
  "done",
];

function assertMinimumWorkflowValid(
  columns: ReadonlyArray<WorkflowColumn>,
): void {
  const counts: Record<WorkflowRole, number> = {
    backlog: 0,
    active: 0,
    review: 0,
    done: 0,
  };
  for (const col of columns) {
    counts[col.role] += 1;
  }
  for (const role of REQUIRED_MIN_ROLES) {
    if (counts[role] < 1) {
      throw new InvariantViolationError(
        `Workflow must retain at least 1 "${role}" column (POD-03 Option A).`,
        { missingRole: role },
      );
    }
  }
}

export class WorkflowService {
  private readonly txManager: SqliteTransactionManager;
  private readonly projectRepo: ProjectRepository;
  private readonly workflowRepo: WorkflowRepository;
  private readonly timelineService: TimelineService;

  public constructor(
    txManager: SqliteTransactionManager,
    timelineService: TimelineService,
    projectRepo: ProjectRepository = new ProjectRepository(),
    workflowRepo: WorkflowRepository = new WorkflowRepository(),
  ) {
    this.txManager = txManager;
    this.timelineService = timelineService;
    this.projectRepo = projectRepo;
    this.workflowRepo = workflowRepo;
  }

  public listColumns(projectId: string): ReadonlyArray<WorkflowColumn> {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      return this.workflowRepo.listByProject(db, projectId);
    });
  }

  public async addColumn(
    projectId: string,
    rawInput: CreateWorkflowColumnInput,
  ): Promise<WorkflowColumn> {
    const input = parseInput(
      CreateWorkflowColumnInputSchema,
      rawInput,
      "CreateWorkflowColumnInput",
    );

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const existing = this.workflowRepo.listByProject(db, projectId);
      const nextOrder =
        input.sortOrder ??
        existing.reduce((max, col) => Math.max(max, col.sortOrder + 1), 0);

      const column: WorkflowColumn = {
        id: input.id ?? `col_${randomUUID()}`,
        projectId,
        title: input.title,
        role: input.role,
        color: input.color,
        sortOrder: nextOrder,
        wipLimit: input.wipLimit,
        action: input.action,
      };

      this.workflowRepo.insert(db, column);
      this.timelineService.recordInTx(db, {
        projectId,
        category: "project",
        eventType: "WorkflowColumnAdded",
        significance: "normal",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Workflow column "${column.title}" (${column.role}) added.`,
        entityType: "project",
        entityId: projectId,
        payload: {
          columnId: column.id,
          title: column.title,
          role: column.role,
        },
      });

      return column;
    });
  }

  public async updateColumn(
    projectId: string,
    columnId: string,
    rawInput: UpdateWorkflowColumnInput,
  ): Promise<WorkflowColumn> {
    const input = parseInput(
      UpdateWorkflowColumnInputSchema,
      rawInput,
      "UpdateWorkflowColumnInput",
    );

    return this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const existing = this.workflowRepo.requireById(db, projectId, columnId);
      const roleChanged =
        input.role !== undefined && input.role !== existing.role;

      if (input.role !== undefined && input.role !== existing.role) {
        if (input.actorType !== "human") {
          if (input.role === "done") {
            throw new DoneGateViolationError(`column:${columnId}`, columnId);
          }
          throw new InvariantViolationError(
            `Only a human may change workflow column "${columnId}" role.`,
            { columnId, actorType: input.actorType },
          );
        }
        if (!input.confirmRoleChange) {
          throw new RoleChangeConfirmationRequiredError(
            columnId,
            existing.role,
            input.role,
          );
        }
      }

      const updated: WorkflowColumn = {
        ...existing,
        title: input.title ?? existing.title,
        role: input.role ?? existing.role,
        color: input.color ?? existing.color,
        sortOrder: input.sortOrder ?? existing.sortOrder,
        wipLimit:
          input.wipLimit !== undefined ? input.wipLimit : existing.wipLimit,
        action: input.action !== undefined ? input.action : existing.action,
      };

      if (roleChanged) {
        const allColumns = this.workflowRepo
          .listByProject(db, projectId)
          .map((col) => (col.id === columnId ? updated : col));
        assertMinimumWorkflowValid(allColumns);
      }

      this.workflowRepo.update(db, updated);

      if (roleChanged) {
        this.timelineService.recordInTx(db, {
          projectId,
          category: "project",
          eventType: "WorkflowColumnRoleChanged",
          significance: "milestone",
          actorType: input.actorType,
          actorId: input.actorId,
          summary: `Workflow column "${updated.title}" role changed from "${existing.role}" to "${updated.role}".`,
          entityType: "project",
          entityId: projectId,
          payload: {
            columnId,
            fromRole: existing.role,
            toRole: updated.role,
          },
        });
      }

      return updated;
    });
  }

  public async deleteColumn(
    projectId: string,
    columnId: string,
    rawInput: DeleteWorkflowColumnInput = {},
  ): Promise<void> {
    const input = parseInput(
      DeleteWorkflowColumnInputSchema,
      rawInput,
      "DeleteWorkflowColumnInput",
    );

    await this.txManager.runInTransaction((db) => {
      assertProjectWritable(db, this.projectRepo, projectId);
      const target = this.workflowRepo.requireById(db, projectId, columnId);
      const allColumns = this.workflowRepo.listByProject(db, projectId);
      const remaining = allColumns.filter((col) => col.id !== columnId);
      assertMinimumWorkflowValid(remaining);

      const now = new Date().toISOString();
      const activeCount = this.workflowRepo.countActiveTasks(
        db,
        projectId,
        columnId,
      );
      if (activeCount > 0) {
        if (!input.reassignToColumnId) {
          throw new ColumnNotEmptyError(columnId, activeCount);
        }
        if (input.reassignToColumnId === columnId) {
          throw new ValidationError(
            "reassignToColumnId must reference a different column.",
            { columnId },
          );
        }
        const reassignCol = this.workflowRepo.requireById(
          db,
          projectId,
          input.reassignToColumnId,
        );
        if (reassignCol.role === "done" && input.actorType !== "human") {
          throw new DoneGateViolationError(
            `column:${columnId}`,
            reassignCol.id,
          );
        }
        this.workflowRepo.reassignActiveTasks(
          db,
          projectId,
          columnId,
          input.reassignToColumnId,
          now,
        );
      }

      const archivedCount = this.workflowRepo.countArchivedTasks(
        db,
        projectId,
        columnId,
      );
      if (archivedCount > 0) {
        let fallbackColumnId = input.reassignArchivedToColumnId;
        if (fallbackColumnId === undefined) {
          const sameRole = remaining.find((col) => col.role === target.role);
          const backlog = remaining.find((col) => col.role === "backlog");
          fallbackColumnId = sameRole?.id ?? backlog?.id;
        }
        if (!fallbackColumnId || fallbackColumnId === columnId) {
          throw new ValidationError(
            "Valid reassignArchivedToColumnId is required to preserve archived tasks.",
            { columnId },
          );
        }
        this.workflowRepo.requireById(db, projectId, fallbackColumnId);
        this.workflowRepo.reassignArchivedTasks(
          db,
          projectId,
          target,
          fallbackColumnId,
          now,
        );
      }

      this.workflowRepo.delete(db, projectId, columnId);

      this.timelineService.recordInTx(db, {
        projectId,
        category: "project",
        eventType: "WorkflowColumnRemoved",
        significance: "milestone",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Workflow column "${target.title}" (${target.role}) removed.`,
        entityType: "project",
        entityId: projectId,
        payload: {
          columnId,
          reassignedActiveCount: activeCount,
          reassignToColumnId: input.reassignToColumnId ?? null,
          reassignedArchivedCount: archivedCount,
        },
      });
    });
  }
}
