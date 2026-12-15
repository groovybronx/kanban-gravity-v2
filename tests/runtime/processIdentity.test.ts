import { describe, expect, it } from "vitest";
import {
  canRecoverOwnedRun,
  parseDarwinPsLstart,
  parseLinuxProcStatStartTime,
  probeProcessIdentity,
  verifyProcessOwnerLiveness,
  type AdapterCommandResult,
  type ProcessIdentityAdapter,
  type SignalZeroOutcome,
} from "../../src/server/runtime/processIdentity.js";

function createMockAdapter(overrides: {
  platform?: NodeJS.Platform;
  signalZero?: (pid: number) => SignalZeroOutcome;
  readLinuxProcStat?: (pid: number) => AdapterCommandResult;
  runDarwinPsLstart?: (pid: number) => AdapterCommandResult;
}): ProcessIdentityAdapter {
  return {
    platform: overrides.platform ?? "darwin",
    signalZero: overrides.signalZero ?? (() => "alive"),
    readLinuxProcStat:
      overrides.readLinuxProcStat ??
      (() => ({ ok: false, code: "ENOENT", message: "not found" })),
    runDarwinPsLstart:
      overrides.runDarwinPsLstart ??
      (() => ({ ok: false, code: "EPERM", message: "not allowed" })),
  };
}

