import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  findExactWorkspaceMatch,
  writeActiveWorkspaceHint,
} from "../services/workspaceMatcher.js";

export interface HookCommonInput {
  readonly conversationId?: string;
  readonly workspacePaths?: ReadonlyArray<string>;
  readonly transcriptPath?: string;
  readonly artifactDirectoryPath?: string;
  readonly modelName?: string;
  readonly lastUserInput?: string;
  readonly hookEventName?: string;
  readonly cwd?: string;
}

export interface PreInvocationHookInput extends HookCommonInput {
  readonly invocationNum?: number;
  readonly initialNumSteps?: number;
}

export interface StopHookInput extends HookCommonInput {
  readonly executionNum?: number;
  readonly terminationReason?: string;
  readonly error?: string;
  readonly fullyIdle?: boolean;
  readonly continuationActive?: boolean;
}

export type KanbanHookInput = PreInvocationHookInput & StopHookInput;

export interface SystemMessageStep {
  readonly systemMessage: {
    readonly systemMessage: string;
  };
}

export interface InjectStepsHookOutput {
  readonly injectSteps?: ReadonlyArray<SystemMessageStep>;
}

export interface StopHookOutput {
  readonly decision?: "continue";
  readonly reason?: string;
}

export type KanbanHookOutput = InjectStepsHookOutput | StopHookOutput;

export interface HookExecutionOptions {
  readonly dbPath: string;
  readonly nowIso?: string;
}

interface HookProjectRow {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly workspacePath: string | null;
}

interface PendingInstructionRow {
  readonly id: string;
  readonly taskId: string | null;
  readonly content: string;
  readonly state: string;
  readonly createdAt: string;
}

interface ReviewedMemoryRow {
  readonly id: string;
  readonly themeId: string;
  readonly title: string;
  readonly status: string;
  readonly reliability: string;
}

interface HookConversationState {
  readonly projectId: string;
  readonly lastCheckedAt: string;
  readonly seenInstructionIds: ReadonlyArray<string>;
}

type HookStateFile = Record<string, HookConversationState>;

