import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  ConflictNotFoundError,
  InvariantViolationError,
  NotFoundError,
  RevisionNotFoundError,
} from "../../../shared/errors.js";
import {
  ActorTypeSchema,
  JsonObjectSchema,
  MemoryChangeTypeSchema,
  MemoryConflictStatusSchema,
  MemoryConflictTypeSchema,
  MemoryProvenanceSchema,
  MemoryReliabilitySchema,
  MemoryStatusSchema,
  type JsonValue,
  type MemoryConflict,
  type MemoryConflictStatus,
  type MemoryEntry,
  type MemoryReliability,
  type MemoryRevision,
  type MemoryStatus,
} from "../../../shared/schemas/index.js";
import {
  asRow,
  optionalString,
  parseJsonColumn,
  requireNumber,
  requireString,
} from "./rowHelpers.js";

const StringArraySchema = z.array(z.string());

function mapEntryRow(raw: unknown): MemoryEntry {
  const row = asRow(raw, "memory_entries");
  return {
    id: requireString(row, "id", "memory_entries"),
    projectId: requireString(row, "project_id", "memory_entries"),
    themeId: requireString(row, "theme_id", "memory_entries"),
    schemaVersion: requireNumber(row, "schema_version", "memory_entries"),
    canonicalKey: requireString(row, "canonical_key", "memory_entries"),
    title: requireString(row, "title", "memory_entries"),
    payload: parseJsonColumn(
      requireString(row, "payload_json", "memory_entries"),
      JsonObjectSchema,
      "memory_entries.payload_json",
    ),
    tags: parseJsonColumn(
      requireString(row, "tags_json", "memory_entries"),
      StringArraySchema,
      "memory_entries.tags_json",
    ),
    affectedPaths: parseJsonColumn(
      requireString(row, "affected_paths_json", "memory_entries"),
      StringArraySchema,
      "memory_entries.affected_paths_json",
    ),
    status: MemoryStatusSchema.parse(
      requireString(row, "status", "memory_entries"),
    ),
    reliability: MemoryReliabilitySchema.parse(
      requireString(row, "reliability", "memory_entries"),
    ),
    approvedBy: optionalString(row, "approved_by", "memory_entries"),
    approvedAt: optionalString(row, "approved_at", "memory_entries"),
    supersededById: optionalString(row, "superseded_by_id", "memory_entries"),
    currentRevision: requireNumber(row, "current_revision", "memory_entries"),
    pinned: requireNumber(row, "pinned", "memory_entries") === 1,
    legacyId: optionalString(row, "legacy_id", "memory_entries"),
    createdBy: requireString(row, "created_by", "memory_entries"),
    updatedBy: requireString(row, "updated_by", "memory_entries"),
    createdAt: requireString(row, "created_at", "memory_entries"),
    updatedAt: requireString(row, "updated_at", "memory_entries"),
  };
}

function mapRevisionRow(raw: unknown): MemoryRevision {
  const row = asRow(raw, "memory_revisions");
  const prevRaw = optionalString(
    row,
    "previous_payload_json",
    "memory_revisions",
  );
  return {
    id: requireString(row, "id", "memory_revisions"),
    projectId: requireString(row, "project_id", "memory_revisions"),
    entryId: requireString(row, "entry_id", "memory_revisions"),
    revisionNumber: requireNumber(row, "revision_number", "memory_revisions"),
    schemaVersion: requireNumber(row, "schema_version", "memory_revisions"),
    title: requireString(row, "title", "memory_revisions"),
    payload: parseJsonColumn(
      requireString(row, "payload_json", "memory_revisions"),
      JsonObjectSchema,
      "memory_revisions.payload_json",
    ),
    previousPayload:
      prevRaw !== null
        ? parseJsonColumn(
            prevRaw,
            JsonObjectSchema,
            "memory_revisions.previous_payload_json",
          )
        : null,
    statusAtRevision: MemoryStatusSchema.parse(
      requireString(row, "status_at_revision", "memory_revisions"),
    ),
    reliabilityAtRevision: MemoryReliabilitySchema.parse(
      requireString(row, "reliability_at_revision", "memory_revisions"),
    ),
    changeType: MemoryChangeTypeSchema.parse(
      requireString(row, "change_type", "memory_revisions"),
    ),
    changeReason: requireString(row, "change_reason", "memory_revisions"),
    actorType: ActorTypeSchema.parse(
      requireString(row, "actor_type", "memory_revisions"),
    ),
    actorId: requireString(row, "actor_id", "memory_revisions"),
    provenance: (() => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(
          requireString(row, "provenance_json", "memory_revisions"),
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        throw new InvariantViolationError(
          `Invalid JSON in memory_revisions.provenance_json: ${message}`,
        );
      }
      const res = MemoryProvenanceSchema.safeParse(parsed);
      if (!res.success) {
        throw new InvariantViolationError(
          `Schema mismatch in memory_revisions.provenance_json: ${res.error.message}`,
        );
      }
      return res.data;
    })(),
    createdAt: requireString(row, "created_at", "memory_revisions"),
  };
}

