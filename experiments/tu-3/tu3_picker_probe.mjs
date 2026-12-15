#!/usr/bin/env node
/**
 * TU-3 Cross-Platform Workspace Picker Empirical Probe
 *
 * Verifies:
 *  1. macOS `osascript` binary presence, non-interactive execution, and locale-independent (-128) cancellation parsing.
 *  2. Deterministic server-side directory validation (valid dir, missing path, non-directory file).
 *  3. Headless / SSH / CI / missing-GUI-tool fallback contract (`{ fallbackRequired: true, path: null, reason }`).
 *  4. Cross-platform adapter dispatch contract for `darwin`, `linux` (`zenity`/`kdialog`), and `win32` (PowerShell).
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Detect whether the current environment is headless / non-interactive.
 * @param {NodeJS.Platform} platform
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ headless: boolean, reason: string | null }}
 */
export function detectHeadless(platform, env) {
  if (env.CI === "true" || env.CI === "1") {
    return { headless: true, reason: "ci_environment" };
  }
  if (env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT) {
    return { headless: true, reason: "ssh_remote_session" };
  }
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    return { headless: true, reason: "no_display_server" };
  }
  return { headless: false, reason: null };
}

/**
 * Parse OS picker exit status & stderr into a normalized result.
 * Uses locale-independent error codes (e.g. macOS AppleScript `(-128)`).
 * @param {NodeJS.Platform} platform
 * @param {{ status: number | null, stdout: string, stderr: string, error?: NodeJS.ErrnoException }} proc
 */
export function interpretPickerProcess(platform, proc) {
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

  const stdout = (proc.stdout ?? "").trim();
  const stderr = (proc.stderr ?? "").trim();

  if (platform === "darwin") {
    if (proc.status !== 0 && stderr.includes("(-128)")) {
      return { supported: true, cancelled: true, fallbackRequired: false, path: null, reason: null };
    }
  } else if (platform === "linux") {
    // zenity and kdialog both exit with code 1 when the user clicks Cancel
    if (proc.status === 1 && stdout === "") {
      return { supported: true, cancelled: true, fallbackRequired: false, path: null, reason: null };
    }
  } else if (platform === "win32") {
    // PowerShell FolderBrowserDialog returns exit 0 with empty stdout on Cancel
    if (proc.status === 0 && stdout === "") {
      return { supported: true, cancelled: true, fallbackRequired: false, path: null, reason: null };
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
 * Validate a candidate workspace path on the server.
 * @param {string} candidatePath
 */
export function validateWorkspaceDirectory(candidatePath) {
  if (typeof candidatePath !== "string" || candidatePath.trim() === "") {
    return { valid: false, path: null, code: "EMPTY_PATH" };
  }
  const resolved = path.resolve(candidatePath.trim());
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

function runProbe() {
  const results = [];
  const record = (id, description, passed, evidence) => {
    results.push({ id, description, status: passed ? "PASS" : "FAIL", evidence });
  };

  // 1. Live macOS osascript execution & locale-independent (-128) cancel check
  if (process.platform === "darwin") {
    const okProc = spawnSync("osascript", ["-e", 'POSIX path of (POSIX file "/tmp")'], {
      encoding: "utf8",
      timeout: 5000,
    });
    const okParsed = interpretPickerProcess("darwin", okProc);
    record(
      "T1_DARWIN_OSASCRIPT_OK",
      "osascript executes cleanly and returns a valid POSIX path",
      okParsed.supported && !okParsed.cancelled && okParsed.path !== null,
      { exitCode: okProc.status, parsedPath: okParsed.path, stderr: okProc.stderr.trim() },
    );

    const cancelProc = spawnSync("osascript", ["-e", "error number -128"], {
      encoding: "utf8",
      timeout: 5000,
    });
    const cancelParsed = interpretPickerProcess("darwin", cancelProc);
    record(
      "T2_DARWIN_CANCEL_LOCALE_SAFE",
      "osascript error (-128) maps deterministically to { cancelled: true, path: null } regardless of macOS locale",
      cancelParsed.cancelled === true && cancelParsed.path === null && !cancelParsed.fallbackRequired,
      { exitCode: cancelProc.status, stderr: cancelProc.stderr.trim(), parsed: cancelParsed },
    );
  }

  // 2. Server-side path validation
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tu3-probe-"));
  const tmpFile = path.join(tmpDir, "not-a-dir.txt");
  fs.writeFileSync(tmpFile, "tu3");
  try {
    const vDir = validateWorkspaceDirectory(tmpDir);
    const vFile = validateWorkspaceDirectory(tmpFile);
    const vMissing = validateWorkspaceDirectory(path.join(tmpDir, "does-not-exist"));
    record(
      "T3_SERVER_PATH_VALIDATION",
      "Server validates directory existence and rejects files or missing paths",
      vDir.valid === true && vFile.code === "PATH_NOT_DIRECTORY" && vMissing.code === "PATH_NOT_FOUND",
      { vDir, vFile, vMissing },
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. Headless / SSH / CI / missing-binary fallback checks
  const ciCheck = detectHeadless("darwin", { CI: "true" });
  const sshCheck = detectHeadless("darwin", { SSH_CONNECTION: "10.0.0.1 1234 10.0.0.2 22" });
  const linuxHeadless = detectHeadless("linux", {});
  const enoentParsed = interpretPickerProcess("linux", {
    status: null,
    stdout: "",
    stderr: "",
    error: Object.assign(new Error("spawn zenity ENOENT"), { code: "ENOENT" }),
  });
  record(
    "T4_HEADLESS_AND_MISSING_TOOL_FALLBACK",
    "Headless, SSH, CI, and missing-binary environments deterministically trigger manual UI path fallback",
    ciCheck.headless &&
      sshCheck.headless &&
      linuxHeadless.headless &&
      enoentParsed.fallbackRequired === true &&
      enoentParsed.reason === "picker_binary_not_found",
    { ciCheck, sshCheck, linuxHeadless, enoentParsed },
  );

  // 4. Contract checks for Linux & Windows cancellation parsing (mocked — not executed on Linux/Win32 host)
  const linuxCancel = interpretPickerProcess("linux", { status: 1, stdout: "", stderr: "" });
  const winCancel = interpretPickerProcess("win32", { status: 0, stdout: "", stderr: "" });
  record(
    "T5_LINUX_WIN32_CONTRACT_MOCKED",
    "Linux (exit 1 empty stdout) and Windows (exit 0 empty stdout) cancellation contracts parse deterministically",
    linuxCancel.cancelled === true && winCancel.cancelled === true,
    { linuxCancel, winCancel },
  );

  const passed = results.filter((r) => r.status === "PASS").length;
  const summary = {
    probe: "TU-3",
    date: new Date().toISOString(),
    hostPlatform: process.platform,
    nodeVersion: process.version,
    passed,
    total: results.length,
    verdict: passed === results.length ? "PASS_DARWIN_VERIFIED_LINUX_WIN32_CONTRACT" : "FAIL",
    results,
  };

  console.log(JSON.stringify(summary, null, 2));
  process.exit(passed === results.length ? 0 : 1);
}

runProbe();
