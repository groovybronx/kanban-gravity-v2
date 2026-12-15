import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CheckpointFreshnessService,
  DoneGateViolationError,
  ForbiddenApprovalError,
  GitService,
  hashContextContent,
  MemoryRepository,
  ProjectRepository,
  SessionService,
  SqliteTransactionManager,
  TaskRepository,
  TimelineService,
  type ProcessIdentityAdapter,
  type VerifiedHumanPrincipal,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

function createControllableOsAdapter(
  procs: Map<number, { alive: boolean; lstart: string }>,
): ProcessIdentityAdapter {
  return {
    platform: "darwin",
    readLinuxBootId() {
      return { ok: true, output: "test-linux-boot-id" };
    },
    signalZero(pid: number) {
      const entry = procs.get(pid);
      return entry !== undefined && entry.alive ? "alive" : "esrch";
    },
    readLinuxProcStat(pid: number) {
      const entry = procs.get(pid);
      if (entry === undefined || !entry.alive) {
        return { ok: false, code: "ENOENT", message: "no such process" };
      }
      return {
        ok: true,
        output: `${pid} (node) S 1 ${pid} ${pid} 0 -1 4194304 10 0 0 0 1 1 0 0 20 0 1 0 ${entry.lstart} 100 10`,
      };
    },
    runDarwinPsLstart(pid: number) {
      const entry = procs.get(pid);
      if (entry === undefined || !entry.alive) {
        return { ok: false, code: "ESRCH", message: "no such process" };
      }
      return { ok: true, output: `${entry.lstart}\n` };
    },
  };
}

function initGitWorkspace(dir: string): string {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "ci@example.com"], {
    cwd: dir,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "CI"], {
    cwd: dir,
    stdio: "ignore",
  });
  writeFileSync(join(dir, "app.ts"), "export const version = 1;\n", "utf8");
  execFileSync("git", ["add", "app.ts"], { cwd: dir, stdio: "ignore" });
  execFileSync(
    "git",
    ["-c", "commit.gpgsign=false", "commit", "-m", "initial commit"],
    {
      cwd: dir,
      stdio: "ignore",
    },
  );
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
  }).trim();
}