function mapConflictRow(raw: unknown): MemoryConflict {
  const row = asRow(raw, "memory_conflicts");
  return {
    id: requireString(row, "id", "memory_conflicts"),
    projectId: requireString(row, "project_id", "memory_conflicts"),
    entryAId: requireString(row, "entry_a_id", "memory_conflicts"),
    entryBId: requireString(row, "entry_b_id", "memory_conflicts"),
    conflictType: MemoryConflictTypeSchema.parse(
      requireString(row, "conflict_type", "memory_conflicts"),
    ),
    reason: requireString(row, "reason", "memory_conflicts"),
    status: MemoryConflictStatusSchema.parse(
      requireString(row, "status", "memory_conflicts"),
    ),
    resolutionNote: optionalString(row, "resolution_note", "memory_conflicts"),
    resolvedBy: optionalString(row, "resolved_by", "memory_conflicts"),
    createdAt: requireString(row, "created_at", "memory_conflicts"),
    resolvedAt: optionalString(row, "resolved_at", "memory_conflicts"),
  };
}

export function sanitizeFtsQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .toLowerCase()
    .match(/[\p{L}\p{N}_]+/gu)
    ?.filter((t) => t.length >= 2);
  if (!tokens || tokens.length === 0) {
    return null;
  }
  const unique = [...new Set(tokens)].slice(0, 24);
  return unique.map((token) => `"${token}"`).join(" OR ");
}

export interface FtsSearchMatch {
  readonly entry: MemoryEntry;
  readonly score: number;
}

export class MemoryRepository {
  public insertEntry(
    db: DatabaseSync,
    entry: MemoryEntry,
    payloadText: string,
    idempotencyKey?: string | null,
  ): MemoryEntry {
    if (idempotencyKey != null) {
      db.prepare(
        `
        INSERT INTO memory_entries (
          id, project_id, theme_id, schema_version, canonical_key, title,
          payload_json, payload_text, tags_json, affected_paths_json,
          status, reliability, approved_by, approved_at, superseded_by_id,
          current_revision, pinned, legacy_id, created_by, updated_by,
          created_at, updated_at, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
        `,
      ).run(
        entry.id,
        entry.projectId,
        entry.themeId,
        entry.schemaVersion,
        entry.canonicalKey,
        entry.title,
        JSON.stringify(entry.payload),
        payloadText,
        JSON.stringify(entry.tags),
        JSON.stringify(entry.affectedPaths),
        entry.status,
        entry.reliability,
        entry.approvedBy,
        entry.approvedAt,
        entry.supersededById,
        entry.currentRevision,
        entry.pinned ? 1 : 0,
        entry.legacyId,
        entry.createdBy,
        entry.updatedBy,
        entry.createdAt,
        entry.updatedAt,
        idempotencyKey,
      );
      return this.requireById(db, entry.projectId, entry.id);
    }
    db.prepare(
      `
      INSERT INTO memory_entries (
        id, project_id, theme_id, schema_version, canonical_key, title,
        payload_json, payload_text, tags_json, affected_paths_json,
        status, reliability, approved_by, approved_at, superseded_by_id,
        current_revision, pinned, legacy_id, created_by, updated_by,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
      `,
    ).run(
      entry.id,
      entry.projectId,
      entry.themeId,
      entry.schemaVersion,
      entry.canonicalKey,
      entry.title,
      JSON.stringify(entry.payload),
      payloadText,
      JSON.stringify(entry.tags),
      JSON.stringify(entry.affectedPaths),
      entry.status,
      entry.reliability,
      entry.approvedBy,
      entry.approvedAt,
      entry.supersededById,
      entry.currentRevision,
      entry.pinned ? 1 : 0,
      entry.legacyId,
      entry.createdBy,
      entry.updatedBy,
      entry.createdAt,
      entry.updatedAt,
    );
    return this.requireById(db, entry.projectId, entry.id);
  }

