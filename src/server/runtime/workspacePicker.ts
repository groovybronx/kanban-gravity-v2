import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface WorkspacePickResult {
  readonly supported: boolean;
  readonly cancelled: boolean;
  readonly fallbackRequired: boolean;
  readonly path: string | null;
  readonly reason: string | null;
}

export interface WorkspaceDirectoryValidationResult {
  readonly valid: boolean;
  readonly path: string | null;
  readonly code: "EMPTY_PATH" | "PATH_NOT_FOUND" | "PATH_NOT_DIRECTORY" | null;
}

export interface HeadlessDetectionResult {
  readonly headless: boolean;
  readonly reason: string | null;
}

export interface PickerProcessOutcome {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: NodeJS.ErrnoException;
}

export type PickerProcessRunner = (
  command: string,
  args: ReadonlyArray<string>,
) => Promise<PickerProcessOutcome>;

export interface PickWorkspaceOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly prompt?: string;
  readonly runner?: PickerProcessRunner;
}

const DEFAULT_PICKER_TIMEOUT_MS = 120_000;

/**
 * Detect whether the current environment is headless / non-interactive.
 * Mirrors the empirically verified TU-3 contract.
 */
export function detectHeadless(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): HeadlessDetectionResult {
  if (env["CI"] === "true" || env["CI"] === "1") {
    return { headless: true, reason: "ci_environment" };
  }
  if (env["SSH_CONNECTION"] || env["SSH_TTY"] || env["SSH_CLIENT"]) {
    return { headless: true, reason: "ssh_remote_session" };
  }
  if (platform === "linux" && !env["DISPLAY"] && !env["WAYLAND_DISPLAY"]) {
    return { headless: true, reason: "no_display_server" };
  }
  return { headless: false, reason: null };
}

/**
 * Interpret an OS picker process outcome into a normalized WorkspacePickResult.
 * Uses locale-independent exit/error codes (e.g. macOS AppleScript `(-128)`).
 * Never throws on user cancellation or missing binaries.
 */
export function interpretPickerProcess(
  platform: NodeJS.Platform,
  proc: PickerProcessOutcome,
): WorkspacePickResult {
  if (proc.error) {
    if (proc.error.code === "ENOENT") {
      return {
        supported: false,
        cancelled: false,
        fallbackRequired: true,
        path: null,
        reason: "picker_binary_not_found",
      };
    }
    return {
      supported: false,
      cancelled: false,
      fallbackRequired: true,
      path: null,
      reason: `spawn_error:${proc.error.code ?? "unknown"}`,
    };
  }

  const stdout = proc.stdout.replace(/(?:\r?\n)+$/, "");
  const stderr = proc.stderr.trim();

  if (platform === "darwin") {
    if (proc.status !== 0 && stderr.includes("(-128)")) {
      return {
        supported: true,
        cancelled: true,
        fallbackRequired: false,
        path: null,
        reason: null,
      };
    }
  } else if (platform === "linux") {
    if (proc.status === 1 && stdout === "" && stderr === "") {
      return {
        supported: true,
        cancelled: true,
        fallbackRequired: false,
        path: null,
        reason: null,
      };
    }
  } else if (platform === "win32") {
    if (proc.status === 0 && stdout === "") {
      return {
        supported: true,
        cancelled: true,
        fallbackRequired: false,
        path: null,
        reason: null,
      };
    }
  }

  if (proc.status !== 0 || stdout === "") {
    return {
      supported: false,
      cancelled: false,
      fallbackRequired: true,
      path: null,
      reason: `picker_failed:exit_${proc.status ?? "null"}`,
    };
  }

  return {
    supported: true,
    cancelled: false,
    fallbackRequired: false,
    path: path.resolve(stdout),
    reason: null,
  };
}

/**
 * Deterministic server-side directory validation.
 */
export function validateWorkspaceDirectory(
  candidatePath: string,
): WorkspaceDirectoryValidationResult {
  if (candidatePath.trim() === "") {
    return { valid: false, path: null, code: "EMPTY_PATH" };
  }
  const resolved = path.resolve(candidatePath);
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return { valid: false, path: resolved, code: "PATH_NOT_DIRECTORY" };
    }
    return { valid: true, path: resolved, code: null };
  } catch {
    return { valid: false, path: resolved, code: "PATH_NOT_FOUND" };
  }
}

function defaultProcessRunner(
  command: string,
  args: ReadonlyArray<string>,
): Promise<PickerProcessOutcome> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      {
        encoding: "utf8",
        timeout: DEFAULT_PICKER_TIMEOUT_MS,
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({
            status: 0,
            stdout: stdout ?? "",
            stderr: stderr ?? "",
          });
          return;
        }
        const execErr = err as NodeJS.ErrnoException & {
          code?: string | number;
        };
        if (typeof execErr.code === "string") {
          resolve({
            status: null,
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            error: execErr,
          });
          return;
        }
        resolve({
          status: typeof execErr.code === "number" ? execErr.code : 1,
          stdout: stdout ?? "",
          stderr: stderr ?? "",
        });
      },
    );
  });
}

function escapeAppleScriptString(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function escapePowerShellSingleQuoted(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/['\u2018\u2019\u201A\u201B]/g, "''");
}

/**
 * Cross-platform native workspace directory picker with deterministic headless
 * and missing-binary fallback (TU-3 contract).
 */
export async function pickWorkspaceDirectory(
  options?: PickWorkspaceOptions,
): Promise<WorkspacePickResult> {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const prompt = options?.prompt ?? "Select Workspace";
  const runner = options?.runner ?? defaultProcessRunner;

  const headless = detectHeadless(platform, env);
  if (headless.headless) {
    return {
      supported: false,
      cancelled: false,
      fallbackRequired: true,
      path: null,
      reason: headless.reason,
    };
  }

  if (platform === "darwin") {
    const safePrompt = escapeAppleScriptString(prompt);
    const proc = await runner("osascript", [
      "-e",
      `POSIX path of (choose folder with prompt "${safePrompt}")`,
    ]);
    return interpretPickerProcess(platform, proc);
  }

  if (platform === "linux") {
    const zenityProc = await runner("zenity", [
      "--file-selection",
      "--directory",
      `--title=${prompt}`,
    ]);
    if (zenityProc.error?.code === "ENOENT") {
      const kdialogProc = await runner("kdialog", [
        "--getexistingdirectory",
        "--title",
        prompt,
      ]);
      return interpretPickerProcess(platform, kdialogProc);
    }
    return interpretPickerProcess(platform, zenityProc);
  }

  if (platform === "win32") {
    const safePrompt = escapePowerShellSingleQuoted(prompt);
    const script = [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
      `$dialog.Description = '${safePrompt}'`,
      "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }",
    ].join("; ");
    const proc = await runner("powershell", [
      "-NoProfile",
      "-STA",
      "-Command",
      script,
    ]);
    return interpretPickerProcess(platform, proc);
  }

  return {
    supported: false,
    cancelled: false,
    fallbackRequired: true,
    path: null,
    reason: "unsupported_platform",
  };
}
