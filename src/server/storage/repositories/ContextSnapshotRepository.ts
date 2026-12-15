import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  ContextAttributionConfidenceSchema,
  ContextAvailableCountsSchema,
  ContextProvidedItemSchema,
  ContextTriggerTypeSchema,
  toCanonicalUtcTimestamp,
  type ContextAttributionConfidence,
  type ContextRetrievalEvent,
  type ContextSnapshot,
} from "../../../shared/schemas/index.js";
import {
  asRow,
  optionalString,
  parseJsonColumn,
  requireBooleanInt,
  requireNumber,
  requireString,
} from "./rowHelpers.js";

const ProvidedItemsArraySchema = z.array(ContextProvidedItemSchema);
const StringArraySchema = z.array(z.string());

function mapContextSnapshotRow(raw: unknown): ContextSnapshot {
  const row = asRow(raw, "context_snapshots");
  return {
    id: requireString(row, "id", "context_snapshots"),
    projectId: requireString(row, "project_id", "context_snapshots"),
    sessionId: optionalString(row, "session_id", "context_snapshots"),
    runId: optionalString(row, "run_id", "context_snapshots"),
    taskId: optionalString(row, "task_id", "context_snapshots"),
    triggerType: ContextTriggerTypeSchema.parse(
      requireString(row, "trigger_type", "context_snapshots"),
    ),
    tokenBudget: requireNumber(row, "token_budget", "context_snapshots"),
    tokenEstimate: requireNumber(row, "token_estimate", "context_snapshots"),
    truncated: requireBooleanInt(row, "truncated", "context_snapshots"),
    availableCounts: parseJsonColumn(
      requireString(row, "available_counts_json", "context_snapshots"),
      ContextAvailableCountsSchema,
      "context_snapshots.available_counts_json",
    ),
    providedItems: parseJsonColumn(
      requireString(row, "provided_items_json", "context_snapshots"),
      ProvidedItemsArraySchema,
      "context_snapshots.provided_items_json",
    ),
    createdAt: requireString(row, "created_at", "context_snapshots"),
  };
}

function mapContextRetrievalEventRow(raw: unknown): ContextRetrievalEvent {
  const row = asRow(raw, "context_retrieval_events");
  return {
    id: requireString(row, "id", "context_retrieval_events"),
    projectId: requireString(row, "project_id", "context_retrieval_events"),
    sessionId: optionalString(row, "session_id", "context_retrieval_events"),
    runId: optionalString(row, "run_id", "context_retrieval_events"),
    snapshotId: optionalString(row, "snapshot_id", "context_retrieval_events"),
    toolName: requireString(row, "tool_name", "context_retrieval_events"),
    queryParamsJson: requireString(
      row,
      "query_params_json",
      "context_retrieval_events",
    ),
    returnedEntityIds: parseJsonColumn(
      requireString(
        row,
        "returned_entity_ids_json",
        "context_retrieval_events",
      ),
      StringArraySchema,
      "context_retrieval_events.returned_entity_ids_json",
    ),
    agentReportedUsedIds: parseJsonColumn(
      requireString(
        row,
        "agent_reported_used_ids_json",
        "context_retrieval_events",
      ),
      StringArraySchema,
      "context_retrieval_events.agent_reported_used_ids_json",
    ),
    attributionConfidence: ContextAttributionConfidenceSchema.parse(
      requireString(row, "attribution_confidence", "context_retrieval_events"),
    ),
    createdAt: requireString(row, "created_at", "context_retrieval_events"),
  };
}