  public findByIdempotencyKey(
    db: DatabaseSync,
    projectId: string,
    idempotencyKey: string,
  ): MemoryEntry | null {
    const row = db
      .prepare(
        `SELECT * FROM memory_entries WHERE project_id = ? AND idempotency_key = ?;`,
      )
      .get(projectId, idempotencyKey);
    return row !== undefined ? mapEntryRow(row) : null;
  }

  public findRevisionByNumber(
    db: DatabaseSync,
    projectId: string,
    entryId: string,
    revisionNumber: number,
  ): MemoryRevision | null {
    const row = db
      .prepare(
        `SELECT * FROM memory_revisions WHERE project_id = ? AND entry_id = ? AND revision_number = ?;`,
      )
      .get(projectId, entryId, revisionNumber);
    return row !== undefined ? mapRevisionRow(row) : null;
  }

  public findById(
    db: DatabaseSync,
    projectId: string,
    entryId: string,
  ): MemoryEntry | null {
    const row = db
      .prepare(`SELECT * FROM memory_entries WHERE project_id = ? AND id = ?;`)
      .get(projectId, entryId);
    return row !== undefined ? mapEntryRow(row) : null;
  }

  public requireById(
    db: DatabaseSync,
    projectId: string,
    entryId: string,
  ): MemoryEntry {
    const entry = this.findById(db, projectId, entryId);
    if (!entry) {
      throw new NotFoundError(
        `Memory entry "${entryId}" not found in project "${projectId}".`,
        { projectId, entryId },
      );
    }
    return entry;
  }

  public findActiveOrProposedByCanonicalKey(
    db: DatabaseSync,
    projectId: string,
    themeId: string,
    canonicalKey: string,
    excludeEntryId?: string,
  ): MemoryEntry | null {
    const row = excludeEntryId
      ? db
          .prepare(
            `
            SELECT * FROM memory_entries
            WHERE project_id = ? AND theme_id = ? AND canonical_key = ?
              AND status IN ('active', 'proposed')
              AND id != ?
            ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END ASC, updated_at DESC
            LIMIT 1;
            `,
          )
          .get(projectId, themeId, canonicalKey, excludeEntryId)
      : db
          .prepare(
            `
            SELECT * FROM memory_entries
            WHERE project_id = ? AND theme_id = ? AND canonical_key = ?
              AND status IN ('active', 'proposed')
            ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END ASC, updated_at DESC
            LIMIT 1;
            `,
          )
          .get(projectId, themeId, canonicalKey);
    return row !== undefined ? mapEntryRow(row) : null;
  }

  public updateEntry(
    db: DatabaseSync,
    entry: MemoryEntry,
    payloadText: string,
  ): MemoryEntry {
    db.prepare(
      `
      UPDATE memory_entries
      SET canonical_key = ?,
          title = ?,
          payload_json = ?,
          payload_text = ?,
          tags_json = ?,
          affected_paths_json = ?,
          status = ?,
          reliability = ?,
          approved_by = ?,
          approved_at = ?,
          superseded_by_id = ?,
          current_revision = ?,
          pinned = ?,
          updated_by = ?,
          updated_at = ?
      WHERE project_id = ? AND id = ?;
      `,
    ).run(
      entry.canonicalKey,
      entry.title,
      JSON.stringify(entry.payload),
      payloadText,
      JSON.stringify(entry.tags),
      JSON.stringify(entry.affectedPaths),
      entry.status,
      entry.reliability,
      entry.approvedBy,
      entry.approvedAt,
      entry.supersededById,
      entry.currentRevision,
      entry.pinned ? 1 : 0,
      entry.updatedBy,
      entry.updatedAt,
      entry.projectId,
      entry.id,
    );
    return this.requireById(db, entry.projectId, entry.id);
  }