const PENDING_INSTRUCTION_STATES_SQL =
  "('queued', 'sending', 'delivered', 'delivery_unknown')";

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function truncateSnippet(text: string, maxLen: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function collectCandidateWorkspaces(input: HookCommonInput): string[] {
  const result: string[] = [];
  if (Array.isArray(input.workspacePaths)) {
    for (const p of input.workspacePaths) {
      if (typeof p === "string" && p.trim().length > 0) {
        result.push(p);
      }
    }
  }
  if (typeof input.cwd === "string" && input.cwd.trim().length > 0) {
    result.push(input.cwd);
  }
  return result;
}

function openReadOnlyDb(dbPath: string): DatabaseSync | null {
  if (!existsSync(dbPath)) {
    return null;
  }
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

function findMatchedActiveProject(
  db: DatabaseSync,
  candidates: ReadonlyArray<string>,
): HookProjectRow | null {
  if (candidates.length === 0) {
    return null;
  }
  const rows = db
    .prepare(
      `SELECT id, name, key_prefix, workspace_path
       FROM projects
       WHERE status = 'active' AND archived_at IS NULL AND workspace_path IS NOT NULL`,
    )
    .all() as ReadonlyArray<Record<string, unknown>>;

  const projects: HookProjectRow[] = rows.map((row) => ({
    id: asString(row["id"]),
    name: asString(row["name"]),
    keyPrefix: asString(row["key_prefix"]),
    workspacePath:
      typeof row["workspace_path"] === "string" ? row["workspace_path"] : null,
  }));

  return findExactWorkspaceMatch(projects, candidates);
}

function listPendingInstructions(
  db: DatabaseSync,
  projectId: string,
): ReadonlyArray<PendingInstructionRow> {
  const rows = db
    .prepare(
      `SELECT id, task_id, content, state, created_at
       FROM instruction_dispatches
       WHERE project_id = ? AND state IN ${PENDING_INSTRUCTION_STATES_SQL}
       ORDER BY created_at ASC
       LIMIT 10`,
    )
    .all(projectId) as ReadonlyArray<Record<string, unknown>>;

  return rows.map((row) => ({
    id: asString(row["id"]),
    taskId: typeof row["task_id"] === "string" ? row["task_id"] : null,
    content: asString(row["content"]),
    state: asString(row["state"]),
    createdAt: asString(row["created_at"]),
  }));
}

function readHookStateFile(statePath: string): HookStateFile {
  if (!existsSync(statePath)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    return parsed as HookStateFile;
  } catch {
    return {};
  }
}

function writeHookStateFile(statePath: string, state: HookStateFile): void {
  try {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
  } catch {
    // Hooks must fail open if scratch directory is read-only or unavailable.
  }
}

export function handleSessionStartHook(
  input: HookCommonInput,
  options: HookExecutionOptions,
): InjectStepsHookOutput {
  const candidates = collectCandidateWorkspaces(input);
  if (candidates.length === 0) {
    return {};
  }

  writeActiveWorkspaceHint(options.dbPath, candidates, options.nowIso);

  const db = openReadOnlyDb(options.dbPath);
  if (db === null) {
    return {};
  }

  try {
    const project = findMatchedActiveProject(db, candidates);
    if (project === null) {
      return {};
    }

    const taskCountsRow = db
      .prepare(
        `SELECT
           SUM(CASE WHEN wc.role = 'active' THEN 1 ELSE 0 END) AS active_count,
           SUM(CASE WHEN wc.role = 'review' THEN 1 ELSE 0 END) AS review_count,
           SUM(CASE WHEN wc.role = 'backlog' THEN 1 ELSE 0 END) AS backlog_count,
           SUM(CASE WHEN t.blocked = 1 AND wc.role != 'done' THEN 1 ELSE 0 END) AS blocked_count
         FROM tasks t
         JOIN workflow_columns wc
           ON wc.project_id = t.project_id AND wc.id = t.column_id
         WHERE t.project_id = ? AND t.archived_at IS NULL`,
      )
      .get(project.id) as Record<string, unknown> | undefined;

    const activeCount = Number(taskCountsRow?.["active_count"] ?? 0);
    const reviewCount = Number(taskCountsRow?.["review_count"] ?? 0);
    const backlogCount = Number(taskCountsRow?.["backlog_count"] ?? 0);
    const blockedCount = Number(taskCountsRow?.["blocked_count"] ?? 0);

    const latestCheckpointRow = db
      .prepare(
        `SELECT task_id, freshness, next_action, created_at
         FROM session_checkpoints
         WHERE project_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
      )
      .get(project.id) as Record<string, unknown> | undefined;

    const pendingInstructions = listPendingInstructions(db, project.id);

    const lines: string[] = [
      `[Kanban Gravity V2] Tracked workspace detected: "${project.name}" (projectId=${project.id}, keyPrefix=${project.keyPrefix}).`,
      `Board summary: ${activeCount} active, ${reviewCount} review, ${backlogCount} backlog, ${blockedCount} blocked.`,
    ];

    if (latestCheckpointRow !== undefined) {
      const cpTask =
        typeof latestCheckpointRow["task_id"] === "string"
          ? latestCheckpointRow["task_id"]
          : "project-level";
      const cpFreshness = asString(
        latestCheckpointRow["freshness"],
        "unverified",
      );
      const cpNext = truncateSnippet(
        asString(latestCheckpointRow["next_action"]),
        140,
      );
      lines.push(
        `Latest checkpoint (${cpTask}, freshness=${cpFreshness}): ${cpNext}`,
      );
    }

    if (pendingInstructions.length > 0) {
      const formatted = pendingInstructions
        .slice(0, 3)
        .map((inst) => {
          const scope = inst.taskId !== null ? ` on ${inst.taskId}` : "";
          return `${inst.id}${scope}: "${truncateSnippet(inst.content, 100)}"`;
        })
        .join("; ");
      lines.push(
        `Pending UI instructions (${pendingInstructions.length}) — acknowledge immediately via instruction_acknowledge: ${formatted}`,
      );
    }

    const convHint =
      typeof input.conversationId === "string" &&
      input.conversationId.trim().length > 0
        ? `, externalConversationId="${input.conversationId}"`
        : "";
    lines.push(
      `Use projectId="${project.id}" directly (skip project_list). For tracked work, call session_start({ projectId: "${project.id}", taskId, agentIdentity${convHint} }).`,
    );

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: lines.join("\n"),
          },
        },
      ],
    };
  } catch {
    return {};
  } finally {
    db.close();
  }
}

export function handlePreInvocationHook(
  input: PreInvocationHookInput,
  options: HookExecutionOptions,
): InjectStepsHookOutput {
  if (input.invocationNum !== 0) {
    return {};
  }

  const conversationId = input.conversationId?.trim();
  const artifactDir = input.artifactDirectoryPath?.trim();
  if (
    conversationId === undefined ||
    conversationId.length === 0 ||
    artifactDir === undefined ||
    artifactDir.length === 0
  ) {
    return {};
  }

  const candidates = collectCandidateWorkspaces(input);
  if (candidates.length === 0) {
    return {};
  }

  writeActiveWorkspaceHint(options.dbPath, candidates, options.nowIso);

  const db = openReadOnlyDb(options.dbPath);
  if (db === null) {
    return {};
  }

  try {
    const project = findMatchedActiveProject(db, candidates);
    if (project === null) {
      return {};
    }

    const nowIso = options.nowIso ?? new Date().toISOString();
    const statePath = join(artifactDir, "scratch", ".kanban_hook_state.json");
    const allStates = readHookStateFile(statePath);
    const previous = allStates[conversationId];

    const pendingInstructions = listPendingInstructions(db, project.id);
    const currentPendingIds = pendingInstructions.map((i) => i.id);

    if (previous === undefined) {
      allStates[conversationId] = {
        projectId: project.id,
        lastCheckedAt: nowIso,
        seenInstructionIds: currentPendingIds,
      };
      writeHookStateFile(statePath, allStates);
      return {};
    }

    const seenSet = new Set(previous.seenInstructionIds);
    const newInstructions = pendingInstructions.filter(
      (inst) => !seenSet.has(inst.id),
    );

    const reviewedRows = db
      .prepare(
        `SELECT id, theme_id, title, status, reliability
         FROM memory_entries
         WHERE project_id = ?
           AND (
             (reliability = 'approved' AND approved_at IS NOT NULL AND approved_at > ?)
             OR (status = 'rejected' AND updated_at > ?)
           )
         ORDER BY updated_at DESC
         LIMIT 5`,
      )
      .all(
        project.id,
        previous.lastCheckedAt,
        previous.lastCheckedAt,
      ) as ReadonlyArray<Record<string, unknown>>;

    const reviewedMemories: ReviewedMemoryRow[] = reviewedRows.map((row) => ({
      id: asString(row["id"]),
      themeId: asString(row["theme_id"]),
      title: asString(row["title"]),
      status: asString(row["status"]),
      reliability: asString(row["reliability"]),
    }));

    allStates[conversationId] = {
      projectId: project.id,
      lastCheckedAt: nowIso,
      seenInstructionIds: currentPendingIds,
    };
    writeHookStateFile(statePath, allStates);

    if (newInstructions.length === 0 && reviewedMemories.length === 0) {
      return {};
    }

    const lines: string[] = [
      `[Kanban Gravity V2] Live UI update on "${project.name}" (projectId=${project.id}):`,
    ];

    if (newInstructions.length > 0) {
      const formatted = newInstructions
        .slice(0, 3)
        .map((inst) => {
          const scope = inst.taskId !== null ? ` on ${inst.taskId}` : "";
          return `${inst.id}${scope}: "${truncateSnippet(inst.content, 100)}"`;
        })
        .join("; ");
      lines.push(
        `- New human UI instructions (${newInstructions.length}) — acknowledge via instruction_acknowledge: ${formatted}`,
      );
    }

    if (reviewedMemories.length > 0) {
      const formatted = reviewedMemories
        .map(
          (mem) =>
            `${mem.id} [${mem.themeId}] (${mem.status === "rejected" ? "rejected" : "approved"}): "${truncateSnippet(mem.title, 80)}"`,
        )
        .join("; ");
      lines.push(`- Memory governance updates: ${formatted}`);
    }

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: lines.join("\n"),
          },
        },
      ],
    };
  } catch {
    return {};
  } finally {
    db.close();
  }
}

export function handleStopHook(
  input: StopHookInput,
  options: HookExecutionOptions,
): StopHookOutput {
  if (input.terminationReason !== "NO_TOOL_CALL") {
    return {};
  }
  if (input.continuationActive === true) {
    return {};
  }

  const conversationId = input.conversationId?.trim();
  if (conversationId === undefined || conversationId.length === 0) {
    return {};
  }

  const db = openReadOnlyDb(options.dbPath);
  if (db === null) {
    return {};
  }

  try {
    const openRunRow = db
      .prepare(
        `SELECT s.id AS session_id, s.project_id, r.id AS run_id, r.task_id
         FROM agent_sessions s
         JOIN execution_runs r
           ON r.project_id = s.project_id AND r.session_id = s.id
         WHERE s.external_conversation_id = ?
           AND s.status = 'active'
           AND r.status = 'running'
         ORDER BY r.last_activity_at DESC
         LIMIT 1`,
      )
      .get(conversationId) as Record<string, unknown> | undefined;

    if (openRunRow === undefined) {
      return {};
    }

    const sessionId = asString(openRunRow["session_id"]);
    const projectId = asString(openRunRow["project_id"]);
    const runId = asString(openRunRow["run_id"]);
    const taskId = asString(openRunRow["task_id"]);

    const cpCountRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM session_checkpoints
         WHERE project_id = ? AND run_id = ?`,
      )
      .get(projectId, runId) as Record<string, unknown> | undefined;

    const checkpointCount = Number(cpCountRow?.["cnt"] ?? 0);
    if (checkpointCount > 0) {
      return {};
    }

    return {
      decision: "continue",
      reason: `Kanban Gravity V2 handoff reminder: active session ${sessionId} (run ${runId} on task ${taskId}, projectId=${projectId}) has no saved checkpoint yet. Persist progress via session_checkpoint (and close with session_end if pausing or awaiting review) before stopping.`,
    };
  } catch {
    return {};
  } finally {
    db.close();
  }
}

export function handleHookEvent(
  input: KanbanHookInput,
  options: HookExecutionOptions,
): KanbanHookOutput {
  switch (input.hookEventName) {
    case "SessionStart":
      return handleSessionStartHook(input, options);
    case "PreInvocation":
      return handlePreInvocationHook(input, options);
    case "Stop":
      return handleStopHook(input, options);
    default:
      return {};
  }
}
