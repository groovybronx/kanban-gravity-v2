import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  CheckpointActionSchema,
  CheckpointDecisionSchema,
  CheckpointFreshnessSchema,
  CheckpointMemoryRefSchema,
  CheckpointStalePathSchema,
  CheckpointStalenessReasonSchema,
  toCanonicalUtcTimestamp,
  type CheckpointFreshness,
  type CheckpointStalenessReason,
  type SessionCheckpoint,
} from "../../../shared/schemas/index.js";
import {
  asRow,
  optionalString,
  parseJsonColumn,
  requireString,
} from "./rowHelpers.js";

const StringArraySchema = z.array(z.string());
const ActionsArraySchema = z.array(CheckpointActionSchema);
const DecisionsArraySchema = z.array(CheckpointDecisionSchema);
const MemoryRefsArraySchema = z.array(CheckpointMemoryRefSchema);
const StalePathsArraySchema = z.array(CheckpointStalePathSchema);
const StalenessReasonsArraySchema = z.array(CheckpointStalenessReasonSchema);
const CheckpointOperationKindSchema = z.enum(["checkpoint", "end_session"]);

export type CheckpointOperationKind = z.infer<
  typeof CheckpointOperationKindSchema
>;

export interface CheckpointIdempotencyMatch {
  readonly checkpoint: SessionCheckpoint;
  readonly operationKind: CheckpointOperationKind;
}

function mapCheckpointRow(raw: unknown): SessionCheckpoint {
  const row = asRow(raw, "session_checkpoints");
  return {
    id: requireString(row, "id", "session_checkpoints"),
    projectId: requireString(row, "project_id", "session_checkpoints"),
    sessionId: requireString(row, "session_id", "session_checkpoints"),
    taskId: optionalString(row, "task_id", "session_checkpoints"),
    runId: optionalString(row, "run_id", "session_checkpoints"),
    objective: requireString(row, "objective", "session_checkpoints"),
    currentState: requireString(row, "current_state", "session_checkpoints"),
    completedWork: parseJsonColumn(
      requireString(row, "completed_work_json", "session_checkpoints"),
      StringArraySchema,
      "session_checkpoints.completed_work_json",
    ),
    recentActions: parseJsonColumn(
      requireString(row, "recent_actions_json", "session_checkpoints"),
      ActionsArraySchema,
      "session_checkpoints.recent_actions_json",
    ),
    decisions: parseJsonColumn(
      requireString(row, "decisions_json", "session_checkpoints"),
      DecisionsArraySchema,
      "session_checkpoints.decisions_json",
    ),
    assumptions: parseJsonColumn(
      requireString(row, "assumptions_json", "session_checkpoints"),
      StringArraySchema,
      "session_checkpoints.assumptions_json",
    ),
    blockers: parseJsonColumn(
      requireString(row, "blockers_json", "session_checkpoints"),
      StringArraySchema,
      "session_checkpoints.blockers_json",
    ),
    memoryRefs: parseJsonColumn(
      requireString(row, "memory_refs_json", "session_checkpoints"),
      MemoryRefsArraySchema,
      "session_checkpoints.memory_refs_json",
    ),
    nextAction: requireString(row, "next_action", "session_checkpoints"),
    gitBranch: optionalString(row, "git_branch", "session_checkpoints"),
    gitHeadSha: optionalString(row, "git_head_sha", "session_checkpoints"),
    staleIfPaths: parseJsonColumn(
      requireString(row, "stale_if_paths_json", "session_checkpoints"),
      StalePathsArraySchema,
      "session_checkpoints.stale_if_paths_json",
    ),
    freshness: CheckpointFreshnessSchema.parse(
      requireString(row, "freshness", "session_checkpoints"),
    ),
    stalenessReasons: parseJsonColumn(
      requireString(row, "staleness_reasons_json", "session_checkpoints"),
      StalenessReasonsArraySchema,
      "session_checkpoints.staleness_reasons_json",
    ),
    idempotencyKey: optionalString(
      row,
      "idempotency_key",
      "session_checkpoints",
    ),
    createdAt: requireString(row, "created_at", "session_checkpoints"),
  };
}

