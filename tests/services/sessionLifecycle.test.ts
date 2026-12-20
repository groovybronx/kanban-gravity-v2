import { afterEach, describe, expect, it } from "vitest";
import {
  ConflictError,
  ContextSnapshotRepository,
  InvalidStateError,
  SessionService,
  type AdapterCommandResult,
  type ProcessIdentityAdapter,
  type SignalZeroOutcome,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

function createControllableOsAdapter(
  processTable: Map<
    number,
    { alive: boolean; lstart: string; errorCode?: string }
  >,
  platform: NodeJS.Platform = "darwin",
): ProcessIdentityAdapter {
  return {
    platform,
    readLinuxBootId(): AdapterCommandResult {
      return { ok: true, output: "test-linux-boot-id" };
    },
    signalZero(pid: number): SignalZeroOutcome {
      const entry = processTable.get(pid);
      if (entry === undefined || !entry.alive) {
        return "esrch";
      }
      return "alive";
    },
    readLinuxProcStat(pid: number): AdapterCommandResult {
      const entry = processTable.get(pid);
      if (entry === undefined || !entry.alive) {
        return { ok: false, code: "ENOENT", message: "no such process" };
      }
      if (entry.errorCode !== undefined) {
        return { ok: false, code: entry.errorCode, message: "probe failed" };
      }
      return {
        ok: true,
        output: `${pid} (node) S 1 ${pid} ${pid} 0 -1 4194304 10 0 0 0 1 1 0 0 20 0 1 0 ${entry.lstart} 100 10`,
      };
    },
    runDarwinPsLstart(pid: number): AdapterCommandResult {
      const entry = processTable.get(pid);
      if (entry === undefined || !entry.alive) {
        return { ok: false, code: "ESRCH", message: "no such process" };
      }
      if (entry.errorCode !== undefined) {
        return { ok: false, code: entry.errorCode, message: "probe failed" };
      }
      return { ok: true, output: `${entry.lstart}\n` };
    },
  };
}

describe("M3 Phase 2 — SessionService lifecycle, checkpoints, fencing & D5 crash recovery", () => {
  const envs: TestWorkspaceEnv[] = [];

  afterEach(() => {
    while (envs.length > 0) {
      envs.pop()?.cleanup();
    }
  });

  async function setup(): Promise<{
    env: TestWorkspaceEnv;
    projectId: string;
    taskId: string;
  }> {
    const env = await createTestWorkspaceEnv();
    envs.push(env);
    const { project } = await env.projectService.createProject({
      name: "Continuity Project",
      slug: "continuity-project",
      keyPrefix: "CNT",
    });
    const task = await env.taskService.createTask(project.id, {
      title: "Implement session continuity",
    });
    return { env, projectId: project.id, taskId: task.id };
  }

  it("supports start -> idempotent checkpoint -> pause -> restart -> resume with checkpoint inheritance and agent_reported_reference attribution", async () => {
    const { env, projectId, taskId } = await setup();
    const procs = new Map([
      [1001, { alive: true, lstart: "Tue Dec 15 01:00:00 2026" }],
      [2002, { alive: true, lstart: "Tue Dec 15 01:05:00 2026" }],
    ]);
    let nowMs = Date.parse("2026-12-15T01:00:00.000Z");

    const svcA = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-A",
      ownerPid: 1001,
      leaseMs: 30_000,
      processIdentityAdapter: createControllableOsAdapter(procs),
      now: () => new Date(nowMs),
    });

    const started = await svcA.startSession(projectId, {
      agentIdentity: "agent-alpha",
      taskId,
      gitBranch: "feat/m3-2",
      gitCommitSha: "aaa111",
    });
    expect(started.alreadyActive).toBe(false);
    expect(started.run?.status).toBe("running");
    expect(started.run?.fencingToken).toBe(1);
    expect(started.run?.heartbeatSeq).toBe(1);

    // Reattaching same session on same boot returns alreadyActive: true
    const reattached = await svcA.startSession(projectId, {
      agentIdentity: "agent-alpha",
      resumeSessionId: started.session.id,
      taskId,
    });
    expect(reattached.alreadyActive).toBe(true);
    expect(reattached.run?.id).toBe(started.run?.id);

    // Save checkpoint with idempotencyKey + memoryRefs
    nowMs += 5_000;
    const chk1 = await svcA.checkpoint(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      objective: "Build SessionService",
      currentState: "Core methods implemented",
      completedWork: ["startSession", "heartbeat"],
      memoryRefs: [{ entryId: "mem-arch-1", revisionNumber: 2 }],
      nextAction: "Implement endSession",
      staleIfPaths: [{ path: "src/server/services/SessionService.ts" }],
      idempotencyKey: "chk-key-1",
    });
    expect(chk1.idempotentHit).toBe(false);
    expect(chk1.run?.heartbeatSeq).toBe(2);

    // Idempotent retry returns same checkpoint without duplicate row
    const chk1Dup = await svcA.checkpoint(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      objective: "Build SessionService",
      currentState: "Core methods implemented",
      nextAction: "Implement endSession",
      idempotencyKey: "chk-key-1",
    });
    expect(chk1Dup.idempotentHit).toBe(true);
    expect(chk1Dup.checkpoint.id).toBe(chk1.checkpoint.id);

    // Verify agent_reported_reference attribution recorded (not system_observed_retrieval)
    const contextRepo = new ContextSnapshotRepository();
    const retrievalEvents = env.txManager.runReadOnly((db) =>
      contextRepo.listRetrievalEvents(db, projectId, {
        sessionId: started.session.id,
      }),
    );
    expect(retrievalEvents).toHaveLength(1);
    expect(retrievalEvents[0]?.attributionConfidence).toBe(
      "agent_reported_reference",
    );
    expect(retrievalEvents[0]?.agentReportedUsedIds).toEqual(["mem-arch-1"]);

    // Pause session
    nowMs += 5_000;
    const paused = await svcA.endSession(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      outcome: "paused",
      summary: "Pausing before integration tests",
      nextAction: "Resume and run tests",
    });
    expect(paused.session.status).toBe("paused");
    expect(paused.session.endedAt).toBeNull();
    expect(paused.run?.status).toBe("interrupted");
    expect(paused.run?.interruptionReason).toBe("session_paused");

    // Process restart (new bootId) resumes task and inherits latest checkpoint
    nowMs += 10_000;
    const svcB = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-B",
      ownerPid: 2002,
      leaseMs: 30_000,
      processIdentityAdapter: createControllableOsAdapter(procs),
      now: () => new Date(nowMs),
    });

    const resumed = await svcB.startSession(projectId, {
      agentIdentity: "agent-beta",
      taskId,
    });
    expect(resumed.alreadyActive).toBe(false);
    expect(resumed.run?.parentRunId).toBe(started.run?.id);
    expect(resumed.inheritedCheckpoint?.id).toBe(paused.checkpoint.id);
    expect(resumed.inheritedCheckpoint?.nextAction).toBe(
      "Resume and run tests",
    );
  });

  it("enforces blocked-run guard and supports explicit blocked resume", async () => {
    const { env, projectId, taskId } = await setup();
    const procs = new Map([
      [1001, { alive: true, lstart: "Tue Dec 15 01:00:00 2026" }],
    ]);
    const svc = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-A",
      ownerPid: 1001,
      processIdentityAdapter: createControllableOsAdapter(procs),
    });

    const started = await svc.startSession(projectId, {
      agentIdentity: "agent-alpha",
      taskId,
    });

    const blocked = await svc.endSession(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      outcome: "blocked",
      summary: "Waiting for API spec clarification",
      blockerReason: "Missing API spec",
    });
    expect(blocked.run?.status).toBe("blocked");
    expect(blocked.run?.blockerReason).toBe("Missing API spec");

    // Without explicit unblockExistingRun, starting on the same task fails with InvalidStateError
    await expect(
      svc.startSession(projectId, {
        agentIdentity: "agent-alpha",
        taskId,
      }),
    ).rejects.toBeInstanceOf(InvalidStateError);

    // Explicit unblockExistingRun transitions blocked run -> interrupted and links parentRunId
    const resumed = await svc.startSession(projectId, {
      agentIdentity: "agent-alpha",
      taskId,
      unblockExistingRun: true,
    });
    expect(resumed.run?.status).toBe("running");
    expect(resumed.run?.parentRunId).toBe(started.run?.id);
    expect(resumed.inheritedCheckpoint?.id).toBe(blocked.checkpoint.id);

    const priorRun = svc.getRun(projectId, started.run!.id);
    expect(priorRun.status).toBe("interrupted");
    expect(priorRun.interruptionReason).toBe("unblocked_for_resume");
  });

  it("treats failed runs as terminal and inherits checkpoint + failure summary on retry", async () => {
    const { env, projectId, taskId } = await setup();
    const procs = new Map([
      [1001, { alive: true, lstart: "Tue Dec 15 01:00:00 2026" }],
    ]);
    const svc = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-A",
      ownerPid: 1001,
      processIdentityAdapter: createControllableOsAdapter(procs),
    });

    const started = await svc.startSession(projectId, {
      agentIdentity: "agent-alpha",
      taskId,
    });

    const failed = await svc.endSession(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      outcome: "failed",
      summary: "Compilation failed on missing dependency",
      error: "ERR_MODULE_NOT_FOUND: foo",
    });
    expect(failed.run?.status).toBe("failed");
    expect(failed.run?.completedAt).not.toBeNull();
    expect(failed.session.status).toBe("completed");
    expect(failed.session.endedAt).not.toBeNull();

    // Terminal session/run cannot be ended or heartbeated again
    await expect(
      svc.endSession(projectId, {
        sessionId: started.session.id,
        runId: started.run!.id,
        outcome: "paused",
        summary: "Try mutating terminal run",
      }),
    ).rejects.toBeInstanceOf(InvalidStateError);

    // Retry creates a new run linked via parentRunId and inherits failure summary
    const retried = await svc.startSession(projectId, {
      agentIdentity: "agent-alpha",
      taskId,
      parentRunId: failed.run!.id,
    });
    expect(retried.run?.id).not.toBe(failed.run?.id);
    expect(retried.run?.parentRunId).toBe(failed.run?.id);
    expect(retried.inheritedFailureSummary).toBe("ERR_MODULE_NOT_FOUND: foo");
    expect(retried.inheritedCheckpoint?.id).toBe(failed.checkpoint.id);
  });

  it("protects a live sibling process on lease expiry and prevents double ownership", async () => {
    const { env, projectId, taskId } = await setup();
    const procs = new Map([
      [1001, { alive: true, lstart: "Tue Dec 15 01:00:00 2026" }],
      [2002, { alive: true, lstart: "Tue Dec 15 01:00:05 2026" }],
    ]);
    let nowMs = Date.parse("2026-12-15T01:00:00.000Z");

    const svcA = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-A",
      ownerPid: 1001,
      leaseMs: 5_000,
      processIdentityAdapter: createControllableOsAdapter(procs),
      now: () => new Date(nowMs),
    });
    const svcB = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-B",
      ownerPid: 2002,
      leaseMs: 5_000,
      processIdentityAdapter: createControllableOsAdapter(procs),
      now: () => new Date(nowMs),
    });

    const startedA = await svcA.startSession(projectId, {
      agentIdentity: "agent-A",
      taskId,
    });

    // Advance clock well past lease expiry while Process A is still genuinely alive
    nowMs += 120_000;

    // Process B scans stale runs: MUST NOT interrupt live sibling Process A!
    const recovery = await svcB.recoverStaleRuns(projectId);
    expect(recovery.scannedCount).toBe(1);
    expect(recovery.recoveredCount).toBe(0);
    expect(recovery.protectedCount).toBe(1);
    expect(recovery.items[0]?.action).toBe("protected_live_owner");

    // Process A's run is still running with original fencingToken
    const runA = svcA.getRun(projectId, startedA.run!.id);
    expect(runA.status).toBe("running");
    expect(runA.fencingToken).toBe(1);

    // Process B cannot acquire a second concurrent run on the same task
    await expect(
      svcB.startSession(projectId, {
        agentIdentity: "agent-B",
        taskId,
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    // Process B also cannot heartbeat Process A's run
    await expect(
      svcB.heartbeat(projectId, {
        sessionId: startedA.session.id,
        runId: startedA.run!.id,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("recovers confirmed dead owners (ESRCH and D5 PID reuse) and rejects stale owner mutations", async () => {
    const { env, projectId, taskId } = await setup();
    const task2 = await env.taskService.createTask(projectId, {
      title: "Second task for D5 PID reuse recovery",
    });

    const procs = new Map([
      [1001, { alive: true, lstart: "Tue Dec 15 01:00:00 2026" }],
      [2002, { alive: true, lstart: "Tue Dec 15 01:00:05 2026" }],
      [3003, { alive: true, lstart: "Tue Dec 15 01:00:10 2026" }],
    ]);
    let nowMs = Date.parse("2026-12-15T01:00:00.000Z");

    const adapter = createControllableOsAdapter(procs);
    const svcA = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-A",
      ownerPid: 1001,
      leaseMs: 5_000,
      processIdentityAdapter: adapter,
      now: () => new Date(nowMs),
    });
    const svcC = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-C",
      ownerPid: 3003,
      leaseMs: 5_000,
      processIdentityAdapter: adapter,
      now: () => new Date(nowMs),
    });
    const svcB = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-B",
      ownerPid: 2002,
      leaseMs: 5_000,
      processIdentityAdapter: adapter,
      now: () => new Date(nowMs),
    });

    const startedA = await svcA.startSession(projectId, {
      agentIdentity: "agent-A",
      taskId,
    });
    const startedC = await svcC.startSession(projectId, {
      agentIdentity: "agent-C",
      taskId: task2.id,
    });

    // Process A crashes (ESRCH); Process C's PID is reused by a newer OS process (D5)
    procs.set(1001, { alive: false, lstart: "Tue Dec 15 01:00:00 2026" });
    procs.set(3003, { alive: true, lstart: "Tue Dec 15 01:04:00 2026" });
    nowMs += 60_000;

    const recovery = await svcB.recoverStaleRuns(projectId);
    expect(recovery.scannedCount).toBe(2);
    expect(recovery.recoveredCount).toBe(2);

    const runA = svcB.getRun(projectId, startedA.run!.id);
    expect(runA.status).toBe("interrupted");
    expect(runA.interruptionReason).toBe("dead_process_exited");
    expect(runA.fencingToken).toBe(2);

    const runC = svcB.getRun(projectId, startedC.run!.id);
    expect(runC.status).toBe("interrupted");
    expect(runC.interruptionReason).toBe("dead_pid_reused");
    expect(runC.fencingToken).toBe(2);

    // Stale owner A with old fencingToken=1 cannot mutate its recovered run
    await expect(
      svcA.endSession(projectId, {
        sessionId: startedA.session.id,
        runId: startedA.run!.id,
        expectedFencingToken: 1,
        outcome: "awaiting_review",
        summary: "Late stale completion",
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    // Process B can now cleanly resume taskId with parentRunId = runA.id
    const resumedB = await svcB.startSession(projectId, {
      agentIdentity: "agent-B",
      taskId,
    });
    expect(resumedB.run?.parentRunId).toBe(runA.id);
  });

  it("fails closed when process identity cannot be established (ambiguous/unsupported OS)", async () => {
    const { env, projectId, taskId } = await setup();
    let nowMs = Date.parse("2026-12-15T01:00:00.000Z");

    const winAdapter = createControllableOsAdapter(new Map(), "win32");
    const svcWinOwner = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-win-1",
      ownerPid: 4004,
      leaseMs: 5_000,
      processIdentityAdapter: winAdapter,
      now: () => new Date(nowMs),
    });
    const svcWinScanner = new SessionService(
      env.txManager,
      env.timelineService,
      {
        bootId: "boot-win-2",
        ownerPid: 5005,
        leaseMs: 5_000,
        processIdentityAdapter: winAdapter,
        now: () => new Date(nowMs),
      },
    );

    const started = await svcWinOwner.startSession(projectId, {
      agentIdentity: "agent-win",
      taskId,
    });
    expect(started.run?.ownerProcessStartIdentity).toBeNull();

    nowMs += 60_000;
    const recovery = await svcWinScanner.recoverStaleRuns(projectId);
    expect(recovery.scannedCount).toBe(1);
    expect(recovery.recoveredCount).toBe(0);
    expect(recovery.failClosedCount).toBe(1);
    expect(recovery.items[0]?.action).toBe("skipped_fail_closed");
    expect(recovery.items[0]?.diagnostic).toBe(
      "missing_expected_process_start_identity",
    );

    // Run remains untouched
    expect(svcWinScanner.getRun(projectId, started.run!.id).status).toBe(
      "running",
    );
  });

  it("fences session-only writes by owner boot and runless endings end the current run", async () => {
    const { env, projectId, taskId } = await setup();
    const procs = new Map([
      [1001, { alive: true, lstart: "Tue Dec 15 01:00:00 2026" }],
      [2002, { alive: true, lstart: "Tue Dec 15 01:00:05 2026" }],
    ]);
    const adapter = createControllableOsAdapter(procs);
    const svcA = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-A",
      ownerPid: 1001,
      processIdentityAdapter: adapter,
    });
    const svcB = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-B",
      ownerPid: 2002,
      processIdentityAdapter: adapter,
    });

    const started = await svcA.startSession(projectId, {
      agentIdentity: "agent-A",
      taskId,
    });

    // A sibling process holding only the session ID cannot write session-only paths
    await expect(
      svcB.heartbeat(projectId, { sessionId: started.session.id }),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(
      svcB.checkpoint(projectId, {
        sessionId: started.session.id,
        objective: "hijack",
        currentState: "hijack",
        completedWork: [],
        memoryRefs: [],
        nextAction: "hijack",
        staleIfPaths: [],
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(
      svcB.endSession(projectId, {
        sessionId: started.session.id,
        outcome: "paused",
        summary: "hijack",
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    // Runless ending by the owner still ends the task's current running run
    const paused = await svcA.endSession(projectId, {
      sessionId: started.session.id,
      outcome: "paused",
      summary: "Pausing without runId",
    });
    expect(paused.run?.id).toBe(started.run?.id);
    expect(paused.run?.status).toBe("interrupted");
  });

  it("rejects starting a run on a blocked task", async () => {
    const { env, projectId, taskId } = await setup();
    await env.txManager.runInTransaction((db) => {
      db.prepare(
        "UPDATE tasks SET blocked = 1, blocker_reason = ? WHERE id = ?;",
      ).run("Waiting on dependency", taskId);
    });

    await expect(
      env.sessionService.startSession(projectId, {
        agentIdentity: "agent-alpha",
        taskId,
      }),
    ).rejects.toBeInstanceOf(InvalidStateError);
  });

  it("rejects checkpoint idempotency key reuse across sessions", async () => {
    const { env, projectId } = await setup();
    const first = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-alpha",
    });
    const second = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-beta",
    });
    const checkpointInput = {
      objective: "Shared key",
      currentState: "State",
      completedWork: [],
      memoryRefs: [],
      nextAction: "Next",
      staleIfPaths: [],
      idempotencyKey: "shared-key",
    };

    await env.sessionService.checkpoint(projectId, {
      ...checkpointInput,
      sessionId: first.session.id,
    });
    await expect(
      env.sessionService.checkpoint(projectId, {
        ...checkpointInput,
        sessionId: second.session.id,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("accepts checkpoint text longer than the timeline summary limit", async () => {
    const { env, projectId, taskId } = await setup();
    const started = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-alpha",
      taskId,
    });
    const longState = "x".repeat(2000);

    const result = await env.sessionService.checkpoint(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      objective: "Long state",
      currentState: longState,
      completedWork: [],
      memoryRefs: [],
      nextAction: "Next",
      staleIfPaths: [],
    });
    expect(result.checkpoint.currentState).toBe(longState);
  });

  it("refuses permanent deletion of a task with execution history", async () => {
    const { env, projectId, taskId } = await setup();
    const started = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-alpha",
      taskId,
    });
    await env.sessionService.endSession(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      outcome: "paused",
      summary: "Paused",
    });

    await expect(
      env.taskService.deleteTask(projectId, taskId, {
        actorType: "human",
        actorId: "human_test",
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(env.taskService.getTask(projectId, taskId).id).toBe(taskId);
  });

  it("rejects starting an active run on an archived task", async () => {
    const { env, projectId, taskId } = await setup();
    await env.taskService.setArchived(projectId, taskId, true);

    await expect(
      env.sessionService.startSession(projectId, {
        agentIdentity: "agent-alpha",
        taskId,
      }),
    ).rejects.toBeInstanceOf(InvalidStateError);
  });

  it("distinguishes checkpoint vs endSession idempotency keys across pause and resume", async () => {
    const { env, projectId, taskId } = await setup();
    const started = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-alpha",
      taskId,
    });

    // Save a regular checkpoint with a key, then pause the session with a distinct end key
    await env.sessionService.checkpoint(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      objective: "Track idempotency",
      currentState: "Mid-run checkpoint",
      completedWork: [],
      memoryRefs: [],
      nextAction: "Continue",
      staleIfPaths: [],
      idempotencyKey: "regular-chk-key",
    });

    const firstEnd = await env.sessionService.endSession(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      outcome: "paused",
      summary: "Paused cleanly",
      idempotencyKey: "end-pause-key",
    });
    expect(firstEnd.session.status).toBe("paused");

    // 1. A regular checkpoint key MUST NOT masquerade as an endSession replay on a paused session
    await expect(
      env.sessionService.endSession(projectId, {
        sessionId: started.session.id,
        runId: started.run!.id,
        outcome: "awaiting_review",
        summary: "Should fail",
        idempotencyKey: "regular-chk-key",
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    // 2. Resume the paused session -> session.status is now "active" again
    const resumed = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-alpha",
      resumeSessionId: started.session.id,
      taskId,
    });
    expect(resumed.session.status).toBe("active");

    // 3. Retrying the genuine paused endSession key after resume MUST still replay cleanly
    const replayedEnd = await env.sessionService.endSession(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      outcome: "paused",
      summary: "Paused cleanly",
      idempotencyKey: "end-pause-key",
    });
    expect(replayedEnd.checkpoint.id).toBe(firstEnd.checkpoint.id);

    // 4. An endSession key MUST NOT replay as a regular checkpoint
    await expect(
      env.sessionService.checkpoint(projectId, {
        sessionId: started.session.id,
        runId: resumed.run!.id,
        objective: "Should fail",
        currentState: "Should fail",
        completedWork: [],
        memoryRefs: [],
        nextAction: "None",
        staleIfPaths: [],
        idempotencyKey: "end-pause-key",
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});
