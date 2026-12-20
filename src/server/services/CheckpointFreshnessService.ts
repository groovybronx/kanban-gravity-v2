import type { DatabaseSync } from "node:sqlite";
import { NotFoundError, ValidationError } from "../../shared/errors.js";
import type {
  CheckpointFreshness,
  CheckpointStalenessReason,
  SessionCheckpoint,
} from "../../shared/schemas/index.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { MemoryRepository } from "../storage/repositories/MemoryRepository.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { SessionCheckpointRepository } from "../storage/repositories/SessionCheckpointRepository.js";
import { TaskRepository } from "../storage/repositories/TaskRepository.js";
import { GitService } from "./GitService.js";

export interface FreshnessDiagnostic {
  readonly reason: CheckpointStalenessReason;
  readonly target: string;
  readonly message: string;
}

export interface ValidateCheckpointOptions {
  /** Optional override for the workspace root (defaults to project.workspacePath). */
  readonly workspacePath?: string | null;
  /** Optional column ID recorded when the checkpoint was created, if known by caller. */
  readonly expectedTaskColumnId?: string;
}

export interface CheckpointFreshnessResult {
  readonly checkpoint: SessionCheckpoint;
  readonly freshness: CheckpointFreshness;
  readonly stalenessReasons: ReadonlyArray<CheckpointStalenessReason>;
  readonly diagnostics: ReadonlyArray<FreshnessDiagnostic>;
  readonly resumeInstruction: string;
}

const MTIME_TOLERANCE_MS = 1;

function buildResumeInstruction(
  checkpoint: SessionCheckpoint,
  freshness: CheckpointFreshness,
  diagnostics: ReadonlyArray<FreshnessDiagnostic>,
): string {
  if (freshness === "valid") {
    return `Checkpoint "${checkpoint.id}" is fresh. Safe to resume with next action: ${checkpoint.nextAction}`;
  }

  const affectedTargets = diagnostics.map((d) => `${d.reason}(${d.target})`);
  return `STALE CHECKPOINT "${checkpoint.id}": Do NOT treat prior state as current. Re-verify affected workspace files, task state, and referenced memory rules before continuing [${affectedTargets.join("; ")}].`;
}

export class CheckpointFreshnessService {
  private readonly txManager: SqliteTransactionManager;
  private readonly projectRepo: ProjectRepository;
  private readonly taskRepo: TaskRepository;
  private readonly memoryRepo: MemoryRepository;
  private readonly checkpointRepo: SessionCheckpointRepository;
  private readonly gitService: GitService;

  public constructor(
    txManager: SqliteTransactionManager,
    deps?: {
      readonly projectRepo?: ProjectRepository;
      readonly taskRepo?: TaskRepository;
      readonly memoryRepo?: MemoryRepository;
      readonly checkpointRepo?: SessionCheckpointRepository;
      readonly gitService?: GitService;
    },
  ) {
    this.txManager = txManager;
    this.projectRepo = deps?.projectRepo ?? new ProjectRepository();
    this.taskRepo = deps?.taskRepo ?? new TaskRepository();
    this.memoryRepo = deps?.memoryRepo ?? new MemoryRepository();
    this.checkpointRepo =
      deps?.checkpointRepo ?? new SessionCheckpointRepository();
    this.gitService = deps?.gitService ?? new GitService();
  }

  public async validateCheckpoint(
    projectId: string,
    checkpointId: string,
    options?: ValidateCheckpointOptions,
  ): Promise<CheckpointFreshnessResult> {
    return this.txManager.runInTransaction((db) =>
      this.validateCheckpointInTx(db, projectId, checkpointId, options),
    );
  }