  public listEntries(
    db: DatabaseSync,
    projectId: string,
    filters?: {
      readonly themes?: ReadonlyArray<string>;
      readonly statuses?: ReadonlyArray<MemoryStatus>;
      readonly reliabilities?: ReadonlyArray<MemoryReliability>;
      readonly canonicalKey?: string;
      readonly pinned?: boolean;
      readonly limit?: number;
    },
  ): ReadonlyArray<MemoryEntry> {
    const clauses: string[] = ["project_id = ?"];
    const params: Array<string | number> = [projectId];

    if (filters?.themes && filters.themes.length > 0) {
      clauses.push(`theme_id IN (${filters.themes.map(() => "?").join(", ")})`);
      params.push(...filters.themes);
    }
    if (filters?.statuses && filters.statuses.length > 0) {
      clauses.push(`status IN (${filters.statuses.map(() => "?").join(", ")})`);
      params.push(...filters.statuses);
    }
    if (filters?.reliabilities && filters.reliabilities.length > 0) {
      clauses.push(
        `reliability IN (${filters.reliabilities.map(() => "?").join(", ")})`,
      );
      params.push(...filters.reliabilities);
    }
    if (filters?.canonicalKey !== undefined) {
      clauses.push("canonical_key = ?");
      params.push(filters.canonicalKey);
    }
    if (filters?.pinned !== undefined) {
      clauses.push("pinned = ?");
      params.push(filters.pinned ? 1 : 0);
    }

    const limitSql = filters?.limit !== undefined ? "LIMIT ?" : "";
    if (filters?.limit !== undefined) {
      params.push(filters.limit);
    }

    const rows = db
      .prepare(
        `
        SELECT * FROM memory_entries
        WHERE ${clauses.join(" AND ")}
        ORDER BY pinned DESC, updated_at DESC, id ASC
        ${limitSql};
        `,
      )
      .all(...params);

    return rows.map(mapEntryRow);
  }

  public insertRevision(
    db: DatabaseSync,
    revision: MemoryRevision,
  ): MemoryRevision {
    db.prepare(
      `
      INSERT INTO memory_revisions (
        id, project_id, entry_id, revision_number, schema_version, title,
        payload_json, previous_payload_json, status_at_revision,
        reliability_at_revision, change_type, change_reason,
        actor_type, actor_id, provenance_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
      `,
    ).run(
      revision.id,
      revision.projectId,
      revision.entryId,
      revision.revisionNumber,
      revision.schemaVersion,
      revision.title,
      JSON.stringify(revision.payload),
      revision.previousPayload !== null
        ? JSON.stringify(revision.previousPayload)
        : null,
      revision.statusAtRevision,
      revision.reliabilityAtRevision,
      revision.changeType,
      revision.changeReason,
      revision.actorType,
      revision.actorId,
      JSON.stringify(revision.provenance),
      revision.createdAt,
    );
    return this.findRevision(
      db,
      revision.projectId,
      revision.entryId,
      revision.revisionNumber,
    )!;
  }

  public listRevisions(
    db: DatabaseSync,
    projectId: string,
    entryId: string,
  ): ReadonlyArray<MemoryRevision> {
    const rows = db
      .prepare(
        `
        SELECT * FROM memory_revisions
        WHERE project_id = ? AND entry_id = ?
        ORDER BY revision_number ASC;
        `,
      )
      .all(projectId, entryId);
    return rows.map(mapRevisionRow);
  }

