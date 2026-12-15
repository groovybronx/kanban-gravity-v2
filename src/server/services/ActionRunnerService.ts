import { spawn, type ChildProcess } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import {
  ArchivedProjectError,
  NotFoundError,
  ValidationError,
} from "../../shared/errors.js";
import type { SqliteTransactionManager } from "../storage/SqliteTransactionManager.js";
import { ProjectRepository } from "../storage/repositories/ProjectRepository.js";
import { TaskRepository } from "../storage/repositories/TaskRepository.js";
import { WorkflowRepository } from "../storage/repositories/WorkflowRepository.js";
import type {
  AuthorizationService,
  CallerPrincipal,
} from "./AuthorizationService.js";
import type { TimelineService } from "./TimelineService.js";

/**
 * Strict environment variable allowlist preserved from V1 actionRunner.ts.
 * Prevents secret environment variables (API keys, cloud tokens, host secrets)
 * from leaking into spawned shell processes.
 */
export const SAFE_ENV_KEYS: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TMP",
  "TEMP",
  "TZ",
  "NODE_ENV",
  "CI",
  "COLORTERM",
  "NO_COLOR",
  "FORCE_COLOR",
  "EDITOR",
  "VISUAL",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "WINDIR",
  "USERPROFILE",
]);

/** 64 KiB output cap per stream (UTF-8 safe truncation). */
export const MAX_SHELL_OUTPUT_BYTES = 65_536;
export const DEFAULT_SHELL_TIMEOUT_MS = 30_000;
export const MIN_SHELL_TIMEOUT_MS = 100;
export const MAX_SHELL_TIMEOUT_MS = 300_000;
const SIGKILL_GRACE_MS = 250;
/** Extra bound after SIGKILL escalation before timeout settlement is forced. */
const TIMEOUT_SETTLE_GRACE_MS = 1_000;

export interface TruncatedUtf8Result {
  readonly text: string;
  readonly byteLength: number;
  readonly truncated: boolean;
}

export interface RunTaskColumnShellActionInput {
  readonly projectId: string;
  readonly taskId: string;
  readonly caller: CallerPrincipal;
  /** Optional untrusted caller claims forwarded to AuthorizationService (never trusted). */
  readonly claimedActorType?: string;
  readonly claimedVisibility?: ReadonlyArray<string>;
  readonly timeoutMs?: number;
}

export interface ShellActionRunResult {
  readonly ok: boolean;
  readonly projectId: string;
  readonly taskId: string;
  readonly columnId: string;
  readonly workspacePath: string;
  readonly command: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly timelineEventId: string;
}

/**
 * Builds a sanitized environment object containing ONLY allowlisted keys.
 */
export function buildSafeEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const safeEnv: Record<string, string> = {};
  for (const key of SAFE_ENV_KEYS) {
    const value = sourceEnv[key];
    if (typeof value === "string") {
      safeEnv[key] = value;
    }
  }
  return safeEnv;
}

/**
 * Truncates a Buffer or string to at most `maxBytes` UTF-8 bytes without
 * splitting a multi-byte UTF-8 codepoint (never emits trailing U+FFFD).
 */
export function truncateUtf8ToByteLimit(
  input: Buffer | string,
  maxBytes: number = MAX_SHELL_OUTPUT_BYTES,
): TruncatedUtf8Result {
  // Decode first so malformed input is normalized to valid UTF-8 (replacement
  // characters). The byte cap then applies to the encoded size of the text we
  // actually return, so reported byte counts match the returned text.
  const text = typeof input === "string" ? input : input.toString("utf8");
  const encoded = Buffer.from(text, "utf8");
  if (maxBytes <= 0) {
    return {
      text: "",
      byteLength: 0,
      truncated: encoded.byteLength > 0,
    };
  }
  if (encoded.byteLength <= maxBytes) {
    return {
      text,
      byteLength: encoded.byteLength,
      truncated: false,
    };
  }

  let end = maxBytes;
  // If the first dropped byte is a UTF-8 continuation byte (10xxxxxx), we sliced
  // inside a multi-byte sequence: walk back past all continuation bytes and the
  // sequence's lead byte so the truncated slice ends on a complete codepoint.
  if ((encoded[end]! & 0xc0) === 0x80) {
    while (end > 0 && (encoded[end - 1]! & 0xc0) === 0x80) {
      end -= 1;
    }
    if (end > 0) {
      end -= 1;
    }
  }

  const sliced = encoded.subarray(0, end);
  return {
    text: sliced.toString("utf8"),
    byteLength: sliced.byteLength,
    truncated: true,
  };
}

/**
 * Escapes a value as a single-quoted POSIX shell literal so interpolated
 * task/project metadata cannot inject arbitrary shell commands.
 */
