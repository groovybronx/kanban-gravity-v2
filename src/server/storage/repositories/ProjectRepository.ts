import type { DatabaseSync } from "node:sqlite";
import {
  ProjectSettingsSchema,
  ProjectStatusSchema,
  type Project,
} from "../../../shared/schemas/index.js";
import { ConflictError, NotFoundError } from "../../../shared/errors.js";
import {
  asRow,
  optionalString,
  parseJsonColumn,
  requireNumber,
  requireString,
} from "./rowHelpers.js";

function mapProjectRow(raw: unknown): Project {
  const row = asRow(raw, "projects");
  const statusRaw = requireString(row, "status", "projects");
  const status = ProjectStatusSchema.parse(statusRaw);
  const settingsRaw = requireString(row, "settings_json", "projects");

  return {
    id: requireString(row, "id", "projects"),
    slug: requireString(row, "slug", "projects"),
    name: requireString(row, "name", "projects"),
    description: requireString(row, "description", "projects"),
    status,
    workspacePath: optionalString(row, "workspace_path", "projects"),
    keyPrefix: requireString(row, "key_prefix", "projects"),
    nextTaskNumber: requireNumber(row, "next_task_number", "projects"),
    nextIdeaNumber: requireNumber(row, "next_idea_number", "projects"),
    projectRevision:
      row["project_revision"] !== undefined
        ? requireNumber(row, "project_revision", "projects")
        : 1,
    settings: parseJsonColumn(
      settingsRaw,
      ProjectSettingsSchema,
      "projects.settings_json",
    ),
    createdAt: requireString(row, "created_at", "projects"),
    updatedAt: requireString(row, "updated_at", "projects"),
    archivedAt: optionalString(row, "archived_at", "projects"),
  };
}

