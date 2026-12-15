import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export type ProcessIdentityProbeResult =
  | {
      readonly status: "alive";
      readonly pid: number;
      readonly startIdentity: string;
      readonly platform: string;
    }
  | {
      readonly status: "dead";
      readonly pid: number;
      readonly platform: string;
    }
  | {
      readonly status: "unknown";
      readonly pid: number;
      readonly platform: string;
      readonly reason: string;
    };

export type OwnerLivenessVerdict =
  | {
      readonly verdict: "alive_matching_owner";
      readonly pid: number;
      readonly observedStartIdentity: string;
    }
  | {
      readonly verdict: "dead_process_exited";
      readonly pid: number;
    }
  | {
      readonly verdict: "dead_pid_reused";
      readonly pid: number;
      readonly expectedStartIdentity: string;
      readonly observedStartIdentity: string;
    }
  | {
      readonly verdict: "indeterminate_fail_closed";
      readonly pid: number;
      readonly reason: string;
    };

export type SignalZeroOutcome = "alive" | "esrch" | "eperm";

export type AdapterCommandResult =
  | { readonly ok: true; readonly output: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface ProcessIdentityAdapter {
  readonly platform: NodeJS.Platform;
  signalZero(pid: number): SignalZeroOutcome;
  readLinuxProcStat(pid: number): AdapterCommandResult;
  runDarwinPsLstart(pid: number): AdapterCommandResult;
}

const DARWIN_LSTART_PATTERN =
  /^[A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4}$/;

const LINUX_STARTTIME_TICKS_PATTERN = /^\d+$/;

export function parseLinuxProcStatStartTime(
  statContent: string,
): string | null {
  const closeParenIndex = statContent.lastIndexOf(")");
  if (closeParenIndex === -1) {
    return null;
  }

  const remainder = statContent.slice(closeParenIndex + 1).trim();
  if (remainder.length === 0) {
    return null;
  }

  // In /proc/<pid>/stat, field 3 (state) is index 0 after the closing ')' of field 2 (comm).
  // Field 22 (starttime in clock ticks since boot) is therefore at index 19.
  const fields = remainder.split(/\s+/);
  const startTimeTicks = fields[19];
  if (
    startTimeTicks === undefined ||
    !LINUX_STARTTIME_TICKS_PATTERN.test(startTimeTicks)
  ) {
    return null;
  }

  return `linux-proc-starttime:${startTimeTicks}`;
}

export function parseDarwinPsLstart(stdout: string): string | null {
  const normalized = stdout.trim().replace(/\s+/g, " ");
  if (normalized.length === 0 || !DARWIN_LSTART_PATTERN.test(normalized)) {
    return null;
  }

  return `darwin-ps-lstart:${normalized}`;
}

function getNodeErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { readonly code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) {
      return code;
    }
  }
  return "UNKNOWN_ERROR";
}

function getNodeErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function createNodeProcessIdentityAdapter(): ProcessIdentityAdapter {
  return {
    platform: process.platform,
    signalZero(pid: number): SignalZeroOutcome {
      try {
        process.kill(pid, 0);
        return "alive";
      } catch (error) {
        const code = getNodeErrorCode(error);
        if (code === "ESRCH") {
          return "esrch";
        }
        if (code === "EPERM") {
          return "eperm";
        }
        return "eperm";
      }
    },
    readLinuxProcStat(pid: number): AdapterCommandResult {
      try {
        const content = readFileSync(`/proc/${pid}/stat`, "utf8");
        return { ok: true, output: content };
      } catch (error) {
        return {
          ok: false,
          code: getNodeErrorCode(error),
          message: getNodeErrorMessage(error),
        };
      }
    },
    runDarwinPsLstart(pid: number): AdapterCommandResult {
      try {
        const stdout = execFileSync(
          "/bin/ps",
          ["-o", "lstart=", "-p", String(pid)],
          {
            encoding: "utf8",
            env: {
              LC_ALL: "C",
              PATH: "/bin:/usr/bin",
            },
            timeout: 2000,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        return { ok: true, output: stdout };
      } catch (error) {
        return {
          ok: false,
          code: getNodeErrorCode(error),
          message: getNodeErrorMessage(error),
        };
      }
    },
  };
}

const defaultAdapter = createNodeProcessIdentityAdapter();

export function probeProcessIdentity(
  pid: number,
  adapter: ProcessIdentityAdapter = defaultAdapter,
): ProcessIdentityProbeResult {
  const { platform } = adapter;

  if (!Number.isInteger(pid) || pid <= 0) {
    return {
      status: "unknown",
      pid,
      platform,
      reason: "invalid_pid",
    };
  }

  if (platform === "linux") {
    const statResult = adapter.readLinuxProcStat(pid);
    if (!statResult.ok) {
      if (statResult.code === "ENOENT" || statResult.code === "ESRCH") {
        if (adapter.signalZero(pid) === "esrch") {
          return { status: "dead", pid, platform };
        }
        return {
          status: "unknown",
          pid,
          platform,
          reason: `proc_stat_missing_but_signal_not_esrch:${statResult.code}`,
        };
      }

      return {
        status: "unknown",
        pid,
        platform,
        reason: `proc_stat_read_failed:${statResult.code}`,
      };
    }

    const startIdentity = parseLinuxProcStatStartTime(statResult.output);
    if (startIdentity === null) {
      return {
        status: "unknown",
        pid,
        platform,
        reason: "proc_stat_unparseable_starttime",
      };
    }

    return {
      status: "alive",
      pid,
      startIdentity,
      platform,
    };
  }

  if (platform === "darwin") {
    const preSignal = adapter.signalZero(pid);
    if (preSignal === "esrch") {
      return { status: "dead", pid, platform };
    }

    const psResult = adapter.runDarwinPsLstart(pid);
    if (!psResult.ok) {
      // Only declare dead if the kernel confirms ESRCH after ps failed.
      if (adapter.signalZero(pid) === "esrch") {
        return { status: "dead", pid, platform };
      }

      return {
        status: "unknown",
        pid,
        platform,
        reason: `darwin_ps_failed:${psResult.code}`,
      };
    }

    const startIdentity = parseDarwinPsLstart(psResult.output);
    if (startIdentity === null) {
      if (adapter.signalZero(pid) === "esrch") {
        return { status: "dead", pid, platform };
      }

      return {
        status: "unknown",
        pid,
        platform,
        reason: "darwin_ps_unparseable_lstart",
      };
    }

    return {
      status: "alive",
      pid,
      startIdentity,
      platform,
    };
  }

  return {
    status: "unknown",
    pid,
    platform,
    reason: `unsupported_platform_process_start_identity:${platform}`,
  };
}

export function captureCurrentProcessIdentity(
  adapter: ProcessIdentityAdapter = defaultAdapter,
): ProcessIdentityProbeResult {
  return probeProcessIdentity(process.pid, adapter);
}

export function verifyProcessOwnerLiveness(
  expectedPid: number,
  expectedStartIdentity: string | null | undefined,
  adapter: ProcessIdentityAdapter = defaultAdapter,
): OwnerLivenessVerdict {
  if (!Number.isInteger(expectedPid) || expectedPid <= 0) {
    return {
      verdict: "indeterminate_fail_closed",
      pid: expectedPid,
      reason: "invalid_pid",
    };
  }

  const normalizedExpected = expectedStartIdentity?.trim() ?? "";
  if (normalizedExpected.length === 0) {
    return {
      verdict: "indeterminate_fail_closed",
      pid: expectedPid,
      reason: "missing_expected_process_start_identity",
    };
  }

  const probe = probeProcessIdentity(expectedPid, adapter);
  if (probe.status === "dead") {
    return {
      verdict: "dead_process_exited",
      pid: expectedPid,
    };
  }

  if (probe.status === "unknown") {
    return {
      verdict: "indeterminate_fail_closed",
      pid: expectedPid,
      reason: probe.reason,
    };
  }

  if (probe.startIdentity === normalizedExpected) {
    return {
      verdict: "alive_matching_owner",
      pid: expectedPid,
      observedStartIdentity: probe.startIdentity,
    };
  }

  return {
    verdict: "dead_pid_reused",
    pid: expectedPid,
    expectedStartIdentity: normalizedExpected,
    observedStartIdentity: probe.startIdentity,
  };
}

export function canRecoverOwnedRun(verdict: OwnerLivenessVerdict): boolean {
  return (
    verdict.verdict === "dead_process_exited" ||
    verdict.verdict === "dead_pid_reused"
  );
}
