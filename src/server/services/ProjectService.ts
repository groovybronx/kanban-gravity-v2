import { randomUUID } from "node:crypto";
import {
  DEFAULT_PROJECT_SETTINGS,
  DEFAULT_WORKFLOW_COLUMNS,
} from "../../shared/defaults.js";
import {
  CreateProjectInputSchema,
  UpdateProjectInputSchema,
  type CreateProjectInput,
  type Project,
  type UpdateProjectInput,
  type WorkflowColumn,
} from "../../shared/schemas/index.js";
import {
  InvariantViolationError,
  ValidationError,
} from "../../shared/errors.js";
import { validateWorkspaceDirectory } from "../runtime/workspacePicker.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { WorkflowRepository } from "../storage/repositories/WorkflowRepository.js";
import { type TimelineService } from "./TimelineService.js";
import { assertProjectWritable, parseInput } from "./validation.js";
import { findExactWorkspaceMatch } from "./workspaceMatcher.js";

export interface CreateProjectResult {
  readonly project: Project;
  readonly columns: ReadonlyArray<WorkflowColumn>;
}

export interface DeleteProjectResult {
  readonly deletedProjectId: string;
  readonly deletedProjectName: string;
}

function normalizeAndValidateWorkspacePath(
  workspacePath: string | null,
): string | null {
  if (workspacePath === null) {
    return null;
  }
  const validation = validateWorkspaceDirectory(workspacePath);
  if (!validation.valid || validation.path === null) {
    throw new ValidationError(
      `Invalid workspace directory "${workspacePath}": ${validation.code ?? "INVALID_PATH"}.`,
      {
        workspacePath,
        code: validation.code,
        resolvedPath: validation.path,
      },
    );
  }
  return validation.path;
}

export class ProjectService {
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

