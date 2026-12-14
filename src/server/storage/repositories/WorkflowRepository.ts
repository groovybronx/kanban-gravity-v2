import type { DatabaseSync } from "node:sqlite";
import {
  StageActionSchema,
  WorkflowRoleSchema,
  type WorkflowColumn,
  type WorkflowRole,
} from "../../../shared/schemas/index.js";
import { NotFoundError } from "../../../shared/errors.js";
import {
  asRow,
  optionalNumber,
  optionalString,
  parseJsonColumn,
  requireNumber,
  requireString,
} from "./rowHelpers.js";

function mapWorkflowColumnRow(raw: unknown): WorkflowColumn {
  const row = asRow(raw, "workflow_columns");
  const actionRaw = optionalString(row, "action_json", "workflow_columns");

  return {
    id: requireString(row, "id", "workflow_columns"),
    projectId: requireString(row, "project_id", "workflow_columns"),
    title: requireString(row, "title", "workflow_columns"),
    role: WorkflowRoleSchema.parse(
      requireString(row, "role", "workflow_columns"),
    ),
    color: requireString(row, "color", "workflow_columns"),
    sortOrder: requireNumber(row, "sort_order", "workflow_columns"),
    wipLimit: optionalNumber(row, "wip_limit", "workflow_columns"),
    action:
      actionRaw === null
        ? null
        : parseJsonColumn(
            actionRaw,
            StageActionSchema,
            "workflow_columns.action_json",
          ),
  };
}

export class WorkflowRepository {
  public insert(db: DatabaseSync, column: WorkflowColumn): void {
    db.prepare(
      `INSERT INTO workflow_columns (
        project_id, id, title, role, color, sort_order, wip_limit, action_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      column.projectId,
      column.id,
      column.title,
      column.role,
      column.color,
      column.sortOrder,
      column.wipLimit,
      column.action === null ? null : JSON.stringify(column.action),
    );
  }

  public findById(
    db: DatabaseSync,
    projectId: string,
    columnId: string,
  ): WorkflowColumn | null {
    const row = db
      .prepare(
        "SELECT * FROM workflow_columns WHERE project_id = ? AND id = ?;",
      )
      .get(projectId, columnId);
    return row === undefined ? null : mapWorkflowColumnRow(row);
  }

  public requireById(
    db: DatabaseSync,
    projectId: string,
    columnId: string,
  ): WorkflowColumn {
    const col = this.findById(db, projectId, columnId);
    if (col === null) {
      throw new NotFoundError(
        `Workflow column "${columnId}" not found in project "${projectId}".`,
        { projectId, columnId },
      );
    }
    return col;
  }

  public listByProject(db: DatabaseSync, projectId: string): WorkflowColumn[] {
    const rows = db
      .prepare(
        "SELECT * FROM workflow_columns WHERE project_id = ? ORDER BY sort_order ASC, id ASC;",
      )
      .all(projectId);
    return rows.map((row) => mapWorkflowColumnRow(row));
  }

  public findFirstByRole(
    db: DatabaseSync,
    projectId: string,
    role: WorkflowRole,
  ): WorkflowColumn | null {
    const row = db
      .prepare(
        `SELECT * FROM workflow_columns
         WHERE project_id = ? AND role = ?
         ORDER BY sort_order ASC, id ASC
         LIMIT 1;`,
      )
      .get(projectId, role);
    return row === undefined ? null : mapWorkflowColumnRow(row);
  }

  public update(db: DatabaseSync, column: WorkflowColumn): void {
    const res = db
      .prepare(
        `UPDATE workflow_columns
         SET title = ?, role = ?, color = ?, sort_order = ?, wip_limit = ?, action_json = ?
         WHERE project_id = ? AND id = ?;`,
      )
      .run(
        column.title,
        column.role,
        column.color,
        column.sortOrder,
        column.wipLimit,
        column.action === null ? null : JSON.stringify(column.action),
        column.projectId,
        column.id,
      );

    if (Number(res.changes) === 0) {
      throw new NotFoundError(
        `Workflow column "${column.id}" not found in project "${column.projectId}".`,
        { projectId: column.projectId, columnId: column.id },
      );
    }
  }

  public delete(db: DatabaseSync, projectId: string, columnId: string): void {
    const res = db
      .prepare("DELETE FROM workflow_columns WHERE project_id = ? AND id = ?;")
      .run(projectId, columnId);
    if (Number(res.changes) === 0) {
      throw new NotFoundError(
        `Workflow column "${columnId}" not found in project "${projectId}".`,
        { projectId, columnId },
      );
    }
  }

  public countActiveTasks(
    db: DatabaseSync,
    projectId: string,
    columnId: string,
  ): number {
    const raw = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM tasks
         WHERE project_id = ? AND column_id = ? AND archived_at IS NULL;`,
      )
      .get(projectId, columnId);
    return requireNumber(
      asRow(raw, "workflow_columns.countActiveTasks"),
      "cnt",
      "workflow_columns.countActiveTasks",
    );
  }

  public countArchivedTasks(
    db: DatabaseSync,
    projectId: string,
    columnId: string,
  ): number {
    const raw = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM tasks
         WHERE project_id = ? AND column_id = ? AND archived_at IS NOT NULL;`,
      )
      .get(projectId, columnId);
    return requireNumber(
      asRow(raw, "workflow_columns.countArchivedTasks"),
      "cnt",
      "workflow_columns.countArchivedTasks",
    );
  }

  public reassignActiveTasks(
    db: DatabaseSync,
    projectId: string,
    fromColumnId: string,
    toColumnId: string,
    updatedAt: string,
  ): number {
    const res = db
      .prepare(
        `UPDATE tasks
         SET column_id = ?, updated_at = ?
         WHERE project_id = ? AND column_id = ? AND archived_at IS NULL;`,
      )
      .run(toColumnId, updatedAt, projectId, fromColumnId);
    return Number(res.changes);
  }

  public reassignArchivedTasks(
    db: DatabaseSync,
    projectId: string,
    fromColumn: WorkflowColumn,
    toColumnId: string,
    updatedAt: string,
  ): number {
    const res = db
      .prepare(
        `UPDATE tasks
         SET column_id = ?,
             legacy_column_title = COALESCE(legacy_column_title, ?),
             legacy_column_role = COALESCE(legacy_column_role, ?),
             updated_at = ?
         WHERE project_id = ? AND column_id = ? AND archived_at IS NOT NULL;`,
      )
      .run(
        toColumnId,
        fromColumn.title,
        fromColumn.role,
        updatedAt,
        projectId,
        fromColumn.id,
      );
    return Number(res.changes);
  }
}
