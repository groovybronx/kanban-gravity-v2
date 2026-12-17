import type { DatabaseSync } from "node:sqlite";
import {
  CAUSAL_LINK_RELATIONS,
  EntityLinkRelationSchema,
  EntityTypeSchema,
  type EntityLink,
  type EntityLinkRelation,
  type EntityType,
} from "../../../shared/schemas/index.js";
import {
  ConflictError,
  CycleDetectedError,
  NotFoundError,
  OrphanEntityLinkError,
  ValidationError,
} from "../../../shared/errors.js";
import { asRow, requireString } from "./rowHelpers.js";

function mapLinkRow(raw: unknown): EntityLink {
  const row = asRow(raw, "entity_links");
  return {
    id: requireString(row, "id", "entity_links"),
    projectId: requireString(row, "project_id", "entity_links"),
    sourceType: EntityTypeSchema.parse(
      requireString(row, "source_type", "entity_links"),
    ),
    sourceId: requireString(row, "source_id", "entity_links"),
    targetType: EntityTypeSchema.parse(
      requireString(row, "target_type", "entity_links"),
    ),
    targetId: requireString(row, "target_id", "entity_links"),
    relation: EntityLinkRelationSchema.parse(
      requireString(row, "relation", "entity_links"),
    ),
    createdBy: requireString(row, "created_by", "entity_links"),
    createdAt: requireString(row, "created_at", "entity_links"),
  };
}

