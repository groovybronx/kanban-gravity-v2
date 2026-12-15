import { describe, expect, it } from "vitest";
import {
  canRecoverOwnedRun,
  parseDarwinPsLstart,
  parseLinuxProcStatStartTime,
  parseLinuxProcStatState,
  probeProcessIdentity,
  verifyProcessOwnerLiveness,
  type AdapterCommandResult,
  type ProcessIdentityAdapter,
  type SignalZeroOutcome,
} from "../../src/server/runtime/processIdentity.js";

const DARWIN_UTC_IDENTITY = "darwin-ps-lstart-utc:Tue Dec 15 01:04:23 2026";

function createMockAdapter(overrides: {
  platform?: NodeJS.Platform;
  signalZero?: (pid: number) => SignalZeroOutcome;
  readLinuxProcStat?: (pid: number) => AdapterCommandResult;
  readLinuxBootId?: () => AdapterCommandResult;
  runDarwinPsLstart?: (pid: number) => AdapterCommandResult;
}): ProcessIdentityAdapter {
  return {
    platform: overrides.platform ?? "darwin",
    signalZero: overrides.signalZero ?? (() => "alive"),
    readLinuxProcStat:
      overrides.readLinuxProcStat ??
      (() => ({ ok: false, code: "ENOENT", message: "not found" })),
    readLinuxBootId:
      overrides.readLinuxBootId ?? (() => ({ ok: true, output: "boot-A\n" })),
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

    it("parses the Linux process state field after the comm field", () => {
      expect(parseLinuxProcStatState("4242 (node (w)) Z 1 2 3")).toBe("Z");
      expect(parseLinuxProcStatState("4242 (node) T 1 2 3")).toBe("T");
      expect(parseLinuxProcStatState("4242 node S 1 2 3")).toBeNull();
      expect(parseLinuxProcStatState("4242 (node)")).toBeNull();
    });

    it("parses macOS LC_ALL=C ps -o lstart= output into the UTC-tagged identity", () => {
      expect(parseDarwinPsLstart("  Tue Dec 15 01:04:23 2026   \n")).toBe(
        "darwin-ps-lstart-utc:Tue Dec 15 01:04:23 2026",
      );
      expect(parseDarwinPsLstart("Mon Dec  5 09:00:01 2026")).toBe(
        "darwin-ps-lstart-utc:Mon Dec 5 09:00:01 2026",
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
        DARWIN_UTC_IDENTITY,
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "alive_matching_owner",
        pid: 12345,
        observedStartIdentity: DARWIN_UTC_IDENTITY,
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
        DARWIN_UTC_IDENTITY,
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "dead_pid_reused",
        pid: 12345,
        expectedStartIdentity: DARWIN_UTC_IDENTITY,
        observedStartIdentity: "darwin-ps-lstart-utc:Tue Dec 15 01:05:10 2026",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(true);
    });

    it("captures the darwin identity in the UTC-tagged format for the requested PID", () => {
      let observedRequest: number | null = null;
      const adapter = createMockAdapter({
        platform: "darwin",
        signalZero: () => "alive",
        runDarwinPsLstart: (pid) => {
          observedRequest = pid;
          return { ok: true, output: "Tue Dec 15 01:04:23 2026\n" };
        },
      });

      const probe = probeProcessIdentity(4321, adapter);
      expect(observedRequest).toBe(4321);
      expect(probe).toEqual({
        status: "alive",
        pid: 4321,
        platform: "darwin",
        startIdentity: DARWIN_UTC_IDENTITY,
      });
    });

    it("does not recover a live owner whose record uses the legacy local-time identity format", () => {
      const adapter = createMockAdapter({
        platform: "darwin",
        signalZero: () => "alive",
        // Same instant, but the stored record was captured in local time with a different rendering.
        runDarwinPsLstart: () => ({
          ok: true,
          output: "Tue Dec 15 02:04:23 2026\n",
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
        reason: "unrecognized_recorded_process_start_identity",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(false);
    });

    it("classifies ESRCH as dead_process_exited", () => {
      const adapter = createMockAdapter({
        platform: "darwin",
        signalZero: () => "esrch",
      });

      const verdict = verifyProcessOwnerLiveness(
        12345,
        DARWIN_UTC_IDENTITY,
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
        DARWIN_UTC_IDENTITY,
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
    const makeStat = (ticks: string, state = "S"): string =>
      `777 (node) ${state} 1 777 777 0 -1 4194304 10 0 0 0 1 1 0 0 20 0 1 0 ${ticks} 100 10`;

    it("detects PID reuse on Linux when /proc/<pid>/stat starttime differs", () => {
      const adapter = createMockAdapter({
        platform: "linux",
        signalZero: () => "alive",
        readLinuxProcStat: () => ({ ok: true, output: makeStat("555555") }),
      });

      const verdict = verifyProcessOwnerLiveness(
        777,
        "linux-proc-starttime:111111@boot:boot-A",
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "dead_pid_reused",
        pid: 777,
        expectedStartIdentity: "linux-proc-starttime:111111@boot:boot-A",
        observedStartIdentity: "linux-proc-starttime:555555@boot:boot-A",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(true);
    });

    it("protects a live sleeping or stopped Linux owner with a matching identity", () => {
      for (const state of ["S", "R", "D", "T"]) {
        const adapter = createMockAdapter({
          platform: "linux",
          readLinuxProcStat: () => ({
            ok: true,
            output: makeStat("111111", state),
          }),
        });

        const verdict = verifyProcessOwnerLiveness(
          777,
          "linux-proc-starttime:111111@boot:boot-A",
          adapter,
        );

        expect(verdict.verdict).toBe("alive_matching_owner");
        expect(canRecoverOwnedRun(verdict)).toBe(false);
      }
    });

    it("classifies an unreaped zombie owner as exited so the expired run can be recovered", () => {
      const adapter = createMockAdapter({
        platform: "linux",
        signalZero: () => "alive",
        readLinuxProcStat: () => ({
          ok: true,
          output: makeStat("111111", "Z"),
        }),
      });

      const verdict = verifyProcessOwnerLiveness(
        777,
        "linux-proc-starttime:111111@boot:boot-A",
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "dead_process_exited",
        pid: 777,
      });
      expect(canRecoverOwnedRun(verdict)).toBe(true);
    });

    it("fails closed when the Linux process state cannot be parsed", () => {
      const adapter = createMockAdapter({
        platform: "linux",
        readLinuxProcStat: () => ({
          ok: true,
          output: "777 node 1 2 3",
        }),
      });

      const probe = probeProcessIdentity(777, adapter);
      expect(probe).toEqual({
        status: "unknown",
        pid: 777,
        platform: "linux",
        reason: "proc_stat_unparseable_state",
      });
    });

    it("binds the Linux identity to the kernel boot id", () => {
      const adapter = createMockAdapter({
        platform: "linux",
        readLinuxProcStat: () => ({ ok: true, output: makeStat("111111") }),
        readLinuxBootId: () => ({ ok: true, output: "boot-B\n" }),
      });

      const probe = probeProcessIdentity(777, adapter);
      expect(probe).toEqual({
        status: "alive",
        pid: 777,
        platform: "linux",
        startIdentity: "linux-proc-starttime:111111@boot:boot-B",
      });
    });

    it("treats equal PID and start ticks after a reboot as PID reuse, not a matching owner", () => {
      const adapter = createMockAdapter({
        platform: "linux",
        readLinuxProcStat: () => ({ ok: true, output: makeStat("111111") }),
        readLinuxBootId: () => ({ ok: true, output: "boot-B\n" }),
      });

      const verdict = verifyProcessOwnerLiveness(
        777,
        "linux-proc-starttime:111111@boot:boot-A",
        adapter,
      );

      expect(verdict.verdict).toBe("dead_pid_reused");
      expect(canRecoverOwnedRun(verdict)).toBe(true);
    });

    it("fails closed when the Linux boot id is unavailable", () => {
      const adapter = createMockAdapter({
        platform: "linux",
        readLinuxProcStat: () => ({ ok: true, output: makeStat("111111") }),
        readLinuxBootId: () => ({
          ok: false,
          code: "ENOENT",
          message: "not found",
        }),
      });

      const verdict = verifyProcessOwnerLiveness(
        777,
        "linux-proc-starttime:111111@boot:boot-A",
        adapter,
      );

      expect(verdict).toEqual({
        verdict: "indeterminate_fail_closed",
        pid: 777,
        reason: "linux_boot_id_unavailable:ENOENT",
      });
      expect(canRecoverOwnedRun(verdict)).toBe(false);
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
        "linux-proc-starttime:111111@boot:boot-A",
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

  describe("recorded identity validation", () => {
    it("fails closed when a live owner's record is malformed or from another platform", () => {
      const adapter = createMockAdapter({
        platform: "linux",
        readLinuxProcStat: () => ({
          ok: true,
          output:
            "777 (node) S 1 777 777 0 -1 4194304 10 0 0 0 1 1 0 0 20 0 1 0 555555 100 10",
        }),
      });

      const malformed = verifyProcessOwnerLiveness(
        777,
        "linux-proc-starttime:not-a-real-identity",
        adapter,
      );
      const crossPlatform = verifyProcessOwnerLiveness(
        777,
        DARWIN_UTC_IDENTITY,
        adapter,
      );

      expect(malformed).toEqual({
        verdict: "indeterminate_fail_closed",
        pid: 777,
        reason: "unrecognized_recorded_process_start_identity",
      });
      expect(crossPlatform).toEqual({
        verdict: "indeterminate_fail_closed",
        pid: 777,
        reason: "process_start_identity_family_mismatch",
      });
      expect(canRecoverOwnedRun(malformed)).toBe(false);
      expect(canRecoverOwnedRun(crossPlatform)).toBe(false);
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
      const verdict = verifyProcessOwnerLiveness(-1, DARWIN_UTC_IDENTITY);
      expect(verdict.verdict).toBe("indeterminate_fail_closed");
      expect(canRecoverOwnedRun(verdict)).toBe(false);
    });
  });
});
