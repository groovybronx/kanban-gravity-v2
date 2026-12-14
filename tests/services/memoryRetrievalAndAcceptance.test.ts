import { afterEach, describe, expect, it } from "vitest";
import {
  createTestWorkspaceEnv,
  type TestWorkspaceEnv,
} from "../helpers/testEnv.js";

describe("M2 3-Tier Memory Retrieval & Acceptance #7 (500-entry ranking & tokenBudget)", () => {
  const envs: TestWorkspaceEnv[] = [];

  afterEach(() => {
    while (envs.length > 0) {
      envs.pop()?.cleanup();
    }
  });

  it("excludes deprecated/rejected/superseded/governed-observed by default and boosts task-linked entries", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);

    const { project } = await env.projectService.createProject({
      name: "Retrieval Project",
      keyPrefix: "RET",
      slug: "retrieval-proj",
    });

    const cols = env.workflowService.listColumns(project.id);
    const activeCol = cols.find((c) => c.role === "active")!;
    const task = await env.taskService.createTask(project.id, {
      title: "Harden SQLite WAL retry",
      columnId: activeCol.id,
      linkedFiles: ["src/server/storage/SqliteTransactionManager.ts"],
      tags: ["sqlite"],
    });

    // Governed observed (excluded from default active query unless includeObserved=true)
    const govObs = await env.memoryService.propose(project.id, {
      themeId: "architecture",
      title: "Proposed SQLite Sharding",
      payload: {
        component: "sqlite-sharding",
        decision: "Consider sharding",
        alternativesConsidered: [],
        tradeoffs: [],
        constraints: [],
        affectedPaths: [],
      },
      provenance: { sourceType: "session", sourceId: "s1" },
    });

    // Approved architecture entry linked to task
    const linkedArch = await env.memoryService.propose(project.id, {
      themeId: "architecture",
      title: "SQLite WAL Transaction Manager",
      payload: {
        component: "tx-manager",
        decision: "Use BEGIN IMMEDIATE with bounded SQLITE_BUSY retry",
        alternativesConsidered: [],
        tradeoffs: [],
        constraints: [],
        affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
      },
      tags: ["sqlite"],
      provenance: {
        sourceType: "task",
        sourceId: task.id,
        taskId: task.id,
        evidencePaths: ["src/server/storage/SqliteTransactionManager.ts"],
      },
    });
    await env.memoryService.review(project.id, {
      action: "approve",
      entryId: linkedArch.entry.id,
      actorId: "po",
      channel: "human_ui",
    });
    await env.entityLinkService.createLink(project.id, {
      sourceType: "task",
      sourceId: task.id,
      targetType: "memory",
      targetId: linkedArch.entry.id,
      relation: "implements",
    });

    // Unlinked operational reference
    const unlinkedRef = await env.memoryService.propose(project.id, {
      themeId: "reference",
      title: "SQLite Pragma Reference",
      payload: {
        topic: "sqlite-pragmas",
        summary: "SQLite WAL and synchronous=NORMAL reference",
        keyFacts: ["WAL mode"],
        references: [],
      },
      provenance: { sourceType: "run", sourceId: "r1", runId: "r1" },
    });

    const res = env.memoryRetrievalService.query(project.id, {
      query: "SQLite",
      taskId: task.id,
      detail: "index",
    });

    expect(res.detail).toBe("index");
    expect(res.items.some((i) => i.id === govObs.entry.id)).toBe(false);
    expect(res.items[0]?.id).toBe(linkedArch.entry.id);
    expect(res.items.some((i) => i.id === unlinkedRef.entry.id)).toBe(true);
  });

  it("Acceptance #7: ranks 500-entry corpus via FTS5 bm25, supports index-first, and enforces strict tokenBudget", async () => {
    const env = await createTestWorkspaceEnv();
    envs.push(env);

    const { project } = await env.projectService.createProject({
      name: "Scale 500 Project",
      keyPrefix: "SCL",
      slug: "scale-500",
    });

    // Seed 500 operational reference entries in batches
    for (let i = 0; i < 500; i += 1) {
      const isTarget = i === 247 || i === 412;
      await env.memoryService.propose(project.id, {
        themeId: "reference",
        title: isTarget
          ? `FTS5 BM25 Ranking Configuration ${i}`
          : `General Module Note ${i}`,
        payload: {
          topic: `topic-${i}`,
          system: isTarget ? "fts5-engine" : `module-${i % 10}`,
          summary: isTarget
            ? "FTS5 bm25 column weights prioritize title and tags over body text."
            : `Routine operational note number ${i} describing subsystem ${i % 17}.`,
          keyFacts: isTarget
            ? ["Weights: title=3.0, tags=2.0, paths=1.5, payload=1.0"]
            : [`Fact ${i}`],
          references: [],
        },
        tags: isTarget ? ["fts5", "bm25", "ranking"] : [`mod-${i % 10}`],
        allowConflictCreation: true,
        provenance: { sourceType: "run", sourceId: `r-${i}`, runId: `r-${i}` },
      });
    }

    const indexRes = env.memoryRetrievalService.query(project.id, {
      query: "FTS5 bm25 ranking weights",
      detail: "index",
      limit: 10,
    });
    expect(indexRes.items.length).toBeGreaterThanOrEqual(2);
    const topTwoIds = indexRes.items.slice(0, 2).map((i) => i.title);
    expect(topTwoIds.some((t) => t.includes("FTS5 BM25 Ranking"))).toBe(true);

    // Strict tokenBudget cap on full entry detail
    const budgetedRes = env.memoryRetrievalService.query(project.id, {
      query: "operational note",
      detail: "entry",
      limit: 50,
      tokenBudget: 800,
    });
    expect(budgetedRes.truncated).toBe(true);
    expect(budgetedRes.estimatedTokens).toBeLessThanOrEqual(800);
  }, 60_000);
});