describe("ProcessIdentity — TU-2 D5 OS process-start identity & fail-closed liveness", () => {
  describe("parsers", () => {
    it("parses Linux /proc/<pid>/stat starttime even when comm contains spaces and parentheses", () => {
      // Fields after ')': 3(S) 4..21(18 ints) 22(starttime=987654321) 23(vsize)
      const statLine =
        "4242 (node (worker 1)) S 1 4242 4242 0 -1 4194304 100 0 0 0 10 5 0 0 20 0 4 0 987654321 123456 500";
      expect(parseLinuxProcStatStartTime(statLine)).toBe(
        "linux-proc-starttime:987654321",
      );
    });

    it("rejects malformed Linux /proc/<pid>/stat payloads", () => {
      expect(parseLinuxProcStatStartTime("4242 node S 1 2 3")).toBeNull();
      expect(parseLinuxProcStatStartTime("4242 (node) S 1 2 3")).toBeNull();
      expect(
        parseLinuxProcStatStartTime(
          "4242 (node) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 notanumber",
        ),
      ).toBeNull();
    });

    it("parses macOS LC_ALL=C ps -o lstart= output", () => {
      expect(parseDarwinPsLstart("  Tue Dec 15 01:04:23 2026   \n")).toBe(
        "darwin-ps-lstart:Tue Dec 15 01:04:23 2026",
      );
      expect(parseDarwinPsLstart("Mon Dec  5 09:00:01 2026")).toBe(
        "darwin-ps-lstart:Mon Dec 5 09:00:01 2026",
      );
    });

    it("rejects empty or non-lstart macOS ps output", () => {
      expect(parseDarwinPsLstart("")).toBeNull();
      expect(parseDarwinPsLstart("STARTED")).toBeNull();
      expect(parseDarwinPsLstart("2026-12-15 01:04:23")).toBeNull();
    });
  });

  describe("macOS (darwin) liveness & D5 PID reuse", () => {
    it("protects a live matching owner even after lease expiry", () => {
      const adapter = createMockAdapter({
        platform: "darwin",
        signalZero: () => "alive",
        runDarwinPsLstart: () => ({
          ok: true,
          output: "Tue Dec 15 01:04:23 2026\n",
        }),
      });

      const verdict = verifyProcessOwnerLiveness(
        12345,
        "darwin-ps-lstart:Tue Dec 15 01:04:23 2026",
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "alive_matching_owner",
        pid: 12345,
        observedStartIdentity: "darwin-ps-lstart:Tue Dec 15 01:04:23 2026",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(false);
    });

    it("detects real PID reuse when a live OS process has a differing start identity (D5)", () => {
      const adapter = createMockAdapter({
        platform: "darwin",
        signalZero: () => "alive",
        runDarwinPsLstart: () => ({
          ok: true,
          output: "Tue Dec 15 01:05:10 2026\n",
        }),
      });

      const verdict = verifyProcessOwnerLiveness(
        12345,
        "darwin-ps-lstart:Tue Dec 15 01:04:23 2026",
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "dead_pid_reused",
        pid: 12345,
        expectedStartIdentity: "darwin-ps-lstart:Tue Dec 15 01:04:23 2026",
        observedStartIdentity: "darwin-ps-lstart:Tue Dec 15 01:05:10 2026",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(true);
    });

    it("classifies ESRCH as dead_process_exited", () => {
      const adapter = createMockAdapter({
        platform: "darwin",
        signalZero: () => "esrch",
      });

      const verdict = verifyProcessOwnerLiveness(
        12345,
        "darwin-ps-lstart:Tue Dec 15 01:04:23 2026",
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "dead_process_exited",
        pid: 12345,
      });
      expect(canRecoverOwnedRun(verdict)).toBe(true);
    });

    it("fails closed when /bin/ps fails on a live process (e.g., restricted sandbox EPERM)", () => {
      const adapter = createMockAdapter({
        platform: "darwin",
        signalZero: () => "alive",
        runDarwinPsLstart: () => ({
          ok: false,
          code: "EPERM",
          message: "operation not permitted",
        }),
      });

      const verdict = verifyProcessOwnerLiveness(
        12345,
        "darwin-ps-lstart:Tue Dec 15 01:04:23 2026",
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "indeterminate_fail_closed",
        pid: 12345,
        reason: "darwin_ps_failed:EPERM",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(false);
    });
  });

  describe("Linux (/proc/<pid>/stat) liveness & D5 PID reuse", () => {
    const makeStat = (ticks: string): string =>
      `777 (node) S 1 777 777 0 -1 4194304 10 0 0 0 1 1 0 0 20 0 1 0 ${ticks} 100 10`;

    it("detects PID reuse on Linux when /proc/<pid>/stat starttime differs", () => {
      const adapter = createMockAdapter({
        platform: "linux",
        signalZero: () => "alive",
        readLinuxProcStat: () => ({ ok: true, output: makeStat("555555") }),
      });

      const verdict = verifyProcessOwnerLiveness(
        777,
        "linux-proc-starttime:111111",
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "dead_pid_reused",
        pid: 777,
        expectedStartIdentity: "linux-proc-starttime:111111",
        observedStartIdentity: "linux-proc-starttime:555555",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(true);
    });

    it("fails closed on Linux if /proc/<pid>/stat is unreadable on a live PID", () => {
      const adapter = createMockAdapter({
        platform: "linux",
        signalZero: () => "eperm",
        readLinuxProcStat: () => ({
          ok: false,
          code: "EACCES",
          message: "permission denied",
        }),
      });

      const verdict = verifyProcessOwnerLiveness(
        777,
        "linux-proc-starttime:111111",
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "indeterminate_fail_closed",
        pid: 777,
        reason: "proc_stat_read_failed:EACCES",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(false);
    });
  });

  describe("fail-closed invariants", () => {
    it("fails closed when expectedStartIdentity is missing or blank (never degrades to PID-only)", () => {
      const adapter = createMockAdapter({
        platform: "darwin",
        signalZero: () => "esrch",
      });

      const verdictNull = verifyProcessOwnerLiveness(12345, null, adapter);
      const verdictBlank = verifyProcessOwnerLiveness(12345, "   ", adapter);

      expect(verdictNull.verdict).toBe("indeterminate_fail_closed");
      expect(verdictBlank.verdict).toBe("indeterminate_fail_closed");
      expect(canRecoverOwnedRun(verdictNull)).toBe(false);
      expect(canRecoverOwnedRun(verdictBlank)).toBe(false);
    });

    it("fails closed on unsupported platforms (e.g., win32 until verified)", () => {
      const adapter = createMockAdapter({
        platform: "win32",
        signalZero: () => "alive",
      });

      const probe = probeProcessIdentity(9999, adapter);
      expect(probe.status).toBe("unknown");

      const verdict = verifyProcessOwnerLiveness(
        9999,
        "win32-creation-date:2026-12-15T01:00:00Z",
        adapter,
      );
      expect(verdict).toEqual({
        verdict: "indeterminate_fail_closed",
        pid: 9999,
        reason: "unsupported_platform_process_start_identity:win32",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(false);
    });

    it("fails closed on invalid PIDs", () => {
      const verdict = verifyProcessOwnerLiveness(
        -1,
        "darwin-ps-lstart:Tue Dec 15 01:04:23 2026",
      );
      expect(verdict.verdict).toBe("indeterminate_fail_closed");
      expect(canRecoverOwnedRun(verdict)).toBe(false);
    });
  });
});