  public findRevision(
    db: DatabaseSync,
    projectId: string,
    entryId: string,
    revisionNumber: number,
  ): MemoryRevision | null {
    const row = db
      .prepare(
        `
        SELECT * FROM memory_revisions
        WHERE project_id = ? AND entry_id = ? AND revision_number = ?;
        `,
      )
      .get(projectId, entryId, revisionNumber);
    return row !== undefined ? mapRevisionRow(row) : null;
  }

  public requireRevision(
    db: DatabaseSync,
    projectId: string,
    entryId: string,
    revisionNumber: number,
  ): MemoryRevision {
    const rev = this.findRevision(db, projectId, entryId, revisionNumber);
    if (!rev) {
      throw new RevisionNotFoundError(entryId, revisionNumber);
    }
    return rev;
  }

  public insertConflict(
    db: DatabaseSync,
    conflict: MemoryConflict,
  ): MemoryConflict {
    db.prepare(
      `
      INSERT INTO memory_conflicts (
        id, project_id, entry_a_id, entry_b_id, conflict_type, reason,
        status, resolution_note, resolved_by, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
      `,
    ).run(
      conflict.id,
      conflict.projectId,
      conflict.entryAId,
      conflict.entryBId,
      conflict.conflictType,
      conflict.reason,
      conflict.status,
      conflict.resolutionNote,
      conflict.resolvedBy,
      conflict.createdAt,
      conflict.resolvedAt,
    );
    return this.requireConflictById(db, conflict.projectId, conflict.id);
  }

  public findConflictById(
    db: DatabaseSync,
    projectId: string,
    conflictId: string,
  ): MemoryConflict | null {
    const row = db
      .prepare(
        `SELECT * FROM memory_conflicts WHERE project_id = ? AND id = ?;`,
      )
      .get(projectId, conflictId);
    return row !== undefined ? mapConflictRow(row) : null;
  }

  public requireConflictById(
    db: DatabaseSync,
    projectId: string,
    conflictId: string,
  ): MemoryConflict {
    const conflict = this.findConflictById(db, projectId, conflictId);
    if (!conflict) {
      throw new ConflictNotFoundError(conflictId);
    }
    return conflict;
  }

  public findOpenConflictBetween(
    db: DatabaseSync,
    projectId: string,
    entryAId: string,
    entryBId: string,
  ): MemoryConflict | null {
    const row = db
      .prepare(
        `
        SELECT * FROM memory_conflicts
        WHERE project_id = ? AND status = 'open'
          AND ((entry_a_id = ? AND entry_b_id = ?) OR (entry_a_id = ? AND entry_b_id = ?))
        LIMIT 1;
        `,
      )
      .get(projectId, entryAId, entryBId, entryBId, entryAId);
    return row !== undefined ? mapConflictRow(row) : null;
  }

  public listConflicts(
    db: DatabaseSync,
    projectId: string,
    status?: MemoryConflictStatus,
  ): ReadonlyArray<MemoryConflict> {
    const rows = status
      ? db
          .prepare(
            `
            SELECT * FROM memory_conflicts
            WHERE project_id = ? AND status = ?
            ORDER BY created_at DESC;
            `,
          )
          .all(projectId, status)
      : db
          .prepare(
            `
            SELECT * FROM memory_conflicts
            WHERE project_id = ?
            ORDER BY created_at DESC;
            `,
          )
          .all(projectId);
    return rows.map(mapConflictRow);
  }

  public countOpenConflictsByEntryIds(
    db: DatabaseSync,
    projectId: string,
    entryIds: ReadonlyArray<string>,
  ): ReadonlyMap<string, number> {
    const counts = new Map<string, number>();
    if (entryIds.length === 0) {
      return counts;
    }
    const open = this.listConflicts(db, projectId, "open");
    const targetSet = new Set(entryIds);
    for (const conflict of open) {
      if (targetSet.has(conflict.entryAId)) {
        counts.set(conflict.entryAId, (counts.get(conflict.entryAId) ?? 0) + 1);
      }
      if (targetSet.has(conflict.entryBId)) {
        counts.set(conflict.entryBId, (counts.get(conflict.entryBId) ?? 0) + 1);
      }
    }
    return counts;
  }

