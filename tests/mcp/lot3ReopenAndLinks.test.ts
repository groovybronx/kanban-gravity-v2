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
  const dir = mkdtempSync(join(tmpdir(), "kanban-lot3-"));
  const dbPath = join(dir, "kanban-v2.db");
  const runtime = await createKanbanServerRuntime({ dbPath });
  const server = createKanbanMcpServer(runtime);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({
    name: "lot3-regression-client",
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
    if (h) await h.close();
  }
});

describe("Lot 3 Backend & MCP Regressions (KBVT-11, KBVT-16)", () => {
  it("KBVT-11: blocks agents from reopening Done tasks via task_move and allows human reopen via ui_task_complete(action='reopen') with Timeline trace", async () => {
    const h = await createHarness();

    const createdProj = parseJsonTool(
      (await h.client.callTool({
        name: "ui_project_create",
        arguments: { name: "Lot 3 Reopen Test", keyPrefix: "L3" },
      })) as CallToolResult,
    );
    expect(createdProj.ok).toBe(true);
    const project = createdProj.data!.project as { id: string };
    const columns = createdProj.data!.columns as Array<{
      id: string;
      role: string;
    }>;
    const reviewCol = columns.find((c) => c.role === "review")!;
    const doneCol = columns.find((c) => c.role === "done")!;

    const createdTask = parseJsonTool(
      (await h.client.callTool({
        name: "task_create",
        arguments: {
          projectId: project.id,
          title: "Close and reopen me",
          format: "json",
        },
      })) as CallToolResult,
    );
    const taskId = (createdTask.data!.task as { id: string }).id;

    // Human completes task into Done
    const completed = parseJsonTool(
      (await h.client.callTool({
        name: "ui_task_complete",
        arguments: {
          projectId: project.id,
          taskId,
          targetColumnId: doneCol.id,
        },
      })) as CallToolResult,
    );
    expect(completed.ok).toBe(true);

    // Agent attempt to move task OUT of Done fails closed (even if callerOrigin="human_ui" is spoofed)
    const agentAttempt = parseJsonTool(
      (await h.client.callTool({
        name: "task_move",
        arguments: {
          projectId: project.id,
          taskId,
          targetColumnId: reviewCol.id,
          callerOrigin: "human_ui",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(agentAttempt.ok).toBe(false);
    expect(agentAttempt.error?.code).toBe("FORBIDDEN_APPROVAL_REQUIRED");

    // Human reopens via ui_task_complete(action="reopen")
    const reopened = parseJsonTool(
      (await h.client.callTool({
        name: "ui_task_complete",
        arguments: {
          projectId: project.id,
          taskId,
          action: "reopen",
        },
      })) as CallToolResult,
    );
    expect(reopened.ok).toBe(true);
    const reopenedResult = reopened.data!.task as {
      task: { columnId: string; stageRole: string };
    };
    expect(reopenedResult.task.columnId).toBe(reviewCol.id);
    expect(reopenedResult.task.stageRole).toBe("review");

    // Verify TaskReopened milestone event recorded in Timeline
    const timeline = parseJsonTool(
      (await h.client.callTool({
        name: "timeline_query",
        arguments: {
          projectId: project.id,
          entityId: taskId,
          detail: "full",
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(timeline.ok).toBe(true);
    const items = timeline.data!.items as Array<{
      eventType: string;
      significance: string;
    }>;
    expect(
      items.some(
        (ev) =>
          ev.eventType === "TaskReopened" && ev.significance === "milestone",
      ),
    ).toBe(true);
  });

  it("KBVT-16: exposes entityLinks on idea_search(detail='full') while keeping detail='index' compact", async () => {
    const h = await createHarness();

    const createdProj = parseJsonTool(
      (await h.client.callTool({
        name: "ui_project_create",
        arguments: { name: "Lot 3 Links Test", keyPrefix: "L3L" },
      })) as CallToolResult,
    );
    const project = createdProj.data!.project as { id: string };

    const captured = parseJsonTool(
      (await h.client.callTool({
        name: "idea_capture",
        arguments: {
          projectId: project.id,
          title: "Idea with derived task",
          tags: ["ux", "board"],
          pinned: true,
          format: "json",
        },
      })) as CallToolResult,
    );
    const ideaId = (captured.data!.idea as { id: string }).id;

    const promoted = parseJsonTool(
      (await h.client.callTool({
        name: "idea_promote",
        arguments: {
          projectId: project.id,
          ideaId,
          tasks: [{ title: "Promoted Task from Idea" }],
          format: "json",
        },
      })) as CallToolResult,
    );
    expect(promoted.ok).toBe(true);
    const promotedTasks = (promoted.data!.tasks ??
      promoted.data!.createdTasks) as Array<{ id: string }>;
    const taskId = promotedTasks[0]!.id;

    // Full mode includes entityLinks for UI drawer rendering
    const fullSearch = parseJsonTool(
      (await h.client.callTool({
        name: "idea_search",
        arguments: {
          projectId: project.id,
          detail: "full",
          format: "json",
        },
      })) as CallToolResult,
    );
    const fullIdea = (
      fullSearch.data!.ideas as Array<{
        id: string;
        entityLinks?: Array<{
          relation: string;
          sourceId: string;
          targetId: string;
        }>;
      }>
    ).find((i) => i.id === ideaId);
    expect(fullIdea?.entityLinks?.length).toBeGreaterThanOrEqual(1);
    expect(
      fullIdea?.entityLinks?.some(
        (l) =>
          l.relation === "derived_from" &&
          (l.sourceId === taskId || l.targetId === taskId),
      ),
    ).toBe(true);

    // Compact index mode omits entityLinks
    const indexSearch = parseJsonTool(
      (await h.client.callTool({
        name: "idea_search",
        arguments: {
          projectId: project.id,
          detail: "index",
          format: "json",
        },
      })) as CallToolResult,
    );
    const indexIdea = (
      indexSearch.data!.ideas as Array<Record<string, unknown>>
    ).find((i) => i.id === ideaId);
    expect(indexIdea).toBeDefined();
    expect("entityLinks" in (indexIdea ?? {})).toBe(false);
  });
});