export class ProjectRepository {
  public insert(db: DatabaseSync, project: Project): void {
    const existingSlug = db
      .prepare("SELECT id FROM projects WHERE slug = ?;")
      .get(project.slug);
    if (existingSlug !== undefined) {
      throw new ConflictError(
        `Project with slug "${project.slug}" already exists.`,
        {
          slug: project.slug,
        },
      );
    }

    db.prepare(
      `INSERT INTO projects (
        id, slug, name, description, status, workspace_path,
        key_prefix, next_task_number, next_idea_number, settings_json,
        created_at, updated_at, archived_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      project.id,
      project.slug,
      project.name,
      project.description,
      project.status,
      project.workspacePath,
      project.keyPrefix,
      project.nextTaskNumber,
      project.nextIdeaNumber,
      JSON.stringify(project.settings),
      project.createdAt,
      project.updatedAt,
      project.archivedAt,
    );
  }

  public findById(db: DatabaseSync, projectId: string): Project | null {
    const row = db
      .prepare("SELECT * FROM projects WHERE id = ?;")
      .get(projectId);
    return row === undefined ? null : mapProjectRow(row);
  }

  public requireById(db: DatabaseSync, projectId: string): Project {
    const project = this.findById(db, projectId);
    if (project === null) {
      throw new NotFoundError(`Project "${projectId}" not found.`, {
        projectId,
      });
    }
    return project;
  }

  public list(
    db: DatabaseSync,
    options?: { readonly includeArchived?: boolean },
  ): Project[] {
    const includeArchived = options?.includeArchived ?? false;
    const rows = includeArchived
      ? db
          .prepare("SELECT * FROM projects ORDER BY created_at ASC, id ASC;")
          .all()
      : db
          .prepare(
            "SELECT * FROM projects WHERE status = 'active' ORDER BY created_at ASC, id ASC;",
          )
          .all();

    return rows.map((row) => mapProjectRow(row));
  }

  public countActive(db: DatabaseSync): number {
    const raw = db
      .prepare("SELECT COUNT(*) AS cnt FROM projects WHERE status = 'active';")
      .get();
    return requireNumber(
      asRow(raw, "projects.countActive"),
      "cnt",
      "projects.countActive",
    );
  }

  public update(db: DatabaseSync, project: Project): void {
    const res = db
      .prepare(
        `UPDATE projects
         SET name = ?, description = ?, status = ?, workspace_path = ?,
             settings_json = ?, updated_at = ?, archived_at = ?,
             project_revision = project_revision + 1
         WHERE id = ?;`,
      )
      .run(
        project.name,
        project.description,
        project.status,
        project.workspacePath,
        JSON.stringify(project.settings),
        project.updatedAt,
        project.archivedAt,
        project.id,
      );

    if (Number(res.changes) === 0) {
      throw new NotFoundError(`Project "${project.id}" not found.`, {
        projectId: project.id,
      });
    }
  }

  /**
   * Atomically allocates the next task number and increments projects.next_task_number.
   * Must be called inside BEGIN IMMEDIATE.
   */
  public allocateTaskId(db: DatabaseSync, projectId: string): string {
    const project = this.requireById(db, projectId);
    const assigned = project.nextTaskNumber;
    db.prepare(
      "UPDATE projects SET next_task_number = ?, updated_at = ? WHERE id = ?;",
    ).run(assigned + 1, new Date().toISOString(), projectId);
    return `${project.keyPrefix}-${assigned}`;
  }

  /**
   * Atomically allocates the next idea number and increments projects.next_idea_number.
   * Must be called inside BEGIN IMMEDIATE.
   */
  public allocateIdeaId(db: DatabaseSync, projectId: string): string {
    const project = this.requireById(db, projectId);
    const assigned = project.nextIdeaNumber;
    db.prepare(
      "UPDATE projects SET next_idea_number = ?, updated_at = ? WHERE id = ?;",
    ).run(assigned + 1, new Date().toISOString(), projectId);
    return `${project.keyPrefix}-I${assigned}`;
  }

  /**
   * Permanently deletes a project and all dependent records in bottom-up FK
   * order while keeping PRAGMA foreign_keys = ON and append-only triggers
   * active for all other projects. Must be called inside BEGIN IMMEDIATE.
   */
  public deleteById(db: DatabaseSync, projectId: string): void {
    this.requireById(db, projectId);

    db.prepare(
      "INSERT OR REPLACE INTO _project_deletions (project_id) VALUES (?);",
    ).run(projectId);

    try {
      const deleteOrder = [
        "DELETE FROM context_retrieval_events WHERE project_id = ?;",
        "DELETE FROM context_snapshots WHERE project_id = ?;",
        "DELETE FROM session_checkpoints WHERE project_id = ?;",
        "DELETE FROM instruction_dispatches WHERE project_id = ?;",
        "DELETE FROM conversation_messages WHERE project_id = ?;",
        "DELETE FROM conversations WHERE project_id = ?;",
        "DELETE FROM execution_runs WHERE project_id = ?;",
        "DELETE FROM agent_sessions WHERE project_id = ?;",
        "DELETE FROM memory_conflicts WHERE project_id = ?;",
        "DELETE FROM memory_revisions WHERE project_id = ?;",
        "DELETE FROM memory_entries WHERE project_id = ?;",
        "DELETE FROM memory_theme_schemas WHERE project_id = ?;",
        "DELETE FROM entity_links WHERE project_id = ?;",
        "DELETE FROM task_checklist_items WHERE project_id = ?;",
        "DELETE FROM tasks WHERE project_id = ?;",
        "DELETE FROM ideas WHERE project_id = ?;",
        "DELETE FROM timeline_events WHERE project_id = ?;",
        "DELETE FROM workflow_columns WHERE project_id = ?;",
      ] as const;

      for (const sql of deleteOrder) {
        db.prepare(sql).run(projectId);
      }

      const res = db
        .prepare("DELETE FROM projects WHERE id = ?;")
        .run(projectId);
      if (Number(res.changes) === 0) {
        throw new NotFoundError(`Project "${projectId}" not found.`, {
          projectId,
        });
      }
    } finally {
      db.prepare("DELETE FROM _project_deletions WHERE project_id = ?;").run(
        projectId,
      );
    }
  }
}