export class ContextSnapshotRepository {
  public insertSnapshot(db: DatabaseSync, snapshot: ContextSnapshot): void {
    db.prepare(
      `INSERT INTO context_snapshots (
        id, project_id, session_id, run_id, task_id,
        trigger_type, token_budget, token_estimate, truncated,
        available_counts_json, provided_items_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      snapshot.id,
      snapshot.projectId,
      snapshot.sessionId,
      snapshot.runId,
      snapshot.taskId,
      snapshot.triggerType,
      snapshot.tokenBudget,
      snapshot.tokenEstimate,
      snapshot.truncated ? 1 : 0,
      JSON.stringify(snapshot.availableCounts),
      JSON.stringify(snapshot.providedItems),
      toCanonicalUtcTimestamp(snapshot.createdAt),
    );
  }

  public findSnapshotById(
    db: DatabaseSync,
    snapshotId: string,
  ): ContextSnapshot | null {
    const row = db
      .prepare("SELECT * FROM context_snapshots WHERE id = ?;")
      .get(snapshotId);
    return row === undefined ? null : mapContextSnapshotRow(row);
  }

  public listSnapshotsByProject(
    db: DatabaseSync,
    projectId: string,
    options?: {
      readonly sessionId?: string;
      readonly runId?: string;
      readonly taskId?: string;
      readonly limit?: number;
    },
  ): ContextSnapshot[] {
    const conditions = ["project_id = ?"];
    const params: Array<string | number> = [projectId];

    if (options?.sessionId !== undefined) {
      conditions.push("session_id = ?");
      params.push(options.sessionId);
    }
    if (options?.runId !== undefined) {
      conditions.push("run_id = ?");
      params.push(options.runId);
    }
    if (options?.taskId !== undefined) {
      conditions.push("task_id = ?");
      params.push(options.taskId);
    }

    let sql = `SELECT * FROM context_snapshots WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC, id DESC`;
    if (options?.limit !== undefined) {
      sql += " LIMIT ?";
      params.push(options.limit);
    }

    const rows = db.prepare(`${sql};`).all(...params);
    return rows.map((row) => mapContextSnapshotRow(row));
  }

  public insertRetrievalEvent(
    db: DatabaseSync,
    event: ContextRetrievalEvent,
  ): void {
    db.prepare(
      `INSERT INTO context_retrieval_events (
        id, project_id, session_id, run_id, snapshot_id,
        tool_name, query_params_json, returned_entity_ids_json,
        agent_reported_used_ids_json, attribution_confidence, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      event.id,
      event.projectId,
      event.sessionId,
      event.runId,
      event.snapshotId,
      event.toolName,
      event.queryParamsJson,
      JSON.stringify(event.returnedEntityIds),
      JSON.stringify(event.agentReportedUsedIds),
      event.attributionConfidence,
      toCanonicalUtcTimestamp(event.createdAt),
    );
  }

  public findRetrievalEventById(
    db: DatabaseSync,
    eventId: string,
  ): ContextRetrievalEvent | null {
    const row = db
      .prepare("SELECT * FROM context_retrieval_events WHERE id = ?;")
      .get(eventId);
    return row === undefined ? null : mapContextRetrievalEventRow(row);
  }

  public listRetrievalEvents(
    db: DatabaseSync,
    projectId: string,
    options?: {
      readonly sessionId?: string;
      readonly runId?: string;
      readonly snapshotId?: string;
      readonly attributionConfidence?: ContextAttributionConfidence;
      readonly limit?: number;
    },
  ): ContextRetrievalEvent[] {
    const conditions = ["project_id = ?"];
    const params: Array<string | number> = [projectId];

    if (options?.sessionId !== undefined) {
      conditions.push("session_id = ?");
      params.push(options.sessionId);
    }
    if (options?.runId !== undefined) {
      conditions.push("run_id = ?");
      params.push(options.runId);
    }
    if (options?.snapshotId !== undefined) {
      conditions.push("snapshot_id = ?");
      params.push(options.snapshotId);
    }
    if (options?.attributionConfidence !== undefined) {
      conditions.push("attribution_confidence = ?");
      params.push(options.attributionConfidence);
    }

    let sql = `SELECT * FROM context_retrieval_events WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC, id DESC`;
    if (options?.limit !== undefined) {
      sql += " LIMIT ?";
      params.push(options.limit);
    }

    const rows = db.prepare(`${sql};`).all(...params);
    return rows.map((row) => mapContextRetrievalEventRow(row));
  }
}
