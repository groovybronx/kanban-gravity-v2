import { afterEach, describe, expect, it } from "vitest";
import { NotFoundError, ValidationError } from "../../src/shared/errors.js";
import {
  CONTEXT_TOKEN_ESTIMATOR_CONTRACT,
  estimateContextTokens,
  hashContextContent,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

describe("M3 Phase 3 — ContextAssembler, ContextSnapshot & Acceptance #12", () => {
  const envs: TestWorkspaceEnv[] = [];

  afterEach(() => {
    while (envs.length > 0) {
      envs.pop()?.cleanup();
    }
  });

  async function setupProject(): Promise<{
    env: TestWorkspaceEnv;
    projectId: string;
  }> {
    const env = await createTestWorkspaceEnv();
    envs.push(env);
    const { project } = await env.projectService.createProject({
      name: "Context Transparency",
      slug: "context-transparency",
      keyPrefix: "CTX",
      description:
        "Verifies Available vs Provided vs Retrieved vs Agent-Reported",
    });
    return { env, projectId: project.id };
  }

  it("handles empty project context cleanly without errors", async () => {
    const { env, projectId } = await setupProject();

    const { snapshot, bundle } = await env.contextAssembler.assembleContext(
      projectId,
      {
        triggerType: "context_request",
        tokenBudget: 2_000,
      },
    );

    expect(bundle.estimatorContract).toBe(CONTEXT_TOKEN_ESTIMATOR_CONTRACT);
    expect(bundle.truncated).toBe(false);
    expect(bundle.omittedCount).toBe(0);
    expect(snapshot.availableCounts).toEqual({
      activeTasks: 0,
      memoryEntriesByTheme: {},
      checkpoints: 0,
      totalMemoryEntries: 0,
    });
    expect(bundle.items).toHaveLength(1);
    expect(bundle.items[0]?.section).toBe("project_instructions");
    expect(snapshot.providedItems).toHaveLength(1);
    expect(snapshot.tokenEstimate).toBeLessThanOrEqual(snapshot.tokenBudget);
  });

  it("produces deterministic ordering, exact snapshot-to-bundle hash match, and excludes unapproved governed memory", async () => {
    const { env, projectId } = await setupProject();

    const task = await env.taskService.createTask(projectId, {
      title: "Focused task",
      priority: "high",
    });

    // 1. Governed memory left as proposed/observed -> MUST be excluded from agent context
    const unapprovedArch = await env.memoryService.propose(projectId, {
      themeId: "architecture",
      title: "Unapproved Draft Architecture",
      payload: {
        component: "draft-cache",
        decision: "Draft decision not yet approved",
        alternativesConsidered: [],
        tradeoffs: [],
        constraints: [],
        affectedPaths: [],
      },
      provenance: { sourceType: "session", sourceId: "sess-0" },
      actorType: "agent",
      actorId: "agent-1",
      channel: "agent_tool",
    });
    expect(unapprovedArch.entry.status).toBe("proposed");

    // 2. Governed memory proposed and then approved by human -> MUST be included (with revisionNumber)
    const proposedArch = await env.memoryService.propose(projectId, {
      themeId: "architecture",
      title: "Approved SQLite WAL Decision",
      payload: {
        component: "sqlite-wal",
        decision: "Use SQLite WAL mode with BEGIN IMMEDIATE",
        alternativesConsidered: ["Rollback journal"],
        tradeoffs: ["Single-host"],
        constraints: ["No native addons"],
        affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
      },
      provenance: { sourceType: "manual", sourceId: "human-1" },
      actorType: "human",
      actorId: "human-1",
      channel: "human_ui",
    });
    const approvedArch = await env.memoryService.review(projectId, {
      action: "approve",
      entryId: proposedArch.entry.id,
      actorId: "human-1",
      channel: "human_ui",
    });
    expect(approvedArch.entry?.status).toBe("active");
    expect(approvedArch.entry?.reliability).toBe("approved");

    // 3. Operational memory (reference) with evidence -> active/verified -> included
    const operationalRef = await env.memoryService.propose(projectId, {
      themeId: "reference",
      title: "Build Command Reference",
      payload: {
        topic: "build",
        summary: "Run npm run build to emit dist/",
        references: ["package.json"],
      },
      provenance: {
        sourceType: "session",
        sourceId: "sess-ref-1",
        evidencePaths: ["package.json"],
      },
      actorType: "agent",
      actorId: "agent-1",
      channel: "agent_tool",
    });
    expect(operationalRef.entry.status).toBe("active");
    expect(operationalRef.entry.reliability).toBe("verified");

    const run1 = await env.contextAssembler.assembleContext(projectId, {
      triggerType: "session_start",
      tokenBudget: 8_000,
      taskId: task.id,
    });
    const run2 = await env.contextAssembler.assembleContext(projectId, {
      triggerType: "session_start",
      tokenBudget: 8_000,
      taskId: task.id,
    });

    // Deterministic ordering & hashes across repeated runs
    expect(run1.snapshot.providedItems).toEqual(run2.snapshot.providedItems);

    // Unapproved governed memory excluded; approved + verified included
    const providedMemIds = run1.snapshot.providedItems
      .filter((i) => i.entityType === "memory")
      .map((i) => i.entityId);
    expect(providedMemIds).toEqual([
      proposedArch.entry.id,
      operationalRef.entry.id,
    ]);
    expect(providedMemIds).not.toContain(unapprovedArch.entry.id);

    // Exact 1-to-1 match between snapshot.providedItems and bundle.items
    expect(run1.snapshot.providedItems).toHaveLength(run1.bundle.items.length);
    for (let i = 0; i < run1.bundle.items.length; i += 1) {
      const bItem = run1.bundle.items[i]!;
      const sItem = run1.snapshot.providedItems[i]!;
      expect(sItem.contentHash).toBe(
        hashContextContent(bItem.serializedContent),
      );
      expect(sItem.tokens).toBe(estimateContextTokens(bItem.serializedContent));
      if (sItem.entityType === "memory") {
        expect(sItem.revisionNumber).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("strictly enforces tokenBudget and reports truncation without conflating Available and Provided", async () => {
    const { env, projectId } = await setupProject();

    for (let i = 1; i <= 6; i += 1) {
      await env.taskService.createTask(projectId, {
        title: `Task ${i} with descriptive context payload ${"x".repeat(80)}`,
      });
    }

    // Tight budget: fits project instructions + maybe 1 task, truncating the rest
    const tight = await env.contextAssembler.assembleContext(projectId, {
      triggerType: "context_request",
      tokenBudget: 90,
    });

    expect(tight.snapshot.tokenEstimate).toBeLessThanOrEqual(90);
    expect(tight.bundle.tokenEstimate).toBe(tight.snapshot.tokenEstimate);
    expect(tight.snapshot.truncated).toBe(true);
    expect(tight.bundle.omittedCount).toBeGreaterThan(0);
    // Available still reflects all 6 active tasks even though most were omitted
    expect(tight.snapshot.availableCounts.activeTasks).toBe(6);
    expect(tight.snapshot.providedItems.length).toBeLessThan(7);

    // Ultra-tiny budget: nothing fits -> 0 tokens, truncated=true, never exceeds budget
    const tiny = await env.contextAssembler.assembleContext(projectId, {
      triggerType: "context_request",
      tokenBudget: 5,
    });
    expect(tiny.snapshot.tokenEstimate).toBe(0);
    expect(tiny.snapshot.providedItems).toEqual([]);
    expect(tiny.snapshot.truncated).toBe(true);
  });

  it("Acceptance #12: keeps Available, Provided, System-Observed Retrieved, and Agent-Reported Referenced strictly distinct", async () => {
    const { env, projectId } = await setupProject();
    const task = await env.taskService.createTask(projectId, {
      title: "Audit context transparency",
    });

    const mem = await env.memoryService.propose(projectId, {
      themeId: "reference",
      title: "SQLite Locking Reference",
      payload: {
        topic: "sqlite-locking",
        summary: "Always use BEGIN IMMEDIATE for write transactions",
        references: ["src/server/storage/SqliteTransactionManager.ts"],
      },
      provenance: {
        sourceType: "session",
        sourceId: "sess-ref-2",
        evidencePaths: ["src/server/storage/SqliteTransactionManager.ts"],
      },
      actorType: "agent",
      actorId: "agent-1",
      channel: "agent_tool",
    });

    const started = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-auditor",
      taskId: task.id,
    });

    // 1. Assemble context at session_start (Available + Provided)
    const { snapshot } = await env.contextAssembler.assembleContext(projectId, {
      triggerType: "session_start",
      tokenBudget: 4_000,
      sessionId: started.session.id,
      runId: started.run!.id,
      taskId: task.id,
    });

    // 2. Record explicit tool retrieval (System-Observed Retrieved — NOT "agent used")
    const retrieval = await env.contextAssembler.recordSystemRetrieval(
      projectId,
      {
        sessionId: started.session.id,
        runId: started.run!.id,
        snapshotId: snapshot.id,
        toolName: "memory_query",
        queryParams: { query: "BEGIN IMMEDIATE" },
        returnedEntityIds: [mem.entry.id],
      },
    );
    expect(retrieval.attributionConfidence).toBe("system_observed_retrieval");
    expect(retrieval.returnedEntityIds).toEqual([mem.entry.id]);
    expect(retrieval.agentReportedUsedIds).toEqual([]);

    // 3. Record agent-reported reference via checkpoint (Agent-Reported Referenced — NOT system-observed)
    await env.sessionService.checkpoint(projectId, {
      sessionId: started.session.id,
      runId: started.run!.id,
      objective: "Verify context audit trail",
      currentState: "Referenced SQLite locking doc",
      memoryRefs: [{ entryId: mem.entry.id, revisionNumber: 1 }],
      nextAction: "Inspect audit trail",
    });

    // 4. Inspect full scoped audit trail
    const audit = env.contextAssembler.getContextAuditTrail(projectId, {
      sessionId: started.session.id,
    });

    expect(audit.snapshots).toHaveLength(1);
    expect(audit.snapshots[0]?.id).toBe(snapshot.id);
    expect(audit.snapshots[0]?.availableCounts.totalMemoryEntries).toBe(1);
    expect(
      audit.snapshots[0]?.providedItems.some(
        (item) => item.entityId === mem.entry.id && item.revisionNumber === 1,
      ),
    ).toBe(true);

    expect(audit.systemObservedRetrievals).toHaveLength(1);
    expect(audit.systemObservedRetrievals[0]?.attributionConfidence).toBe(
      "system_observed_retrieval",
    );
    expect(audit.systemObservedRetrievals[0]?.agentReportedUsedIds).toEqual([]);

    expect(audit.agentReportedReferences).toHaveLength(1);
    expect(audit.agentReportedReferences[0]?.attributionConfidence).toBe(
      "agent_reported_reference",
    );
    expect(audit.agentReportedReferences[0]?.returnedEntityIds).toEqual([]);
    expect(audit.agentReportedReferences[0]?.agentReportedUsedIds).toEqual([
      mem.entry.id,
    ]);
  });

  it("counts project-wide active observed memory and multi-session checkpoints in availableCounts without leaking observed memory into providedItems", async () => {
    const { env, projectId } = await setupProject();

    const approvedMem = await env.memoryService.propose(projectId, {
      themeId: "reference",
      title: "Verified API contract",
      payload: {
        topic: "api-contract",
        summary: "Approved reference entry eligible for Provided context.",
        references: ["src/server/index.ts"],
      },
      provenance: {
        sourceType: "session",
        sourceId: "sess-ref-avail",
        evidencePaths: ["src/server/index.ts"],
      },
      actorType: "agent",
      actorId: "agent-a",
      channel: "agent_tool",
    });

    const observedMem = await env.memoryService.propose(projectId, {
      themeId: "troubleshooting",
      title: "Unverified symptom note",
      payload: {
        symptomKey: "wal-lock-retry",
        symptom: "Intermittent lock retry",
        component: "sqlite-tx",
        rootCause: "Contended WAL writer",
        resolution: "Investigating",
        prevention: "Keep write transactions short",
      },
      provenance: {
        sourceType: "session",
        sourceId: "sess-obs-avail",
        evidencePaths: [],
      },
      actorType: "agent",
      actorId: "agent-a",
      channel: "agent_tool",
    });
    // Ensure the troubleshooting entry is active + observed (not eligible for Provided)
    await env.txManager.runInTransaction((db) => {
      db.prepare(
        "UPDATE memory_entries SET status = 'active', reliability = 'observed' WHERE id = ?;",
      ).run(observedMem.entry.id);
    });

    const session1 = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-a",
    });
    const session2 = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-b",
    });

    await env.sessionService.checkpoint(projectId, {
      sessionId: session1.session.id,
      objective: "Session 1 work",
      currentState: "Checkpoint 1",
      nextAction: "Next 1",
    });
    await env.sessionService.checkpoint(projectId, {
      sessionId: session2.session.id,
      objective: "Session 2 work",
      currentState: "Checkpoint 2",
      nextAction: "Next 2",
    });

    const { snapshot } = await env.contextAssembler.assembleContext(projectId, {
      triggerType: "context_request",
      tokenBudget: 4_000,
      sessionId: session1.session.id,
    });

    // Available counts are project-wide: both active memories (approved + observed) and both checkpoints
    expect(snapshot.availableCounts.totalMemoryEntries).toBe(2);
    expect(snapshot.availableCounts.memoryEntriesByTheme["reference"]).toBe(1);
    expect(
      snapshot.availableCounts.memoryEntriesByTheme["troubleshooting"],
    ).toBe(1);
    expect(snapshot.availableCounts.checkpoints).toBe(2);

    // Provided items remain strictly filtered to approved/verified eligibility
    const providedIds = snapshot.providedItems.map((item) => item.entityId);
    expect(providedIds).toContain(approvedMem.entry.id);
    expect(providedIds).not.toContain(observedMem.entry.id);
  });

  it("rejects contradictory same-project and foreign cross-project context references", async () => {
    const { env, projectId } = await setupProject();
    const otherProject = await env.projectService.createProject({
      name: "Other Project",
      slug: "other-project",
      keyPrefix: "OTH",
    });

    const taskA = await env.taskService.createTask(projectId, {
      title: "Task A",
    });
    const taskB = await env.taskService.createTask(projectId, {
      title: "Task B",
    });
    const sessionA = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-a",
      taskId: taskA.id,
    });
    const sessionB = await env.sessionService.startSession(projectId, {
      agentIdentity: "agent-b",
      taskId: taskB.id,
    });

    // Contradictory runId + sessionId within the same project
    await expect(
      env.contextAssembler.assembleContext(projectId, {
        triggerType: "context_request",
        tokenBudget: 2_000,
        runId: sessionA.run!.id,
        sessionId: sessionB.session.id,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Contradictory runId + taskId within the same project
    await expect(
      env.contextAssembler.assembleContext(projectId, {
        triggerType: "context_request",
        tokenBudget: 2_000,
        runId: sessionA.run!.id,
        taskId: taskB.id,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Valid snapshot inferred from runId alone
    const { snapshot } = await env.contextAssembler.assembleContext(projectId, {
      triggerType: "context_request",
      tokenBudget: 2_000,
      runId: sessionA.run!.id,
    });
    expect(snapshot.sessionId).toBe(sessionA.session.id);
    expect(snapshot.taskId).toBe(taskA.id);

    // Contradictory retrieval referencing snapshotA under sessionB
    await expect(
      env.contextAssembler.recordSystemRetrieval(projectId, {
        sessionId: sessionB.session.id,
        snapshotId: snapshot.id,
        toolName: "memory_query",
        queryParams: {},
        returnedEntityIds: [],
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Cross-project reference fails cleanly with NotFoundError
    await expect(
      env.contextAssembler.assembleContext(otherProject.project.id, {
        triggerType: "context_request",
        tokenBudget: 2_000,
        sessionId: sessionA.session.id,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
