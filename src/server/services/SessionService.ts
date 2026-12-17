import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ArchivedProjectError,
  ConflictError,
  ForbiddenApprovalError,
  InvalidStateError,
  NotFoundError,
  ValidationError,
} from "../../shared/errors.js";
import {
  CreateCheckpointInputSchema,
  EndSessionInputSchema,
  SessionHeartbeatInputSchema,
  StartSessionInputSchema,
  type AgentSession,
  type AgentSessionStatus,
  type ContextRetrievalEvent,
  type CreateCheckpointInput,
  type EndSessionInput,
  type ExecutionRun,
  type SessionCheckpoint,
  type SessionHeartbeatInput,
  type StartSessionInput,
} from "../../shared/schemas/index.js";
import {
  canRecoverOwnedRun,
  createNodeProcessIdentityAdapter,
  probeProcessIdentity,
  verifyProcessOwnerLiveness,
  type OwnerLivenessVerdict,
  type ProcessIdentityAdapter,
} from "../runtime/processIdentity.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { AgentSessionRepository } from "../storage/repositories/AgentSessionRepository.js";
import { asRow, requireString } from "../storage/repositories/rowHelpers.js";
import { ContextSnapshotRepository } from "../storage/repositories/ContextSnapshotRepository.js";
import { ExecutionRunRepository } from "../storage/repositories/ExecutionRunRepository.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { SessionCheckpointRepository } from "../storage/repositories/SessionCheckpointRepository.js";
import { TaskRepository } from "../storage/repositories/TaskRepository.js";
import type { TimelineService } from "./TimelineService.js";
import { parseInput } from "./validation.js";

export const DEFAULT_RUN_LEASE_MS = 60_000;