function shellEscapePosix(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Renders `{{placeholder}}` variables in a column shell_command template
 * using shell-safe quoting for all known metadata keys.
 */
export function renderShellCommandTemplate(
  template: string,
  vars: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      return shellEscapePosix(vars[key]!);
    }
    return match;
  });
}

function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) {
    return;
  }
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Fall through to direct child kill if process group already exited or EPERM.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Process already exited.
  }
}

interface BoundedShellResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: TruncatedUtf8Result;
  readonly stderr: TruncatedUtf8Result;
}

interface BoundedCapture {
  readonly chunks: Buffer[];
  totalCapturedBytes: number;
  truncated: boolean;
}

function appendBoundedChunk(
  capture: BoundedCapture,
  chunk: Buffer,
  maxBytes: number,
): void {
  if (capture.truncated) {
    return;
  }
  const remaining = maxBytes + 4 - capture.totalCapturedBytes;
  if (chunk.byteLength <= remaining) {
    capture.chunks.push(chunk);
    capture.totalCapturedBytes += chunk.byteLength;
    if (capture.totalCapturedBytes > maxBytes) {
      capture.truncated = true;
    }
  } else {
    if (remaining > 0) {
      capture.chunks.push(chunk.subarray(0, remaining));
      capture.totalCapturedBytes += remaining;
    }
    capture.truncated = true;
  }
}

/**
 * Hardened shell action execution boundary (V2_TARGET_ARCHITECTURE.md §5 & §6).
 *
 * - Strictly gated behind `AuthorizationService.assertAuthorized("shell_action_execute")`.
 *   In M3, privileged human channels are fail-closed by design (`TU-1`/`POD-09`),
 *   so no model-accessible path can ever reach shell execution.
 * - Enforces workspace directory existence, `SAFE_ENV_KEYS` allowlist, bounded timeout,
 *   POSIX process-group termination (`SIGTERM` → `SIGKILL`), UTF-8 safe 64 KiB output
 *   caps, audit timeline recording, and zero automatic retries.
 * - Never mutates `Task.columnId`.
 */
export class ActionRunnerService {
  private readonly txManager: SqliteTransactionManager;
  private readonly authorizationService: AuthorizationService;
  private readonly timelineService: TimelineService;
  private readonly projectRepo: ProjectRepository;
  private readonly taskRepo: TaskRepository;
  private readonly workflowRepo: WorkflowRepository;
  private readonly processEnv: NodeJS.ProcessEnv;

  public constructor(
    txManager: SqliteTransactionManager,
    authorizationService: AuthorizationService,
    timelineService: TimelineService,
    options?: {
      readonly projectRepo?: ProjectRepository;
      readonly taskRepo?: TaskRepository;
      readonly workflowRepo?: WorkflowRepository;
      readonly processEnv?: NodeJS.ProcessEnv;
    },
  ) {
    this.txManager = txManager;
    this.authorizationService = authorizationService;
    this.timelineService = timelineService;
    this.projectRepo = options?.projectRepo ?? new ProjectRepository();
    this.taskRepo = options?.taskRepo ?? new TaskRepository();
    this.workflowRepo = options?.workflowRepo ?? new WorkflowRepository();
    this.processEnv = options?.processEnv ?? process.env;
  }

