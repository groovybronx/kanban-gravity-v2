import type { DatabaseSync } from "node:sqlite";
import type {
  Conversation,
  ConversationMessage,
  ConversationScopeType,
  InstructionDispatch,
  InstructionDispatchState,
} from "../../../shared/schemas/index.js";
import {
  asRow,
  optionalString,
  requireNumber,
  requireString,
} from "./rowHelpers.js";

function mapConversationRow(rawRow: unknown): Conversation {
  const row = asRow(rawRow, "conversations");
  return {
    id: requireString(row, "id", "conversations"),
    projectId: requireString(row, "project_id", "conversations"),
    scopeType: requireString(
      row,
      "scope_type",
      "conversations",
    ) as ConversationScopeType,
    scopeId: optionalString(row, "scope_id", "conversations"),
    title: optionalString(row, "title", "conversations"),
    createdAt: requireString(row, "created_at", "conversations"),
    updatedAt: requireString(row, "updated_at", "conversations"),
  };
}

function mapMessageRow(rawRow: unknown): ConversationMessage {
  const row = asRow(rawRow, "conversation_messages");
  return {
    id: requireString(row, "id", "conversation_messages"),
    projectId: requireString(row, "project_id", "conversation_messages"),
    conversationId: requireString(
      row,
      "conversation_id",
      "conversation_messages",
    ),
    authorType: requireString(
      row,
      "author_type",
      "conversation_messages",
    ) as ConversationMessage["authorType"],
    authorId: requireString(row, "author_id", "conversation_messages"),
    content: requireString(row, "content", "conversation_messages"),
    metadataJson: requireString(row, "metadata_json", "conversation_messages"),
    idempotencyKey: optionalString(
      row,
      "idempotency_key",
      "conversation_messages",
    ),
    createdAt: requireString(row, "created_at", "conversation_messages"),
  };
}

function mapDispatchRow(rawRow: unknown): InstructionDispatch {
  const row = asRow(rawRow, "instruction_dispatches");
  return {
    id: requireString(row, "id", "instruction_dispatches"),
    projectId: requireString(row, "project_id", "instruction_dispatches"),
    conversationId: requireString(
      row,
      "conversation_id",
      "instruction_dispatches",
    ),
    taskId: optionalString(row, "task_id", "instruction_dispatches"),
    sessionId: optionalString(row, "session_id", "instruction_dispatches"),
    content: requireString(row, "content", "instruction_dispatches"),
    state: requireString(
      row,
      "state",
      "instruction_dispatches",
    ) as InstructionDispatchState,
    attemptCount: requireNumber(row, "attempt_count", "instruction_dispatches"),
    lastError: optionalString(row, "last_error", "instruction_dispatches"),
    createdBy: requireString(row, "created_by", "instruction_dispatches"),
    acknowledgedBy: optionalString(
      row,
      "acknowledged_by",
      "instruction_dispatches",
    ),
    acknowledgedAt: optionalString(
      row,
      "acknowledged_at",
      "instruction_dispatches",
    ),
    createdAt: requireString(row, "created_at", "instruction_dispatches"),
    updatedAt: requireString(row, "updated_at", "instruction_dispatches"),
  };
}

export class ConversationRepository {
  public findConversationById(
    db: DatabaseSync,
    projectId: string,
    conversationId: string,
  ): Conversation | null {
    const row = db
      .prepare(
        `SELECT * FROM conversations WHERE project_id = ? AND id = ? LIMIT 1;`,
      )
      .get(projectId, conversationId);
    return row ? mapConversationRow(row) : null;
  }

  public findConversationByScope(
    db: DatabaseSync,
    projectId: string,
    scopeType: ConversationScopeType,
    scopeId: string | null,
  ): Conversation | null {
    const row = db
      .prepare(
        `SELECT * FROM conversations
         WHERE project_id = ? AND scope_type = ? AND COALESCE(scope_id, '') = COALESCE(?, '')
         LIMIT 1;`,
      )
      .get(projectId, scopeType, scopeId);
    return row ? mapConversationRow(row) : null;
  }

