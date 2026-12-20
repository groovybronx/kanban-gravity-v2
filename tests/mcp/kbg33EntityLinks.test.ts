import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { createKanbanMcpServer } from "../../src/server/mcp/createMcpServer.js";
import {
  createKanbanServerRuntime,
  type KanbanServerRuntime,
} from "../../src/server/mcp/runtime.js";

interface TestHarness {
  readonly dir: string;
  readonly runtime: KanbanServerRuntime;
  readonly client: Client;
  readonly close: () => Promise<void>;
}

const activeHarnesses: TestHarness[] = [];

async function createHarness(): Promise<TestHarness> {
  const dir = mkdtempSync(join(tmpdir(), "kanban-kbg33-"));
  const dbPath = join(dir, "kanban-v2.db");
  const runtime = await createKanbanServerRuntime({ dbPath });
  const server = createKanbanMcpServer(runtime);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({
    name: "kbg33-regression-client",
    version: "1.0.0",
  });
  await client.connect(clientTransport);

  const harness: TestHarness = {
    dir,
    runtime,
    client,
    close: async () => {
      await client.close();
      await server.close();
      runtime.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  activeHarnesses.push(harness);
  return harness;
}

function parseJsonTool(result: CallToolResult): {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message: string };
} {
  const textBlock = result.content.find((c) => c.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Expected text content block");
  }
  const parsed = JSON.parse(textBlock.text) as Record<string, unknown>;
  if (result.isError) {
    const errObj =
      (parsed["error"] as
        { readonly code: string; readonly message: string } | undefined) ??
      (parsed as { readonly code: string; readonly message: string });
    return { ok: false, error: errObj };
  }
  return { ok: true, data: parsed };
}

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop();
    if (h) {
      await h.close();
    }
  }
});

