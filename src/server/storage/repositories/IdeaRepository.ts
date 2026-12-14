import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  IdeaStatusSchema,
  TaskPrioritySchema,
  type Idea,
} from "../../../shared/schemas/index.js";
import { NotFoundError } from "../../../shared/errors.js";
import {
  asRow,
  optionalString,
  parseJsonColumn,
  requireBooleanInt,
  requireNumber,
  requireString,
} from "./rowHelpers.js";

const StringArraySchema = z.array(z.string());

function mapIdeaRow(raw: unknown): Idea {
  const row = asRow(raw, "ideas");
  return {
    id: requireString(row, "id", "ideas"),
    projectId: requireString(row, "project_id", "ideas"),
    title: requireString(row, "title", "ideas"),
    summary: requireString(row, "summary", "ideas"),
    explorationNotes: requireString(row, "exploration_notes", "ideas"),
    status: IdeaStatusSchema.parse(requireString(row, "status", "ideas")),
    priority: TaskPrioritySchema.parse(requireString(row, "priority", "ideas")),
    tags: parseJsonColumn(
      requireString(row, "tags_json", "ideas"),
      StringArraySchema,
      "ideas.tags_json",
    ),
    pinned: requireBooleanInt(row, "pinned", "ideas"),
    createdAt: requireString(row, "created_at", "ideas"),
    updatedAt: requireString(row, "updated_at", "ideas"),
    archivedAt: optionalString(row, "archived_at", "ideas"),
  };
}

export class IdeaRepository {
  public insert(db: DatabaseSync, idea: Idea): void {
    db.prepare(
      `INSERT INTO ideas (
        project_id, id, title, summary, exploration_notes,
        status, priority, tags_json, pinned,
        created_at, updated_at, archived_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      idea.projectId,
      idea.id,
      idea.title,
      idea.summary,
      idea.explorationNotes,
      idea.status,
      idea.priority,
      JSON.stringify(idea.tags),
      idea.pinned ? 1 : 0,
      idea.createdAt,
      idea.updatedAt,
      idea.archivedAt,
    );
  }

  public findById(
    db: DatabaseSync,
    projectId: string,
    ideaId: string,
  ): Idea | null {
    const row = db
      .prepare("SELECT * FROM ideas WHERE project_id = ? AND id = ?;")
      .get(projectId, ideaId);
    return row === undefined ? null : mapIdeaRow(row);
  }

  public requireById(
    db: DatabaseSync,
    projectId: string,
    ideaId: string,
  ): Idea {
    const idea = this.findById(db, projectId, ideaId);
    if (idea === null) {
      throw new NotFoundError(
        `Idea "${ideaId}" not found in project "${projectId}".`,
        {
          projectId,
          ideaId,
        },
      );
    }
    return idea;
  }

  public listByProject(
    db: DatabaseSync,
    projectId: string,
    options?: {
      readonly includeArchived?: boolean;
      readonly status?: Idea["status"];
    },
  ): Idea[] {
    const includeArchived = options?.includeArchived ?? false;
    const conditions = ["project_id = ?"];
    const params: Array<string> = [projectId];

    if (options?.status !== undefined) {
      conditions.push("status = ?");
      params.push(options.status);
    } else if (!includeArchived) {
      conditions.push("status != 'archived'");
    }

    const rows = db
      .prepare(
        `SELECT * FROM ideas
         WHERE ${conditions.join(" AND ")}
         ORDER BY pinned DESC, updated_at DESC, id ASC;`,
      )
      .all(...params);

    return rows.map((row) => mapIdeaRow(row));
  }

  public update(db: DatabaseSync, idea: Idea): void {
    const res = db
      .prepare(
        `UPDATE ideas
         SET title = ?, summary = ?, exploration_notes = ?, status = ?,
             priority = ?, tags_json = ?, pinned = ?, updated_at = ?, archived_at = ?
         WHERE project_id = ? AND id = ?;`,
      )
      .run(
        idea.title,
        idea.summary,
        idea.explorationNotes,
        idea.status,
        idea.priority,
        JSON.stringify(idea.tags),
        idea.pinned ? 1 : 0,
        idea.updatedAt,
        idea.archivedAt,
        idea.projectId,
        idea.id,
      );

    if (Number(res.changes) === 0) {
      throw new NotFoundError(
        `Idea "${idea.id}" not found in project "${idea.projectId}".`,
        { projectId: idea.projectId, ideaId: idea.id },
      );
    }
  }

  public hasDerivedTasks(
    db: DatabaseSync,
    projectId: string,
    ideaId: string,
  ): boolean {
    const raw = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM entity_links
         WHERE project_id = ?
           AND source_type = 'task'
           AND target_type = 'idea'
           AND target_id = ?
           AND relation = 'derived_from';`,
      )
      .get(projectId, ideaId);
    return (
      requireNumber(
        asRow(raw, "ideas.hasDerivedTasks"),
        "cnt",
        "ideas.hasDerivedTasks",
      ) > 0
    );
  }

  public delete(db: DatabaseSync, projectId: string, ideaId: string): void {
    const res = db
      .prepare("DELETE FROM ideas WHERE project_id = ? AND id = ?;")
      .run(projectId, ideaId);
    if (Number(res.changes) === 0) {
      throw new NotFoundError(
        `Idea "${ideaId}" not found in project "${projectId}".`,
        {
          projectId,
          ideaId,
        },
      );
    }
  }
}
