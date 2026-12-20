import { afterEach, describe, expect, it } from "vitest";
import {
  ApprovalRequiredError,
  CycleDetectedError,
  DuplicateOrConflictError,
  ForbiddenApprovalError,
  InvalidMemorySchemaError,
  VersionConflictError,
} from "../../src/server/index.js";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

describe("M2 Dynamic Memory Governance, 4-Layer Dedup & Acceptance #2-#6, #13", () => {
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
      name: "Memory Governance Project",
      keyPrefix: "MEM",
      slug: "memory-gov",
    });
    return { env, projectId: project.id };
  }

  it("Acceptance #2: validates theme payload schema and creates proposed/observed entry + rev 1 + FTS + TimelineEvent", async () => {
    const { env, projectId } = await setupProject();

    await expect(
      env.memoryService.propose(projectId, {
        themeId: "architecture",
        title: "Invalid Architecture Entry",
        payload: { component: "sqlite" }, // missing required 'decision'
        provenance: { sourceType: "manual", sourceId: "user-1" },
      }),
    ).rejects.toBeInstanceOf(InvalidMemorySchemaError);

    const created = await env.memoryService.propose(projectId, {
      themeId: "architecture",
      title: "Use SQLite WAL mode",
      payload: {
        component: "sqlite-storage",
        decision: "Use SQLite in WAL mode with BEGIN IMMEDIATE transactions",
        alternativesConsidered: ["Postgres"],
        tradeoffs: ["Single-host local storage"],
        constraints: ["Zero native C++ addons"],
        affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
      },
      tags: ["sqlite", "storage"],
      provenance: {
        sourceType: "session",
        sourceId: "sess-1",
      },
      actorType: "agent",
      actorId: "agent-1",
      channel: "agent_tool",
    });

    expect(created.entry.status).toBe("proposed");
    expect(created.entry.reliability).toBe("observed");
    expect(created.entry.approvedBy).toBeNull();
    expect(created.entry.canonicalKey).toBe("architecture:sqlite-storage");
    expect(created.revision.revisionNumber).toBe(1);
    expect(created.revision.changeType).toBe("create");

    const ftsHits = env.txManager.runReadOnly((db) =>
      env.memoryRepo.searchFts(db, projectId, "WAL IMMEDIATE", {
        statuses: ["proposed"],
      }),
    );
    expect(ftsHits.some((h) => h.entry.id === created.entry.id)).toBe(true);

    const timeline = env.timelineService.listEvents(projectId, {
      category: "memory",
    });
    expect(timeline.items.some((e) => e.eventType === "MemoryCreated")).toBe(
      true,
    );
  });

  it("POD-04 & POD-06: operational themes (reference/troubleshooting) auto-verify with evidence; governed themes require human approval", async () => {
    const { env, projectId } = await setupProject();

    // Reference without concrete evidence -> active + observed
    const refObserved = await env.memoryService.propose(projectId, {
      themeId: "reference",
      title: "Local Dev Port",
      payload: {
        topic: "dev-port",
        system: "vite",
        summary: "Vite dev server runs on port 5173.",
        keyFacts: ["Port 5173"],
        references: ["package.json"],
      },
      provenance: { sourceType: "session", sourceId: "sess-1" },
      actorType: "agent",
      actorId: "agent-1",
      channel: "agent_tool",
    });
    expect(refObserved.entry.status).toBe("active");
    expect(refObserved.entry.reliability).toBe("observed");

    // Troubleshooting with concrete evidence -> active + verified
    const tsVerified = await env.memoryService.propose(projectId, {
      themeId: "troubleshooting",
      title: "SQLITE_BUSY on concurrent startup",
      payload: {
        symptomKey: "sqlite-busy-startup",
        component: "migration-runner",
        symptom:
          "Concurrent MigrationRunner calls contend on schema_migrations",
        rootCause: "Parallel BEGIN IMMEDIATE without retry",
        resolution: "Use bounded SQLITE_BUSY retry with clamped busy_timeout",
        prevention: "Always route through SqliteTransactionManager",
        affectedPaths: ["src/server/storage/migrations/MigrationRunner.ts"],
      },
      provenance: {
        sourceType: "run",
        sourceId: "run-42",
        runId: "run-42",
        evidencePaths: ["src/server/storage/migrations/MigrationRunner.ts"],
      },
      actorType: "agent",
      actorId: "agent-1",
      channel: "agent_tool",
    });
    expect(tsVerified.entry.status).toBe("active");
    expect(tsVerified.entry.reliability).toBe("verified");
  });

  it("Acceptance #3: Layer 1/2 detects duplicate canonicalKey and enrich merges additive fields into rev 2", async () => {
    const { env, projectId } = await setupProject();

    const first = await env.memoryService.propose(projectId, {
      themeId: "architecture",
      title: "SQLite Storage",
      payload: {
        component: "sqlite-storage",
        decision: "Use node:sqlite DatabaseSync",
        alternativesConsidered: ["better-sqlite3"],
        tradeoffs: [],
        constraints: [],
        affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
      },
      provenance: { sourceType: "manual", sourceId: "u1" },
    });

    await expect(
      env.memoryService.propose(projectId, {
        themeId: "architecture",
        title: "SQLite Storage Duplicate",
        payload: {
          component: "sqlite-storage",
          decision: "Use node:sqlite DatabaseSync",
          alternativesConsidered: ["sql.js"],
          tradeoffs: [],
          constraints: [],
          affectedPaths: ["src/server/storage/sqliteErrors.ts"],
        },
        provenance: { sourceType: "manual", sourceId: "u1" },
      }),
    ).rejects.toBeInstanceOf(DuplicateOrConflictError);

    // Enrich merges additive arrays without losing rev 1 values
    const enriched = await env.memoryService.mutate(projectId, {
      entryId: first.entry.id,
      op: "enrich",
      expectedRevision: 1,
      payloadPatch: {
        alternativesConsidered: ["sql.js"],
        affectedPaths: ["src/server/storage/sqliteErrors.ts"],
      },
      changeReason: "Add missing path and alternative",
      provenance: {
        sourceType: "git_commit",
        sourceId: "abc123",
        commitSha: "abc123",
      },
    });

    expect(enriched.outcome).toBe("updated");
    expect(enriched.entry.currentRevision).toBe(2);
    expect(enriched.entry.payload["alternativesConsidered"]).toEqual([
      "better-sqlite3",
      "sql.js",
    ]);
    expect(enriched.entry.affectedPaths).toEqual([
      "src/server/storage/SqliteTransactionManager.ts",
      "src/server/storage/sqliteErrors.ts",
    ]);

    // Stale expectedRevision throws VersionConflictError
    await expect(
      env.memoryService.mutate(projectId, {
        entryId: first.entry.id,
        op: "enrich",
        expectedRevision: 1,
        payloadPatch: { tradeoffs: ["Local only"] },
        changeReason: "Stale write",
        provenance: { sourceType: "manual", sourceId: "u1" },
      }),
    ).rejects.toBeInstanceOf(VersionConflictError);
  });

  it("Acceptance #4 & #5: detects semantic contradiction without overwrite, blocks agent overwrite of approved entry, and resolves via human review", async () => {
    const { env, projectId } = await setupProject();

    const c1 = await env.memoryService.propose(projectId, {
      themeId: "constraint",
      title: "Node.js minimum version",
      payload: {
        kind: "runtime",
        subject: "node-version",
        statement: "Require Node.js >= 22.13.0 for node:sqlite",
        impact: "Unsupported on Node 20",
      },
      provenance: {
        sourceType: "task",
        sourceId: "KBG-1",
        evidencePaths: ["package.json"],
      },
    });

    // Human UI approves c1; agent channel is forbidden from approving
    await expect(
      env.memoryService.review(projectId, {
        action: "approve",
        entryId: c1.entry.id,
        actorId: "agent-1",
        channel: "agent_tool",
      }),
    ).rejects.toBeInstanceOf(ForbiddenApprovalError);

    const approved = await env.memoryService.review(projectId, {
      action: "approve",
      entryId: c1.entry.id,
      actorId: "human-po",
      channel: "human_ui",
      reason: "Verified against package.json",
    });
    expect(approved.entry?.status).toBe("active");
    expect(approved.entry?.reliability).toBe("approved");
    expect(approved.entry?.approvedBy).toBe("human-po");

    // Acceptance #5: Agent calling correct on approved entry stages a proposed successor without overwriting approved entry
    const agentCorrect = await env.memoryService.mutate(projectId, {
      entryId: c1.entry.id,
      op: "correct",
      payloadPatch: {
        statement: "Require Node.js >= 24.0.0",
      },
      changeReason: "Bump runtime constraint",
      provenance: { sourceType: "session", sourceId: "sess-2" },
      actorType: "agent",
      actorId: "agent-1",
      channel: "agent_tool",
    });
    expect(agentCorrect.outcome).toBe("staged_proposal");
    expect(agentCorrect.entry.status).toBe("proposed");

    const stillApproved = env.txManager.runReadOnly((db) =>
      env.memoryRepo.requireById(db, projectId, c1.entry.id),
    );
    expect(stillApproved.reliability).toBe("approved");
    expect(stillApproved.payload["statement"]).toBe(
      "Require Node.js >= 22.13.0 for node:sqlite",
    );

    // Proposing conflicting entry with allowConflictCreation records an open MemoryConflict
    const c2 = await env.memoryService.propose(projectId, {
      themeId: "constraint",
      title: "Node.js 20 compatibility",
      payload: {
        kind: "runtime",
        subject: "node-version",
        statement: "Support Node.js 20 LTS",
        impact: "Requires fallback driver",
      },
      allowConflictCreation: true,
      provenance: { sourceType: "session", sourceId: "sess-3" },
    });
    expect(c2.conflictsCreated.length).toBeGreaterThanOrEqual(1);
    const conflict = c2.conflictsCreated[0]!;
    expect(conflict.status).toBe("open");

    // Resolve conflict via human_ui superseding entry B (c2)
    const resolved = await env.memoryService.review(projectId, {
      action: "resolve_conflict",
      conflictId: conflict.id,
      resolution: "supersede_b",
      actorId: "human-po",
      channel: "human_ui",
      reason: "Node 22.13+ is mandatory for node:sqlite",
    });
    expect(resolved.conflict?.status).toBe("resolved");
    expect(resolved.supersededEntry?.id).toBe(c2.entry.id);
  });

  it("Acceptance #6: full create -> enrich -> correct -> supersede -> restore revision lineage + cycle detection", async () => {
    const { env, projectId } = await setupProject();

    const p1 = await env.memoryService.propose(projectId, {
      themeId: "reference",
      title: "API Endpoint",
      payload: {
        topic: "healthcheck",
        system: "server",
        summary: "Healthcheck is /healthz",
        keyFacts: ["Returns 200 OK"],
        references: ["src/server/index.ts"],
      },
      provenance: {
        sourceType: "run",
        sourceId: "run-1",
        runId: "run-1",
      },
      actorType: "agent",
      actorId: "agent-1",
      channel: "agent_tool",
    });

    await env.memoryService.mutate(projectId, {
      entryId: p1.entry.id,
      op: "enrich",
      payloadPatch: { keyFacts: ["Includes SQLite ping"] },
      changeReason: "Add SQLite ping detail",
      provenance: { sourceType: "run", sourceId: "run-2", runId: "run-2" },
    });

    await env.memoryService.mutate(projectId, {
      entryId: p1.entry.id,
      op: "correct",
      payloadPatch: { summary: "Healthcheck is /api/healthz" },
      changeReason: "Path prefix added",
      provenance: { sourceType: "run", sourceId: "run-3", runId: "run-3" },
    });

    const p2 = await env.memoryService.propose(projectId, {
      themeId: "reference",
      title: "API Endpoint v2",
      payload: {
        topic: "healthcheck-v2",
        system: "server",
        summary: "v2 healthcheck is /v2/healthz",
        keyFacts: [],
        references: [],
      },
      provenance: { sourceType: "run", sourceId: "run-4", runId: "run-4" },
    });

    await env.memoryService.mutate(projectId, {
      entryId: p1.entry.id,
      op: "supersede",
      supersededById: p2.entry.id,
      changeReason: "Replaced by v2",
      provenance: { sourceType: "run", sourceId: "run-4", runId: "run-4" },
    });

    // Cycle check: p2 cannot be superseded by p1
    await expect(
      env.memoryService.mutate(projectId, {
        entryId: p2.entry.id,
        op: "supersede",
        supersededById: p1.entry.id,
        changeReason: "Cycle attempt",
        provenance: { sourceType: "run", sourceId: "run-5", runId: "run-5" },
      }),
    ).rejects.toBeInstanceOf(CycleDetectedError);

    // Deprecate & restore p2 from revision 1 -> forward revision without deleting intermediate revs
    await env.memoryService.mutate(projectId, {
      entryId: p2.entry.id,
      op: "deprecate",
      changeReason: "Temporary deprecation",
      provenance: { sourceType: "manual", sourceId: "u1" },
    });
    const restored = await env.memoryService.mutate(projectId, {
      entryId: p2.entry.id,
      op: "restore",
      targetRevision: 1,
      changeReason: "Restore v2 endpoint",
      provenance: { sourceType: "manual", sourceId: "u1" },
    });
    expect(restored.entry.status).toBe("active");
    expect(restored.entry.currentRevision).toBe(3);

    const queried = env.memoryRetrievalService.query(projectId, {
      includeRevisions: true,
      entryId: p1.entry.id,
    });
    expect(queried.revisions?.map((r) => r.changeType)).toEqual([
      "create",
      "enrich",
      "correct",
      "supersede",
    ]);
    expect(queried.revisions?.[2]?.previousPayload?.["summary"]).toBe(
      "Healthcheck is /healthz",
    );
  });

  it("Acceptance #13 (Memory Fault-Injection): mid-transaction failure rolls back memory_entries, memory_revisions, and fts_memory", async () => {
    const { env, projectId } = await setupProject();

    const ref = await env.memoryService.propose(projectId, {
      themeId: "reference",
      title: "Fault Injection Target",
      payload: {
        topic: "fault-test",
        summary: "Initial summary before fault",
        keyFacts: [],
        references: [],
      },
      provenance: { sourceType: "run", sourceId: "r1", runId: "r1" },
    });

    await expect(
      env.memoryService.mutate(
        projectId,
        {
          entryId: ref.entry.id,
          op: "correct",
          payloadPatch: { summary: "Corrupted summary that must rollback" },
          changeReason: "Injected failure test",
          provenance: { sourceType: "run", sourceId: "r2", runId: "r2" },
        },
        {
          onAfterEntryUpdatedInTx: () => {
            throw new Error("SIMULATED_CRASH_AFTER_MEMORY_UPDATE");
          },
        },
      ),
    ).rejects.toThrow("SIMULATED_CRASH_AFTER_MEMORY_UPDATE");

    const after = env.txManager.runReadOnly((db) => ({
      entry: env.memoryRepo.requireById(db, projectId, ref.entry.id),
      revisions: env.memoryRepo.listRevisions(db, projectId, ref.entry.id),
      ftsOld: env.memoryRepo.searchFts(db, projectId, "Initial summary"),
      ftsRolledBack: env.memoryRepo.searchFts(db, projectId, "Corrupted"),
    }));

    expect(after.entry.currentRevision).toBe(1);
    expect(after.entry.payload["summary"]).toBe("Initial summary before fault");
    expect(after.revisions).toHaveLength(1);
    expect(after.ftsOld.some((h) => h.entry.id === ref.entry.id)).toBe(true);
    expect(after.ftsRolledBack).toHaveLength(0);

    const integrity = env.txManager.checkIntegrity();
    expect(integrity.quickCheckOk).toBe(true);
    expect(integrity.foreignKeyViolations).toEqual([]);
  });

  it("POD-07 & SQLite invariants: supports custom project themes while protecting governed themes and revision immutability", async () => {
    const { env, projectId } = await setupProject();

    // Cannot downgrade governed theme
    await expect(
      env.txManager.runInTransaction((db) => {
        env.memoryThemeRepo.upsertProjectTheme(db, {
          projectId,
          themeId: "architecture",
          schemaVersion: 1,
          displayName: "Architecture",
          description: "Attempted downgrade",
          jsonSchema: "{}",
          canonicalKeyFields: ["component"],
          contradictionCheckFields: ["component"],
          approvalPolicy: "verify_with_evidence",
        });
      }),
    ).rejects.toThrow(/approval_required/);

    // Custom project theme allowed
    await env.txManager.runInTransaction((db) => {
      env.memoryThemeRepo.upsertProjectTheme(db, {
        projectId,
        themeId: "runbook",
        schemaVersion: 1,
        displayName: "Runbook",
        description: "Operational runbooks",
        jsonSchema: '{"type":"object"}',
        canonicalKeyFields: ["service"],
        contradictionCheckFields: ["service"],
        approvalPolicy: "verify_with_evidence",
      });
    });

    const custom = await env.memoryService.propose(projectId, {
      themeId: "runbook",
      title: "Restart Worker",
      payload: { service: "worker", steps: ["systemctl restart worker"] },
      provenance: { sourceType: "manual", sourceId: "ops" },
    });
    expect(custom.entry.status).toBe("active");

    // memory_revisions BEFORE UPDATE trigger blocks mutation
    await expect(
      env.txManager.runInTransaction((db) => {
        db.prepare(
          `UPDATE memory_revisions SET change_reason = 'tampered' WHERE entry_id = ?;`,
        ).run(custom.entry.id);
      }),
    ).rejects.toThrow(/MEMORY_REVISION_APPEND_ONLY/);

    // Normative field edit via enrich throws ApprovalRequiredError
    const gov = await env.memoryService.propose(projectId, {
      themeId: "convention",
      title: "Strict TS",
      payload: {
        area: "typescript",
        topic: "any-ban",
        standard: "Never use any",
        rationale: "Type safety",
      },
      provenance: { sourceType: "manual", sourceId: "u1" },
    });
    await expect(
      env.memoryService.mutate(projectId, {
        entryId: gov.entry.id,
        op: "enrich",
        payloadPatch: { standard: "Allow any in tests" },
        changeReason: "Bypass attempt",
        provenance: { sourceType: "manual", sourceId: "u1" },
      }),
    ).rejects.toBeInstanceOf(ApprovalRequiredError);
  });

  it("blocks agent restore of human-rejected operational memory and replays idempotencyKey (P1)", async () => {
    const { env, projectId } = await setupProject();
    const first = await env.memoryService.propose(projectId, {
      themeId: "reference",
      title: "SQLite Docs",
      idempotencyKey: "mem-idem-1",
      payload: {
        topic: "sqlite-wal",
        system: "sqlite",
        summary: "WAL mode documentation link",
        references: ["https://sqlite.org/wal.html"],
      },
      provenance: { sourceType: "manual", sourceId: "p1-test" },
    });

    const replay = await env.memoryService.propose(projectId, {
      themeId: "reference",
      title: "SQLite Docs",
      idempotencyKey: "mem-idem-1",
      payload: {
        topic: "sqlite-wal",
        system: "sqlite",
        summary: "WAL mode documentation link",
        references: ["https://sqlite.org/wal.html"],
      },
      provenance: { sourceType: "manual", sourceId: "p1-test" },
    });
    expect(replay.entry.id).toBe(first.entry.id);
    expect(replay.revision.id).toBe(first.revision.id);

    // Simulate a human-rejected operational entry (status='rejected', reliability!='approved').
    await env.txManager.runInTransaction((db) => {
      db.prepare(
        `UPDATE memory_entries SET status = 'rejected', reliability = 'observed' WHERE project_id = ? AND id = ?;`,
      ).run(projectId, first.entry.id);
    });

    await expect(
      env.memoryService.mutate(projectId, {
        entryId: first.entry.id,
        op: "restore",
        changeReason: "Agent attempting to restore rejected reference",
        provenance: { sourceType: "manual", sourceId: "agent-retry" },
        actorType: "agent",
        actorId: "agent-1",
        channel: "agent_tool",
      }),
    ).rejects.toBeInstanceOf(ApprovalRequiredError);
  });
});