function truncateSummary(text: string, maxLength = 240): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 3)}...`;
}

export interface SessionServiceOptions {
  readonly bootId?: string;
  readonly ownerPid?: number;
  readonly leaseMs?: number;
  readonly processIdentityAdapter?: ProcessIdentityAdapter;
  readonly now?: () => Date;
}

export interface StartSessionResult {
  readonly session: AgentSession;
  readonly run: ExecutionRun | null;
  readonly inheritedCheckpoint: SessionCheckpoint | null;
  readonly inheritedFailureSummary: string | null;
  readonly alreadyActive: boolean;
}

export interface SessionHeartbeatResult {
  readonly session: AgentSession;
  readonly run: ExecutionRun | null;
}

export interface CheckpointResult {
  readonly checkpoint: SessionCheckpoint;
  readonly run: ExecutionRun | null;
  readonly idempotentHit: boolean;
  readonly warning?: string;
}

export interface EndSessionResult {
  readonly session: AgentSession;
  readonly run: ExecutionRun | null;
  readonly checkpoint: SessionCheckpoint;
}

export type RunRecoveryAction =
  | "recovered_interrupted"
  | "protected_live_owner"
  | "skipped_same_boot"
  | "skipped_fail_closed"
  | "skipped_fencing_race";

export interface RunRecoveryItemResult {
  readonly runId: string;
  readonly taskId: string;
  readonly action: RunRecoveryAction;
  readonly verdict: OwnerLivenessVerdict | null;
  readonly diagnostic: string | null;
}

export interface RecoverStaleRunsResult {
  readonly scannedCount: number;
  readonly recoveredCount: number;
  readonly protectedCount: number;
  readonly failClosedCount: number;
  readonly items: ReadonlyArray<RunRecoveryItemResult>;
}

export class SessionService {
  public readonly bootId: string;
  public readonly ownerPid: number;
  public readonly leaseMs: number;

  private readonly txManager: SqliteTransactionManager;
  private readonly timelineService: TimelineService;
  private readonly projectRepo: ProjectRepository;
  private readonly taskRepo: TaskRepository;
  private readonly sessionRepo: AgentSessionRepository;
  private readonly runRepo: ExecutionRunRepository;
  private readonly checkpointRepo: SessionCheckpointRepository;
  private readonly contextRepo: ContextSnapshotRepository;
  private readonly processIdentityAdapter: ProcessIdentityAdapter;
  private readonly nowFn: () => Date;
  private readonly cachedOwnerStartIdentity: string | null;

  public constructor(
    txManager: SqliteTransactionManager,
    timelineService: TimelineService,
    options: SessionServiceOptions = {},
    repos?: {
      readonly projectRepo?: ProjectRepository;
      readonly taskRepo?: TaskRepository;
      readonly sessionRepo?: AgentSessionRepository;
      readonly runRepo?: ExecutionRunRepository;
      readonly checkpointRepo?: SessionCheckpointRepository;
      readonly contextRepo?: ContextSnapshotRepository;
    },
  ) {
    this.txManager = txManager;
    this.timelineService = timelineService;
    this.projectRepo = repos?.projectRepo ?? new ProjectRepository();
    this.taskRepo = repos?.taskRepo ?? new TaskRepository();
    this.sessionRepo = repos?.sessionRepo ?? new AgentSessionRepository();
    this.runRepo = repos?.runRepo ?? new ExecutionRunRepository();
    this.checkpointRepo =
      repos?.checkpointRepo ?? new SessionCheckpointRepository();
    this.contextRepo = repos?.contextRepo ?? new ContextSnapshotRepository();

    this.bootId = options.bootId ?? `boot_${randomUUID()}`;
    this.ownerPid = options.ownerPid ?? process.pid;
    this.leaseMs = options.leaseMs ?? DEFAULT_RUN_LEASE_MS;
    this.processIdentityAdapter =
      options.processIdentityAdapter ?? createNodeProcessIdentityAdapter();
    this.nowFn = options.now ?? (() => new Date());

    const selfProbe = probeProcessIdentity(
      this.ownerPid,
      this.processIdentityAdapter,
    );
    this.cachedOwnerStartIdentity =
      selfProbe.status === "alive" ? selfProbe.startIdentity : null;
  }

  public get ownerProcessStartIdentity(): string | null {
    return this.cachedOwnerStartIdentity;
  }

  private assertActiveProject(db: DatabaseSync, projectId: string): void {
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

  /**
   * Session-only writes (heartbeat, checkpoint, end) are fenced by session owner
   * boot, independently of whether a run id is supplied.
   */
  private assertSessionOwner(session: AgentSession): void {
    if (session.bootId !== this.bootId) {
      throw new ConflictError(
        `Stale owner boot "${this.bootId}" cannot modify session "${session.id}" owned by "${session.bootId}".`,
        {
          sessionId: session.id,
          callerBootId: this.bootId,
          ownerBootId: session.bootId,
        },
      );
    }
  }

  private computeLeaseExpiresAt(nowDate: Date): string {
    return new Date(nowDate.getTime() + this.leaseMs).toISOString();
  }

  private recordAgentReportedRefs(
    db: DatabaseSync,
    params: {
      readonly projectId: string;
      readonly sessionId: string;
      readonly runId: string | null;
      readonly toolName: string;
      readonly memoryRefEntryIds: ReadonlyArray<string>;
      readonly createdAt: string;
    },
  ): void {
    if (params.memoryRefEntryIds.length === 0) {
      return;
    }
    const event: ContextRetrievalEvent = {
      id: `cre_${randomUUID()}`,
      projectId: params.projectId,
      sessionId: params.sessionId,
      runId: params.runId,
      snapshotId: null,
      toolName: params.toolName,
      queryParamsJson: "{}",
      returnedEntityIds: [],
      agentReportedUsedIds: [...params.memoryRefEntryIds],
      attributionConfidence: "agent_reported_reference",
      createdAt: params.createdAt,
    };
    this.contextRepo.insertRetrievalEvent(db, event);
  }

  public async startSession(
    projectId: string,
    rawInput: StartSessionInput,
  ): Promise<StartSessionResult> {
    const input = parseInput(StartSessionInputSchema, rawInput, "StartSession");

    return this.txManager.runInTransaction((db) => {
      this.assertActiveProject(db, projectId);
      const nowDate = this.nowFn();
      const nowIso = nowDate.toISOString();

      // 1. Resolve or create AgentSession. The effective task is the requested
      //    task, or the session's current task when resuming without one.
      let session: AgentSession;
      let taskId: string | null = input.taskId ?? null;
      if (input.resumeSessionId !== undefined) {
        const existingSession = this.sessionRepo.findById(
          db,
          input.resumeSessionId,
        );
        if (
          existingSession === null ||
          existingSession.projectId !== projectId
        ) {
          throw new NotFoundError(
            `Session "${input.resumeSessionId}" was not found in project "${projectId}".`,
            { projectId, sessionId: input.resumeSessionId },
          );
        }
        if (
          existingSession.status === "completed" ||
          existingSession.status === "abandoned"
        ) {
          throw new InvalidStateError(
            `Session "${existingSession.id}" is terminal (${existingSession.status}) and cannot be resumed.`,
            { sessionId: existingSession.id, status: existingSession.status },
          );
        }

        // Switching tasks must not strand a live run on the previous task.
        if (
          input.taskId !== undefined &&
          existingSession.activeTaskId !== null &&
          input.taskId !== existingSession.activeTaskId
        ) {
          const previousActive = this.runRepo.findActiveByTask(
            db,
            projectId,
            existingSession.activeTaskId,
          );
          if (
            previousActive !== null &&
            previousActive.sessionId === existingSession.id
          ) {
            throw new ConflictError(
              `Session "${existingSession.id}" still owns ExecutionRun "${previousActive.id}" on task "${existingSession.activeTaskId}"; end or pause it before switching tasks.`,
              {
                sessionId: existingSession.id,
                previousTaskId: existingSession.activeTaskId,
                activeRunId: previousActive.id,
              },
            );
          }
        }

        // A session paused after its owner boot died is taken over by this boot,
        // but only when the recorded owner is verifiably dead.
        if (existingSession.bootId !== this.bootId) {
          if (
            existingSession.ownerPid === null ||
            existingSession.ownerProcessStartIdentity === null
          ) {
            throw new ConflictError(
              `Session "${existingSession.id}" belongs to boot "${existingSession.bootId}" without verifiable owner process identity and cannot be taken over.`,
              {
                sessionId: existingSession.id,
                callerBootId: this.bootId,
                ownerBootId: existingSession.bootId,
                verdict: "unverifiable_owner",
              },
            );
          }
          const previousOwnerVerdict = verifyProcessOwnerLiveness(
            existingSession.ownerPid,
            existingSession.ownerProcessStartIdentity,
            this.processIdentityAdapter,
          );
          if (!canRecoverOwnedRun(previousOwnerVerdict)) {
            throw new ConflictError(
              `Session "${existingSession.id}" is still owned by boot "${existingSession.bootId}" and cannot be taken over.`,
              {
                sessionId: existingSession.id,
                callerBootId: this.bootId,
                ownerBootId: existingSession.bootId,
                verdict: previousOwnerVerdict.verdict,
              },
            );
          }
          this.sessionRepo.transferOwnership(db, {
            sessionId: existingSession.id,
            agentIdentity: existingSession.agentIdentity,
            bootId: this.bootId,
            ownerPid: this.ownerPid,
            ownerProcessStartIdentity: this.cachedOwnerStartIdentity,
            lastHeartbeatAt: nowIso,
          });
        }

        taskId = input.taskId ?? existingSession.activeTaskId;
        this.sessionRepo.updateStatus(db, {
          sessionId: existingSession.id,
          status: "active",
          endedAt: null,
          lastHeartbeatAt: nowIso,
          activeTaskId: taskId,
        });
        session = this.sessionRepo.findById(db, existingSession.id)!;
      } else {
        session = {
          id: `sess_${randomUUID()}`,
          projectId,
          agentIdentity: input.agentIdentity,
          externalConversationId: input.externalConversationId ?? null,
          status: "active",
          activeTaskId: taskId,
          bootId: this.bootId,
          ownerPid: this.ownerPid,
          ownerProcessStartIdentity: this.cachedOwnerStartIdentity,
          startedAt: nowIso,
          lastHeartbeatAt: nowIso,
          endedAt: null,
        };
        this.sessionRepo.insert(db, session);
      }

      if (taskId !== null) {
        const task = this.taskRepo.findById(db, projectId, taskId);
        if (task === null) {
          throw new NotFoundError(
            `Task "${taskId}" was not found in project "${projectId}".`,
            { projectId, taskId },
          );
        }
        if (task.archivedAt !== null) {
          throw new InvalidStateError(
            `Task "${taskId}" is archived and cannot enter an active ExecutionRun.`,
            { projectId, taskId },
          );
        }
        if (task.blocked) {
          throw new InvalidStateError(
            `Task "${taskId}" is blocked${task.blockerReason ? ` (${task.blockerReason})` : ""} and cannot start an ExecutionRun until unblocked.`,
            { projectId, taskId, blockerReason: task.blockerReason },
          );
        }
      }

      // 2. Resolve or create ExecutionRun when scoped to a task
      let run: ExecutionRun | null = null;
      let alreadyActive = false;
      let parentRun: ExecutionRun | null = null;

      if (taskId !== null) {
        const activeRun = this.runRepo.findActiveByTask(db, projectId, taskId);
        if (activeRun !== null) {
          if (
            activeRun.status === "running" &&
            activeRun.ownerBootId === this.bootId &&
            activeRun.sessionId === session.id
          ) {
            run = activeRun;
            alreadyActive = true;
          } else if (activeRun.status === "blocked") {
            if (input.unblockExistingRun !== true) {
              throw new InvalidStateError(
                `Task "${taskId}" has a blocked ExecutionRun ("${activeRun.id}"). Pass unblockExistingRun: true to resume.`,
                {
                  projectId,
                  taskId,
                  blockedRunId: activeRun.id,
                },
              );
            }
            const transitioned = this.runRepo.transitionStatusWithFencing(db, {
              runId: activeRun.id,
              expectedFencingToken: activeRun.fencingToken,
              nextStatus: "interrupted",
              lastActivityAt: nowIso,
              interruptionReason: "unblocked_for_resume",
              bumpFencingToken: true,
            });
            if (!transitioned) {
              throw new ConflictError(
                `Blocked run "${activeRun.id}" changed concurrently during unblock.`,
                { runId: activeRun.id },
              );
            }
            parentRun = this.runRepo.findById(db, activeRun.id);
          } else {
            throw new ConflictError(
              `Task "${taskId}" already has an active ExecutionRun ("${activeRun.id}", status="${activeRun.status}").`,
              {
                projectId,
                taskId,
                activeRunId: activeRun.id,
                activeRunStatus: activeRun.status,
              },
            );
          }
        }

        if (!alreadyActive) {
          if (input.parentRunId !== undefined) {
            const explicitParent = this.runRepo.findById(db, input.parentRunId);
            if (
              explicitParent === null ||
              explicitParent.projectId !== projectId ||
              explicitParent.taskId !== taskId
            ) {
              throw new NotFoundError(
                `Parent run "${input.parentRunId}" was not found for task "${taskId}".`,
                { projectId, taskId, parentRunId: input.parentRunId },
              );
            }
            if (
              explicitParent.status !== "failed" &&
              explicitParent.status !== "interrupted"
            ) {
              throw new InvalidStateError(
                `Cannot retry/resume from run "${explicitParent.id}" with status "${explicitParent.status}".`,
                {
                  parentRunId: explicitParent.id,
                  status: explicitParent.status,
                },
              );
            }
            parentRun = explicitParent;
          } else if (parentRun === null) {
            const priorRuns = this.runRepo.listByTask(db, projectId, taskId);
            const latestPrior = priorRuns[0];
            if (
              latestPrior !== undefined &&
              (latestPrior.status === "interrupted" ||
                latestPrior.status === "failed")
            ) {
              parentRun = latestPrior;
            }
          }

          run = {
            id: `run_${randomUUID()}`,
            projectId,
            sessionId: session.id,
            taskId,
            parentRunId: parentRun?.id ?? null,
            status: "running",
            ownerBootId: this.bootId,
            ownerPid: this.ownerPid,
            ownerProcessStartIdentity: this.cachedOwnerStartIdentity,
            leaseExpiresAt: this.computeLeaseExpiresAt(nowDate),
            heartbeatSeq: 1,
            fencingToken: 1,
            startedAt: nowIso,
            lastActivityAt: nowIso,
            completedAt: null,
            summary: null,
            result: null,
            error: null,
            blockerReason: null,
            interruptionReason: null,
            touchedFiles: [],
            gitBranch: input.gitBranch ?? null,
            gitCommitSha: input.gitCommitSha ?? null,
          };
          this.runRepo.insert(db, run);
        }
      }

      // 3. Inherit latest checkpoint & failure summary
      const inheritedCheckpoint =
        (parentRun !== null
          ? this.checkpointRepo.findLatestByRun(db, parentRun.id)
          : null) ??
        (taskId !== null
          ? this.checkpointRepo.findLatestByTask(db, projectId, taskId)
          : this.checkpointRepo.findLatestBySession(db, session.id));

      const inheritedFailureSummary =
        parentRun !== null && parentRun.status === "failed"
          ? (parentRun.error ?? parentRun.summary)
          : null;

      this.timelineService.recordInTx(db, {
        projectId,
        category: "session",
        eventType: alreadyActive ? "session_reattached" : "session_started",
        significance: "normal",
        actorType: "agent",
        actorId: input.agentIdentity,
        summary: alreadyActive
          ? `Reattached active session ${session.id} on task ${taskId ?? "none"}`
          : `Started session ${session.id}${run !== null ? ` (run ${run.id})` : ""}`,
        entityType: run !== null ? "run" : "session",
        entityId: run !== null ? run.id : session.id,
        sessionId: session.id,
        runId: run?.id ?? null,
        payload: {
          bootId: this.bootId,
          parentRunId: parentRun?.id ?? null,
          alreadyActive,
          inheritedCheckpointId: inheritedCheckpoint?.id ?? null,
        },
      });

      return {
        session,
        run,
        inheritedCheckpoint,
        inheritedFailureSummary,
        alreadyActive,
      };
    });
  }

  public async heartbeat(
    projectId: string,
    rawInput: SessionHeartbeatInput,
  ): Promise<SessionHeartbeatResult> {
    const input = parseInput(
      SessionHeartbeatInputSchema,
      rawInput,
      "SessionHeartbeat",
    );

    return this.txManager.runInTransaction((db) => {
      this.assertActiveProject(db, projectId);
      const nowDate = this.nowFn();
      const nowIso = nowDate.toISOString();

      const session = this.sessionRepo.findById(db, input.sessionId);
      if (session === null || session.projectId !== projectId) {
        throw new NotFoundError(
          `Session "${input.sessionId}" was not found in project "${projectId}".`,
          { projectId, sessionId: input.sessionId },
        );
      }
      this.assertSessionOwner(session);
      if (session.status !== "active") {
        throw new InvalidStateError(
          `Cannot heartbeat session "${session.id}" in status "${session.status}".`,
          { sessionId: session.id, status: session.status },
        );
      }

      let updatedRun: ExecutionRun | null = null;
      if (input.runId !== undefined) {
        const run = this.runRepo.findById(db, input.runId);
        if (
          run === null ||
          run.projectId !== projectId ||
          run.sessionId !== session.id
        ) {
          throw new NotFoundError(
            `Run "${input.runId}" was not found for session "${session.id}".`,
            { projectId, sessionId: session.id, runId: input.runId },
          );
        }
        if (run.status !== "running") {
          throw new InvalidStateError(
            `Cannot heartbeat run "${run.id}" in status "${run.status}".`,
            { runId: run.id, status: run.status },
          );
        }
        if (run.ownerBootId !== this.bootId) {
          throw new ConflictError(
            `Stale owner boot "${this.bootId}" cannot heartbeat run "${run.id}" owned by "${run.ownerBootId}".`,
            {
              runId: run.id,
              callerBootId: this.bootId,
              ownerBootId: run.ownerBootId,
            },
          );
        }

        const expectedToken = input.expectedFencingToken ?? run.fencingToken;
        const ok = this.runRepo.updateHeartbeatWithFencing(db, {
          runId: run.id,
          expectedFencingToken: expectedToken,
          nextHeartbeatSeq: run.heartbeatSeq + 1,
          leaseExpiresAt: this.computeLeaseExpiresAt(nowDate),
          lastActivityAt: nowIso,
          ...(input.touchedFiles !== undefined
            ? { touchedFiles: input.touchedFiles }
            : {}),
        });
        if (!ok) {
          throw new ConflictError(
            `Stale fencing token (${expectedToken}) rejected for run "${run.id}".`,
            { runId: run.id, expectedFencingToken: expectedToken },
          );
        }
        updatedRun = this.runRepo.findById(db, run.id);
      }

      this.sessionRepo.updateHeartbeat(db, session.id, nowIso);
      const updatedSession = this.sessionRepo.findById(db, session.id)!;

      return { session: updatedSession, run: updatedRun };
    });
  }

  public async checkpoint(
    projectId: string,
    rawInput: CreateCheckpointInput,
  ): Promise<CheckpointResult> {
    const input = parseInput(
      CreateCheckpointInputSchema,
      rawInput,
      "CreateCheckpoint",
    );

    return this.txManager.runInTransaction((db) => {
      this.assertActiveProject(db, projectId);
      const nowDate = this.nowFn();
      const nowIso = nowDate.toISOString();

      const session = this.sessionRepo.findById(db, input.sessionId);
      if (session === null || session.projectId !== projectId) {
        throw new NotFoundError(
          `Session "${input.sessionId}" was not found in project "${projectId}".`,
          { projectId, sessionId: input.sessionId },
        );
      }
      this.assertSessionOwner(session);
      if (session.status === "completed" || session.status === "abandoned") {
        throw new InvalidStateError(
          `Cannot save checkpoint on terminal session "${session.id}" (${session.status}).`,
          { sessionId: session.id, status: session.status },
        );
      }

      // Check idempotency against the original request scope BEFORE auto-resolving
      // the session's current active run, so an identical no-runId retry still
      // replays cleanly after its run ends with keepSessionActive: true or after
      // the session moves on to another task.
      if (input.idempotencyKey !== undefined) {
        const existingMatch =
          this.checkpointRepo.findByIdempotencyKeyWithOperation(
            db,
            projectId,
            input.idempotencyKey,
          );
        if (existingMatch !== null) {
          const { checkpoint: existing, operationKind } = existingMatch;
          const runMismatch =
            input.runId !== undefined && existing.runId !== input.runId;
          // For runless checkpoints, compare task scope symmetrically (including
          // omitted taskId) without consulting session.activeTaskId so a task-bound
          // runless checkpoint cannot be replayed by a taskless request.
          // For run-bound checkpoints, reject any explicit taskId mismatch while
          // allowing an identical no-runId/no-taskId retry to replay.
          const taskMismatch =
            existing.runId === null
              ? existing.taskId !== (input.taskId ?? null)
              : input.taskId !== undefined && existing.taskId !== input.taskId;

          if (
            operationKind !== "checkpoint" ||
            existing.sessionId !== session.id ||
            runMismatch ||
            taskMismatch
          ) {
            throw new ConflictError(
              `Idempotency key "${input.idempotencyKey}" was already used for a different operation, session, task, or run.`,
              {
                projectId,
                sessionId: session.id,
                idempotencyKey: input.idempotencyKey,
              },
            );
          }
          const existingRun =
            existing.runId !== null
              ? this.runRepo.findById(db, existing.runId)
              : null;
          return {
            checkpoint: existing,
            run: existingRun,
            idempotentHit: true,
          };
        }
      }

      // Auto-resolve the session's active running execution when runId is omitted,
      // mirroring endSession() so checkpoints stay bound to the active run and
      // refresh its heartbeat/lease. Surface a non-blocking warning if the session
      // has an activeTaskId but no matching running run exists.
      let effectiveRunId: string | undefined = input.runId;
      let unboundRunWarning: string | undefined;
      if (effectiveRunId === undefined && session.activeTaskId !== null) {
        const currentRun = this.runRepo.findActiveByTask(
          db,
          projectId,
          session.activeTaskId,
        );
        if (
          currentRun !== null &&
          currentRun.sessionId === session.id &&
          currentRun.status === "running"
        ) {
          effectiveRunId = currentRun.id;
        } else {
          const reason =
            currentRun === null
              ? "no active ExecutionRun was found"
              : currentRun.sessionId !== session.id
                ? `active ExecutionRun "${currentRun.id}" belongs to a different session`
                : `active ExecutionRun "${currentRun.id}" is "${currentRun.status}" (not "running")`;
          unboundRunWarning = `Checkpoint saved without run binding for active task "${session.activeTaskId}" because ${reason}; run heartbeat refresh and touchedFiles recording were skipped.`;
        }
      }

      let updatedRun: ExecutionRun | null = null;
      let resolvedTaskId: string | null = session.activeTaskId;

      if (effectiveRunId !== undefined) {
        const run = this.runRepo.findById(db, effectiveRunId);
        if (
          run === null ||
          run.projectId !== projectId ||
          run.sessionId !== session.id
        ) {
          throw new NotFoundError(
            `Run "${effectiveRunId}" was not found for session "${session.id}".`,
            { projectId, sessionId: session.id, runId: effectiveRunId },
          );
        }
        if (run.status !== "running") {
          throw new InvalidStateError(
            `Cannot checkpoint non-running run "${run.id}" (status="${run.status}").`,
            { runId: run.id, status: run.status },
          );
        }
        if (run.ownerBootId !== this.bootId) {
          throw new ConflictError(
            `Stale owner boot "${this.bootId}" cannot checkpoint run "${run.id}".`,
            { runId: run.id, callerBootId: this.bootId },
          );
        }
        if (input.taskId !== undefined && input.taskId !== run.taskId) {
          throw new ValidationError(
            `Checkpoint taskId "${input.taskId}" does not match active run "${run.id}" task "${run.taskId}".`,
            {
              projectId,
              sessionId: session.id,
              runId: run.id,
              requestedTaskId: input.taskId,
              runTaskId: run.taskId,
            },
          );
        }

        const expectedToken = input.expectedFencingToken ?? run.fencingToken;
        const ok = this.runRepo.updateHeartbeatWithFencing(db, {
          runId: run.id,
          expectedFencingToken: expectedToken,
          nextHeartbeatSeq: run.heartbeatSeq + 1,
          leaseExpiresAt: this.computeLeaseExpiresAt(nowDate),
          lastActivityAt: nowIso,
          ...(input.touchedFiles !== undefined
            ? { touchedFiles: input.touchedFiles }
            : {}),
        });
        if (!ok) {
          throw new ConflictError(
            `Stale fencing token (${expectedToken}) rejected during checkpoint for run "${run.id}".`,
            { runId: run.id, expectedFencingToken: expectedToken },
          );
        }
        updatedRun = this.runRepo.findById(db, run.id);
        resolvedTaskId = run.taskId;
      } else if (input.taskId !== undefined) {
        const task = this.taskRepo.findById(db, projectId, input.taskId);
        if (task === null) {
          throw new NotFoundError(
            `Task "${input.taskId}" was not found in project "${projectId}".`,
            { projectId, taskId: input.taskId },
          );
        }
        resolvedTaskId = task.id;
      }

      const checkpoint: SessionCheckpoint = {
        id: `chk_${randomUUID()}`,
        projectId,
        sessionId: session.id,
        taskId: resolvedTaskId,
        runId: updatedRun?.id ?? null,
        objective: input.objective,
        currentState: input.currentState,
        completedWork: input.completedWork,
        recentActions: input.recentActions,
        decisions: input.decisions,
        assumptions: input.assumptions,
        blockers: input.blockers,
        memoryRefs: input.memoryRefs,
        nextAction: input.nextAction,
        gitBranch: input.gitBranch ?? updatedRun?.gitBranch ?? null,
        gitHeadSha: input.gitHeadSha ?? updatedRun?.gitCommitSha ?? null,
        staleIfPaths: input.staleIfPaths,
        freshness: "unverified",
        stalenessReasons: [],
        idempotencyKey: input.idempotencyKey ?? null,
        createdAt: nowIso,
      };

      this.checkpointRepo.insert(db, checkpoint, "checkpoint");
      this.sessionRepo.updateHeartbeat(db, session.id, nowIso);

      this.recordAgentReportedRefs(db, {
        projectId,
        sessionId: session.id,
        runId: updatedRun?.id ?? null,
        toolName: "session_checkpoint",
        memoryRefEntryIds: input.memoryRefs.map((ref) => ref.entryId),
        createdAt: nowIso,
      });

      this.timelineService.recordInTx(db, {
        projectId,
        category: "session",
        eventType: "session_checkpointed",
        significance: "normal",
        actorType: "agent",
        actorId: session.agentIdentity,
        summary: truncateSummary(
          `Saved checkpoint ${checkpoint.id}: ${checkpoint.currentState}`,
        ),
        entityType: updatedRun !== null ? "run" : "session",
        entityId: updatedRun !== null ? updatedRun.id : session.id,
        sessionId: session.id,
        runId: updatedRun?.id ?? null,
        payload: {
          checkpointId: checkpoint.id,
          memoryRefCount: checkpoint.memoryRefs.length,
          stalePathCount: checkpoint.staleIfPaths.length,
        },
      });

      return {
        checkpoint,
        run: updatedRun,
        idempotentHit: false,
        ...(unboundRunWarning !== undefined
          ? { warning: unboundRunWarning }
          : {}),
      };
    });
  }

  public async endSession(
    projectId: string,
    rawInput: EndSessionInput,
  ): Promise<EndSessionResult> {
    const input = parseInput(EndSessionInputSchema, rawInput, "EndSession");

    return this.txManager.runInTransaction((db) => {
      this.assertActiveProject(db, projectId);
      const nowIso = this.nowFn().toISOString();

      const session = this.sessionRepo.findById(db, input.sessionId);
      if (session === null || session.projectId !== projectId) {
        throw new NotFoundError(
          `Session "${input.sessionId}" was not found in project "${projectId}".`,
          { projectId, sessionId: input.sessionId },
        );
      }
      this.assertSessionOwner(session);

      // Idempotent replay of a committed ending. Operation kind is persisted on
      // the checkpoint row so a regular checkpoint key cannot masquerade as an
      // ending and a genuine paused ending still replays after the session resumes.
      if (input.idempotencyKey !== undefined) {
        const existingMatch =
          this.checkpointRepo.findByIdempotencyKeyWithOperation(
            db,
            projectId,
            input.idempotencyKey,
          );
        if (existingMatch !== null) {
          const { checkpoint: existing, operationKind } = existingMatch;
          if (
            operationKind !== "end_session" ||
            existing.sessionId !== session.id ||
            (input.runId !== undefined && existing.runId !== input.runId)
          ) {
            throw new ConflictError(
              `Idempotency key "${input.idempotencyKey}" was already used for a different operation.`,
              {
                projectId,
                sessionId: session.id,
                idempotencyKey: input.idempotencyKey,
              },
            );
          }
          return {
            session,
            run:
              existing.runId !== null
                ? this.runRepo.findById(db, existing.runId)
                : null,
            checkpoint: existing,
          };
        }
      }

      if (session.status === "completed" || session.status === "abandoned") {
        throw new InvalidStateError(
          `Session "${session.id}" is already terminal (${session.status}).`,
          { sessionId: session.id, status: session.status },
        );
      }

      let updatedRun: ExecutionRun | null = null;
      let resolvedTaskId: string | null = session.activeTaskId;

      // A runless ending on a task-backed session still ends the session's
      // current running execution, so its task is not left locked.
      let effectiveRunId: string | undefined = input.runId;
      if (effectiveRunId === undefined && session.activeTaskId !== null) {
        const currentRun = this.runRepo.findActiveByTask(
          db,
          projectId,
          session.activeTaskId,
        );
        if (
          currentRun !== null &&
          currentRun.sessionId === session.id &&
          currentRun.status === "running"
        ) {
          effectiveRunId = currentRun.id;
        }
      }

      if (input.keepSessionActive === true && effectiveRunId === undefined) {
        throw new InvalidStateError(
          `Cannot use keepSessionActive: true on session "${session.id}" because no active ExecutionRun is being ended.`,
          { sessionId: session.id, outcome: input.outcome },
        );
      }

      if (effectiveRunId !== undefined) {
        const run = this.runRepo.findById(db, effectiveRunId);
        if (
          run === null ||
          run.projectId !== projectId ||
          run.sessionId !== session.id
        ) {
          throw new NotFoundError(
            `Run "${effectiveRunId}" was not found for session "${session.id}".`,
            { projectId, sessionId: session.id, runId: effectiveRunId },
          );
        }
        if (run.ownerBootId !== this.bootId) {
          throw new ConflictError(
            `Stale owner boot "${this.bootId}" cannot end run "${run.id}" owned by "${run.ownerBootId}".`,
            { runId: run.id, callerBootId: this.bootId },
          );
        }
        if (
          input.expectedFencingToken !== undefined &&
          input.expectedFencingToken !== run.fencingToken
        ) {
          throw new ConflictError(
            `Stale fencing token (${input.expectedFencingToken}) rejected when ending run "${run.id}".`,
            { runId: run.id, expectedFencingToken: input.expectedFencingToken },
          );
        }
        // Only a running execution can be ended by its agent; terminal, blocked,
        // or interrupted runs (e.g. after recovery) must not be rewritten.
        if (run.status !== "running") {
          throw new InvalidStateError(
            `Run "${run.id}" is ${run.status} and cannot be ended; only running runs can be ended.`,
            { runId: run.id, status: run.status },
          );
        }

        const expectedToken = input.expectedFencingToken ?? run.fencingToken;
        const nextRunStatus =
          input.outcome === "paused" ? "interrupted" : input.outcome;
        const completedAt = input.outcome === "failed" ? nowIso : null;

        const ok = this.runRepo.transitionStatusWithFencing(db, {
          runId: run.id,
          expectedFencingToken: expectedToken,
          nextStatus: nextRunStatus,
          lastActivityAt: nowIso,
          completedAt,
          summary: input.summary,
          ...(input.result !== undefined ? { result: input.result } : {}),
          ...(input.outcome === "failed"
            ? { error: input.error ?? input.summary }
            : {}),
          ...(input.outcome === "blocked"
            ? { blockerReason: input.blockerReason ?? input.summary }
            : {}),
          ...(input.outcome === "paused"
            ? { interruptionReason: "session_paused" }
            : {}),
          ...(input.touchedFiles !== undefined
            ? { touchedFiles: input.touchedFiles }
            : {}),
          ...(input.gitBranch !== undefined
            ? { gitBranch: input.gitBranch }
            : {}),
          ...(input.gitHeadSha !== undefined
            ? { gitCommitSha: input.gitHeadSha }
            : {}),
          bumpFencingToken: true,
        });

        if (!ok) {
          throw new ConflictError(
            `Stale fencing token (${expectedToken}) rejected when ending run "${run.id}".`,
            { runId: run.id, expectedFencingToken: expectedToken },
          );
        }

        updatedRun = this.runRepo.findById(db, run.id);
        resolvedTaskId = run.taskId;
      }

      const keepSessionActive = input.keepSessionActive === true;
      const nextSessionStatus: AgentSessionStatus = keepSessionActive
        ? "active"
        : input.outcome === "paused" || input.outcome === "blocked"
          ? "paused"
          : "completed";
      const endedAt = nextSessionStatus === "completed" ? nowIso : null;

      this.sessionRepo.updateStatus(db, {
        sessionId: session.id,
        status: nextSessionStatus,
        endedAt,
        lastHeartbeatAt: nowIso,
        ...(keepSessionActive ? { activeTaskId: null } : {}),
      });
      const updatedSession = this.sessionRepo.findById(db, session.id)!;

      // Carry-over omitted checkpoint fields from latestPrior within the same
      // task/session so session_end never clobbers prior work state or freshness.
      const latestPrior =
        resolvedTaskId !== null
          ? this.checkpointRepo.findLatestByTask(db, projectId, resolvedTaskId)
          : this.checkpointRepo.findLatestBySession(db, session.id);
      const completedWork =
        input.completedWork ?? latestPrior?.completedWork ?? [];
      const recentActions =
        input.recentActions ?? latestPrior?.recentActions ?? [];
      const decisions = input.decisions ?? latestPrior?.decisions ?? [];
      const assumptions = input.assumptions ?? latestPrior?.assumptions ?? [];
      const inheritedBlockers = input.blockers ?? latestPrior?.blockers ?? [];
      const blockers =
        input.outcome === "blocked" && inheritedBlockers.length === 0
          ? [input.blockerReason ?? input.summary]
          : inheritedBlockers;
      const memoryRefs = input.memoryRefs ?? latestPrior?.memoryRefs ?? [];
      const staleIfPaths =
        input.staleIfPaths ?? latestPrior?.staleIfPaths ?? [];
      const nextAction =
        input.nextAction ??
        (input.outcome === "awaiting_review"
          ? "Await human review and approval"
          : input.outcome === "failed"
            ? "Inspect failure summary and start a retry run"
            : (latestPrior?.nextAction ??
              "Resume from checkpoint after verifying workspace state"));
      const gitBranch =
        input.gitBranch !== undefined
          ? input.gitBranch
          : (updatedRun?.gitBranch ?? latestPrior?.gitBranch ?? null);
      const gitHeadSha =
        input.gitHeadSha !== undefined
          ? input.gitHeadSha
          : (updatedRun?.gitCommitSha ?? latestPrior?.gitHeadSha ?? null);

      const checkpoint: SessionCheckpoint = {
        id: `chk_${randomUUID()}`,
        projectId,
        sessionId: session.id,
        taskId: resolvedTaskId,
        runId: updatedRun?.id ?? null,
        objective: input.objective ?? latestPrior?.objective ?? input.summary,
        currentState: input.summary,
        completedWork,
        recentActions,
        decisions,
        assumptions,
        blockers,
        memoryRefs,
        nextAction,
        gitBranch,
        gitHeadSha,
        staleIfPaths,
        freshness: "unverified",
        stalenessReasons: [],
        idempotencyKey: input.idempotencyKey ?? null,
        createdAt: nowIso,
      };
      this.checkpointRepo.insert(db, checkpoint, "end_session");

      this.recordAgentReportedRefs(db, {
        projectId,
        sessionId: session.id,
        runId: updatedRun?.id ?? null,
        toolName: "session_end",
        memoryRefEntryIds: (input.memoryRefs ?? []).map((ref) => ref.entryId),
        createdAt: nowIso,
      });

      this.timelineService.recordInTx(db, {
        projectId,
        category: "session",
        eventType: keepSessionActive
          ? `run_ended_${input.outcome}`
          : `session_ended_${input.outcome}`,
        significance:
          input.outcome === "awaiting_review" || input.outcome === "failed"
            ? "milestone"
            : "normal",
        actorType: "agent",
        actorId: session.agentIdentity,
        summary: truncateSummary(
          keepSessionActive && updatedRun !== null
            ? `Run ${updatedRun.id} ended (${input.outcome}); session kept active: ${input.summary}`
            : `Session ${session.id} ended (${input.outcome}): ${input.summary}`,
        ),
        entityType: updatedRun !== null ? "run" : "session",
        entityId: updatedRun !== null ? updatedRun.id : session.id,
        sessionId: session.id,
        runId: updatedRun?.id ?? null,
        payload: {
          outcome: input.outcome,
          checkpointId: checkpoint.id,
          runStatus: updatedRun?.status ?? null,
          ...(keepSessionActive ? { keepSessionActive: true } : {}),
        },
      });

      return {
        session: updatedSession,
        run: updatedRun,
        checkpoint,
      };
    });
  }

  /**
   * Scans running ExecutionRuns with expired leases in a project and recovers a run
   * as `interrupted` ONLY when ALL required conditions hold:
   *   1. ownerBootId !== this.bootId
   *   2. leaseExpiresAt <= now
   *   3. Independent OS process-start identity/liveness probe confirms the owner is
   *      no longer alive (`dead_process_exited` or `dead_pid_reused`).
   *
   * Live owners and indeterminate/unverifiable identities ALWAYS fail closed.
   */
  public async recoverStaleRuns(
    projectId: string,
  ): Promise<RecoverStaleRunsResult> {
    const nowIso = this.nowFn().toISOString();
    const candidates = this.txManager.runReadOnly((db) =>
      this.runRepo.listRunningWithExpiredLease(db, projectId, nowIso),
    );

    const items: RunRecoveryItemResult[] = [];
    let recoveredCount = 0;
    let protectedCount = 0;
    let failClosedCount = 0;

    for (const candidate of candidates) {
      if (candidate.ownerBootId === this.bootId) {
        items.push({
          runId: candidate.id,
          taskId: candidate.taskId,
          action: "skipped_same_boot",
          verdict: null,
          diagnostic: null,
        });
        continue;
      }

      const verdict = verifyProcessOwnerLiveness(
        candidate.ownerPid,
        candidate.ownerProcessStartIdentity,
        this.processIdentityAdapter,
      );

      if (verdict.verdict === "alive_matching_owner") {
        protectedCount += 1;
        items.push({
          runId: candidate.id,
          taskId: candidate.taskId,
          action: "protected_live_owner",
          verdict,
          diagnostic: null,
        });
        continue;
      }

      if (!canRecoverOwnedRun(verdict)) {
        failClosedCount += 1;
        items.push({
          runId: candidate.id,
          taskId: candidate.taskId,
          action: "skipped_fail_closed",
          verdict,
          diagnostic:
            verdict.verdict === "indeterminate_fail_closed"
              ? verdict.reason
              : "non_recoverable_verdict",
        });
        continue;
      }

      const recoveredInTx = await this.txManager.runInTransaction((db) => {
        // Archival may commit between the scan and this write; re-check here.
        this.assertActiveProject(db, projectId);
        const fresh = this.runRepo.findById(db, candidate.id);
        if (
          fresh === null ||
          fresh.status !== "running" ||
          fresh.leaseExpiresAt > nowIso ||
          fresh.fencingToken !== candidate.fencingToken
        ) {
          return false;
        }

        const transitioned = this.runRepo.transitionStatusWithFencing(db, {
          runId: fresh.id,
          expectedFencingToken: fresh.fencingToken,
          nextStatus: "interrupted",
          lastActivityAt: nowIso,
          interruptionReason: verdict.verdict,
          bumpFencingToken: true,
        });
        if (!transitioned) {
          return false;
        }

        const ownerSession = this.sessionRepo.findById(db, fresh.sessionId);
        if (
          ownerSession !== null &&
          ownerSession.status === "active" &&
          ownerSession.activeTaskId === fresh.taskId
        ) {
          this.sessionRepo.updateStatus(db, {
            sessionId: ownerSession.id,
            status: "paused",
            endedAt: null,
            lastHeartbeatAt: nowIso,
          });
        }

        this.timelineService.recordInTx(db, {
          projectId,
          category: "session",
          eventType: "run_recovered_interrupted",
          significance: "milestone",
          actorType: "system",
          actorId: this.bootId,
          summary: `Recovered stale run ${fresh.id} as interrupted (${verdict.verdict})`,
          entityType: "run",
          entityId: fresh.id,
          sessionId: fresh.sessionId,
          runId: fresh.id,
          payload: {
            previousOwnerBootId: fresh.ownerBootId,
            previousOwnerPid: fresh.ownerPid,
            recoveryVerdict: verdict.verdict,
          },
        });

        return true;
      });

      if (recoveredInTx) {
        recoveredCount += 1;
        items.push({
          runId: candidate.id,
          taskId: candidate.taskId,
          action: "recovered_interrupted",
          verdict,
          diagnostic: null,
        });
      } else {
        items.push({
          runId: candidate.id,
          taskId: candidate.taskId,
          action: "skipped_fencing_race",
          verdict,
          diagnostic:
            "Run state or fencing token changed before recovery commit",
        });
      }
    }

    return {
      scannedCount: candidates.length,
      recoveredCount,
      protectedCount,
      failClosedCount,
      items,
    };
  }

  public getSession(projectId: string, sessionId: string): AgentSession {
    const session = this.txManager.runReadOnly((db) =>
      this.sessionRepo.findById(db, sessionId),
    );
    if (session === null || session.projectId !== projectId) {
      throw new NotFoundError(
        `Session "${sessionId}" was not found in project "${projectId}".`,
        { projectId, sessionId },
      );
    }
    return session;
  }

  public listSessions(
    projectId: string,
    options?: { readonly status?: AgentSessionStatus; readonly limit?: number },
  ): AgentSession[] {
    return this.txManager.runReadOnly((db) =>
      this.sessionRepo.listByProject(db, projectId, options),
    );
  }

  public getRun(projectId: string, runId: string): ExecutionRun {
    const run = this.txManager.runReadOnly((db) =>
      this.runRepo.findById(db, runId),
    );
    if (run === null || run.projectId !== projectId) {
      throw new NotFoundError(
        `Run "${runId}" was not found in project "${projectId}".`,
        { projectId, runId },
      );
    }
    return run;
  }

  public listRunsByTask(projectId: string, taskId: string): ExecutionRun[] {
    return this.txManager.runReadOnly((db) =>
      this.runRepo.listByTask(db, projectId, taskId),
    );
  }

  public listCheckpointsBySession(
    projectId: string,
    sessionId: string,
    limit?: number,
  ): SessionCheckpoint[] {
    this.getSession(projectId, sessionId);
    return this.txManager.runReadOnly((db) =>
      this.checkpointRepo.listBySession(db, sessionId, limit),
    );
  }

  public async approveRun(
    projectId: string,
    input: {
      readonly runId: string;
      readonly actorId: string;
      readonly channel: "human_ui" | "agent_tool" | "mcp_stdio";
    },
  ): Promise<ExecutionRun> {
    if (input.channel !== "human_ui") {
      throw new ForbiddenApprovalError(
        `Approving ExecutionRun "${input.runId}" requires verified human UI channel.`,
        { projectId, runId: input.runId, channel: input.channel },
      );
    }

    return this.txManager.runInTransaction((db) => {
      const project = this.projectRepo.findById(db, projectId);
      if (project === null) {
        throw new NotFoundError(`Project "${projectId}" not found.`, {
          projectId,
        });
      }
      if (project.archivedAt !== null) {
        throw new ArchivedProjectError(projectId);
      }

      const run = this.runRepo.findById(db, input.runId);
      if (run === null || run.projectId !== projectId) {
        throw new NotFoundError(
          `Run "${input.runId}" was not found in project "${projectId}".`,
          { projectId, runId: input.runId },
        );
      }
      if (run.status !== "awaiting_review") {
        throw new InvalidStateError(
          `Only awaiting_review runs can be approved (current status: "${run.status}").`,
          { runId: run.id, status: run.status },
        );
      }

      const nowIso = this.nowFn().toISOString();
      const updated = this.runRepo.transitionStatusWithFencing(db, {
        runId: run.id,
        expectedFencingToken: run.fencingToken,
        nextStatus: "approved",
        lastActivityAt: nowIso,
        completedAt: run.completedAt ?? nowIso,
        bumpFencingToken: true,
      });
      if (!updated) {
        throw new ConflictError(
          `Run "${run.id}" was modified concurrently during approval.`,
          { runId: run.id },
        );
      }

      this.timelineService.recordInTx(db, {
        projectId,
        category: "decision",
        eventType: "run_approved",
        significance: "milestone",
        actorType: "human",
        actorId: input.actorId,
        summary: `Approved ExecutionRun ${run.id}`,
        entityType: "run",
        entityId: run.id,
        sessionId: run.sessionId,
        runId: run.id,
        payload: { taskId: run.taskId },
      });

      const refreshed = this.runRepo.findById(db, run.id);
      if (refreshed === null) {
        throw new NotFoundError(`Run "${run.id}" disappeared after approval.`, {
          runId: run.id,
        });
      }
      return refreshed;
    });
  }

  public getLatestCheckpointForTask(
    projectId: string,
    taskId: string,
  ): SessionCheckpoint | null {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      return this.checkpointRepo.findLatestByTask(db, projectId, taskId);
    });
  }

  public listAwaitingReviewRunSummaries(projectId: string): ReadonlyArray<{
    readonly id: string;
    readonly taskId: string;
    readonly sessionId: string;
    readonly updatedAt: string;
  }> {
    return this.txManager.runReadOnly((db) => {
      this.projectRepo.requireById(db, projectId);
      const rows = db
        .prepare(
          `SELECT id, task_id, session_id, last_activity_at
           FROM execution_runs
           WHERE project_id = ? AND status = 'awaiting_review'
           ORDER BY last_activity_at DESC;`,
        )
        .all(projectId);
      return rows.map((raw) => {
        const row = asRow(raw, "execution_runs");
        return {
          id: requireString(row, "id", "execution_runs"),
          taskId: requireString(row, "task_id", "execution_runs"),
          sessionId: requireString(row, "session_id", "execution_runs"),
          updatedAt: requireString(row, "last_activity_at", "execution_runs"),
        };
      });
    });
  }
}
