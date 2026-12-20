import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  TaskPrioritySchema,
  WorkflowRoleSchema,
  type Task,
  type TaskChecklistItem,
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

function mapChecklistRow(raw: unknown): TaskChecklistItem {
  const row = asRow(raw, "task_checklist_items");
  return {
    id: requireString(row, "id", "task_checklist_items"),
    projectId: requireString(row, "project_id", "task_checklist_items"),
    taskId: requireString(row, "task_id", "task_checklist_items"),
    text: requireString(row, "text", "task_checklist_items"),
    done: requireBooleanInt(row, "done", "task_checklist_items"),
    sortOrder: requireNumber(row, "sort_order", "task_checklist_items"),
  };
}

function mapTaskRow(raw: unknown, checklist: TaskChecklistItem[]): Task {
  const row = asRow(raw, "tasks");
  const legacyRoleRaw = optionalString(row, "legacy_column_role", "tasks");

  return {
    id: requireString(row, "id", "tasks"),
    projectId: requireString(row, "project_id", "tasks"),
    columnId: requireString(row, "column_id", "tasks"),
    stageRole: WorkflowRoleSchema.parse(
      requireString(row, "stage_role", "tasks"),
    ),
    sortOrder: requireNumber(row, "sort_order", "tasks"),
    title: requireString(row, "title", "tasks"),
    description: requireString(row, "description", "tasks"),
    acceptanceCriteria: requireString(row, "acceptance_criteria", "tasks"),
    priority: TaskPrioritySchema.parse(requireString(row, "priority", "tasks")),
    tags: parseJsonColumn(
      requireString(row, "tags_json", "tasks"),
      StringArraySchema,
      "tasks.tags_json",
    ),
    linkedFiles: parseJsonColumn(
      requireString(row, "linked_files_json", "tasks"),
      StringArraySchema,
      "tasks.linked_files_json",
    ),
    assignee: optionalString(row, "assignee", "tasks"),
    dueDate: optionalString(row, "due_date", "tasks"),
    blocked: requireBooleanInt(row, "blocked", "tasks"),
    blockerReason: optionalString(row, "blocker_reason", "tasks"),
    legacyColumnTitle: optionalString(row, "legacy_column_title", "tasks"),
    legacyColumnRole:
      legacyRoleRaw === null ? null : WorkflowRoleSchema.parse(legacyRoleRaw),
    checklist,
    createdAt: requireString(row, "created_at", "tasks"),
    updatedAt: requireString(row, "updated_at", "tasks"),
    archivedAt: optionalString(row, "archived_at", "tasks"),
  };
}

export interface TaskRowRecord {
  readonly id: string;
  readonly projectId: string;
  readonly columnId: string;
  readonly sortOrder: number;
  readonly title: string;
  readonly description: string;
  readonly acceptanceCriteria: string;
  readonly priority: Task["priority"];
  readonly tags: ReadonlyArray<string>;
  readonly linkedFiles: ReadonlyArray<string>;
  readonly assignee: string | null;
  readonly dueDate: string | null;
  readonly blocked: boolean;
  readonly blockerReason: string | null;
  readonly legacyColumnTitle: string | null;
  readonly legacyColumnRole: Task["legacyColumnRole"];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly idempotencyKey?: string | null;
}

