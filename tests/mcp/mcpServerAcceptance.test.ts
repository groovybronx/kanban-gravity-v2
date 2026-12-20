import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { decode as decodeToon } from "@toon-format/toon";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { createKanbanMcpServer } from "../../src/server/mcp/createMcpServer.js";
import { UI_APP_RESOURCE_URI } from "../../src/server/mcp/registerModelTools.js";
import {
  createKanbanServerRuntime,
  type KanbanServerRuntime,
} from "../../src/server/mcp/runtime.js";

const EXPECTED_MODEL_TOOLS = [
  "project_open",
  "project_list",
  "project_get_context",
  "task_create",
  "task_get",
  "task_update",
  "task_move",
  "task_search",
  "task_link_git",
  "idea_capture",
  "idea_update",
  "idea_search",
  "idea_promote",
  "memory_list_themes",
  "memory_query",
  "memory_propose",
  "memory_mutate",
  "timeline_query",
  "timeline_record",
  "session_start",
  "session_checkpoint",
  "session_end",
  "conversation_post",
  "conversation_read",
  "instruction_acknowledge",
] as const;

const EXPECTED_UI_ONLY_TOOLS = [
  "ui_project_create",
  "ui_project_update",
  "ui_project_archive",
  "ui_project_delete",
  "ui_workflow_save_columns",
  "ui_pick_workspace",
  "ui_run_shell_action",
  "ui_memory_review",
  "ui_run_approve",
  "ui_task_complete",
  "ui_task_delete",
  "ui_instruction_queue",
  "ui_dispatch_transition",
] as const;

const FORBIDDEN_V1_LEGACY_ALIASES = [
  "kanban_get_state",
  "kanban_create_task",
  "kanban_update_task",
  "kanban_move_task",
  "kanban_delete_task",
  "kanban_list_projects",
  "kanban_create_project",
  "kanban_open_board",
] as const;

interface ToolMetaShape {
  readonly ui?: {
    readonly visibility?: ReadonlyArray<string>;
    readonly resourceUri?: string;
    readonly prefersBorder?: boolean;
  };
  readonly "com.google.antigravity/ui"?: {
    readonly entrypoints?: ReadonlyArray<{
      readonly type: string;
      readonly title: string;
      readonly hideFloatingComposer?: boolean;
    }>;
  };
}

interface ErrorPayload {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details?: unknown;
  };
}

interface WorkflowColumnDto {
  readonly id: string;
  readonly name: string;
  readonly role: string;
}

interface ProjectCreateResult {
  readonly project: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
  };
  readonly columns: ReadonlyArray<WorkflowColumnDto>;
}

interface ChecklistItemDto {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
}

interface TaskDto {
  readonly id: string;
  readonly columnId: string;
  readonly stageRole: string;
  readonly title: string;
  readonly tags: ReadonlyArray<string>;
  readonly checklist: ReadonlyArray<ChecklistItemDto>;
}

interface TaskResult {
  readonly task: TaskDto;
  readonly stageRole: string;
}

interface TaskMoveResult {
  readonly task: TaskDto;
  readonly fromColumnId: string;
  readonly toColumnId: string;
  readonly stageRole: string;
}

interface UiTaskCompleteResult {
  readonly task: {
    readonly task: TaskDto;
  };
}

interface MemoryProposeResult {
  readonly outcome: string;
  readonly entry: {
    readonly id: string;
    readonly themeId: string;
    readonly reliability: string;
    readonly status: string;
  };
}

interface MemoryReviewResult {
  readonly action: string;
  readonly entry: {
    readonly id: string;
    readonly reliability: string;
    readonly status: string;
  };
}

interface ConversationPostResult {
  readonly conversation: {
    readonly id: string;
    readonly scopeType: string;
    readonly scopeId: string | null;
  };
  readonly message: {
    readonly id: string;
    readonly content: string;
    readonly authorType: string;
  };
}

