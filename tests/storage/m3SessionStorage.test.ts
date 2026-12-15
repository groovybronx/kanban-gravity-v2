import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALL_MIGRATIONS,
  AgentSessionRepository,
  AgentSessionSchema,
  ContextRetrievalEventSchema,
  ContextSnapshotRepository,
  ContextSnapshotSchema,
  ExecutionRunRepository,
  ExecutionRunSchema,
  MIGRATION_0001_M1_CORE_WORK_DOMAIN,
  MIGRATION_0002_M2_DYNAMIC_MEMORY,
  MigrationRunner,
  SessionCheckpointRepository,
  SessionCheckpointSchema,
  SqliteTransactionManager,
  type AgentSession,
  type ContextRetrievalEvent,
  type ContextSnapshot,
  type ExecutionRun,
  type SessionCheckpoint,
  type SqlMigration,
} from "../../src/server/index.js";
import { createTestWorkspaceEnv } from "../helpers/testEnv.js";

const T0 = "2026-12-15T01:00:00.000Z";
const T1 = "2026-12-15T01:01:00.000Z";
const T2 = "2026-12-15T01:02:00.000Z";
const T3 = "2026-12-15T01:05:00.000Z";

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "sess-1",
    projectId: "proj-1",
    agentIdentity: "agent-alpha",
    externalConversationId: "conv-1",
    status: "active",
    activeTaskId: "task-1",
    bootId: "boot-1",
    ownerPid: 4242,
    ownerProcessStartIdentity: "darwin-ps-lstart:Tue Dec 15 01:00:00 2026",
    startedAt: T0,
    lastHeartbeatAt: T0,
    endedAt: null,
    ...overrides,
  };
}

function makeRun(overrides: Partial<ExecutionRun> = {}): ExecutionRun {
  return {
    id: "run-1",
    projectId: "proj-1",
    sessionId: "sess-1",
    taskId: "task-1",
    parentRunId: null,
    status: "running",
    ownerBootId: "boot-1",
    ownerPid: 4242,
    ownerProcessStartIdentity: "darwin-ps-lstart:Tue Dec 15 01:00:00 2026",
    leaseExpiresAt: T2,
    heartbeatSeq: 1,
    fencingToken: 1,
    startedAt: T0,
    lastActivityAt: T0,
    completedAt: null,
    summary: null,
    result: null,
    error: null,
    blockerReason: null,
    interruptionReason: null,
    touchedFiles: ["src/server/index.ts"],
    gitBranch: "feat/m3-1-session-schema-storage",
    gitCommitSha: "abc1234",
    ...overrides,
  };
}

