import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  ExecutionRunStatusSchema,
  toCanonicalUtcTimestamp,
  type ExecutionRun,
  type ExecutionRunStatus,
} from "../../../shared/schemas/index.js";
import {
  asRow,
  optionalString,
  parseJsonColumn,
  requireNumber,
  requireString,
} from "./rowHelpers.js";

const StringArraySchema = z.array(z.string());

function mapExecutionRunRow(raw: unknown): ExecutionRun {
  const row = asRow(raw, "execution_runs");
  return {
    id: requireString(row, "id", "execution_runs"),
    projectId: requireString(row, "project_id", "execution_runs"),
    sessionId: requireString(row, "session_id", "execution_runs"),
    taskId: requireString(row, "task_id", "execution_runs"),
    parentRunId: optionalString(row, "parent_run_id", "execution_runs"),
    status: ExecutionRunStatusSchema.parse(
      requireString(row, "status", "execution_runs"),
    ),
    ownerBootId: requireString(row, "owner_boot_id", "execution_runs"),
    ownerPid: requireNumber(row, "owner_pid", "execution_runs"),
    ownerProcessStartIdentity: optionalString(
      row,
      "owner_process_start_identity",
      "execution_runs",
    ),
    leaseExpiresAt: requireString(row, "lease_expires_at", "execution_runs"),
    heartbeatSeq: requireNumber(row, "heartbeat_seq", "execution_runs"),
    fencingToken: requireNumber(row, "fencing_token", "execution_runs"),
    startedAt: requireString(row, "started_at", "execution_runs"),
    lastActivityAt: requireString(row, "last_activity_at", "execution_runs"),
    completedAt: optionalString(row, "completed_at", "execution_runs"),
    summary: optionalString(row, "summary", "execution_runs"),
    result: optionalString(row, "result", "execution_runs"),
    error: optionalString(row, "error", "execution_runs"),
    blockerReason: optionalString(row, "blocker_reason", "execution_runs"),
    interruptionReason: optionalString(
      row,
      "interruption_reason",
      "execution_runs",
    ),
    touchedFiles: parseJsonColumn(
      requireString(row, "touched_files_json", "execution_runs"),
      StringArraySchema,
      "execution_runs.touched_files_json",
    ),
    gitBranch: optionalString(row, "git_branch", "execution_runs"),
    gitCommitSha: optionalString(row, "git_commit_sha", "execution_runs"),
  };
}

export interface UpdateRunHeartbeatParams {
  readonly runId: string;
  readonly expectedFencingToken: number;
  readonly nextHeartbeatSeq: number;
  readonly leaseExpiresAt: string;
  readonly lastActivityAt: string;
  readonly touchedFiles?: ReadonlyArray<string>;
}

export interface TransitionRunStatusParams {
  readonly runId: string;
  readonly expectedFencingToken: number;
  readonly nextStatus: ExecutionRunStatus;
  readonly lastActivityAt: string;
  readonly completedAt?: string | null;
  readonly summary?: string | null;
  readonly result?: string | null;
  readonly error?: string | null;
  readonly blockerReason?: string | null;
  readonly interruptionReason?: string | null;
  readonly touchedFiles?: ReadonlyArray<string>;
  readonly gitBranch?: string | null;
  readonly gitCommitSha?: string | null;
  readonly bumpFencingToken?: boolean;
}