interface ConversationReadResult {
  readonly conversation: {
    readonly id: string;
  };
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly content: string;
  }>;
}

interface InstructionResult {
  readonly instruction: {
    readonly id: string;
    readonly state: string;
    readonly content: string;
  };
}

function extractTextContent(result: CallToolResult): string {
  const first = result.content[0];
  if (first === undefined || first.type !== "text") {
    throw new Error(
      "Expected MCP CallToolResult to contain a text content block.",
    );
  }
  return first.text;
}

function parseOkToolJson<T>(result: CallToolResult): T {
  expect(result.isError).not.toBe(true);
  const text = extractTextContent(result);
  try {
    return JSON.parse(text) as T;
  } catch {
    return decodeToon(text) as T;
  }
}

function parseErrorToolJson(result: CallToolResult): ErrorPayload {
  expect(result.isError).toBe(true);
  return JSON.parse(extractTextContent(result)) as ErrorPayload;
}

async function setupInMemoryMcpHarness(): Promise<{
  readonly client: Client;
  readonly runtime: KanbanServerRuntime;
  readonly cleanup: () => Promise<void>;
}> {
  const tempDir = mkdtempSync(join(tmpdir(), "kanban-m5-acceptance-"));
  const dbPath = join(tempDir, "kanban-v2.db");
  const runtime = await createKanbanServerRuntime({ dbPath });
  const server = createKanbanMcpServer(runtime);
  const client = new Client({
    name: "kanban-m5-test-client",
    version: "1.0.0",
  });

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    runtime,
    cleanup: async () => {
      await client.close();
      await server.close();
      runtime.close();
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

describe("M5 MCP Server Acceptance Suite (InMemoryTransport & Stdio Bundle)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn !== undefined) {
        await fn();
      }
    }
  });

  it("registers exactly 38 tools (25 model + 13 ['app']-only), zero V1 legacy aliases, and ui://kanban/app.html resource", async () => {
    const harness = await setupInMemoryMcpHarness();
    cleanups.push(harness.cleanup);

    const { tools } = await harness.client.listTools();
    const names = tools.map((t) => t.name);

    expect(tools).toHaveLength(38);
    expect(new Set(names).size).toBe(38);

    const modelTools = tools.filter((t) => {
      const meta = t._meta as ToolMetaShape | undefined;
      return meta?.ui?.visibility?.includes("model") === true;
    });
    const appOnlyTools = tools.filter((t) => {
      const meta = t._meta as ToolMetaShape | undefined;
      const vis = meta?.ui?.visibility ?? [];
      return vis.length === 1 && vis[0] === "app";
    });

    expect(modelTools.map((t) => t.name).sort()).toEqual(
      [...EXPECTED_MODEL_TOOLS].sort(),
    );
    expect(appOnlyTools.map((t) => t.name).sort()).toEqual(
      [...EXPECTED_UI_ONLY_TOOLS].sort(),
    );

    for (const legacyAlias of FORBIDDEN_V1_LEGACY_ALIASES) {
      expect(names).not.toContain(legacyAlias);
    }

    const projectOpen = tools.find((t) => t.name === "project_open");
    expect(projectOpen).toBeDefined();
    const projectOpenMeta = projectOpen?._meta as ToolMetaShape | undefined;
    expect(projectOpenMeta?.ui?.resourceUri).toBe(UI_APP_RESOURCE_URI);
    expect(projectOpenMeta?.["com.google.antigravity/ui"]?.entrypoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "aux_pane",
          hideFloatingComposer: true,
        }),
        expect.objectContaining({ type: "global" }),
      ]),
    );

    const { resources } = await harness.client.listResources();
    expect(resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: UI_APP_RESOURCE_URI,
          mimeType: "text/html;profile=mcp-app",
        }),
      ]),
    );

    const readRes = await harness.client.readResource({
      uri: UI_APP_RESOURCE_URI,
    });
    expect(readRes.contents).toHaveLength(1);
    const content = readRes.contents[0];
    expect(content).toBeDefined();
    expect(content?.uri).toBe(UI_APP_RESOURCE_URI);
    expect(content?.mimeType).toBe("text/html;profile=mcp-app");
    if (content !== undefined && "text" in content) {
      expect(content.text).toContain("Kanban Gravity V2");
    } else {
      throw new Error("Expected text HTML payload for ui://kanban/app.html.");
    }
    const resourceMeta = content?._meta as ToolMetaShape | undefined;
    expect(resourceMeta?.ui?.prefersBorder).toBe(false);
  });

  it("Acceptance #1: handles task_create, concurrent task_update (checklist toggle + tag append), and server-derived stage authority over InMemoryTransport", async () => {
    const harness = await setupInMemoryMcpHarness();
    cleanups.push(harness.cleanup);

    const createdProject = parseOkToolJson<ProjectCreateResult>(
      (await harness.client.callTool({
        name: "ui_project_create",
        arguments: {
          name: "Acceptance One Project",
          keyPrefix: "ACC",
        },
      })) as CallToolResult,
    );

    const projectId = createdProject.project.id;
    const activeCol = createdProject.columns.find((c) => c.role === "active");
    expect(activeCol).toBeDefined();

    const createdTask = parseOkToolJson<TaskResult>(
      (await harness.client.callTool({
        name: "task_create",
        arguments: {
          projectId,
          title: "Implement M5-2 acceptance suite",
          tags: ["m5"],
          checklist: ["Write InMemoryTransport tests", "Run stdio smoke test"],
        },
      })) as CallToolResult,
    );

    const taskId = createdTask.task.id;
    expect(createdTask.task.checklist).toHaveLength(2);
    const firstItemId = createdTask.task.checklist[0]!.id;

    // Concurrent updates over InMemoryTransport: checklist toggle vs tag append + checklist addition
    const [resA, resB] = await Promise.all([
      harness.client.callTool({
        name: "task_update",
        arguments: {
          projectId,
          taskId,
          toggleChecklistItemIds: [firstItemId],
        },
      }) as Promise<CallToolResult>,
      harness.client.callTool({
        name: "task_update",
        arguments: {
          projectId,
          taskId,
          addTags: ["concurrent-safe"],
          addChecklistItems: ["Verify walkthrough docs"],
        },
      }) as Promise<CallToolResult>,
    ]);

    parseOkToolJson<TaskResult>(resA);
    parseOkToolJson<TaskResult>(resB);

    const fetched = parseOkToolJson<TaskResult>(
      (await harness.client.callTool({
        name: "task_get",
        arguments: { projectId, taskId },
      })) as CallToolResult,
    );

    expect(fetched.task.tags).toEqual(
      expect.arrayContaining(["m5", "concurrent-safe"]),
    );
    expect(fetched.task.checklist).toHaveLength(3);
    const toggledItem = fetched.task.checklist.find(
      (item) => item.id === firstItemId,
    );
    expect(toggledItem?.done).toBe(true);
    expect(
      fetched.task.checklist.some(
        (item) => item.text === "Verify walkthrough docs" && !item.done,
      ),
    ).toBe(true);

    // Stage authority: moving to active-role column derives stageRole === "active"
    const moved = parseOkToolJson<TaskMoveResult>(
      (await harness.client.callTool({
        name: "task_move",
        arguments: {
          projectId,
          taskId,
          targetColumnId: activeCol!.id,
        },
      })) as CallToolResult,
    );
    expect(moved.stageRole).toBe("active");
    expect(moved.task.stageRole).toBe("active");
    expect(moved.toColumnId).toBe(activeCol!.id);
  });

  it("Acceptance #11: blocks agent task_move(done) and agent overwrite/deprecation of approved governed memory, while allowing explicit human ui_* tools", async () => {
    const harness = await setupInMemoryMcpHarness();
    cleanups.push(harness.cleanup);

    const createdProject = parseOkToolJson<ProjectCreateResult>(
      (await harness.client.callTool({
        name: "ui_project_create",
        arguments: {
          name: "Auth Boundary Project",
          keyPrefix: "AUTH",
        },
      })) as CallToolResult,
    );
    const projectId = createdProject.project.id;
    const doneCol = createdProject.columns.find((c) => c.role === "done");
    expect(doneCol).toBeDefined();

    const createdTask = parseOkToolJson<TaskResult>(
      (await harness.client.callTool({
        name: "task_create",
        arguments: {
          projectId,
          title: "Protected completion task",
        },
      })) as CallToolResult,
    );
    const taskId = createdTask.task.id;

    // 1. Agent attempt to move task to done column must fail with FORBIDDEN_APPROVAL_REQUIRED
    const forbiddenMove = parseErrorToolJson(
      (await harness.client.callTool({
        name: "task_move",
        arguments: {
          projectId,
          taskId,
          targetColumnId: doneCol!.id,
        },
      })) as CallToolResult,
    );
    expect(forbiddenMove.error.code).toBe("FORBIDDEN_APPROVAL_REQUIRED");

    // Task must remain outside done
    const stillActive = parseOkToolJson<TaskResult>(
      (await harness.client.callTool({
        name: "task_get",
        arguments: { projectId, taskId },
      })) as CallToolResult,
    );
    expect(stillActive.stageRole).not.toBe("done");

    // 2. Explicit human UI completion succeeds
    const completed = parseOkToolJson<UiTaskCompleteResult>(
      (await harness.client.callTool({
        name: "ui_task_complete",
        arguments: {
          projectId,
          taskId,
        },
      })) as CallToolResult,
    );
    expect(completed.task.task.stageRole).toBe("done");

    // 3. Governed memory proposal -> human approval -> agent overwrite/deprecate rejected
    const proposed = parseOkToolJson<MemoryProposeResult>(
      (await harness.client.callTool({
        name: "memory_propose",
        arguments: {
          projectId,
          themeId: "architecture",
          title: "Strict MCP Tool Isolation",
          payload: {
            component: "mcp-server",
            decision: "Isolate 12 ui_* tools via _meta.ui.visibility=['app'].",
            alternativesConsidered: ["Allow model to pass forged flags"],
            tradeoffs: ["Requires host router enforcement"],
            constraints: ["POD-09 Option A"],
            affectedPaths: ["src/server/mcp/registerUiTools.ts"],
          },
          provenance: {
            sourceType: "task",
            sourceId: taskId,
            taskId,
            evidencePaths: ["src/server/mcp/registerUiTools.ts"],
          },
        },
      })) as CallToolResult,
    );
    const entryId = proposed.entry.id;

    const approved = parseOkToolJson<MemoryReviewResult>(
      (await harness.client.callTool({
        name: "ui_memory_review",
        arguments: {
          projectId,
          action: "approve",
          entryId,
          reason: "Verified against TU-1 report",
        },
      })) as CallToolResult,
    );
    expect(approved.entry.reliability).toBe("approved");

    const stagedCorrection = parseOkToolJson<{
      readonly outcome: string;
      readonly entry: {
        readonly id: string;
        readonly title: string;
        readonly reliability: string;
      };
    }>(
      (await harness.client.callTool({
        name: "memory_mutate",
        arguments: {
          projectId,
          entryId,
          op: "correct",
          title: "Forged agent overwrite attempt",
          changeReason: "Attempting unauthorized overwrite",
          provenance: {
            sourceType: "session",
            sourceId: "mcp-test-agent",
            evidencePaths: [],
          },
        },
      })) as CallToolResult,
    );
    expect(stagedCorrection.outcome).toBe("staged_proposal");
    expect(stagedCorrection.entry.id).not.toBe(entryId);
    expect(stagedCorrection.entry.reliability).not.toBe("approved");

    // Original approved entry remains intact and unmodified when queried over MCP
    const queried = parseOkToolJson<{
      readonly items: ReadonlyArray<{
        readonly id: string;
        readonly title: string;
        readonly reliability: string;
      }>;
    }>(
      (await harness.client.callTool({
        name: "memory_query",
        arguments: {
          projectId,
          themes: ["architecture"],
          reliabilities: ["approved"],
        },
      })) as CallToolResult,
    );
    const originalEntry = queried.items.find((item) => item.id === entryId);
    expect(originalEntry).toBeDefined();
    expect(originalEntry?.title).toBe("Strict MCP Tool Isolation");
    expect(originalEntry?.reliability).toBe("approved");

    const forbiddenDeprecate = parseErrorToolJson(
      (await harness.client.callTool({
        name: "memory_mutate",
        arguments: {
          projectId,
          entryId,
          op: "deprecate",
          changeReason: "Attempting unauthorized deprecation",
          provenance: {
            sourceType: "session",
            sourceId: "mcp-test-agent",
            evidencePaths: [],
          },
        },
      })) as CallToolResult,
    );
    expect(forbiddenDeprecate.error.code).toBe("APPROVAL_REQUIRED");

    // 4. Human UI hard-delete works
    const deleted = parseOkToolJson<{ readonly deleted: boolean }>(
      (await harness.client.callTool({
        name: "ui_task_delete",
        arguments: { projectId, taskId },
      })) as CallToolResult,
    );
    expect(deleted.deleted).toBe(true);
  });

  it("supports end-to-end ConversationService + InstructionDispatch lifecycle over MCP", async () => {
    const harness = await setupInMemoryMcpHarness();
    cleanups.push(harness.cleanup);

    const createdProject = parseOkToolJson<ProjectCreateResult>(
      (await harness.client.callTool({
        name: "ui_project_create",
        arguments: {
          name: "Conversation Dispatch Project",
          keyPrefix: "CHAT",
        },
      })) as CallToolResult,
    );
    const projectId = createdProject.project.id;

    const createdTask = parseOkToolJson<TaskResult>(
      (await harness.client.callTool({
        name: "task_create",
        arguments: {
          projectId,
          title: "Coordinate via scoped conversation",
        },
      })) as CallToolResult,
    );
    const taskId = createdTask.task.id;

    const posted = parseOkToolJson<ConversationPostResult>(
      (await harness.client.callTool({
        name: "conversation_post",
        arguments: {
          projectId,
          scopeType: "task",
          scopeId: taskId,
          content: "Agent ready for human instructions on this task.",
        },
      })) as CallToolResult,
    );
    const conversationId = posted.conversation.id;
    expect(posted.message.authorType).toBe("agent");

    const readBack = parseOkToolJson<ConversationReadResult>(
      (await harness.client.callTool({
        name: "conversation_read",
        arguments: {
          projectId,
          conversationId,
        },
      })) as CallToolResult,
    );
    expect(readBack.messages).toHaveLength(1);
    expect(readBack.messages[0]?.content).toBe(
      "Agent ready for human instructions on this task.",
    );

    const queued = parseOkToolJson<InstructionResult>(
      (await harness.client.callTool({
        name: "ui_instruction_queue",
        arguments: {
          projectId,
          conversationId,
          taskId,
          content: "Run the full CI verification gate before opening the PR.",
        },
      })) as CallToolResult,
    );
    const instructionId = queued.instruction.id;
    expect(queued.instruction.state).toBe("queued");

    const sending = parseOkToolJson<InstructionResult>(
      (await harness.client.callTool({
        name: "ui_dispatch_transition",
        arguments: {
          projectId,
          instructionId,
          state: "sending",
        },
      })) as CallToolResult,
    );
    expect(sending.instruction.state).toBe("sending");

    const delivered = parseOkToolJson<InstructionResult>(
      (await harness.client.callTool({
        name: "ui_dispatch_transition",
        arguments: {
          projectId,
          instructionId,
          state: "delivered",
        },
      })) as CallToolResult,
    );
    expect(delivered.instruction.state).toBe("delivered");

    const acked = parseOkToolJson<InstructionResult>(
      (await harness.client.callTool({
        name: "instruction_acknowledge",
        arguments: {
          projectId,
          instructionId,
        },
      })) as CallToolResult,
    );
    expect(acked.instruction.state).toBe("acknowledged");
  });

  it("plugin/dist/kanban-mcp.mjs self-contained launcher & bundle boot over stdio and serve 38 tools + ui://kanban/app.html", async () => {
    const bundlePath = resolve(process.cwd(), "plugin/dist/kanban-mcp.mjs");
    expect(
      existsSync(bundlePath),
      "plugin/dist/kanban-mcp.mjs is missing. Run `npm run build` before `npm test`.",
    ).toBe(true);

    const tempDir = mkdtempSync(join(tmpdir(), "kanban-m5-stdio-smoke-"));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bundlePath, `--data_dir=${tempDir}`],
      stderr: "pipe",
    });
    const client = new Client({
      name: "kanban-m5-stdio-smoke-client",
      version: "1.0.0",
    });

    cleanups.push(async () => {
      await client.close();
      rmSync(tempDir, { recursive: true, force: true });
    });

    await client.connect(transport);

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(38);

    const res = await client.readResource({ uri: UI_APP_RESOURCE_URI });
    expect(res.contents).toHaveLength(1);
    expect(res.contents[0]?.mimeType).toBe("text/html;profile=mcp-app");
  });

  it("idea_promote normalizes targetColumnId/columnId and task_update rejects blank blockerReason before mutating fields", async () => {
    const harness = await setupInMemoryMcpHarness();
    cleanups.push(harness.cleanup);

    const openRes = await harness.client.callTool({
      name: "ui_project_create",
      arguments: {
        name: "Qodo Tool Fixes",
        keyPrefix: "QOD",
      },
    });
    const opened = parseOkToolJson<ProjectCreateResult>(
      openRes as CallToolResult,
    );
    const activeCol = opened.columns.find((c) => c.role === "active");
    expect(activeCol).toBeDefined();

    const ideaRes = await harness.client.callTool({
      name: "idea_capture",
      arguments: {
        projectId: opened.project.id,
        title: "Promote target column check",
      },
    });
    const captured = parseOkToolJson<{
      readonly idea: { readonly id: string };
    }>(ideaRes as CallToolResult);

    const promoteRes = await harness.client.callTool({
      name: "idea_promote",
      arguments: {
        projectId: opened.project.id,
        ideaId: captured.idea.id,
        targetColumnId: activeCol!.id,
        tasks: [{ title: "Promoted into active" }],
      },
    });
    const promoted = parseOkToolJson<{
      readonly tasks: ReadonlyArray<{
        readonly id: string;
        readonly columnId: string;
        readonly title: string;
      }>;
    }>(promoteRes as CallToolResult);
    expect(promoted.tasks[0]?.columnId).toBe(activeCol!.id);

    const taskId = promoted.tasks[0]!.id;
    const failedUpdate = await harness.client.callTool({
      name: "task_update",
      arguments: {
        projectId: opened.project.id,
        taskId,
        title: "Should Not Persist",
        blocked: true,
        blockerReason: "   ",
      },
    });
    expect((failedUpdate as CallToolResult).isError).toBe(true);

    const fetched = parseOkToolJson<{
      readonly task: { readonly title: string; readonly blocked: boolean };
    }>(
      (await harness.client.callTool({
        name: "task_get",
        arguments: { projectId: opened.project.id, taskId },
      })) as CallToolResult,
    );
    expect(fetched.task.title).toBe("Promoted into active");
    expect(fetched.task.blocked).toBe(false);
  });
});