function makeCheckpoint(
  overrides: Partial<SessionCheckpoint> = {},
): SessionCheckpoint {
  return {
    id: "chk-1",
    projectId: "proj-1",
    sessionId: "sess-1",
    taskId: "task-1",
    runId: "run-1",
    objective: "Implement M3 schema and repositories",
    currentState: "Migration 0003 written",
    completedWork: ["Created session.ts schemas"],
    recentActions: ["Wrote 0003_m3_session_continuity.ts"],
    decisions: ["Use fencing_token + monotonic heartbeat_seq"],
    assumptions: ["SQLite WAL enabled"],
    blockers: [],
    memoryRefs: [{ entryId: "mem-1", revisionNumber: 1 }],
    nextAction: "Run storage tests",
    gitBranch: "feat/m3-1-session-schema-storage",
    gitHeadSha: "abc1234",
    staleIfPaths: [
      { path: "src/shared/schemas/session.ts", mtimeMs: 1700000000 },
    ],
    freshness: "unverified",
    stalenessReasons: [],
    idempotencyKey: "idem-chk-1",
    createdAt: T1,
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<ContextSnapshot> = {},
): ContextSnapshot {
  return {
    id: "ctx-1",
    projectId: "proj-1",
    sessionId: "sess-1",
    runId: "run-1",
    taskId: "task-1",
    triggerType: "session_start",
    tokenBudget: 4000,
    tokenEstimate: 1250,
    truncated: false,
    availableCounts: {
      activeTasks: 3,
      memoryEntriesByTheme: { architecture: 2, reference: 1 },
      checkpoints: 1,
      totalMemoryEntries: 3,
    },
    providedItems: [
      {
        entityType: "memory",
        entityId: "mem-1",
        revisionNumber: 1,
        contentHash: "sha256:deadbeef",
        section: "project_memory",
        tokens: 250,
      },
    ],
    createdAt: T1,
    ...overrides,
  };
}

function makeRetrievalEvent(
  overrides: Partial<ContextRetrievalEvent> = {},
): ContextRetrievalEvent {
  return {
    id: "cre-1",
    projectId: "proj-1",
    sessionId: "sess-1",
    runId: "run-1",
    snapshotId: "ctx-1",
    toolName: "memory_query",
    queryParamsJson: JSON.stringify({ query: "SQLite WAL" }),
    returnedEntityIds: ["mem-1", "mem-2"],
    agentReportedUsedIds: [],
    attributionConfidence: "system_observed_retrieval",
    createdAt: T1,
    ...overrides,
  };
}

describe("M3 Phase 1 — Schemas, Migration 0003, and Storage Repositories", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  describe("Zod domain schemas", () => {
    it("validates well-formed M3 entities and rejects invalid lifecycle/budget states", () => {
      expect(AgentSessionSchema.safeParse(makeSession()).success).toBe(true);
      expect(
        AgentSessionSchema.safeParse(
          makeSession({ status: "completed", endedAt: null }),
        ).success,
      ).toBe(false);
      expect(
        AgentSessionSchema.safeParse(
          makeSession({ status: "active", endedAt: T1 }),
        ).success,
      ).toBe(false);

      expect(ExecutionRunSchema.safeParse(makeRun()).success).toBe(true);
      expect(
        ExecutionRunSchema.safeParse(
          makeRun({ id: "run-1", parentRunId: "run-1" }),
        ).success,
      ).toBe(false);
      expect(
        ExecutionRunSchema.safeParse(
          makeRun({ status: "failed", completedAt: null }),
        ).success,
      ).toBe(false);

      expect(SessionCheckpointSchema.safeParse(makeCheckpoint()).success).toBe(
        true,
      );
      expect(ContextSnapshotSchema.safeParse(makeSnapshot()).success).toBe(
        true,
      );
      expect(
        ContextSnapshotSchema.safeParse(
          makeSnapshot({ tokenBudget: 500, tokenEstimate: 501 }),
        ).success,
      ).toBe(false);
      expect(
        ContextRetrievalEventSchema.safeParse(makeRetrievalEvent()).success,
      ).toBe(true);
    });
  });

  describe("M2 -> M3 upgrade and rollback integrity", () => {
    it("upgrades an existing M2 database to M3 with backup while preserving M1/M2 data and memory revision immutability", async () => {
      const env = await createTestWorkspaceEnv({ runMigrations: false });
      cleanups.push(env.cleanup);
      const backupDir = join(env.tempDir, "backups");

      // Step 1: Apply only M1 + M2
      const m2Runner = new MigrationRunner(env.txManager, [
        MIGRATION_0001_M1_CORE_WORK_DOMAIN,
        MIGRATION_0002_M2_DYNAMIC_MEMORY,
      ]);
      const m2Res = await m2Runner.run();
      expect(m2Res.applied.map((m) => m.version)).toEqual([1, 2]);

      // Seed M1 + M2 data before M3 upgrade
      const { project } = await env.projectService.createProject({
        name: "Upgrade Target",
        slug: "upgrade-target",
        keyPrefix: "UPG",
      });
      const task = await env.taskService.createTask(project.id, {
        title: "Existing M1 Task",
      });
      const memResult = await env.memoryService.propose(project.id, {
        themeId: "architecture",
        title: "Existing M2 Memory",
        payload: {
          component: "sqlite-storage",
          decision: "Keep WAL mode across M3 migration",
          alternativesConsidered: ["Rollback journal"],
          tradeoffs: ["Local single-host storage"],
          constraints: ["Zero native addons"],
          affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
        },
        provenance: { sourceType: "session", sourceId: "sess-m2" },
        actorType: "agent",
        actorId: "agent-m2",
        channel: "agent_tool",
      });

      // Step 2: Upgrade to M3
      const m3Runner = new MigrationRunner(env.txManager, ALL_MIGRATIONS);
      const upgrade = await m3Runner.run({ backupDir });
      expect(upgrade.applied.map((m) => m.version)).toEqual([3]);
      expect(upgrade.backupPath).not.toBeNull();
      expect(existsSync(upgrade.backupPath ?? "")).toBe(true);

      // Verify M1 + M2 data intact and PRAGMA integrity passes
      const loadedTask = env.taskService.getTask(project.id, task.id);
      expect(loadedTask.title).toBe("Existing M1 Task");
      const loadedMem = env.txManager.runReadOnly((db) =>
        env.memoryRepo.findById(db, project.id, memResult.entry.id),
      );
      expect(loadedMem?.title).toBe("Existing M2 Memory");

      // Memory revision immutability trigger still enforced
      await expect(
        env.txManager.runInTransaction((db) => {
          db.prepare(
            "UPDATE memory_revisions SET title = 'mutated' WHERE entry_id = ?;",
          ).run(memResult.entry.id);
        }),
      ).rejects.toThrow(/MEMORY_REVISION_APPEND_ONLY/);

      const integrity = env.txManager.checkIntegrity();
      expect(integrity.quickCheckOk).toBe(true);
      expect(integrity.foreignKeyViolations).toEqual([]);
    });

    it("rolls back a failing migration cleanly without leaving partial DDL or advancing schema_migrations", async () => {
      const tx = await SqliteTransactionManager.open({ dbPath: ":memory:" });
      cleanups.push(() => tx.close());

      const brokenM3: SqlMigration = {
        version: 3,
        name: "0003_broken_m3",
        sql: `
          CREATE TABLE partial_should_rollback (id TEXT PRIMARY KEY);
          INVALID SQL STATEMENT HERE;
        `,
      };

      const runner = new MigrationRunner(tx, [
        MIGRATION_0001_M1_CORE_WORK_DOMAIN,
        MIGRATION_0002_M2_DYNAMIC_MEMORY,
        brokenM3,
      ]);

      await expect(runner.run()).rejects.toThrow();

      tx.runReadOnly((db) => {
        const applied = db
          .prepare(
            "SELECT version FROM schema_migrations ORDER BY version ASC;",
          )
          .all() as Array<{ version: number }>;
        expect(applied.map((r) => r.version)).toEqual([1, 2]);

        const partialTable = db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'partial_should_rollback';",
          )
          .get();
        expect(partialTable).toBeUndefined();
      });
    });
  });

  describe("Repositories, FK constraints, uniqueness, immutability, and fencing", () => {
    it("round-trips sessions, runs, checkpoints, snapshots, and retrieval events and enforces fencing", async () => {
      const env = await createTestWorkspaceEnv();
      cleanups.push(env.cleanup);

      const { project } = await env.projectService.createProject({
        name: "M3 Storage",
        slug: "m3-storage",
        keyPrefix: "M3S",
      });
      const task = await env.taskService.createTask(project.id, {
        title: "Build M3 storage",
      });

      const sessionRepo = new AgentSessionRepository();
      const runRepo = new ExecutionRunRepository();
      const checkpointRepo = new SessionCheckpointRepository();
      const contextRepo = new ContextSnapshotRepository();

      const session = makeSession({
        id: "sess-alpha",
        projectId: project.id,
        activeTaskId: task.id,
      });
      const run = makeRun({
        id: "run-alpha",
        projectId: project.id,
        sessionId: session.id,
        taskId: task.id,
      });
      const checkpoint = makeCheckpoint({
        id: "chk-alpha",
        projectId: project.id,
        sessionId: session.id,
        taskId: task.id,
        runId: run.id,
      });
      const snapshot = makeSnapshot({
        id: "ctx-alpha",
        projectId: project.id,
        sessionId: session.id,
        runId: run.id,
        taskId: task.id,
      });
      const retrievalSystem = makeRetrievalEvent({
        id: "cre-sys",
        projectId: project.id,
        sessionId: session.id,
        runId: run.id,
        snapshotId: snapshot.id,
        attributionConfidence: "system_observed_retrieval",
      });
      const retrievalAgent = makeRetrievalEvent({
        id: "cre-agent",
        projectId: project.id,
        sessionId: session.id,
        runId: run.id,
        snapshotId: snapshot.id,
        toolName: "session_checkpoint",
        returnedEntityIds: [],
        agentReportedUsedIds: ["mem-1"],
        attributionConfidence: "agent_reported_reference",
        createdAt: T2,
      });

      await env.txManager.runInTransaction((db) => {
        sessionRepo.insert(db, session);
        runRepo.insert(db, run);
        checkpointRepo.insert(db, checkpoint);
        contextRepo.insertSnapshot(db, snapshot);
        contextRepo.insertRetrievalEvent(db, retrievalSystem);
        contextRepo.insertRetrievalEvent(db, retrievalAgent);
      });

      // Verify reads
      env.txManager.runReadOnly((db) => {
        expect(sessionRepo.findById(db, session.id)).toEqual(session);
        expect(
          sessionRepo.listByProject(db, project.id, { status: "active" }),
        ).toHaveLength(1);
        expect(runRepo.findById(db, run.id)).toEqual(run);
        expect(runRepo.findActiveByTask(db, project.id, task.id)?.id).toBe(
          run.id,
        );
        expect(
          runRepo.listRunningWithExpiredLease(db, project.id, T3),
        ).toHaveLength(1);
        expect(
          runRepo.listRunningWithExpiredLease(db, project.id, T1),
        ).toHaveLength(0);
        expect(checkpointRepo.findById(db, checkpoint.id)).toEqual(checkpoint);
        expect(
          checkpointRepo.findByIdempotencyKey(db, project.id, "idem-chk-1")?.id,
        ).toBe(checkpoint.id);
        expect(checkpointRepo.findLatestBySession(db, session.id)?.id).toBe(
          checkpoint.id,
        );
        expect(
          checkpointRepo.findLatestByTask(db, project.id, task.id)?.id,
        ).toBe(checkpoint.id);
        expect(checkpointRepo.findLatestByRun(db, run.id)?.id).toBe(
          checkpoint.id,
        );
        expect(contextRepo.findSnapshotById(db, snapshot.id)).toEqual(snapshot);
        expect(
          contextRepo.listSnapshotsByProject(db, project.id, {
            sessionId: session.id,
          }),
        ).toHaveLength(1);
        expect(
          contextRepo.listRetrievalEvents(db, project.id, {
            attributionConfidence: "system_observed_retrieval",
          }),
        ).toEqual([retrievalSystem]);
        expect(
          contextRepo.listRetrievalEvents(db, project.id, {
            attributionConfidence: "agent_reported_reference",
          }),
        ).toEqual([retrievalAgent]);
      });

      // Heartbeat fencing & monotonic heartbeat_seq
      await env.txManager.runInTransaction((db) => {
        // Stale fencing token rejected
        expect(
          runRepo.updateHeartbeatWithFencing(db, {
            runId: run.id,
            expectedFencingToken: 99,
            nextHeartbeatSeq: 2,
            leaseExpiresAt: T3,
            lastActivityAt: T1,
          }),
        ).toBe(false);

        // Non-monotonic heartbeatSeq rejected
        expect(
          runRepo.updateHeartbeatWithFencing(db, {
            runId: run.id,
            expectedFencingToken: 1,
            nextHeartbeatSeq: 1,
            leaseExpiresAt: T3,
            lastActivityAt: T1,
          }),
        ).toBe(false);

        // Valid heartbeat succeeds
        expect(
          runRepo.updateHeartbeatWithFencing(db, {
            runId: run.id,
            expectedFencingToken: 1,
            nextHeartbeatSeq: 2,
            leaseExpiresAt: T3,
            lastActivityAt: T1,
          }),
        ).toBe(true);

        // Transition to interrupted with fencing bump
        expect(
          runRepo.transitionStatusWithFencing(db, {
            runId: run.id,
            expectedFencingToken: 1,
            nextStatus: "interrupted",
            lastActivityAt: T2,
            interruptionReason: "dead_process_exited",
            bumpFencingToken: true,
          }),
        ).toBe(true);

        // Old owner with fencingToken=1 can no longer mutate
        expect(
          runRepo.transitionStatusWithFencing(db, {
            runId: run.id,
            expectedFencingToken: 1,
            nextStatus: "awaiting_review",
            lastActivityAt: T3,
          }),
        ).toBe(false);
      });

      // Retry run with parentRunId succeeds once prior run is interrupted
      const retryRun = makeRun({
        id: "run-retry",
        projectId: project.id,
        sessionId: session.id,
        taskId: task.id,
        parentRunId: run.id,
        status: "running",
      });
      await env.txManager.runInTransaction((db) => {
        runRepo.insert(db, retryRun);
      });
      expect(
        env.txManager.runReadOnly((db) =>
          runRepo.findActiveByTask(db, project.id, task.id),
        )?.id,
      ).toBe("run-retry");

      // Checkpoint freshness update allowed; payload mutation blocked
      await env.txManager.runInTransaction((db) => {
        expect(
          checkpointRepo.updateFreshness(db, checkpoint.id, "stale", [
            "git_head_changed",
          ]),
        ).toBe(true);
      });
      const updatedCheckpoint = env.txManager.runReadOnly((db) =>
        checkpointRepo.findById(db, checkpoint.id),
      );
      expect(updatedCheckpoint?.freshness).toBe("stale");
      expect(updatedCheckpoint?.stalenessReasons).toEqual(["git_head_changed"]);
    });

    it("enforces SQLite FK, partial unique, CHECK, append-only triggers, and transaction rollback", async () => {
      const env = await createTestWorkspaceEnv();
      cleanups.push(env.cleanup);

      const { project } = await env.projectService.createProject({
        name: "Constraints",
        slug: "constraints",
        keyPrefix: "CON",
      });
      const task = await env.taskService.createTask(project.id, {
        title: "Guarded task",
      });

      const sessionRepo = new AgentSessionRepository();
      const runRepo = new ExecutionRunRepository();
      const checkpointRepo = new SessionCheckpointRepository();
      const contextRepo = new ContextSnapshotRepository();

      // FK failure: unknown project_id
      await expect(
        env.txManager.runInTransaction((db) => {
          sessionRepo.insert(db, makeSession({ projectId: "proj-missing" }));
        }),
      ).rejects.toThrow(/FOREIGN KEY/i);

      // Seed valid session + active run + checkpoint + snapshot + retrieval event
      const session = makeSession({
        id: "sess-c",
        projectId: project.id,
        activeTaskId: task.id,
      });
      const run1 = makeRun({
        id: "run-c1",
        projectId: project.id,
        sessionId: session.id,
        taskId: task.id,
        status: "running",
      });
      const chk1 = makeCheckpoint({
        id: "chk-c1",
        projectId: project.id,
        sessionId: session.id,
        taskId: task.id,
        runId: run1.id,
        idempotencyKey: "dup-key",
      });
      const snap1 = makeSnapshot({
        id: "ctx-c1",
        projectId: project.id,
        sessionId: session.id,
        runId: run1.id,
        taskId: task.id,
      });
      const cre1 = makeRetrievalEvent({
        id: "cre-c1",
        projectId: project.id,
        sessionId: session.id,
        runId: run1.id,
        snapshotId: snap1.id,
      });

      await env.txManager.runInTransaction((db) => {
        sessionRepo.insert(db, session);
        runRepo.insert(db, run1);
        checkpointRepo.insert(db, chk1);
        contextRepo.insertSnapshot(db, snap1);
        contextRepo.insertRetrievalEvent(db, cre1);
      });

      // Partial unique index: second active run on same task rejected
      await expect(
        env.txManager.runInTransaction((db) => {
          runRepo.insert(
            db,
            makeRun({
              id: "run-c2",
              projectId: project.id,
              sessionId: session.id,
              taskId: task.id,
              status: "queued",
            }),
          );
        }),
      ).rejects.toThrow(/UNIQUE/i);

      // ON DELETE RESTRICT: cannot delete task referenced by execution_runs
      await expect(
        env.txManager.runInTransaction((db) => {
          db.prepare("DELETE FROM tasks WHERE id = ?;").run(task.id);
        }),
      ).rejects.toThrow(/FOREIGN KEY/i);

      // Duplicate checkpoint idempotency key in same project rejected
      await expect(
        env.txManager.runInTransaction((db) => {
          checkpointRepo.insert(
            db,
            makeCheckpoint({
              id: "chk-c2",
              projectId: project.id,
              sessionId: session.id,
              taskId: task.id,
              runId: run1.id,
              idempotencyKey: "dup-key",
            }),
          );
        }),
      ).rejects.toThrow(/UNIQUE/i);

      // Immutable checkpoint payload trigger
      await expect(
        env.txManager.runInTransaction((db) => {
          db.prepare(
            "UPDATE session_checkpoints SET objective = 'rewritten' WHERE id = ?;",
          ).run(chk1.id);
        }),
      ).rejects.toThrow(/SESSION_CHECKPOINT_PAYLOAD_IMMUTABLE/);

      // ContextSnapshot token_estimate > token_budget CHECK constraint
      await expect(
        env.txManager.runInTransaction((db) => {
          contextRepo.insertSnapshot(
            db,
            makeSnapshot({
              id: "ctx-over",
              projectId: project.id,
              tokenBudget: 100,
              tokenEstimate: 101,
            }),
          );
        }),
      ).rejects.toThrow(/CHECK/i);

      // Append-only triggers on context_snapshots & context_retrieval_events
      await expect(
        env.txManager.runInTransaction((db) => {
          db.prepare(
            "UPDATE context_snapshots SET token_estimate = 0 WHERE id = ?;",
          ).run(snap1.id);
        }),
      ).rejects.toThrow(/CONTEXT_SNAPSHOT_APPEND_ONLY/);

      await expect(
        env.txManager.runInTransaction((db) => {
          db.prepare(
            "UPDATE context_retrieval_events SET tool_name = 'forged' WHERE id = ?;",
          ).run(cre1.id);
        }),
      ).rejects.toThrow(/CONTEXT_RETRIEVAL_EVENT_APPEND_ONLY/);

      // Atomic transaction rollback: failure after inserting session rolls back the session
      await expect(
        env.txManager.runInTransaction((db) => {
          sessionRepo.insert(
            db,
            makeSession({
              id: "sess-rolled-back",
              projectId: project.id,
              activeTaskId: task.id,
            }),
          );
          // Trigger constraint failure inside same transaction
          runRepo.insert(
            db,
            makeRun({
              id: "run-conflict",
              projectId: project.id,
              sessionId: "sess-rolled-back",
              taskId: task.id,
              status: "running",
            }),
          );
        }),
      ).rejects.toThrow(/UNIQUE/i);

      expect(
        env.txManager.runReadOnly((db) =>
          sessionRepo.findById(db, "sess-rolled-back"),
        ),
      ).toBeNull();
    });
  });
});