  public async createProject(
    rawInput: CreateProjectInput,
  ): Promise<CreateProjectResult> {
    const input = parseInput(
      CreateProjectInputSchema,
      rawInput,
      "CreateProjectInput",
    );
    const now = new Date().toISOString();
    const validatedWorkspacePath = normalizeAndValidateWorkspacePath(
      input.workspacePath,
    );

    const project: Project = {
      id: input.id ?? `prj_${randomUUID()}`,
      slug: input.slug,
      name: input.name,
      description: input.description,
      status: "active",
      workspacePath: validatedWorkspacePath,
      keyPrefix: input.keyPrefix,
      nextTaskNumber: 1,
      nextIdeaNumber: 1,
      projectRevision: 1,
      settings: {
        defaultTokenBudget:
          input.settings?.defaultTokenBudget ??
          DEFAULT_PROJECT_SETTINGS.defaultTokenBudget,
        governedThemes: input.settings?.governedThemes ?? [
          ...DEFAULT_PROJECT_SETTINGS.governedThemes,
        ],
        autoVerifyOperationalThemes:
          input.settings?.autoVerifyOperationalThemes ??
          DEFAULT_PROJECT_SETTINGS.autoVerifyOperationalThemes,
      },
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };

    const seededColumns: WorkflowColumn[] = DEFAULT_WORKFLOW_COLUMNS.map(
      (col) => ({
        id: col.id,
        projectId: project.id,
        title: col.title,
        role: col.role,
        color: col.color,
        sortOrder: col.sortOrder,
        wipLimit: col.wipLimit,
        action: null,
      }),
    );

    const created = await this.txManager.runInTransaction((db) => {
      this.projectRepo.insert(db, project);
      for (const col of seededColumns) {
        this.workflowRepo.insert(db, col);
      }
      this.timelineService.recordInTx(db, {
        projectId: project.id,
        category: "project",
        eventType: "ProjectCreated",
        significance: "milestone",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Project "${project.name}" (${project.keyPrefix}) created with default 4-column workflow.`,
        entityType: "project",
        entityId: project.id,
        payload: {
          slug: project.slug,
          keyPrefix: project.keyPrefix,
          columnCount: seededColumns.length,
        },
      });
      return this.projectRepo.requireById(db, project.id);
    });

    return { project: created, columns: seededColumns };
  }

  public getProject(projectId: string): Project {
    return this.txManager.runReadOnly((db) =>
      this.projectRepo.requireById(db, projectId),
    );
  }

  public listProjects(options?: {
    readonly includeArchived?: boolean;
  }): ReadonlyArray<Project> {
    return this.txManager.runReadOnly((db) =>
      this.projectRepo.list(db, options),
    );
  }

  public findProjectByWorkspacePath(
    workspacePath: string,
    options?: {
      readonly includeArchived?: boolean;
    },
  ): Project | null {
    const projects = this.listProjects(options);
    return findExactWorkspaceMatch(projects, workspacePath);
  }

  public async updateProject(
    projectId: string,
    rawInput: UpdateProjectInput,
  ): Promise<Project> {
    const input = parseInput(
      UpdateProjectInputSchema,
      rawInput,
      "UpdateProjectInput",
    );

    const validatedWorkspacePath =
      input.workspacePath !== undefined
        ? normalizeAndValidateWorkspacePath(input.workspacePath)
        : undefined;

    return this.txManager.runInTransaction((db) => {
      const existing = assertProjectWritable(db, this.projectRepo, projectId);
      const updated: Project = {
        ...existing,
        name: input.name ?? existing.name,
        description: input.description ?? existing.description,
        workspacePath:
          validatedWorkspacePath !== undefined
            ? validatedWorkspacePath
            : existing.workspacePath,
        settings:
          input.settings !== undefined
            ? {
                defaultTokenBudget:
                  input.settings.defaultTokenBudget ??
                  existing.settings.defaultTokenBudget,
                governedThemes:
                  input.settings.governedThemes ??
                  existing.settings.governedThemes,
                autoVerifyOperationalThemes:
                  input.settings.autoVerifyOperationalThemes ??
                  existing.settings.autoVerifyOperationalThemes,
              }
            : existing.settings,
        updatedAt: new Date().toISOString(),
      };

      this.projectRepo.update(db, updated);
      this.timelineService.recordInTx(db, {
        projectId,
        category: "project",
        eventType: "ProjectUpdated",
        significance: "normal",
        actorType: input.actorType,
        actorId: input.actorId,
        summary: `Project "${updated.name}" updated.`,
        entityType: "project",
        entityId: projectId,
        payload: { name: updated.name },
      });

      return this.projectRepo.requireById(db, projectId);
    });
  }

  public async archiveProject(
    projectId: string,
    options?: {
      readonly actorType?: "human" | "agent" | "system";
      readonly actorId?: string;
    },
  ): Promise<Project> {
    const actorType = options?.actorType ?? "human";
    const actorId = options?.actorId ?? "human";

    return this.txManager.runInTransaction((db) => {
      const existing = assertProjectWritable(db, this.projectRepo, projectId);
      const activeCount = this.projectRepo.countActive(db);
      if (activeCount <= 1) {
        throw new InvariantViolationError(
          "Cannot archive the last remaining active project. Create or restore another active project first.",
          { projectId, activeCount },
        );
      }

      const now = new Date().toISOString();
      const archived: Project = {
        ...existing,
        status: "archived",
        updatedAt: now,
        archivedAt: now,
      };
      this.projectRepo.update(db, archived);

      this.timelineService.recordInTx(db, {
        projectId,
        category: "project",
        eventType: "ProjectArchived",
        significance: "milestone",
        actorType,
        actorId,
        summary: `Project "${archived.name}" archived (now read-only).`,
        entityType: "project",
        entityId: projectId,
        payload: { archivedAt: now },
      });

      return this.projectRepo.requireById(db, projectId);
    });
  }

  public async restoreProject(
    projectId: string,
    options?: {
      readonly actorType?: "human" | "agent" | "system";
      readonly actorId?: string;
    },
  ): Promise<Project> {
    const actorType = options?.actorType ?? "human";
    const actorId = options?.actorId ?? "human";

    return this.txManager.runInTransaction((db) => {
      const existing = this.projectRepo.requireById(db, projectId);
      if (existing.status === "active") {
        return existing;
      }

      const now = new Date().toISOString();
      const restored: Project = {
        ...existing,
        status: "active",
        updatedAt: now,
        archivedAt: null,
      };
      this.projectRepo.update(db, restored);

      this.timelineService.recordInTx(db, {
        projectId,
        category: "project",
        eventType: "ProjectRestored",
        significance: "milestone",
        actorType,
        actorId,
        summary: `Project "${restored.name}" restored to active status.`,
        entityType: "project",
        entityId: projectId,
        payload: { restoredAt: now },
      });

      return this.projectRepo.requireById(db, projectId);
    });
  }

  public async deleteProject(projectId: string): Promise<DeleteProjectResult> {
    return this.txManager.runInTransaction((db) => {
      const existing = this.projectRepo.requireById(db, projectId);
      if (existing.status === "active") {
        const activeCount = this.projectRepo.countActive(db);
        if (activeCount <= 1) {
          throw new InvariantViolationError(
            "Cannot delete the last remaining active project. Create or restore another active project first.",
            { projectId, activeCount },
          );
        }
      }

      this.projectRepo.deleteById(db, projectId);
      return {
        deletedProjectId: existing.id,
        deletedProjectName: existing.name,
      };
    });
  }
}