function nodeKey(entityType: EntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export class LinkRepository {
  /**
   * Verifies that an endpoint exists in the same project across tasks, ideas, and memory_entries.
   */
  public assertEndpointExists(
    db: DatabaseSync,
    projectId: string,
    entityType: EntityType,
    entityId: string,
  ): void {
    const table =
      entityType === "task"
        ? "tasks"
        : entityType === "idea"
          ? "ideas"
          : "memory_entries";
    const row = db
      .prepare(`SELECT id FROM ${table} WHERE project_id = ? AND id = ?;`)
      .get(projectId, entityId);
    if (row === undefined) {
      throw new OrphanEntityLinkError(
        `Referenced ${entityType} "${entityId}" does not exist in project "${projectId}".`,
        { projectId, entityType, entityId },
      );
    }
  }

  /**
   * Iterative DFS reachability check for directed causal edges (derived_from, blocks, depends_on).
   * Adding source -> target introduces a cycle iff source is already reachable from target
   * along causal edges within the same project.
   */
  public assertNoCausalCycle(
    db: DatabaseSync,
    projectId: string,
    sourceType: EntityType,
    sourceId: string,
    targetType: EntityType,
    targetId: string,
    relation: EntityLinkRelation,
  ): void {
    if (!CAUSAL_LINK_RELATIONS.has(relation)) {
      return;
    }

    const startKey = nodeKey(targetType, targetId);
    const goalKey = nodeKey(sourceType, sourceId);

    const visited = new Set<string>();
    const stack: Array<{ readonly type: EntityType; readonly id: string }> = [
      { type: targetType, id: targetId },
    ];

    const outgoingStmt = db.prepare(
      `SELECT target_type, target_id FROM entity_links
       WHERE project_id = ?
         AND source_type = ?
         AND source_id = ?
         AND relation IN ('derived_from', 'blocks', 'depends_on');`,
    );

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) {
        break;
      }
      const key = nodeKey(current.type, current.id);
      if (key === goalKey) {
        throw new CycleDetectedError(goalKey, startKey, relation);
      }
      if (visited.has(key)) {
        continue;
      }
      visited.add(key);

      const neighbors = outgoingStmt.all(projectId, current.type, current.id);
      for (const raw of neighbors) {
        const row = asRow(raw, "entity_links.dfs");
        const nextType = EntityTypeSchema.parse(
          requireString(row, "target_type", "entity_links.dfs"),
        );
        const nextId = requireString(row, "target_id", "entity_links.dfs");
        const nextKey = nodeKey(nextType, nextId);
        if (nextKey === goalKey) {
          throw new CycleDetectedError(goalKey, startKey, relation);
        }
        if (!visited.has(nextKey)) {
          stack.push({ type: nextType, id: nextId });
        }
      }
    }
  }

  public insert(db: DatabaseSync, link: EntityLink): void {
    if (
      link.sourceType === link.targetType &&
      link.sourceId === link.targetId
    ) {
      throw new ValidationError("Self-links are forbidden.", {
        sourceType: link.sourceType,
        sourceId: link.sourceId,
      });
    }

    this.assertEndpointExists(
      db,
      link.projectId,
      link.sourceType,
      link.sourceId,
    );
    this.assertEndpointExists(
      db,
      link.projectId,
      link.targetType,
      link.targetId,
    );

    const existing = db
      .prepare(
        `SELECT id FROM entity_links
         WHERE project_id = ?
           AND source_type = ? AND source_id = ?
           AND target_type = ? AND target_id = ?
           AND relation = ?;`,
      )
      .get(
        link.projectId,
        link.sourceType,
        link.sourceId,
        link.targetType,
        link.targetId,
        link.relation,
      );
    if (existing !== undefined) {
      throw new ConflictError("Duplicate entity link already exists.", {
        projectId: link.projectId,
        source: nodeKey(link.sourceType, link.sourceId),
        target: nodeKey(link.targetType, link.targetId),
        relation: link.relation,
      });
    }

    this.assertNoCausalCycle(
      db,
      link.projectId,
      link.sourceType,
      link.sourceId,
      link.targetType,
      link.targetId,
      link.relation,
    );

    db.prepare(
      `INSERT INTO entity_links (
        id, project_id, source_type, source_id, target_type, target_id,
        relation, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      link.id,
      link.projectId,
      link.sourceType,
      link.sourceId,
      link.targetType,
      link.targetId,
      link.relation,
      link.createdBy,
      link.createdAt,
    );
  }

  public listForEntity(
    db: DatabaseSync,
    projectId: string,
    entityType: EntityType,
    entityId: string,
  ): EntityLink[] {
    const rows = db
      .prepare(
        `SELECT * FROM entity_links
         WHERE project_id = ?
           AND ((source_type = ? AND source_id = ?)
             OR (target_type = ? AND target_id = ?))
         ORDER BY created_at ASC, id ASC;`,
      )
      .all(projectId, entityType, entityId, entityType, entityId);
    return rows.map((row) => mapLinkRow(row));
  }

  public listByProject(db: DatabaseSync, projectId: string): EntityLink[] {
    const rows = db
      .prepare(
        "SELECT * FROM entity_links WHERE project_id = ? ORDER BY created_at ASC, id ASC;",
      )
      .all(projectId);
    return rows.map((row) => mapLinkRow(row));
  }

  public requireById(
    db: DatabaseSync,
    projectId: string,
    linkId: string,
  ): EntityLink {
    const row = db
      .prepare("SELECT * FROM entity_links WHERE project_id = ? AND id = ?;")
      .get(projectId, linkId);
    if (row === undefined) {
      throw new NotFoundError(
        `Entity link "${linkId}" not found in project "${projectId}".`,
        {
          projectId,
          linkId,
        },
      );
    }
    return mapLinkRow(row);
  }

  public deleteById(
    db: DatabaseSync,
    projectId: string,
    linkId: string,
  ): EntityLink {
    const existing = this.requireById(db, projectId, linkId);
    db.prepare("DELETE FROM entity_links WHERE project_id = ? AND id = ?;").run(
      projectId,
      linkId,
    );
    return existing;
  }

  public deleteByEntity(
    db: DatabaseSync,
    projectId: string,
    entityType: EntityType,
    entityId: string,
  ): EntityLink[] {
    const removed = this.listForEntity(db, projectId, entityType, entityId);
    if (removed.length > 0) {
      db.prepare(
        `DELETE FROM entity_links
         WHERE project_id = ?
           AND ((source_type = ? AND source_id = ?)
             OR (target_type = ? AND target_id = ?));`,
      ).run(projectId, entityType, entityId, entityType, entityId);
    }
    return removed;
  }
}