export class ExecutionRunRepository {
  public insert(db: DatabaseSync, run: ExecutionRun): void {
    db.prepare(
      `INSERT INTO execution_runs (
        id, project_id, session_id, task_id, parent_run_id, status,
        owner_boot_id, owner_pid, owner_process_start_identity,
        lease_expires_at, heartbeat_seq, fencing_token,
        started_at, last_activity_at, completed_at,
        summary, result, error, blocker_reason, interruption_reason,
        touched_files_json, git_branch, git_commit_sha
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      run.id,
      run.projectId,
      run.sessionId,
      run.taskId,
      run.parentRunId,
      run.status,
      run.ownerBootId,
      run.ownerPid,
      run.ownerProcessStartIdentity,
      toCanonicalUtcTimestamp(run.leaseExpiresAt),
      run.heartbeatSeq,
      run.fencingToken,
      toCanonicalUtcTimestamp(run.startedAt),
      toCanonicalUtcTimestamp(run.lastActivityAt),
      run.completedAt === null
        ? null
        : toCanonicalUtcTimestamp(run.completedAt),
      run.summary,
      run.result,
      run.error,
      run.blockerReason,
      run.interruptionReason,
      JSON.stringify(run.touchedFiles),
      run.gitBranch,
      run.gitCommitSha,
    );
  }

  public findById(db: DatabaseSync, runId: string): ExecutionRun | null {
    const row = db
      .prepare("SELECT * FROM execution_runs WHERE id = ?;")
      .get(runId);
    return row === undefined ? null : mapExecutionRunRow(row);
  }

  public findActiveByTask(
    db: DatabaseSync,
    projectId: string,
    taskId: string,
  ): ExecutionRun | null {
    const row = db
      .prepare(
        `SELECT * FROM execution_runs
         WHERE project_id = ? AND task_id = ? AND status IN ('queued', 'running', 'blocked')
         LIMIT 1;`,
      )
      .get(projectId, taskId);
    return row === undefined ? null : mapExecutionRunRow(row);
  }

  public listBySession(db: DatabaseSync, sessionId: string): ExecutionRun[] {
    const rows = db
      .prepare(
        `SELECT * FROM execution_runs
         WHERE session_id = ?
         ORDER BY started_at DESC, id DESC;`,
      )
      .all(sessionId);
    return rows.map((row) => mapExecutionRunRow(row));
  }

  public listByTask(
    db: DatabaseSync,
    projectId: string,
    taskId: string,
  ): ExecutionRun[] {
    const rows = db
      .prepare(
        `SELECT * FROM execution_runs
         WHERE project_id = ? AND task_id = ?
         ORDER BY started_at DESC, id DESC;`,
      )
      .all(projectId, taskId);
    return rows.map((row) => mapExecutionRunRow(row));
  }

  public listRunningWithExpiredLease(
    db: DatabaseSync,
    projectId: string,
    nowIso: string,
  ): ExecutionRun[] {
    const rows = db
      .prepare(
        `SELECT * FROM execution_runs
         WHERE project_id = ? AND status = 'running' AND lease_expires_at <= ?
         ORDER BY lease_expires_at ASC, id ASC;`,
      )
      .all(projectId, nowIso);
    return rows.map((row) => mapExecutionRunRow(row));
  }

  public updateHeartbeatWithFencing(
    db: DatabaseSync,
    params: UpdateRunHeartbeatParams,
  ): boolean {
    if (params.touchedFiles !== undefined) {
      const result = db
        .prepare(
          `UPDATE execution_runs
           SET heartbeat_seq = ?, lease_expires_at = ?, last_activity_at = ?, touched_files_json = ?
           WHERE id = ? AND status = 'running' AND fencing_token = ? AND heartbeat_seq < ?;`,
        )
        .run(
          params.nextHeartbeatSeq,
          toCanonicalUtcTimestamp(params.leaseExpiresAt),
          toCanonicalUtcTimestamp(params.lastActivityAt),
          JSON.stringify(params.touchedFiles),
          params.runId,
          params.expectedFencingToken,
          params.nextHeartbeatSeq,
        );
      return Number(result.changes) === 1;
    }

    const result = db
      .prepare(
        `UPDATE execution_runs
         SET heartbeat_seq = ?, lease_expires_at = ?, last_activity_at = ?
         WHERE id = ? AND status = 'running' AND fencing_token = ? AND heartbeat_seq < ?;`,
      )
      .run(
        params.nextHeartbeatSeq,
        toCanonicalUtcTimestamp(params.leaseExpiresAt),
        toCanonicalUtcTimestamp(params.lastActivityAt),
        params.runId,
        params.expectedFencingToken,
        params.nextHeartbeatSeq,
      );
    return Number(result.changes) === 1;
  }

  public transitionStatusWithFencing(
    db: DatabaseSync,
    params: TransitionRunStatusParams,
  ): boolean {
    const sets: string[] = ["status = ?", "last_activity_at = ?"];
    const values: Array<string | number | null> = [
      params.nextStatus,
      toCanonicalUtcTimestamp(params.lastActivityAt),
    ];

    if (params.bumpFencingToken === true) {
      sets.push("fencing_token = fencing_token + 1");
    }
    if (params.completedAt !== undefined) {
      sets.push("completed_at = ?");
      values.push(
        params.completedAt === null
          ? null
          : toCanonicalUtcTimestamp(params.completedAt),
      );
    }
    if (params.summary !== undefined) {
      sets.push("summary = ?");
      values.push(params.summary);
    }
    if (params.result !== undefined) {
      sets.push("result = ?");
      values.push(params.result);
    }
    if (params.error !== undefined) {
      sets.push("error = ?");
      values.push(params.error);
    }
    if (params.blockerReason !== undefined) {
      sets.push("blocker_reason = ?");
      values.push(params.blockerReason);
    }
    if (params.interruptionReason !== undefined) {
      sets.push("interruption_reason = ?");
      values.push(params.interruptionReason);
    }
    if (params.touchedFiles !== undefined) {
      sets.push("touched_files_json = ?");
      values.push(JSON.stringify(params.touchedFiles));
    }
    if (params.gitBranch !== undefined) {
      sets.push("git_branch = ?");
      values.push(params.gitBranch);
    }
    if (params.gitCommitSha !== undefined) {
      sets.push("git_commit_sha = ?");
      values.push(params.gitCommitSha);
    }

    values.push(params.runId, params.expectedFencingToken);

    const result = db
      .prepare(
        `UPDATE execution_runs
         SET ${sets.join(", ")}
         WHERE id = ? AND fencing_token = ?;`,
      )
      .run(...values);

    return Number(result.changes) === 1;
  }
}