  public async runTaskColumnShellAction(
    input: RunTaskColumnShellActionInput,
  ): Promise<ShellActionRunResult> {
    // 1. Server-side authorization gate BEFORE touching filesystem or spawning anything.
    this.authorizationService.assertAuthorized({
      projectId: input.projectId,
      caller: input.caller,
      operation: "shell_action_execute",
      resourceType: "task",
      resourceId: input.taskId,
      claimedActorType: input.claimedActorType,
      claimedVisibility: input.claimedVisibility,
    });

    // 2. Load project, task, and workflow column in a read transaction.
    const { project, task, column } = this.txManager.runReadOnly((db) => {
      const proj = this.projectRepo.findById(db, input.projectId);
      if (proj === null) {
        throw new NotFoundError(`Project "${input.projectId}" not found.`, {
          projectId: input.projectId,
        });
      }
      if (proj.archivedAt !== null) {
        throw new ArchivedProjectError(proj.id);
      }

      const t = this.taskRepo.findById(db, input.projectId, input.taskId);
      if (t === null) {
        throw new NotFoundError(`Task "${input.taskId}" not found.`, {
          projectId: input.projectId,
          taskId: input.taskId,
        });
      }
      if (t.archivedAt !== null) {
        throw new ValidationError(
          `Task "${input.taskId}" is archived and cannot run shell actions.`,
          {
            projectId: input.projectId,
            taskId: input.taskId,
          },
        );
      }

      const col = this.workflowRepo.findById(db, input.projectId, t.columnId);
      if (col === null) {
        throw new NotFoundError(`Workflow column "${t.columnId}" not found.`, {
          projectId: input.projectId,
          columnId: t.columnId,
        });
      }

      return { project: proj, task: t, column: col };
    });

    if (column.action === null || column.action.type !== "shell_command") {
      throw new ValidationError(
        `Workflow column "${column.title}" does not define a shell_command action.`,
        {
          projectId: project.id,
          taskId: task.id,
          columnId: column.id,
        },
      );
    }

    if (
      project.workspacePath === null ||
      project.workspacePath.trim().length === 0
    ) {
      throw new ValidationError(
        `Project "${project.name}" has no workspacePath configured for shell execution.`,
        {
          projectId: project.id,
          taskId: task.id,
        },
      );
    }

    let resolvedWorkspacePath: string;
    try {
      resolvedWorkspacePath = realpathSync(project.workspacePath);
      const stats = statSync(resolvedWorkspacePath);
      if (!stats.isDirectory()) {
        throw new ValidationError(
          `Project workspacePath "${project.workspacePath}" is not a directory.`,
          { projectId: project.id },
        );
      }
    } catch (error) {
      if (error instanceof ValidationError) {
        throw error;
      }
      throw new ValidationError(
        `Project workspacePath "${project.workspacePath}" is not accessible.`,
        { projectId: project.id },
      );
    }

    const rawTimeoutMs =
      input.timeoutMs ?? column.action.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS;
    if (
      !Number.isInteger(rawTimeoutMs) ||
      rawTimeoutMs < MIN_SHELL_TIMEOUT_MS ||
      rawTimeoutMs > MAX_SHELL_TIMEOUT_MS
    ) {
      throw new ValidationError(
        `timeoutMs must be an integer between ${MIN_SHELL_TIMEOUT_MS} and ${MAX_SHELL_TIMEOUT_MS}.`,
        { timeoutMs: rawTimeoutMs },
      );
    }

    // Shell-quoting of metadata is only validated for POSIX `sh`. Fail closed on
    // Windows until a separately validated cmd.exe execution path exists.
    if (process.platform === "win32") {
      throw new ValidationError(
        "Shell actions are not supported on Windows.",
        { projectId: project.id, taskId: task.id },
      );
    }

    const renderedCommand = renderShellCommandTemplate(column.action.command, {
      taskId: task.id,
      taskKey: task.id,
      taskTitle: task.title,
      columnId: column.id,
      columnTitle: column.title,
      projectId: project.id,
      projectName: project.name,
      workspacePath: resolvedWorkspacePath,
    });

    // 3. Execute in isolated process group with allowlisted env, timeout, and 64 KiB cap.
    const startedAtMs = Date.now();
    const actorId =
      input.caller.kind === "verified_human"
        ? input.caller.humanId
        : input.caller.agentId;

    let execResult: BoundedShellResult;
    try {
      execResult = await this.spawnBoundedShell(
        renderedCommand,
        resolvedWorkspacePath,
        rawTimeoutMs,
      );
    } catch (error) {
      // Authorized attempt that failed to launch: still leave a shell audit record.
      const launchMessage =
        error instanceof Error ? error.message : "unknown launch error";
      await this.timelineService.record({
        projectId: project.id,
        category: "shell",
        eventType: "shell_action_failed",
        significance: "audit",
        actorType: "human",
        actorId,
        summary: `Shell action could not be launched for ${task.id} in column "${column.title}"`,
        entityType: "task",
        entityId: task.id,
        payload: {
          columnId: column.id,
          taskId: task.id,
          launchError: launchMessage,
        },
      });
      throw error;
    }
    const durationMs = Math.max(0, Date.now() - startedAtMs);

    const ok = !execResult.timedOut && execResult.exitCode === 0;

    // 4. Record shell audit event in TimelineService (never mutating Task.columnId).
    const timelineEvent = await this.timelineService.record({
      projectId: project.id,
      category: "shell",
      eventType: ok
        ? "shell_action_succeeded"
        : execResult.timedOut
          ? "shell_action_timed_out"
          : "shell_action_failed",
      significance: "audit",
      actorType: "human",
      actorId,
      summary: ok
        ? `Shell action succeeded for ${task.id} in column "${column.title}" (${durationMs} ms)`
        : execResult.timedOut
          ? `Shell action timed out for ${task.id} in column "${column.title}" after ${rawTimeoutMs} ms`
          : `Shell action failed for ${task.id} in column "${column.title}" (exit=${String(execResult.exitCode)}, signal=${String(execResult.signal)})`,
      entityType: "task",
      entityId: task.id,
      payload: {
        columnId: column.id,
        taskId: task.id,
        exitCode: execResult.exitCode,
        signal: execResult.signal,
        timedOut: execResult.timedOut,
        durationMs,
        stdoutBytes: execResult.stdout.byteLength,
        stderrBytes: execResult.stderr.byteLength,
        stdoutTruncated: execResult.stdout.truncated,
        stderrTruncated: execResult.stderr.truncated,
        truncatedOutput:
          execResult.stdout.truncated || execResult.stderr.truncated,
      },
    });

    return {
      ok,
      projectId: project.id,
      taskId: task.id,
      columnId: column.id,
      workspacePath: resolvedWorkspacePath,
      command: renderedCommand,
      exitCode: execResult.exitCode,
      signal: execResult.signal,
      timedOut: execResult.timedOut,
      durationMs,
      stdout: execResult.stdout.text,
      stderr: execResult.stderr.text,
      stdoutBytes: execResult.stdout.byteLength,
      stderrBytes: execResult.stderr.byteLength,
      stdoutTruncated: execResult.stdout.truncated,
      stderrTruncated: execResult.stderr.truncated,
      timelineEventId: timelineEvent.id,
    };
  }