  public validateCheckpointInTx(
    db: DatabaseSync,
    projectId: string,
    checkpointId: string,
    options?: ValidateCheckpointOptions,
  ): CheckpointFreshnessResult {
    const project = this.projectRepo.findById(db, projectId);
    if (project === null) {
      throw new NotFoundError(`Project "${projectId}" was not found.`, {
        projectId,
      });
    }

    const checkpoint = this.checkpointRepo.findById(db, checkpointId);
    if (checkpoint === null || checkpoint.projectId !== projectId) {
      throw new NotFoundError(
        `SessionCheckpoint "${checkpointId}" was not found in project "${projectId}".`,
        { projectId, checkpointId },
      );
    }

    const diagnostics: FreshnessDiagnostic[] = [];
    const reasonSet = new Set<CheckpointStalenessReason>();
    const addDrift = (
      reason: CheckpointStalenessReason,
      target: string,
      message: string,
    ): void => {
      reasonSet.add(reason);
      diagnostics.push({ reason, target, message });
    };

    const workspacePath =
      options?.workspacePath !== undefined
        ? options.workspacePath
        : project.workspacePath;

    const needsWorkspaceCheck =
      checkpoint.gitHeadSha !== null || checkpoint.staleIfPaths.length > 0;

    // 1. Git HEAD & workspace accessibility drift
    if (needsWorkspaceCheck) {
      if (workspacePath === null || workspacePath.trim().length === 0) {
        addDrift(
          "workspace_inaccessible",
          "workspace",
          "Project has no configured workspacePath; cannot verify Git HEAD or declared stale paths.",
        );
      } else {
        const gitSnapshot = this.gitService.getWorkspaceSnapshot(workspacePath);
        if (!gitSnapshot.workspaceAccessible) {
          addDrift(
            "workspace_inaccessible",
            workspacePath,
            `Configured workspace "${workspacePath}" is inaccessible (${gitSnapshot.error ?? "unknown error"}).`,
          );
        } else {
          if (checkpoint.gitHeadSha !== null) {
            if (!gitSnapshot.isGitRepo || gitSnapshot.headSha === null) {
              addDrift(
                "workspace_inaccessible",
                "git:HEAD",
                `Unable to read Git HEAD in workspace (${gitSnapshot.error ?? "not a git repo"}).`,
              );
            } else if (gitSnapshot.headSha !== checkpoint.gitHeadSha) {
              addDrift(
                "git_head_changed",
                "git:HEAD",
                `Git HEAD moved from ${checkpoint.gitHeadSha} to ${gitSnapshot.headSha}.`,
              );
            }
          }

          // 2. Declared staleIfPaths drift (existence, sha256, mtime)
          for (const declared of checkpoint.staleIfPaths) {
            try {
              const inspection = this.gitService.inspectPath(
                workspacePath,
                declared.path,
                { computeSha256: declared.sha256 !== undefined },
              );

              if (!inspection.accessible) {
                addDrift(
                  "workspace_inaccessible",
                  declared.path,
                  `Declared path "${declared.path}" could not be inspected (${inspection.error ?? "inaccessible"}).`,
                );
              } else if (!inspection.exists) {
                addDrift(
                  "stale_path_missing",
                  declared.path,
                  `Declared path "${declared.path}" no longer exists in workspace.`,
                );
              } else if (
                declared.sha256 !== undefined &&
                inspection.sha256 !== declared.sha256
              ) {
                addDrift(
                  "stale_path_modified",
                  declared.path,
                  `Declared path "${declared.path}" content digest changed since checkpoint.`,
                );
              } else if (
                declared.sha256 === undefined &&
                declared.mtimeMs !== undefined &&
                inspection.mtimeMs !== null &&
                Math.abs(inspection.mtimeMs - declared.mtimeMs) >
                  MTIME_TOLERANCE_MS
              ) {
                addDrift(
                  "stale_path_modified",
                  declared.path,
                  `Declared path "${declared.path}" modification time changed since checkpoint.`,
                );
              }
            } catch (error) {
              if (error instanceof ValidationError) {
                addDrift(
                  "workspace_inaccessible",
                  declared.path,
                  `Declared path "${declared.path}" rejected by workspace confinement: ${error.message}`,
                );
              } else {
                throw error;
              }
            }
          }
        }
      }
    }

    // 3. Task state drift (archived, blocked, column changed)
    if (checkpoint.taskId !== null) {
      const task = this.taskRepo.findById(db, projectId, checkpoint.taskId);
      if (task === null || task.archivedAt !== null) {
        addDrift(
          "task_archived",
          checkpoint.taskId,
          `Task "${checkpoint.taskId}" is archived or no longer active.`,
        );
      } else {
        if (task.blocked) {
          addDrift(
            "task_blocked",
            task.id,
            `Task "${task.id}" is currently blocked${task.blockerReason ? `: ${task.blockerReason}` : "."}`,
          );
        }

        if (
          options?.expectedTaskColumnId !== undefined &&
          task.columnId !== options.expectedTaskColumnId
        ) {
          addDrift(
            "task_column_changed",
            task.id,
            `Task "${task.id}" moved from column "${options.expectedTaskColumnId}" to "${task.columnId}".`,
          );
        } else if (
          this.hasTaskMovedAfter(db, projectId, task.id, checkpoint.createdAt)
        ) {
          addDrift(
            "task_column_changed",
            task.id,
            `Task "${task.id}" moved to column "${task.columnId}" after checkpoint creation.`,
          );
        }
      }
    }

    // 4. Referenced memory revision drift
    for (const ref of checkpoint.memoryRefs) {
      const entry = this.memoryRepo.findById(db, projectId, ref.entryId);
      if (entry === null) {
        addDrift(
          "memory_revision_changed",
          ref.entryId,
          `Referenced memory entry "${ref.entryId}" (rev ${ref.revisionNumber}) no longer exists.`,
        );
      } else if (
        entry.status !== "active" ||
        entry.currentRevision !== ref.revisionNumber
      ) {
        addDrift(
          "memory_revision_changed",
          ref.entryId,
          `Referenced memory entry "${ref.entryId}" drifted: checkpoint recorded rev ${ref.revisionNumber}, current is rev ${entry.currentRevision} (status=${entry.status}).`,
        );
      }
    }

    const stalenessReasons = [...reasonSet];
    const freshness: CheckpointFreshness =
      stalenessReasons.length > 0 ? "stale" : "valid";

    this.checkpointRepo.updateFreshness(
      db,
      checkpoint.id,
      freshness,
      stalenessReasons,
    );
    const updatedCheckpoint = this.checkpointRepo.findById(db, checkpoint.id)!;

    return {
      checkpoint: updatedCheckpoint,
      freshness,
      stalenessReasons,
      diagnostics,
      resumeInstruction: buildResumeInstruction(
        updatedCheckpoint,
        freshness,
        diagnostics,
      ),
    };
  }

  private hasTaskMovedAfter(
    db: DatabaseSync,
    projectId: string,
    taskId: string,
    sinceIso: string,
  ): boolean {
    const row = db
      .prepare(
        `SELECT 1 AS moved FROM timeline_events
         WHERE project_id = ?
           AND entity_type = 'task'
           AND entity_id = ?
           AND event_type IN ('TaskMoved', 'TaskReopened')
           AND created_at > ?
         LIMIT 1;`,
      )
      .get(projectId, taskId, sinceIso);
    return row !== undefined;
  }
}