export class TaskRepository {
  public insert(db: DatabaseSync, task: TaskRowRecord): void {
    if (task.idempotencyKey != null) {
      db.prepare(
        `INSERT INTO tasks (
          project_id, id, column_id, sort_order, title, description,
          acceptance_criteria, priority, tags_json, linked_files_json,
          assignee, due_date, blocked, blocker_reason,
          legacy_column_title, legacy_column_role,
          created_at, updated_at, archived_at, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      ).run(
        task.projectId,
        task.id,
        task.columnId,
        task.sortOrder,
        task.title,
        task.description,
        task.acceptanceCriteria,
        task.priority,
        JSON.stringify(task.tags),
        JSON.stringify(task.linkedFiles),
        task.assignee,
        task.dueDate,
        task.blocked ? 1 : 0,
        task.blockerReason,
        task.legacyColumnTitle,
        task.legacyColumnRole,
        task.createdAt,
        task.updatedAt,
        task.archivedAt,
        task.idempotencyKey,
      );
      return;
    }
    db.prepare(
      `INSERT INTO tasks (
        project_id, id, column_id, sort_order, title, description,
        acceptance_criteria, priority, tags_json, linked_files_json,
        assignee, due_date, blocked, blocker_reason,
        legacy_column_title, legacy_column_role,
        created_at, updated_at, archived_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      task.projectId,
      task.id,
      task.columnId,
      task.sortOrder,
      task.title,
      task.description,
      task.acceptanceCriteria,
      task.priority,
      JSON.stringify(task.tags),
      JSON.stringify(task.linkedFiles),
      task.assignee,
      task.dueDate,
      task.blocked ? 1 : 0,
      task.blockerReason,
      task.legacyColumnTitle,
      task.legacyColumnRole,
      task.createdAt,
      task.updatedAt,
      task.archivedAt,
    );
  }

  public findByIdempotencyKey(
    db: DatabaseSync,
    projectId: string,
    idempotencyKey: string,
  ): Task | null {
    const row = db
      .prepare(
        `SELECT t.*, c.role AS stage_role
         FROM tasks t
         JOIN workflow_columns c
           ON c.project_id = t.project_id AND c.id = t.column_id
         WHERE t.project_id = ? AND t.idempotency_key = ?;`,
      )
      .get(projectId, idempotencyKey);
    if (row === undefined) {
      return null;
    }
    const taskId = requireString(asRow(row, "tasks"), "id", "tasks");
    return this.requireById(db, projectId, taskId);
  }

  public getNextSortOrder(
    db: DatabaseSync,
    projectId: string,
    columnId: string,
  ): number {
    const raw = db
      .prepare(
        `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
         FROM tasks
         WHERE project_id = ? AND column_id = ? AND archived_at IS NULL;`,
      )
      .get(projectId, columnId);
    return requireNumber(
      asRow(raw, "tasks.getNextSortOrder"),
      "next_order",
      "tasks.getNextSortOrder",
    );
  }

  /**
   * Assigns dense, tie-free sort_order values (0..N-1) in targetColumnId when moving
   * movedTaskId to desiredSortOrder, returning the clamped sort_order assigned to movedTaskId.
   */
  public resequenceColumnForMove(
    db: DatabaseSync,
    projectId: string,
    columnId: string,
    movedTaskId: string,
    desiredSortOrder: number,
  ): number {
    const rows = db
      .prepare(
        `SELECT id, sort_order FROM tasks
         WHERE project_id = ? AND column_id = ? AND archived_at IS NULL AND id != ?
         ORDER BY sort_order ASC, id ASC;`,
      )
      .all(projectId, columnId, movedTaskId);

    const siblings = rows.map((raw) => {
      const row = asRow(raw, "tasks.resequenceColumnForMove");
      return {
        id: requireString(row, "id", "tasks.resequenceColumnForMove"),
        sortOrder: requireNumber(
          row,
          "sort_order",
          "tasks.resequenceColumnForMove",
        ),
      };
    });

    const clampedIndex = Math.max(
      0,
      Math.min(desiredSortOrder, siblings.length),
    );
    const updateStmt = db.prepare(
      "UPDATE tasks SET sort_order = ? WHERE project_id = ? AND id = ?;",
    );

    for (let i = 0; i < siblings.length; i += 1) {
      const sibling = siblings[i];
      if (!sibling) {
        continue;
      }
      const nextOrder = i < clampedIndex ? i : i + 1;
      if (sibling.sortOrder !== nextOrder) {
        updateStmt.run(nextOrder, projectId, sibling.id);
      }
    }

    return clampedIndex;
  }

  public listChecklist(
    db: DatabaseSync,
    projectId: string,
    taskId: string,
  ): TaskChecklistItem[] {
    const rows = db
      .prepare(
        `SELECT * FROM task_checklist_items
         WHERE project_id = ? AND task_id = ?
         ORDER BY sort_order ASC, id ASC;`,
      )
      .all(projectId, taskId);
    return rows.map((row) => mapChecklistRow(row));
  }

  public insertChecklistItem(db: DatabaseSync, item: TaskChecklistItem): void {
    db.prepare(
      `INSERT INTO task_checklist_items (id, project_id, task_id, text, done, sort_order)
       VALUES (?, ?, ?, ?, ?, ?);`,
    ).run(
      item.id,
      item.projectId,
      item.taskId,
      item.text,
      item.done ? 1 : 0,
      item.sortOrder,
    );
  }

  public updateChecklistItem(db: DatabaseSync, item: TaskChecklistItem): void {
    const res = db
      .prepare(
        `UPDATE task_checklist_items
         SET text = ?, done = ?, sort_order = ?
         WHERE project_id = ? AND task_id = ? AND id = ?;`,
      )
      .run(
        item.text,
        item.done ? 1 : 0,
        item.sortOrder,
        item.projectId,
        item.taskId,
        item.id,
      );
    if (Number(res.changes) === 0) {
      throw new NotFoundError(
        `Checklist item "${item.id}" not found on task "${item.taskId}".`,
        { projectId: item.projectId, taskId: item.taskId, itemId: item.id },
      );
    }
  }

  public deleteChecklistItem(
    db: DatabaseSync,
    projectId: string,
    taskId: string,
    itemId: string,
  ): void {
    const res = db
      .prepare(
        `DELETE FROM task_checklist_items
         WHERE project_id = ? AND task_id = ? AND id = ?;`,
      )
      .run(projectId, taskId, itemId);
    if (Number(res.changes) === 0) {
      throw new NotFoundError(
        `Checklist item "${itemId}" not found on task "${taskId}".`,
        { projectId, taskId, itemId },
      );
    }
  }

  public findById(
    db: DatabaseSync,
    projectId: string,
    taskId: string,
  ): Task | null {
    const row = db
      .prepare(
        `SELECT t.*, wc.role AS stage_role
         FROM tasks t
         INNER JOIN workflow_columns wc
           ON wc.project_id = t.project_id AND wc.id = t.column_id
         WHERE t.project_id = ? AND t.id = ?;`,
      )
      .get(projectId, taskId);

    if (row === undefined) {
      return null;
    }
    const checklist = this.listChecklist(db, projectId, taskId);
    return mapTaskRow(row, checklist);
  }

  public requireById(
    db: DatabaseSync,
    projectId: string,
    taskId: string,
  ): Task {
    const task = this.findById(db, projectId, taskId);
    if (task === null) {
      throw new NotFoundError(
        `Task "${taskId}" not found in project "${projectId}".`,
        {
          projectId,
          taskId,
        },
      );
    }
    return task;
  }

  public listByProject(
    db: DatabaseSync,
    projectId: string,
    options?: {
      readonly includeArchived?: boolean;
      readonly columnId?: string;
    },
  ): Task[] {
    const includeArchived = options?.includeArchived ?? false;
    const conditions = ["t.project_id = ?"];
    const params: Array<string> = [projectId];

    if (!includeArchived) {
      conditions.push("t.archived_at IS NULL");
    }
    if (options?.columnId !== undefined) {
      conditions.push("t.column_id = ?");
      params.push(options.columnId);
    }

    const rows = db
      .prepare(
        `SELECT t.*, wc.role AS stage_role
         FROM tasks t
         INNER JOIN workflow_columns wc
           ON wc.project_id = t.project_id AND wc.id = t.column_id
         WHERE ${conditions.join(" AND ")}
         ORDER BY wc.sort_order ASC, t.sort_order ASC, t.id ASC;`,
      )
      .all(...params);

    return rows.map((raw) => {
      const id = requireString(asRow(raw, "tasks"), "id", "tasks");
      const checklist = this.listChecklist(db, projectId, id);
      return mapTaskRow(raw, checklist);
    });
  }

  public update(db: DatabaseSync, task: TaskRowRecord): void {
    const res = db
      .prepare(
        `UPDATE tasks
         SET column_id = ?, sort_order = ?, title = ?, description = ?,
             acceptance_criteria = ?, priority = ?, tags_json = ?, linked_files_json = ?,
             assignee = ?, due_date = ?, blocked = ?, blocker_reason = ?,
             legacy_column_title = ?, legacy_column_role = ?,
             updated_at = ?, archived_at = ?
         WHERE project_id = ? AND id = ?;`,
      )
      .run(
        task.columnId,
        task.sortOrder,
        task.title,
        task.description,
        task.acceptanceCriteria,
        task.priority,
        JSON.stringify(task.tags),
        JSON.stringify(task.linkedFiles),
        task.assignee,
        task.dueDate,
        task.blocked ? 1 : 0,
        task.blockerReason,
        task.legacyColumnTitle,
        task.legacyColumnRole,
        task.updatedAt,
        task.archivedAt,
        task.projectId,
        task.id,
      );

    if (Number(res.changes) === 0) {
      throw new NotFoundError(
        `Task "${task.id}" not found in project "${task.projectId}".`,
        { projectId: task.projectId, taskId: task.id },
      );
    }
  }

  public delete(db: DatabaseSync, projectId: string, taskId: string): void {
    const res = db
      .prepare("DELETE FROM tasks WHERE project_id = ? AND id = ?;")
      .run(projectId, taskId);
    if (Number(res.changes) === 0) {
      throw new NotFoundError(
        `Task "${taskId}" not found in project "${projectId}".`,
        {
          projectId,
          taskId,
        },
      );
    }
  }
}