  private spawnBoundedShell(
    command: string,
    cwd: string,
    timeoutMs: number,
  ): Promise<BoundedShellResult> {
    return new Promise((resolve, reject) => {
      const shellBin =
        process.platform === "win32"
          ? (process.env.ComSpec ?? "cmd.exe")
          : "/bin/sh";
      const shellArgs =
        process.platform === "win32"
          ? ["/d", "/s", "/c", command]
          : ["-c", command];

      const child = spawn(shellBin, shellArgs, {
        cwd,
        env: buildSafeEnv(this.processEnv),
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });

      const stdoutCapture: BoundedCapture = {
        chunks: [],
        totalCapturedBytes: 0,
        truncated: false,
      };
      const stderrCapture: BoundedCapture = {
        chunks: [],
        totalCapturedBytes: 0,
        truncated: false,
      };

      let timedOut = false;
      let settled = false;
      let sigkillTimer: NodeJS.Timeout | null = null;
      let deadlineTimer: NodeJS.Timeout | null = null;

      const clearTimers = (): void => {
        clearTimeout(timeoutTimer);
        if (sigkillTimer !== null) {
          clearTimeout(sigkillTimer);
          sigkillTimer = null;
        }
        if (deadlineTimer !== null) {
          clearTimeout(deadlineTimer);
          deadlineTimer = null;
        }
      };

      const buildStream = (
        capture: BoundedCapture,
      ): TruncatedUtf8Result => {
        const raw = Buffer.concat(capture.chunks);
        const res = truncateUtf8ToByteLimit(raw, MAX_SHELL_OUTPUT_BYTES);
        return {
          text: res.text,
          byteLength: res.byteLength,
          truncated: capture.truncated || res.truncated,
        };
      };

      const settleWith = (
        exitCode: number | null,
        signal: NodeJS.Signals | null,
      ): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimers();
        resolve({
          exitCode,
          signal,
          timedOut,
          stdout: buildStream(stdoutCapture),
          stderr: buildStream(stderrCapture),
        });
      };

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child, "SIGTERM");
        sigkillTimer = setTimeout(() => {
          killProcessGroup(child, "SIGKILL");
        }, SIGKILL_GRACE_MS);
        sigkillTimer.unref();
        // Hard settlement deadline: if the shell's pipes are still held open by
        // a descendant that escaped the group, stop capture and settle anyway.
        deadlineTimer = setTimeout(() => {
          killProcessGroup(child, "SIGKILL");
          child.stdout?.destroy();
          child.stderr?.destroy();
          settleWith(child.exitCode, child.signalCode);
        }, SIGKILL_GRACE_MS + TIMEOUT_SETTLE_GRACE_MS);
      }, timeoutMs);
      timeoutTimer.unref();

      child.stdout?.on("data", (chunk: Buffer) => {
        appendBoundedChunk(stdoutCapture, chunk, MAX_SHELL_OUTPUT_BYTES);
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        appendBoundedChunk(stderrCapture, chunk, MAX_SHELL_OUTPUT_BYTES);
      });

      child.on("error", (err) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimers();
        reject(err);
      });

      child.on("close", (code, signal) => {
        if (settled) {
          return;
        }
        if (timedOut) {
          // The shell exited, but descendants in its process group may survive
          // SIGTERM. Escalate to SIGKILL on the group before reporting timeout.
          killProcessGroup(child, "SIGKILL");
        }
        settleWith(code, signal);
      });
    });
  }
}
