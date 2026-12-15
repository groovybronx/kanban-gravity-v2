import type { DatabaseSync } from "node:sqlite";
import {
  AgentSessionStatusSchema,
  toCanonicalUtcTimestamp,
  type AgentSession,
  type AgentSessionStatus,
} from "../../../shared/schemas/index.js";
import {
  asRow,
  optionalNumber,
  optionalString,
  requireString,
} from "./rowHelpers.js";

function mapAgentSessionRow(raw: unknown): AgentSession {
  const row = asRow(raw, "agent_sessions");
  return {
    id: requireString(row, "id", "agent_sessions"),
    projectId: requireString(row, "project_id", "agent_sessions"),
    agentIdentity: requireString(row, "agent_identity", "agent_sessions"),
    externalConversationId: optionalString(
      row,
      "external_conversation_id",
      "agent_sessions",
    ),
    status: AgentSessionStatusSchema.parse(
      requireString(row, "status", "agent_sessions"),
    ),
    activeTaskId: optionalString(row, "active_task_id", "agent_sessions"),
    bootId: requireString(row, "boot_id", "agent_sessions"),
    ownerPid: optionalNumber(row, "owner_pid", "agent_sessions"),
    ownerProcessStartIdentity: optionalString(
      row,
      "owner_process_start_identity",
      "agent_sessions",
    ),
    startedAt: requireString(row, "started_at", "agent_sessions"),
    lastHeartbeatAt: requireString(row, "last_heartbeat_at", "agent_sessions"),
    endedAt: optionalString(row, "ended_at", "agent_sessions"),
  };
}

export class AgentSessionRepository {
  public insert(db: DatabaseSync, session: AgentSession): void {
    db.prepare(
      `INSERT INTO agent_sessions (
        id, project_id, agent_identity, external_conversation_id, status,
        active_task_id, boot_id, owner_pid, owner_process_start_identity,
        started_at, last_heartbeat_at, ended_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    ).run(
      session.id,
      session.projectId,
      session.agentIdentity,
      session.externalConversationId,
      session.status,
      session.activeTaskId,
      session.bootId,
      session.ownerPid,
      session.ownerProcessStartIdentity,
      toCanonicalUtcTimestamp(session.startedAt),
      toCanonicalUtcTimestamp(session.lastHeartbeatAt),
      session.endedAt === null
        ? null
        : toCanonicalUtcTimestamp(session.endedAt),
    );
  }

  public findById(db: DatabaseSync, sessionId: string): AgentSession | null {
    const row = db
      .prepare("SELECT * FROM agent_sessions WHERE id = ?;")
      .get(sessionId);
    return row === undefined ? null : mapAgentSessionRow(row);
  }

  public listByProject(
    db: DatabaseSync,
    projectId: string,
    options?: {
      readonly status?: AgentSessionStatus;
      readonly limit?: number;
    },
  ): AgentSession[] {
    const conditions = ["project_id = ?"];
    const params: Array<string | number> = [projectId];

    if (options?.status !== undefined) {
      conditions.push("status = ?");
      params.push(options.status);
    }

    let sql = `SELECT * FROM agent_sessions WHERE ${conditions.join(" AND ")} ORDER BY last_heartbeat_at DESC, id DESC`;
    if (options?.limit !== undefined) {
      sql += " LIMIT ?";
      params.push(options.limit);
    }

    const rows = db.prepare(`${sql};`).all(...params);
    return rows.map((row) => mapAgentSessionRow(row));
  }

  public updateHeartbeat(
    db: DatabaseSync,
    sessionId: string,
    lastHeartbeatAt: string,
    activeTaskId?: string | null,
  ): boolean {
    if (activeTaskId !== undefined) {
      const result = db
        .prepare(
          `UPDATE agent_sessions
           SET last_heartbeat_at = ?, active_task_id = ?
           WHERE id = ?;`,
        )
        .run(
          toCanonicalUtcTimestamp(lastHeartbeatAt),
          activeTaskId,
          sessionId,
        );
      return Number(result.changes) === 1;
    }

    const result = db
      .prepare(
        `UPDATE agent_sessions
         SET last_heartbeat_at = ?
         WHERE id = ?;`,
      )
      .run(toCanonicalUtcTimestamp(lastHeartbeatAt), sessionId);
    return Number(result.changes) === 1;
  }

  public transferOwnership(
    db: DatabaseSync,
    params: {
      readonly sessionId: string;
      readonly agentIdentity: string;
      readonly bootId: string;
      readonly ownerPid: number;
      readonly ownerProcessStartIdentity: string | null;
      readonly lastHeartbeatAt: string;
    },
  ): boolean {
    const result = db
      .prepare(
        `UPDATE agent_sessions
         SET agent_identity = ?, boot_id = ?, owner_pid = ?,
             owner_process_start_identity = ?, last_heartbeat_at = ?
         WHERE id = ?;`,
      )
      .run(
        params.agentIdentity,
        params.bootId,
        params.ownerPid,
        params.ownerProcessStartIdentity,
        params.lastHeartbeatAt,
        params.sessionId,
      );
    return Number(result.changes) === 1;
  }

  public updateStatus(
    db: DatabaseSync,
    params: {
      readonly sessionId: string;
      readonly status: AgentSessionStatus;
      readonly endedAt: string | null;
      readonly lastHeartbeatAt: string;
      readonly activeTaskId?: string | null;
    },
  ): boolean {
    if (params.activeTaskId !== undefined) {
      const result = db
        .prepare(
          `UPDATE agent_sessions
           SET status = ?, ended_at = ?, last_heartbeat_at = ?, active_task_id = ?
           WHERE id = ?;`,
        )
        .run(
          params.status,
          params.endedAt === null
            ? null
            : toCanonicalUtcTimestamp(params.endedAt),
          toCanonicalUtcTimestamp(params.lastHeartbeatAt),
          params.activeTaskId,
          params.sessionId,
        );
      return Number(result.changes) === 1;
    }

    const result = db
      .prepare(
        `UPDATE agent_sessions
         SET status = ?, ended_at = ?, last_heartbeat_at = ?
         WHERE id = ?;`,
      )
      .run(
        params.status,
        params.endedAt === null
          ? null
          : toCanonicalUtcTimestamp(params.endedAt),
        toCanonicalUtcTimestamp(params.lastHeartbeatAt),
        params.sessionId,
      );
    return Number(result.changes) === 1;
  }
}