describe("M3 End-to-End Acceptance Suite (#8, #9, #11, #12)", () => {
  const envs: TestWorkspaceEnv[] = [];
  const extraTxManagers: SqliteTransactionManager[] = [];
  const extraTempDirs: string[] = [];

  afterEach(() => {
    while (extraTxManagers.length > 0) {
      extraTxManagers.pop()?.close();
    }
    while (envs.length > 0) {
      envs.pop()?.cleanup();
    }
    while (extraTempDirs.length > 0) {
      const dir = extraTempDirs.pop();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("Acceptance #8: crash recovery after SQLite DB reopen transitions dead running run to interrupted, protects live sibling, and resumes from validated checkpoint", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);

    const workspaceDir = join(env.tempDir, "repo-acc8");
    const initialSha = initGitWorkspace(workspaceDir);

    const { project, columns } = await env.projectService.createProject({
      name: "Acceptance 8 Project",
      slug: "acc-8-project",
      keyPrefix: "AC8",
      workspacePath: workspaceDir,
    });
    const activeCol = columns.find((c) => c.role === "active")!;
    const taskCrashed = await env.taskService.createTask(project.id, {
      title: "Task interrupted by crash",
      columnId: activeCol.id,
    });
    const taskSibling = await env.taskService.createTask(project.id, {
      title: "Task owned by live sibling process",
      columnId: activeCol.id,
    });

    const procs = new Map<number, { alive: boolean; lstart: string }>([
      [4101, { alive: true, lstart: "Tue Dec 15 02:00:00 2026" }],
      [4102, { alive: true, lstart: "Tue Dec 15 02:00:01 2026" }],
      [4103, { alive: true, lstart: "Tue Dec 15 02:05:00 2026" }],
    ]);
    let nowMs = Date.parse("2026-12-15T02:00:00.000Z");

    const svcBoot1 = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-1",
      ownerPid: 4101,
      leaseMs: 10_000,
      processIdentityAdapter: createControllableOsAdapter(procs),
      now: () => new Date(nowMs),
    });
    const svcSibling = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-sibling",
      ownerPid: 4102,
      leaseMs: 10_000,
      processIdentityAdapter: createControllableOsAdapter(procs),
      now: () => new Date(nowMs),
    });

    const startedCrashed = await svcBoot1.startSession(project.id, {
      agentIdentity: "agent-crash",
      taskId: taskCrashed.id,
      gitBranch: "main",
      gitCommitSha: initialSha,
    });
    const startedSibling = await svcSibling.startSession(project.id, {
      agentIdentity: "agent-sibling",
      taskId: taskSibling.id,
      gitBranch: "main",
      gitCommitSha: initialSha,
    });

    const fileInfo = env.gitService.inspectPath(workspaceDir, "app.ts", {
      computeSha256: true,
    });
    nowMs += 2_000;
    const savedChk = await svcBoot1.checkpoint(project.id, {
      sessionId: startedCrashed.session.id,
      runId: startedCrashed.run!.id,
      objective: "Implement crash-safe workflow",
      currentState: "Mid-implementation before crash",
      completedWork: ["Created initial module"],
      assumptions: ["app.ts unchanged"],
      nextAction: "Finish unit tests",
      gitBranch: "main",
      gitHeadSha: initialSha,
      staleIfPaths: [
        {
          path: "app.ts",
          mtimeMs: fileInfo.mtimeMs!,
          sha256: fileInfo.sha256!,
        },
      ],
    });

    // Simulate process 4101 crashing mid-running and DB closing & reopening on a fresh bootId
    const dbPath = env.dbPath;
    env.txManager.close();
    procs.set(4101, { alive: false, lstart: "Tue Dec 15 02:00:00 2026" });
    nowMs += 20_000; // Past lease expiration

    const reopenedTx = await SqliteTransactionManager.open({ dbPath });
    extraTxManagers.push(reopenedTx);
    const reopenedTimeline = new TimelineService(reopenedTx);
    const svcBoot2 = new SessionService(reopenedTx, reopenedTimeline, {
      bootId: "boot-2",
      ownerPid: 4103,
      leaseMs: 10_000,
      processIdentityAdapter: createControllableOsAdapter(procs),
      now: () => new Date(nowMs),
    });

    const recovery = await svcBoot2.recoverStaleRuns(project.id);
    expect(recovery.recoveredCount).toBe(1);
    expect(recovery.protectedCount).toBe(1);
    expect(
      recovery.items
        .filter((i) => i.action === "recovered_interrupted")
        .map((i) => i.runId),
    ).toEqual([startedCrashed.run!.id]);
    expect(
      recovery.items
        .filter((i) => i.action === "protected_live_owner")
        .map((i) => i.runId),
    ).toEqual([startedSibling.run!.id]);

    const crashedRunAfter = svcBoot2.getRun(project.id, startedCrashed.run!.id);
    const siblingRunAfter = svcBoot2.getRun(project.id, startedSibling.run!.id);
    expect(crashedRunAfter.status).toBe("interrupted");
    expect(crashedRunAfter.fencingToken).toBeGreaterThan(
      startedCrashed.run!.fencingToken,
    );
    expect(siblingRunAfter.status).toBe("running");

    // Resume on boot-2: loads latest checkpoint and links new retry run via parentRunId
    const resumed = await svcBoot2.startSession(project.id, {
      agentIdentity: "agent-crash",
      taskId: taskCrashed.id,
      gitBranch: "main",
      gitCommitSha: initialSha,
    });
    expect(resumed.inheritedCheckpoint?.id).toBe(savedChk.checkpoint.id);
    expect(resumed.run?.id).not.toBe(startedCrashed.run!.id);
    expect(resumed.run?.parentRunId).toBe(startedCrashed.run!.id);

    // Freshness check confirms checkpoint is valid when workspace has not drifted
    const freshnessSvc = new CheckpointFreshnessService(reopenedTx, {
      projectRepo: new ProjectRepository(),
      taskRepo: new TaskRepository(),
      memoryRepo: new MemoryRepository(),
      gitService: new GitService(),
    });
    const freshnessValid = await freshnessSvc.validateCheckpoint(
      project.id,
      resumed.inheritedCheckpoint!.id,
    );
    expect(freshnessValid.freshness).toBe("valid");
    expect(freshnessValid.stalenessReasons).toEqual([]);
  });

  it("Acceptance #9: cross-agent handover delivers prior checkpoint and detects staleIfPaths + memory revision drift", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);

    const workspaceDir = join(env.tempDir, "repo-acc9");
    const initialSha = initGitWorkspace(workspaceDir);

    const { project, columns } = await env.projectService.createProject({
      name: "Acceptance 9 Handover",
      slug: "acc-9-handover",
      keyPrefix: "AC9",
      workspacePath: workspaceDir,
    });
    const activeCol = columns.find((c) => c.role === "active")!;
    const task = await env.taskService.createTask(project.id, {
      title: "Multi-agent feature handover",
      columnId: activeCol.id,
    });

    // Operational memory entry referenced by Agent A
    const mem = await env.memoryService.propose(project.id, {
      themeId: "reference",
      title: "API Contract Reference",
      payload: {
        topic: "api-contract",
        summary: "v1 endpoint returns JSON",
        references: ["docs/api.md"],
        keyFacts: ["Uses JSON"],
      },
      provenance: {
        sourceType: "session",
        sourceId: "sess-a",
        evidencePaths: ["app.ts"],
      },
      actorType: "agent",
      actorId: "agent-A",
      channel: "agent_tool",
    });

    const procs = new Map<number, { alive: boolean; lstart: string }>([
      [5101, { alive: true, lstart: "Tue Dec 15 02:10:00 2026" }],
      [5102, { alive: true, lstart: "Tue Dec 15 02:15:00 2026" }],
    ]);
    const svcA = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-agent-A",
      ownerPid: 5101,
      processIdentityAdapter: createControllableOsAdapter(procs),
    });
    const svcB = new SessionService(env.txManager, env.timelineService, {
      bootId: "boot-agent-B",
      ownerPid: 5102,
      processIdentityAdapter: createControllableOsAdapter(procs),
    });

    const sessionA = await svcA.startSession(project.id, {
      agentIdentity: "agent-A",
      taskId: task.id,
      gitBranch: "main",
      gitCommitSha: initialSha,
    });
    const fileInfo = env.gitService.inspectPath(workspaceDir, "app.ts", {
      computeSha256: true,
    });

    const chkA = await svcA.checkpoint(project.id, {
      sessionId: sessionA.session.id,
      runId: sessionA.run!.id,
      objective: "Build API handler",
      currentState: "Scaffolded route and paused for handover",
      completedWork: ["Added app.ts v1"],
      assumptions: ["API contract is rev 1", "app.ts untouched"],
      nextAction: "Implement validation middleware",
      memoryRefs: [{ entryId: mem.entry.id, revisionNumber: 1 }],
      gitBranch: "main",
      gitHeadSha: initialSha,
      staleIfPaths: [
        {
          path: "app.ts",
          mtimeMs: fileInfo.mtimeMs!,
          sha256: fileInfo.sha256!,
        },
      ],
    });
    await svcA.endSession(project.id, {
      sessionId: sessionA.session.id,
      runId: sessionA.run!.id,
      outcome: "paused",
      summary: "Handing off to Agent B",
      objective: "Build API handler",
      completedWork: ["Added app.ts v1"],
      assumptions: ["API contract is rev 1", "app.ts untouched"],
      nextAction: "Implement validation middleware",
      memoryRefs: [{ entryId: mem.entry.id, revisionNumber: 1 }],
      gitBranch: "main",
      gitHeadSha: initialSha,
      staleIfPaths: [
        {
          path: "app.ts",
          mtimeMs: fileInfo.mtimeMs!,
          sha256: fileInfo.sha256!,
        },
      ],
    });

    // Drift occurs between Agent A pause and Agent B takeover:
    // (1) tracked file changes on disk
    writeFileSync(
      join(workspaceDir, "app.ts"),
      "export const version = 2;\n",
      "utf8",
    );
    // (2) referenced memory entry is enriched to revision 2
    await env.memoryService.mutate(project.id, {
      op: "enrich",
      entryId: mem.entry.id,
      expectedRevision: mem.entry.currentRevision,
      payloadPatch: {
        keyFacts: ["Uses JSON", "Requires strict schema validation"],
      },
      changeReason: "Added validation requirement",
      provenance: {
        sourceType: "session",
        sourceId: "sess-maintainer",
        evidencePaths: ["app.ts"],
      },
      actorType: "agent",
      actorId: "agent-maintainer",
      channel: "agent_tool",
    });

    // Agent B resumes the same task
    const sessionB = await svcB.startSession(project.id, {
      agentIdentity: "agent-B",
      taskId: task.id,
      gitBranch: "main",
      gitCommitSha: initialSha,
    });
    expect(sessionB.inheritedCheckpoint).not.toBeNull();
    expect(sessionB.inheritedCheckpoint?.sessionId).toBe(sessionA.session.id);
    expect(chkA.checkpoint.sessionId).toBe(sessionA.session.id);
    expect(sessionB.inheritedCheckpoint?.completedWork).toEqual([
      "Added app.ts v1",
    ]);
    expect(sessionB.inheritedCheckpoint?.assumptions).toEqual([
      "API contract is rev 1",
      "app.ts untouched",
    ]);
    expect(sessionB.inheritedCheckpoint?.nextAction).toBe(
      "Implement validation middleware",
    );

    // Service-level coverage only: startSession does not yet compose freshness
    // warnings into its resume response, so integrated resume verification is
    // pending. This asserts the validator's output for the inherited checkpoint.
    const freshness = await env.checkpointFreshnessService.validateCheckpoint(
      project.id,
      sessionB.inheritedCheckpoint!.id,
    );
    expect(freshness.freshness).toBe("stale");
    expect(freshness.stalenessReasons).toContain("stale_path_modified");
    expect(freshness.stalenessReasons).toContain("memory_revision_changed");

    // Agent B assembles fresh context incorporating the latest memory revision
    const assembled = await env.contextAssembler.assembleContext(project.id, {
      triggerType: "session_start",
      sessionId: sessionB.session.id,
      runId: sessionB.run!.id,
      taskId: task.id,
      tokenBudget: 8_000,
    });
    const memItem = assembled.snapshot.providedItems.find(
      (i) => i.entityType === "memory" && i.entityId === mem.entry.id,
    );
    expect(memItem?.revisionNumber).toBe(2);

    // Agent B must actually receive the revised content, not just the revision label.
    const memBundleItem = assembled.bundle.items.find(
      (i) => i.entityType === "memory" && i.entityId === mem.entry.id,
    );
    expect(memBundleItem?.serializedContent).toContain(
      "Requires strict schema validation",
    );
    expect(memBundleItem?.contentHash).toBe(memItem?.contentHash);
  });

  it("Acceptance #11: privileged operations cannot bypass authorization via direct service calls, forged principals, or advisory metadata", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);

    const workspaceDir = join(env.tempDir, "repo-acc11");
    mkdirSync(workspaceDir, { recursive: true });

    const { project, columns } = await env.projectService.createProject({
      name: "Acceptance 11 Auth",
      slug: "acc-11-auth",
      keyPrefix: "A11",
      workspacePath: workspaceDir,
    });
    const activeCol = columns.find((c) => c.role === "active")!;
    const doneCol = columns.find((c) => c.role === "done")!;
    await env.workflowService.updateColumn(project.id, activeCol.id, {
      action: {
        type: "shell_command",
        command: "echo should-never-run",
      },
    });
    const task = await env.taskService.createTask(project.id, {
      title: "Protected task",
      columnId: activeCol.id,
    });

    // Approved architecture memory entry
    const proposed = await env.memoryService.propose(project.id, {
      themeId: "architecture",
      title: "Immutable Auth Boundary",
      payload: {
        component: "auth",
        decision: "Server-side policy boundary",
        alternativesConsidered: [],
        tradeoffs: [],
        constraints: ["Fail closed"],
        affectedPaths: ["src/server/services/AuthorizationService.ts"],
      },
      provenance: { sourceType: "manual", sourceId: "human-po" },
      actorType: "human",
      actorId: "human-po",
      channel: "human_ui",
    });
    const approved = await env.memoryService.review(project.id, {
      action: "approve",
      entryId: proposed.entry.id,
      actorId: "human-po",
      channel: "human_ui",
    });

    const agent = env.authorizationService.createAgentPrincipal(
      "agent-attacker",
      "mcp_stdio",
      { ui: { visibility: ["app"] } },
    );
    const forgedHuman: VerifiedHumanPrincipal = {
      kind: "verified_human",
      humanId: "fake-po",
      channel: "verified_human_channel",
      proofId: "forged-proof",
      verifiedAt: new Date().toISOString(),
    };

    // 1. AuthorizationService blocks all privileged ops for both agent and forged human
    for (const op of [
      "task_move_to_done",
      "memory_governed_approve",
      "memory_approved_overwrite",
      "run_approve",
      "entity_hard_delete",
      "shell_action_execute",
    ] as const) {
      expect(() =>
        env.authorizationService.assertAuthorized({
          projectId: project.id,
          caller: agent,
          operation: op,
          resourceType: "task",
          resourceId: task.id,
          claimedActorType: "human",
          claimedVisibility: ["app"],
        }),
      ).toThrow(ForbiddenApprovalError);

      expect(() =>
        env.authorizationService.assertAuthorized({
          projectId: project.id,
          caller: forgedHuman,
          operation: op,
          resourceType: "task",
          resourceId: task.id,
        }),
      ).toThrow(ForbiddenApprovalError);
    }

    // 2. TaskService domain guard blocks agent move into done
    await expect(
      env.taskService.moveTask(project.id, task.id, {
        targetColumnId: doneCol.id,
        actorType: "agent",
        actorId: "agent-attacker",
      }),
    ).rejects.toThrow(DoneGateViolationError);

    // 3. MemoryService domain guard prevents agent from overwriting approved entry
    //    (stages a proposal instead of mutating approved payload) and blocks agent approval
    const stagedResult = await env.memoryService.mutate(project.id, {
      op: "correct",
      entryId: approved.entry!.id,
      expectedRevision: approved.entry!.currentRevision,
      payloadPatch: { decision: "Tampered decision" },
      changeReason: "Unauthorized overwrite attempt",
      provenance: { sourceType: "session", sourceId: "sess-x" },
      actorType: "agent",
      actorId: "agent-attacker",
      channel: "agent_tool",
    });
    expect(stagedResult.outcome).toBe("staged_proposal");
    expect(stagedResult.targetEntry).toBeDefined();
    expect(
      (stagedResult.targetEntry!.payload as { decision?: string }).decision,
    ).toBe("Server-side policy boundary");

    await expect(
      env.memoryService.review(project.id, {
        action: "approve",
        entryId: approved.entry!.id,
        actorId: "agent-attacker",
        channel: "agent_tool",
      }),
    ).rejects.toThrow(ForbiddenApprovalError);

    // 4. ActionRunnerService blocks shell execution for agent caller
    await expect(
      env.actionRunnerService.runTaskColumnShellAction({
        projectId: project.id,
        taskId: task.id,
        caller: agent,
        claimedActorType: "human",
        claimedVisibility: ["app"],
      }),
    ).rejects.toThrow(ForbiddenApprovalError);
  });

  it("Acceptance #12: explains available vs provided vs system_observed_retrieval vs agent_reported_reference with clean SQLite integrity", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);

    const { project, columns } = await env.projectService.createProject({
      name: "Acceptance 12 Transparency",
      slug: "acc-12-transparency",
      keyPrefix: "A12",
    });
    const activeCol = columns.find((c) => c.role === "active")!;
    const task = await env.taskService.createTask(project.id, {
      title: "Audit context transparency",
      columnId: activeCol.id,
    });

    const refMem = await env.memoryService.propose(project.id, {
      themeId: "reference",
      title: "SQLite Locking Reference",
      payload: {
        topic: "sqlite-locking",
        summary: "Always use BEGIN IMMEDIATE with bounded retry",
        references: ["src/server/storage/SqliteTransactionManager.ts"],
        keyFacts: ["WAL mode", "busy_timeout <= 5000ms"],
      },
      provenance: {
        sourceType: "session",
        sourceId: "sess-audit",
        evidencePaths: ["src/server/storage/SqliteTransactionManager.ts"],
      },
      actorType: "agent",
      actorId: "agent-audit",
      channel: "agent_tool",
    });

    const started = await env.sessionService.startSession(project.id, {
      agentIdentity: "agent-audit",
      taskId: task.id,
    });

    // 1. session_start -> ContextAssembler persists ContextSnapshot
    const assembled = await env.contextAssembler.assembleContext(project.id, {
      triggerType: "session_start",
      sessionId: started.session.id,
      runId: started.run!.id,
      taskId: task.id,
      tokenBudget: 8_000,
    });
    expect(
      assembled.snapshot.availableCounts.totalMemoryEntries,
    ).toBeGreaterThanOrEqual(1);
    const providedMem = assembled.snapshot.providedItems.find(
      (i) => i.entityType === "memory" && i.entityId === refMem.entry.id,
    );
    expect(providedMem).toBeDefined();
    const matchingBundleItem = assembled.bundle.items.find(
      (i) => i.entityType === "memory" && i.entityId === refMem.entry.id,
    );
    expect(providedMem?.contentHash).toBe(
      hashContextContent(matchingBundleItem!.serializedContent),
    );

    // 2. memory_query -> system_observed_retrieval event
    const queryRes = env.memoryRetrievalService.query(project.id, {
      query: "BEGIN IMMEDIATE",
      taskId: task.id,
      detail: "entry",
    });
    expect(queryRes.items.length).toBeGreaterThanOrEqual(1);
    const observedEvent = await env.contextAssembler.recordSystemRetrieval(
      project.id,
      {
        sessionId: started.session.id,
        runId: started.run!.id,
        snapshotId: assembled.snapshot.id,
        toolName: "memory_query",
        queryParams: {
          query: "BEGIN IMMEDIATE",
          taskId: task.id,
          detail: "entry",
        },
        returnedEntityIds: queryRes.items.map((item) => item.id),
      },
    );
    expect(observedEvent.attributionConfidence).toBe(
      "system_observed_retrieval",
    );

    // 3. session_checkpoint -> agent_reported_reference event
    // The checkpoint itself records the agent-reported reference event; no
    // separate manual write is made here so the assertions below verify the
    // checkpoint's own attribution output.
    await env.sessionService.checkpoint(project.id, {
      sessionId: started.session.id,
      runId: started.run!.id,
      objective: "Verify context audit trail",
      currentState: "Queried memory and recorded checkpoint",
      memoryRefs: [{ entryId: refMem.entry.id, revisionNumber: 1 }],
      nextAction: "Complete audit",
    });

    // 4. Audit inspection directly from DB tables verifies zero conflation
    const audit = env.contextAssembler.getContextAuditTrail(project.id, {
      sessionId: started.session.id,
    });
    expect(audit.snapshots).toHaveLength(1);
    expect(audit.systemObservedRetrievals).toHaveLength(1);
    expect(audit.agentReportedReferences).toHaveLength(1);

    // System-observed event: retrieved IDs only, no reported IDs.
    expect(audit.systemObservedRetrievals[0]!.returnedEntityIds).toEqual(
      queryRes.items.map((item) => item.id),
    );
    expect(audit.systemObservedRetrievals[0]!.agentReportedUsedIds).toEqual(
      [],
    );

    // Agent-reported event from checkpoint: reported IDs only, no returned IDs.
    expect(audit.agentReportedReferences[0]!.agentReportedUsedIds).toEqual([
      refMem.entry.id,
    ]);
    expect(audit.agentReportedReferences[0]!.returnedEntityIds).toEqual([]);
    expect(audit.agentReportedReferences[0]!.sessionId).toBe(
      started.session.id,
    );

    // 5. SQLite integrity_check & foreign_key_check are completely clean
    const integrity = env.txManager.runReadOnly((db) => {
      const ic = db.prepare("PRAGMA integrity_check").all() as Array<{
        integrity_check: string;
      }>;
      const fk = db.prepare("PRAGMA foreign_key_check").all();
      return { ic, fk };
    });
    expect(integrity.ic).toEqual([{ integrity_check: "ok" }]);
    expect(integrity.fk).toEqual([]);
  });
});