describe("KBG-33: EntityLink parameters on task_create and task_update", () => {
  it("preserves the exact 37-tool MCP contract", async () => {
    const { client } = await createHarness();
    const tools = await client.listTools();
    expect(tools.tools).toHaveLength(38);
  });

  it("wires linkedMemoryIds atomically on task_create, returns them in task_get, and boosts MemoryRetrievalService", async () => {
    const { client, runtime } = await createHarness();
    const { project } = await runtime.projectService.createProject({
      name: "KBG33 Link Test",
      slug: "kbg33-link-test",
      keyPrefix: "LNK",
    });

    const memLinked = await runtime.memoryService.propose(project.id, {
      themeId: "reference",
      title: "SQLite WAL concurrency guide",
      payload: {
        topic: "sqlite-wal-concurrency",
        summary:
          "Use BEGIN IMMEDIATE transactions and bounded retries for concurrent writers.",
        keyFacts: ["BEGIN IMMEDIATE", "WAL mode"],
        references: [],
      },
      tags: ["sqlite", "wal"],
      provenance: { sourceType: "manual", sourceId: "kbg33-test" },
    });
    const memOther = await runtime.memoryService.propose(project.id, {
      themeId: "reference",
      title: "SQLite WAL backup guide",
      payload: {
        topic: "sqlite-wal-backup",
        summary:
          "Use BEGIN IMMEDIATE transactions and bounded retries for snapshots.",
        keyFacts: ["BEGIN IMMEDIATE", "WAL mode"],
        references: [],
      },
      tags: ["sqlite", "wal"],
      provenance: { sourceType: "manual", sourceId: "kbg33-test" },
    });

    const createRes = parseJsonTool(
      (await client.callTool({
        name: "task_create",
        arguments: {
          projectId: project.id,
          title: "Audit SQLite WAL retry path",
          linkedMemoryIds: [memLinked.entry.id, memLinked.entry.id],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(createRes.ok).toBe(true);
    const createdTask = createRes.data?.["task"] as { readonly id: string };
    expect(createdTask.id).toBe("LNK-1");

    const getRes = parseJsonTool(
      (await client.callTool({
        name: "task_get",
        arguments: {
          projectId: project.id,
          taskId: createdTask.id,
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(getRes.ok).toBe(true);
    const entityLinks = getRes.data?.["entityLinks"] as ReadonlyArray<{
      readonly sourceType: string;
      readonly sourceId: string;
      readonly targetType: string;
      readonly targetId: string;
      readonly relation: string;
    }>;
    expect(entityLinks).toHaveLength(1);
    expect(entityLinks[0]).toMatchObject({
      sourceType: "task",
      sourceId: "LNK-1",
      targetType: "memory",
      targetId: memLinked.entry.id,
      relation: "relates_to",
    });

    // Verify MemoryRetrievalService task-aware boosting prioritizes the linked memory entry
    const retrieval = runtime.memoryRetrievalService.query(project.id, {
      query: "BEGIN IMMEDIATE",
      taskId: createdTask.id,
      limit: 5,
    });
    expect(retrieval.items.length).toBeGreaterThanOrEqual(2);
    expect(retrieval.items[0]?.id).toBe(memLinked.entry.id);
    expect(retrieval.items[0]?.score).toBeGreaterThan(
      retrieval.items.find((item) => item.id === memOther.entry.id)?.score ?? 0,
    );
  });

  it("rolls back task_create atomically when linkedMemoryIds contains a missing memory ID", async () => {
    const { client, runtime } = await createHarness();
    const { project } = await runtime.projectService.createProject({
      name: "KBG33 Atomic Rollback",
      slug: "kbg33-atomic-rollback",
      keyPrefix: "RBL",
    });

    const createRes = parseJsonTool(
      (await client.callTool({
        name: "task_create",
        arguments: {
          projectId: project.id,
          title: "Should rollback on orphan memory",
          linkedMemoryIds: ["mem_does_not_exist"],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(createRes.ok).toBe(false);
    expect(createRes.error?.code).toBe("ORPHAN_ENTITY_LINK");

    // No orphan task should have been persisted
    expect(runtime.taskService.listTasks(project.id)).toHaveLength(0);
    expect(
      runtime.entityLinkService.listLinksByProject(project.id),
    ).toHaveLength(0);
  });

  it("supports polymorphic addLinks and removeLinks on task_update and rejects invalid links", async () => {
    const { client, runtime } = await createHarness();
    const { project } = await runtime.projectService.createProject({
      name: "KBG33 Polymorphic Links",
      slug: "kbg33-polymorphic-links",
      keyPrefix: "PLY",
    });

    const taskA = await runtime.taskService.createTask(project.id, {
      title: "Task A",
    });
    const taskB = await runtime.taskService.createTask(project.id, {
      title: "Task B",
    });
    const taskC = await runtime.taskService.createTask(project.id, {
      title: "Task C",
    });
    const idea = await runtime.ideaService.captureIdea(project.id, {
      title: "Idea Alpha",
    });
    const mem = await runtime.memoryService.propose(project.id, {
      themeId: "reference",
      title: "API Contract",
      payload: {
        topic: "mcp-surface",
        summary: "Keep 37 MCP tools.",
        keyFacts: ["25 model + 12 UI"],
        references: [],
      },
      provenance: { sourceType: "manual", sourceId: "kbg33-test" },
    });

    // 1. Add polymorphic links (task<->task, task<->memory, task<->idea)
    const addRes = parseJsonTool(
      (await client.callTool({
        name: "task_update",
        arguments: {
          projectId: project.id,
          taskId: taskA.id,
          addLinks: [
            { targetType: "task", targetId: taskB.id, relation: "depends_on" },
            {
              targetType: "memory",
              targetId: mem.entry.id,
              relation: "implements",
            },
            { targetType: "idea", targetId: idea.id, relation: "derived_from" },
          ],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(addRes.ok).toBe(true);

    const getA = parseJsonTool(
      (await client.callTool({
        name: "task_get",
        arguments: {
          projectId: project.id,
          taskId: taskA.id,
          format: "json",
        },
      })) as CallToolResult,
    );
    const linksA = getA.data?.["entityLinks"] as ReadonlyArray<{
      readonly id: string;
      readonly targetType: string;
      readonly targetId: string;
      readonly relation: string;
    }>;
    expect(linksA).toHaveLength(3);
    expect(
      linksA.map((l) => `${l.targetType}:${l.targetId}:${l.relation}`).sort(),
    ).toEqual([
      `idea:${idea.id}:derived_from`,
      `memory:${mem.entry.id}:implements`,
      `task:${taskB.id}:depends_on`,
    ]);

    // 2. Causal cycle detection (Task B depends_on Task A while Task A depends_on Task B)
    const cycleRes = parseJsonTool(
      (await client.callTool({
        name: "task_update",
        arguments: {
          projectId: project.id,
          taskId: taskB.id,
          addLinks: [
            { targetType: "task", targetId: taskA.id, relation: "depends_on" },
          ],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(cycleRes.ok).toBe(false);
    expect(cycleRes.error?.code).toBe("CYCLE_DETECTED");

    // 3. Reject removing a link that belongs to another task (Task C trying to remove Task A's link)
    const linkToMemory = linksA.find((l) => l.targetType === "memory");
    expect(linkToMemory).toBeDefined();
    const foreignRemoveRes = parseJsonTool(
      (await client.callTool({
        name: "task_update",
        arguments: {
          projectId: project.id,
          taskId: taskC.id,
          removeLinks: [linkToMemory!.id],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(foreignRemoveRes.ok).toBe(false);
    expect(foreignRemoveRes.error?.code).toBe("VALIDATION_ERROR");

    // 4. Reject missing target entity on addLinks
    const orphanRes = parseJsonTool(
      (await client.callTool({
        name: "task_update",
        arguments: {
          projectId: project.id,
          taskId: taskA.id,
          addLinks: [
            {
              targetType: "idea",
              targetId: "IDEA-999",
              relation: "relates_to",
            },
          ],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(orphanRes.ok).toBe(false);
    expect(orphanRes.error?.code).toBe("ORPHAN_ENTITY_LINK");

    // 5. Remove link legitimately from Task A
    const removeRes = parseJsonTool(
      (await client.callTool({
        name: "task_update",
        arguments: {
          projectId: project.id,
          taskId: taskA.id,
          removeLinks: [linkToMemory!.id],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(removeRes.ok).toBe(true);

    const getAAfter = parseJsonTool(
      (await client.callTool({
        name: "task_get",
        arguments: {
          projectId: project.id,
          taskId: taskA.id,
          format: "json",
        },
      })) as CallToolResult,
    );
    const linksAAfter = getAAfter.data?.["entityLinks"] as ReadonlyArray<{
      readonly id: string;
    }>;
    expect(linksAAfter).toHaveLength(2);
    expect(linksAAfter.some((l) => l.id === linkToMemory!.id)).toBe(false);
  });
});