  public updateConflict(
    db: DatabaseSync,
    conflict: MemoryConflict,
  ): MemoryConflict {
    db.prepare(
      `
      UPDATE memory_conflicts
      SET status = ?,
          resolution_note = ?,
          resolved_by = ?,
          resolved_at = ?
      WHERE project_id = ? AND id = ?;
      `,
    ).run(
      conflict.status,
      conflict.resolutionNote,
      conflict.resolvedBy,
      conflict.resolvedAt,
      conflict.projectId,
      conflict.id,
    );
    return this.requireConflictById(db, conflict.projectId, conflict.id);
  }

  /**
   * Checks whether `targetEntryId` is reachable from `startEntryId` along `superseded_by_id` edges.
   * Used to guarantee acyclicity before setting `predecessor.superseded_by_id = successorId`.
   */
  public isSupersededReachable(
    db: DatabaseSync,
    projectId: string,
    startEntryId: string,
    targetEntryId: string,
  ): boolean {
    if (startEntryId === targetEntryId) {
      return true;
    }
    const visited = new Set<string>();
    let current: string | null = startEntryId;
    while (current !== null) {
      if (current === targetEntryId) {
        return true;
      }
      if (visited.has(current)) {
        return false;
      }
      visited.add(current);
      const row = db
        .prepare(
          `SELECT superseded_by_id FROM memory_entries WHERE project_id = ? AND id = ?;`,
        )
        .get(projectId, current);
      if (row === undefined) {
        return false;
      }
      const next = optionalString(
        asRow(row, "memory_entries"),
        "superseded_by_id",
        "memory_entries",
      );
      current = next;
    }
    return false;
  }

  public searchFts(
    db: DatabaseSync,
    projectId: string,
    rawQuery: string,
    options?: {
      readonly themes?: ReadonlyArray<string>;
      readonly statuses?: ReadonlyArray<MemoryStatus>;
      readonly reliabilities?: ReadonlyArray<MemoryReliability>;
      readonly limit?: number;
    },
  ): ReadonlyArray<FtsSearchMatch> {
    const ftsQuery = sanitizeFtsQuery(rawQuery);
    if (!ftsQuery) {
      return [];
    }

    const clauses: string[] = ["m.project_id = ?", "fts_memory MATCH ?"];
    const params: Array<string | number> = [projectId, ftsQuery];

    if (options?.themes && options.themes.length > 0) {
      clauses.push(
        `m.theme_id IN (${options.themes.map(() => "?").join(", ")})`,
      );
      params.push(...options.themes);
    }
    if (options?.statuses && options.statuses.length > 0) {
      clauses.push(
        `m.status IN (${options.statuses.map(() => "?").join(", ")})`,
      );
      params.push(...options.statuses);
    }
    if (options?.reliabilities && options.reliabilities.length > 0) {
      clauses.push(
        `m.reliability IN (${options.reliabilities.map(() => "?").join(", ")})`,
      );
      params.push(...options.reliabilities);
    }

    const limit = options?.limit ?? 50;
    params.push(limit);

    const rows = db
      .prepare(
        `
        SELECT m.*, -bm25(fts_memory, 3.0, 1.0, 2.0, 1.5) AS fts_score
        FROM fts_memory
        JOIN memory_entries m ON m.rowid = fts_memory.rowid
        WHERE ${clauses.join(" AND ")}
        ORDER BY fts_score DESC, m.pinned DESC, m.updated_at DESC
        LIMIT ?;
        `,
      )
      .all(...params);

    return rows.map((raw) => {
      const row = asRow(raw, "fts_memory");
      const rawScore = row["fts_score"];
      const score = typeof rawScore === "number" ? rawScore : 0;
      return {
        entry: mapEntryRow(row),
        score,
      };
    });
  }
}

export function getLatestPayloadFromRevisions(
  revisions: ReadonlyArray<MemoryRevision>,
): Record<string, JsonValue> | null {
  const latest = revisions[revisions.length - 1];
  return latest ? latest.payload : null;
}