  public insertConversation(db: DatabaseSync, conv: Conversation): void {
    db.prepare(
      `INSERT INTO conversations (id, project_id, scope_type, scope_id, title, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      conv.id,
      conv.projectId,
      conv.scopeType,
      conv.scopeId,
      conv.title,
      conv.createdAt,
      conv.updatedAt,
    );
  }

  public touchConversation(
    db: DatabaseSync,
    projectId: string,
    conversationId: string,
    updatedAt: string,
  ): void {
    db.prepare(
      `UPDATE conversations SET updated_at = ? WHERE project_id = ? AND id = ?;`,
    ).run(updatedAt, projectId, conversationId);
  }

  public findMessageByIdempotencyKey(
    db: DatabaseSync,
    projectId: string,
    idempotencyKey: string,
  ): ConversationMessage | null {
    const row = db
      .prepare(
        `SELECT * FROM conversation_messages
         WHERE project_id = ? AND idempotency_key = ? LIMIT 1;`,
      )
      .get(projectId, idempotencyKey);
    return row ? mapMessageRow(row) : null;
  }

  public insertMessage(db: DatabaseSync, message: ConversationMessage): void {
    db.prepare(
      `INSERT INTO conversation_messages
        (id, project_id, conversation_id, author_type, author_id, content, metadata_json, idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      message.id,
      message.projectId,
      message.conversationId,
      message.authorType,
      message.authorId,
      message.content,
      message.metadataJson,
      message.idempotencyKey,
      message.createdAt,
    );
  }

  public countMessages(
    db: DatabaseSync,
    projectId: string,
    conversationId: string,
  ): number {
    const row = asRow(
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM conversation_messages WHERE project_id = ? AND conversation_id = ?;`,
        )
        .get(projectId, conversationId),
      "conversation_messages",
    );
    return requireNumber(row, "cnt", "conversation_messages");
  }

  public listMessages(
    db: DatabaseSync,
    projectId: string,
    conversationId: string,
    limit: number,
    offset: number,
  ): ConversationMessage[] {
    const rows = db
      .prepare(
        `SELECT * FROM conversation_messages
         WHERE project_id = ? AND conversation_id = ?
         ORDER BY created_at ASC, id ASC
         LIMIT ? OFFSET ?;`,
      )
      .all(projectId, conversationId, limit, offset);
    return rows.map(mapMessageRow);
  }

  public insertInstruction(
    db: DatabaseSync,
    instruction: InstructionDispatch,
  ): void {
    db.prepare(
      `INSERT INTO instruction_dispatches
        (id, project_id, conversation_id, task_id, session_id, content, state, attempt_count, last_error, created_by, acknowledged_by, acknowledged_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      instruction.id,
      instruction.projectId,
      instruction.conversationId,
      instruction.taskId,
      instruction.sessionId,
      instruction.content,
      instruction.state,
      instruction.attemptCount,
      instruction.lastError,
      instruction.createdBy,
      instruction.acknowledgedBy,
      instruction.acknowledgedAt,
      instruction.createdAt,
      instruction.updatedAt,
    );
  }

  public findInstructionById(
    db: DatabaseSync,
    projectId: string,
    instructionId: string,
  ): InstructionDispatch | null {
    const row = db
      .prepare(
        `SELECT * FROM instruction_dispatches WHERE project_id = ? AND id = ? LIMIT 1;`,
      )
      .get(projectId, instructionId);
    return row ? mapDispatchRow(row) : null;
  }

  public updateInstruction(
    db: DatabaseSync,
    instruction: InstructionDispatch,
  ): void {
    db.prepare(
      `UPDATE instruction_dispatches
       SET session_id = ?, state = ?, attempt_count = ?, last_error = ?, acknowledged_by = ?, acknowledged_at = ?, updated_at = ?
       WHERE project_id = ? AND id = ?;`,
    ).run(
      instruction.sessionId,
      instruction.state,
      instruction.attemptCount,
      instruction.lastError,
      instruction.acknowledgedBy,
      instruction.acknowledgedAt,
      instruction.updatedAt,
      instruction.projectId,
      instruction.id,
    );
  }

  public listPendingInstructions(
    db: DatabaseSync,
    projectId: string,
    taskId?: string | null,
  ): InstructionDispatch[] {
    const rows =
      taskId !== undefined && taskId !== null
        ? db
            .prepare(
              `SELECT * FROM instruction_dispatches
               WHERE project_id = ? AND (task_id = ? OR task_id IS NULL)
                 AND state IN ('queued', 'sending', 'delivered', 'delivery_unknown')
               ORDER BY created_at ASC;`,
            )
            .all(projectId, taskId)
        : db
            .prepare(
              `SELECT * FROM instruction_dispatches
               WHERE project_id = ?
                 AND state IN ('queued', 'sending', 'delivered', 'delivery_unknown')
               ORDER BY created_at ASC;`,
            )
            .all(projectId);
    return rows.map(mapDispatchRow);
  }

  public listConversations(
    db: DatabaseSync,
    projectId: string,
  ): Conversation[] {
    const rows = db
      .prepare(
        `SELECT * FROM conversations
         WHERE project_id = ?
         ORDER BY updated_at DESC, created_at DESC;`,
      )
      .all(projectId);
    return rows.map(mapConversationRow);
  }

  public listInstructions(
    db: DatabaseSync,
    projectId: string,
    options?: {
      readonly conversationId?: string;
      readonly taskId?: string;
      readonly states?: ReadonlyArray<InstructionDispatch["state"]>;
      readonly limit?: number;
    },
  ): InstructionDispatch[] {
    const conditions = ["project_id = ?"];
    const params: Array<string | number> = [projectId];

    if (options?.conversationId !== undefined) {
      conditions.push("conversation_id = ?");
      params.push(options.conversationId);
    }
    if (options?.taskId !== undefined) {
      conditions.push("task_id = ?");
      params.push(options.taskId);
    }
    if (options?.states !== undefined && options.states.length > 0) {
      const placeholders = options.states.map(() => "?").join(", ");
      conditions.push(`state IN (${placeholders})`);
      params.push(...options.states);
    }

    const limit = options?.limit ?? 100;
    params.push(limit);

    const rows = db
      .prepare(
        `SELECT * FROM instruction_dispatches
         WHERE ${conditions.join(" AND ")}
         ORDER BY created_at DESC, id DESC
         LIMIT ?;`,
      )
      .all(...params);
    return rows.map(mapDispatchRow);
  }
}
