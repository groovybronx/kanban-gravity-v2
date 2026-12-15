import type { DatabaseSync } from "node:sqlite";
import {
  ActorTypeSchema,
  TimelineCategorySchema,
  TimelineEntityTypeSchema,
  TimelineSignificanceSchema,
  type ListTimelineInput,
  type ListTimelineResult,
  type TimelineEvent,
} from "../../../shared/schemas/index.js";
import { asRow, optionalString, requireString } from "./rowHelpers.js";

function mapTimelineRow(raw: unknown): TimelineEvent {
  const row = asRow(raw, "timeline_events");
  const entityTypeRaw = optionalString(row, "entity_type", "timeline_events");

  return {
    id: requireString(row, "id", "timeline_events"),
    projectId: requireString(row, "project_id", "timeline_events"),
    category: TimelineCategorySchema.parse(
      requireString(row, "category", "timeline_events"),
    ),
    eventType: requireString(row, "event_type", "timeline_events"),
    significance: TimelineSignificanceSchema.parse(
      requireString(row, "significance", "timeline_events"),
    ),
    actorType: ActorTypeSchema.parse(
      requireString(row, "actor_type", "timeline_events"),
    ),
    actorId: requireString(row, "actor_id", "timeline_events"),
    summary: requireString(row, "summary", "timeline_events"),
    entityType:
      entityTypeRaw === null
        ? null
        : TimelineEntityTypeSchema.parse(entityTypeRaw),
    entityId: optionalString(row, "entity_id", "timeline_events"),
    legacyEntityId: optionalString(row, "legacy_entity_id", "timeline_events"),
    sessionId: optionalString(row, "session_id", "timeline_events"),
    runId: optionalString(row, "run_id", "timeline_events"),
    payloadJson: requireString(row, "payload_json", "timeline_events"),
    createdAt: requireString(row, "created_at", "timeline_events"),
  };
}

export class TimelineRepository {
  public insert(db: DatabaseSync, event: TimelineEvent): void {
    db.prepare(
      `INSERT INTO timeline_events (
        id, project_id, category, event_type, significance,
        actor_type, actor_id, summary, entity_type, entity_id,
        legacy_entity_id, session_id, run_id, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      event.id,
      event.projectId,
      event.category,
      event.eventType,
      event.significance,
      event.actorType,
      event.actorId,
      event.summary,
      event.entityType,
      event.entityId,
      event.legacyEntityId,
      event.sessionId,
      event.runId,
      event.payloadJson,
      event.createdAt,
    );
  }

  public list(
    db: DatabaseSync,
    projectId: string,
    query: Required<Pick<ListTimelineInput, "limit">> &
      Omit<ListTimelineInput, "limit">,
  ): ListTimelineResult {
    const conditions = ["project_id = ?"];
    const params: Array<string | number> = [projectId];

    if (query.category !== undefined) {
      conditions.push("category = ?");
      params.push(query.category);
    }
    if (query.significance !== undefined) {
      conditions.push("significance = ?");
      params.push(query.significance);
    }
    if (query.actorType !== undefined) {
      conditions.push("actor_type = ?");
      params.push(query.actorType);
    }
    if (query.entityType !== undefined) {
      conditions.push("entity_type = ?");
      params.push(query.entityType);
    }
    if (query.entityId !== undefined) {
      conditions.push("entity_id = ?");
      params.push(query.entityId);
    }
    if (query.cursor !== undefined) {
      conditions.push("(created_at < ? OR (created_at = ? AND id < ?))");
      params.push(
        query.cursor.createdAt,
        query.cursor.createdAt,
        query.cursor.id,
      );
    }

    const fetchLimit = query.limit + 1;
    let sql = `SELECT * FROM timeline_events WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`;
    params.push(fetchLimit);

    if (query.cursor === undefined && query.offset !== undefined) {
      sql += " OFFSET ?";
      params.push(query.offset);
    }

    const rows = db.prepare(`${sql};`).all(...params);
    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const items = pageRows.map((row) => mapTimelineRow(row));
    const last = items[items.length - 1];

    return {
      items,
      nextCursor:
        hasMore && last !== undefined
          ? { createdAt: last.createdAt, id: last.id }
          : null,
    };
  }

  public search(
    db: DatabaseSync,
    projectId: string,
    ftsQuery: string,
    limit: number,
  ): TimelineEvent[] {
    const rows = db
      .prepare(
        `SELECT te.*
         FROM fts_timeline f
         INNER JOIN timeline_events te ON te.rowid = f.rowid
         WHERE te.project_id = ? AND fts_timeline MATCH ?
         ORDER BY bm25(fts_timeline), te.created_at DESC, te.id DESC
         LIMIT ?;`,
      )
      .all(projectId, ftsQuery, limit);

    return rows.map((row) => mapTimelineRow(row));
  }
}