export class SessionCheckpointRepository {
  public insert(
    db: DatabaseSync,
    checkpoint: SessionCheckpoint,
    operationKind: CheckpointOperationKind = "checkpoint",
  ): void {
    db.prepare(
      `INSERT INTO session_checkpoints (
        id, project_id, session_id, task_id, run_id,
        objective, current_state, completed_work_json, recent_actions_json,
        decisions_json, assumptions_json, blockers_json, memory_refs_json,
        next_action, git_branch, git_head_sha, stale_if_paths_json,
        freshness, staleness_reasons_json, operation_kind, idempotency_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      checkpoint.id,
      checkpoint.projectId,
      checkpoint.sessionId,
      checkpoint.taskId,
      checkpoint.runId,
      checkpoint.objective,
      checkpoint.currentState,
      JSON.stringify(checkpoint.completedWork),
      JSON.stringify(checkpoint.recentActions),
      JSON.stringify(checkpoint.decisions),
      JSON.stringify(checkpoint.assumptions),
      JSON.stringify(checkpoint.blockers),
      JSON.stringify(checkpoint.memoryRefs),
      checkpoint.nextAction,
      checkpoint.gitBranch,
      checkpoint.gitHeadSha,
      JSON.stringify(checkpoint.staleIfPaths),
      checkpoint.freshness,
      JSON.stringify(checkpoint.stalenessReasons),
      operationKind,
      checkpoint.idempotencyKey,
      toCanonicalUtcTimestamp(checkpoint.createdAt),
    );
  }

  public findById(
    db: DatabaseSync,
    checkpointId: string,
  ): SessionCheckpoint | null {
    const row = db
      .prepare("SELECT * FROM session_checkpoints WHERE id = ?;")
      .get(checkpointId);
    return row === undefined ? null : mapCheckpointRow(row);
  }

  public findByIdempotencyKey(
    db: DatabaseSync,
    projectId: string,
    idempotencyKey: string,
  ): SessionCheckpoint | null {
    const match = this.findByIdempotencyKeyWithOperation(
      db,
      projectId,
      idempotencyKey,
    );
    return match?.checkpoint ?? null;
  }

  public findByIdempotencyKeyWithOperation(
    db: DatabaseSync,
    projectId: string,
    idempotencyKey: string,
  ): CheckpointIdempotencyMatch | null {
    const row = db
      .prepare(
        `SELECT * FROM session_checkpoints
         WHERE project_id = ? AND idempotency_key = ?
         LIMIT 1;`,
      )
      .get(projectId, idempotencyKey);
    if (row === undefined) {
      return null;
    }
    const parsedRow = asRow(row, "session_checkpoints");
    const operationKind = CheckpointOperationKindSchema.parse(
      requireString(parsedRow, "operation_kind", "session_checkpoints"),
    );
    return {
      checkpoint: mapCheckpointRow(parsedRow),
      operationKind,
    };
  }

  public countByProject(db: DatabaseSync, projectId: string): number {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS total FROM session_checkpoints
         WHERE project_id = ?;`,
      )
      .get(projectId);
    if (row === undefined) {
      return 0;
    }
    const parsedRow = asRow(row, "session_checkpoints");
    const total = parsedRow["total"];
    return typeof total === "number" ? total : Number(total ?? 0);
  }

  public findLatestBySession(
    db: DatabaseSync,
    sessionId: string,
  ): SessionCheckpoint | null {
    const row = db
      .prepare(
        `SELECT * FROM session_checkpoints
         WHERE session_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1;`,
      )
      .get(sessionId);
    return row === undefined ? null : mapCheckpointRow(row);
  }

  public findLatestByTask(
    db: DatabaseSync,
    projectId: string,
    taskId: string,
  ): SessionCheckpoint | null {
    const row = db
      .prepare(
        `SELECT * FROM session_checkpoints
         WHERE project_id = ? AND task_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1;`,
      )
      .get(projectId, taskId);
    return row === undefined ? null : mapCheckpointRow(row);
  }

  public findLatestByRun(
    db: DatabaseSync,
    runId: string,
  ): SessionCheckpoint | null {
    const row = db
      .prepare(
        `SELECT * FROM session_checkpoints
         WHERE run_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1;`,
      )
      .get(runId);
    return row === undefined ? null : mapCheckpointRow(row);
  }

  public listBySession(
    db: DatabaseSync,
    sessionId: string,
    limit?: number,
  ): SessionCheckpoint[] {
    if (limit !== undefined) {
      const rows = db
        .prepare(
          `SELECT * FROM session_checkpoints
           WHERE session_id = ?
           ORDER BY created_at DESC, id DESC
           LIMIT ?;`,
        )
        .all(sessionId, limit);
      return rows.map((row) => mapCheckpointRow(row));
    }

    const rows = db
      .prepare(
        `SELECT * FROM session_checkpoints
         WHERE session_id = ?
         ORDER BY created_at DESC, id DESC;`,
      )
      .all(sessionId);
    return rows.map((row) => mapCheckpointRow(row));
  }

  public updateFreshness(
    db: DatabaseSync,
    checkpointId: string,
    freshness: CheckpointFreshness,
    stalenessReasons: ReadonlyArray<CheckpointStalenessReason>,
  ): boolean {
    const result = db
      .prepare(
        `UPDATE session_checkpoints
         SET freshness = ?, staleness_reasons_json = ?
         WHERE id = ?;`,
      )
      .run(freshness, JSON.stringify(stalenessReasons), checkpointId);
    return Number(result.changes) === 1;
  }
}
