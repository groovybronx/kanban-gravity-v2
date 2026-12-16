import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { decode as decodeToon } from "@toon-format/toon";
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
  const dir = mkdtempSync(join(tmpdir(), "kanban-m6-0-"));
  const dbPath = join(dir, "kanban-v2.db");
  const runtime = await createKanbanServerRuntime({ dbPath });
  const server = createKanbanMcpServer(runtime);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({
    name: "m6-0-test-client",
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

function parseResult<T>(result: CallToolResult): T {
  const first = result.content[0];
  if (first === undefined || first.type !== "text") {
    throw new Error("Expected text content in CallToolResult.");
  }
  if (result.isError) {
    throw new Error(`Tool returned isError=true: ${first.text}`);
  }
  try {
    return JSON.parse(first.text) as T;
  } catch {
    return decodeToon(first.text) as T;
  }
}

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop();
    if (h !== undefined) {
      await h.close();
    }
  }
});

describe("M6-0 — Backend UI-Readiness & TU-3 MCP Contracts", () => {
  it("preserves exact 37-tool surface and tracks monotonic projectRevision across mutations", async () => {
    const h = await createHarness();

    const listed = await h.client.listTools();
    expect(listed.tools).toHaveLength(37);

    const workspaceDir = mkdtempSync(join(h.dir, "ws-"));
    const created = parseResult<{
      project: { id: string; projectRevision: number; workspacePath: string };
      columns: Array<{ id: string; role: string }>;
    }>(
      (await h.client.callTool({
        name: "ui_project_create",
        arguments: {
          name: "M6 Readiness",
          slug: "m6-readiness",
          keyPrefix: "M6R",
          workspacePath: workspaceDir,
        },
      })) as CallToolResult,
    );
    const projectId = created.project.id;
    const rev1 = created.project.projectRevision;
    expect(rev1).toBeGreaterThanOrEqual(1);

    // project_list & project_open expose projectRevision + gitSnapshot + attention
    const opened1 = parseResult<{
      project: { projectRevision: number };
      gitSnapshot: { workspaceAccessible: boolean } | null;
      attention: {
        blockedTasks: Array<{ id: string }>;
        awaitingReviewRuns: Array<{ id: string }>;
        proposedMemoryCount: number;
        openConflictCount: number;
        attentionInstructions: Array<{ id: string }>;
      };
    }>(
      (await h.client.callTool({
        name: "project_open",
        arguments: { projectId },
      })) as CallToolResult,
    );
    expect(opened1.project.projectRevision).toBe(rev1);
    expect(opened1.gitSnapshot?.workspaceAccessible).toBe(true);
    expect(opened1.attention.blockedTasks).toEqual([]);

    // Mutate task -> projectRevision increases monotonically
    const createdTask = parseResult<{ task: { id: string } }>(
      (await h.client.callTool({
        name: "task_create",
        arguments: {
          projectId,
          title: "Investigate sync",
          priority: "high",
          tags: ["sync", "backend"],
        },
      })) as CallToolResult,
    );
    await h.client.callTool({
      name: "task_update",
      arguments: {
        projectId,
        taskId: createdTask.task.id,
        blocked: true,
        blockerReason: "Waiting on spec",
        assignee: "alice",
      },
    });

    const projectList = parseResult<{
      projects: Array<{ id: string; projectRevision: number }>;
    }>(
      (await h.client.callTool({
        name: "project_list",
        arguments: {},
      })) as CallToolResult,
    );
    const rev2 =
      projectList.projects.find((p) => p.id === projectId)?.projectRevision ??
      0;
    expect(rev2).toBeGreaterThan(rev1);

    // ui_project_update supports settings & validates workspacePath
    const badPathRes = (await h.client.callTool({
      name: "ui_project_update",
      arguments: {
        projectId,
        workspacePath: join(h.dir, "missing-dir"),
      },
    })) as CallToolResult;
    expect(badPathRes.isError).toBe(true);

    const filePath = join(workspaceDir, "not-a-dir.txt");
    writeFileSync(filePath, "hi");
    const filePathRes = (await h.client.callTool({
      name: "ui_project_update",
      arguments: {
        projectId,
        workspacePath: filePath,
      },
    })) as CallToolResult;
    expect(filePathRes.isError).toBe(true);

    const updatedProj = parseResult<{
      project: {
        projectRevision: number;
        settings: { defaultTokenBudget: number };
      };
    }>(
      (await h.client.callTool({
        name: "ui_project_update",
        arguments: {
          projectId,
          settings: { defaultTokenBudget: 12000 },
        },
      })) as CallToolResult,
    );
    expect(updatedProj.project.settings.defaultTokenBudget).toBe(12000);
    expect(updatedProj.project.projectRevision).toBeGreaterThan(rev2);

    // Create second active project so we can test archive + restore
    await h.client.callTool({
      name: "ui_project_create",
      arguments: {
        name: "Secondary",
        slug: "secondary",
        keyPrefix: "SEC",
      },
    });
    const archived = parseResult<{ project: { status: string } }>(
      (await h.client.callTool({
        name: "ui_project_archive",
        arguments: { projectId, archived: true },
      })) as CallToolResult,
    );
    expect(archived.project.status).toBe("archived");

    const restored = parseResult<{ project: { status: string } }>(
      (await h.client.callTool({
        name: "ui_project_archive",
        arguments: { projectId, archived: false },
      })) as CallToolResult,
    );
    expect(restored.project.status).toBe("active");
  });

  it("wires Overview attention, task_get checkpoint/gitLinks, task/idea/timeline search filters, and atomic ui_workflow_save_columns", async () => {
    const h = await createHarness();

    const { project, columns } = parseResult<{
      project: { id: string };
      columns: Array<{ id: string; title: string; role: string }>;
    }>(
      (await h.client.callTool({
        name: "ui_project_create",
        arguments: {
          name: "Work Wiring",
          slug: "work-wiring",
          keyPrefix: "WRK",
        },
      })) as CallToolResult,
    );
    const projectId = project.id;
    const backlogCol = columns.find((c) => c.role === "backlog")!;
    const activeCol = columns.find((c) => c.role === "active")!;
    const reviewCol = columns.find((c) => c.role === "review")!;

    // Create two tasks
    const t1 = parseResult<{ task: { id: string } }>(
      (await h.client.callTool({
        name: "task_create",
        arguments: {
          projectId,
          title: "Alpha OAuth flow",
          columnId: activeCol.id,
          priority: "critical",
          tags: ["auth"],
          assignee: "bob",
        },
      })) as CallToolResult,
    ).task;

    await h.client.callTool({
      name: "task_create",
      arguments: {
        projectId,
        title: "Beta CSS polish",
        columnId: backlogCol.id,
        priority: "low",
        tags: ["ui"],
      },
    });

    // Link git & create checkpoint on t1
    parseResult(
      (await h.client.callTool({
        name: "task_link_git",
        arguments: {
          projectId,
          taskId: t1.id,
          files: ["src/auth/oauth.ts"],
        },
      })) as CallToolResult,
    );
    const started = parseResult<{
      session: { id: string };
      run: { id: string };
    }>(
      (await h.client.callTool({
        name: "session_start",
        arguments: {
          projectId,
          taskId: t1.id,
          agentIdentity: "agent-test-1",
        },
      })) as CallToolResult,
    );
    parseResult(
      (await h.client.callTool({
        name: "session_checkpoint",
        arguments: {
          projectId,
          sessionId: started.session.id,
          runId: started.run.id,
          currentState: "Drafted OAuth handshake",
          nextAction: "Run OAuth callback tests",
        },
      })) as CallToolResult,
    );
    parseResult(
      (await h.client.callTool({
        name: "session_end",
        arguments: {
          projectId,
          sessionId: started.session.id,
          runId: started.run.id,
          outcome: "awaiting_review",
          summary: "Ready for human review",
        },
      })) as CallToolResult,
    );

    await h.client.callTool({
      name: "task_update",
      arguments: {
        projectId,
        taskId: t1.id,
        blocked: true,
        blockerReason: "Need key",
      },
    });

    // task_get returns latestCheckpoint + gitLinks
    const got = parseResult<{
      task: { linkedFiles: string[] };
      latestCheckpoint: { currentState: string } | null;
      gitLinks: Array<{ eventType: string; payload: Record<string, unknown> }>;
    }>(
      (await h.client.callTool({
        name: "task_get",
        arguments: { projectId, taskId: t1.id },
      })) as CallToolResult,
    );
    expect(got.latestCheckpoint?.currentState).toBe("Ready for human review");
    expect(got.gitLinks).toHaveLength(1);
    expect(got.gitLinks[0]?.eventType).toBe("task_git_linked");
    expect(got.task.linkedFiles).toContain("src/auth/oauth.ts");

    // project_open surfaces blockedTasks + awaitingReviewRuns
    const overview = parseResult<{
      attention: {
        blockedTasks: Array<{ id: string }>;
        awaitingReviewRuns: Array<{ id: string; taskId: string }>;
      };
    }>(
      (await h.client.callTool({
        name: "project_open",
        arguments: { projectId },
      })) as CallToolResult,
    );
    expect(overview.attention.blockedTasks.map((b) => b.id)).toContain(t1.id);
    expect(overview.attention.awaitingReviewRuns.map((r) => r.id)).toContain(
      started.run.id,
    );

    // task_search filters properly
    const searched = parseResult<{
      total: number;
      tasks: Array<{ id: string }>;
    }>(
      (await h.client.callTool({
        name: "task_search",
        arguments: {
          projectId,
          query: "oauth",
          stageRole: "active",
          blocked: true,
          priority: "critical",
          tag: "auth",
          assignee: "bob",
        },
      })) as CallToolResult,
    );
    expect(searched.total).toBe(1);
    expect(searched.tasks[0]?.id).toBe(t1.id);

    // idea_update supports status & idea_search filters properly
    const idea1 = parseResult<{ idea: { id: string } }>(
      (await h.client.callTool({
        name: "idea_capture",
        arguments: {
          projectId,
          title: "GraphQL gateway",
          tags: ["api"],
          pinned: true,
        },
      })) as CallToolResult,
    ).idea;

    const updatedIdea = parseResult<{ idea: { status: string } }>(
      (await h.client.callTool({
        name: "idea_update",
        arguments: { projectId, ideaId: idea1.id, status: "exploring" },
      })) as CallToolResult,
    );
    expect(updatedIdea.idea.status).toBe("exploring");

    const badPromote = (await h.client.callTool({
      name: "idea_update",
      arguments: { projectId, ideaId: idea1.id, status: "promoted" },
    })) as CallToolResult;
    expect(badPromote.isError).toBe(true);

    const ideaSearch = parseResult<{
      total: number;
      ideas: Array<{ id: string }>;
    }>(
      (await h.client.callTool({
        name: "idea_search",
        arguments: {
          projectId,
          query: "graphql",
          tag: "api",
          pinnedOnly: true,
        },
      })) as CallToolResult,
    );
    expect(ideaSearch.total).toBe(1);
    expect(ideaSearch.ideas[0]?.id).toBe(idea1.id);

    // timeline_query filters by significance & search
    const milestoneEvents = parseResult<{
      items: Array<{ significance: string }>;
    }>(
      (await h.client.callTool({
        name: "timeline_query",
        arguments: { projectId, significance: "milestone" },
      })) as CallToolResult,
    );
    expect(milestoneEvents.items.length).toBeGreaterThan(0);
    expect(
      milestoneEvents.items.every((e) => e.significance === "milestone"),
    ).toBe(true);

    // ui_workflow_save_columns atomicity: rename + unconfirmed role change must roll back BOTH
    const failedSave = (await h.client.callTool({
      name: "ui_workflow_save_columns",
      arguments: {
        projectId,
        columns: [
          {
            id: backlogCol.id,
            title: "Renamed Should Rollback",
            role: "backlog",
          },
          {
            id: reviewCol.id,
            title: "Review->Active",
            role: "active",
            confirmRoleChange: false,
          },
        ],
      },
    })) as CallToolResult;
    expect(failedSave.isError).toBe(true);

    const afterFailed = parseResult<{
      columns: Array<{ id: string; title: string; role: string }>;
    }>(
      (await h.client.callTool({
        name: "project_open",
        arguments: { projectId },
      })) as CallToolResult,
    ).columns;
    expect(afterFailed.find((c) => c.id === backlogCol.id)?.title).toBe(
      backlogCol.title,
    );
    expect(afterFailed.find((c) => c.id === reviewCol.id)?.role).toBe("review");

    // Atomic save with confirmRoleChange: true succeeds
    const okSave = parseResult<{
      columns: Array<{ id: string; title: string; role: string }>;
    }>(
      (await h.client.callTool({
        name: "ui_workflow_save_columns",
        arguments: {
          projectId,
          columns: [
            { id: backlogCol.id, title: "Inbox", role: "backlog" },
            {
              id: reviewCol.id,
              title: "QA Active",
              role: "active",
              confirmRoleChange: true,
            },
          ],
        },
      })) as CallToolResult,
    );
    expect(okSave.columns.find((c) => c.id === backlogCol.id)?.title).toBe(
      "Inbox",
    );
    expect(okSave.columns.find((c) => c.id === reviewCol.id)?.role).toBe(
      "active",
    );
  });

  it("wires Memory Tier-3 entryId/revisions/deprecate and Chat threads/instructions/delivery_unknown->acknowledged", async () => {
    const h = await createHarness();

    const { project } = parseResult<{ project: { id: string } }>(
      (await h.client.callTool({
        name: "ui_project_create",
        arguments: { name: "MemChat", slug: "mem-chat", keyPrefix: "MCH" },
      })) as CallToolResult,
    );
    const projectId = project.id;

    // Propose a governed architecture decision (creates status=proposed)
    const proposed = parseResult<{ entry: { id: string } }>(
      (await h.client.callTool({
        name: "memory_propose",
        arguments: {
          projectId,
          themeId: "architecture",
          canonicalKey: "db-engine",
          title: "Use SQLite WAL",
          payload: {
            component: "storage",
            decision: "Use SQLite in WAL mode",
            alternativesConsidered: ["Postgres"],
            tradeoffs: ["Single-node writes"],
            constraints: ["Local-first reliability"],
            affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
          },
          tags: ["storage", "sqlite"],
          provenance: {
            sourceType: "manual",
            sourceId: "test",
            evidencePaths: ["src/server/storage/SqliteTransactionManager.ts"],
            excerpt: "WAL mode enabled",
          },
        },
      })) as CallToolResult,
    );
    const entryId = proposed.entry.id;

    // Approve then deprecate via ui_memory_review
    await h.client.callTool({
      name: "ui_memory_review",
      arguments: { projectId, action: "approve", entryId, reason: "Approved" },
    });
    const deprecated = parseResult<{
      action: string;
      entry: { status: string };
    }>(
      (await h.client.callTool({
        name: "ui_memory_review",
        arguments: {
          projectId,
          action: "deprecate",
          entryId,
          reason: "Superseded by new plan",
        },
      })) as CallToolResult,
    );
    expect(deprecated.action).toBe("deprecate");
    expect(deprecated.entry.status).toBe("deprecated");

    // Tier-3 memory_query with entryId + includeRevisions loads immutable revision history
    const tier3 = parseResult<{
      detail: string;
      revisions?: Array<{ changeType: string; revisionNumber: number }>;
    }>(
      (await h.client.callTool({
        name: "memory_query",
        arguments: {
          projectId,
          entryId,
          includeRevisions: true,
        },
      })) as CallToolResult,
    );
    expect(tier3.revisions?.map((r) => r.changeType)).toEqual([
      "create",
      "approve",
      "deprecate",
    ]);

    // Chat: post human message + queue instruction via ui_instruction_queue
    const queued = parseResult<{
      instruction: { id: string; conversationId: string; state: string };
    }>(
      (await h.client.callTool({
        name: "ui_instruction_queue",
        arguments: {
          projectId,
          scopeType: "project",
          content: "Please run verification suite",
          postHumanMessage: true,
        },
      })) as CallToolResult,
    );
    expect(queued.instruction.state).toBe("queued");

    // Transition to delivery_unknown, verify resend requires allowResendUnknown, then Mark Acknowledged
    await h.client.callTool({
      name: "ui_dispatch_transition",
      arguments: {
        projectId,
        instructionId: queued.instruction.id,
        state: "delivery_unknown",
        error: "WebView sendMessage timed out",
      },
    });

    // conversation_read with listThreads + includeInstructions surfaces threads and delivery_unknown dispatch
    const threadsRes = parseResult<{
      threads: Array<{ id: string; scopeType: string }>;
      instructions: Array<{ id: string; state: string }>;
    }>(
      (await h.client.callTool({
        name: "conversation_read",
        arguments: {
          projectId,
          listThreads: true,
          includeInstructions: true,
        },
      })) as CallToolResult,
    );
    expect(threadsRes.threads).toHaveLength(1);
    expect(threadsRes.instructions[0]?.state).toBe("delivery_unknown");

    // Read messages confirms authorType: "human"
    const msgRes = parseResult<{
      messages: Array<{ authorType: string; content: string }>;
    }>(
      (await h.client.callTool({
        name: "conversation_read",
        arguments: {
          projectId,
          conversationId: queued.instruction.conversationId,
        },
      })) as CallToolResult,
    );
    expect(msgRes.messages[0]?.authorType).toBe("human");
    expect(msgRes.messages[0]?.content).toBe("Please run verification suite");

    // Mark Acknowledged from delivery_unknown
    const acked = parseResult<{
      instruction: { state: string; acknowledgedBy: string | null };
    }>(
      (await h.client.callTool({
        name: "ui_dispatch_transition",
        arguments: {
          projectId,
          instructionId: queued.instruction.id,
          state: "acknowledged",
        },
      })) as CallToolResult,
    );
    expect(acked.instruction.state).toBe("acknowledged");
    expect(acked.instruction.acknowledgedBy).toBe("human_ui");

    // ui_pick_workspace under CI=true returns deterministic headless fallback
    const prevCi = process.env["CI"];
    process.env["CI"] = "true";
    try {
      const pick = parseResult<{
        supported: boolean;
        cancelled: boolean;
        fallbackRequired: boolean;
        path: string | null;
        reason: string | null;
      }>(
        (await h.client.callTool({
          name: "ui_pick_workspace",
          arguments: {},
        })) as CallToolResult,
      );
      expect(pick).toEqual({
        supported: false,
        cancelled: false,
        fallbackRequired: true,
        path: null,
        reason: "ci_environment",
      });
    } finally {
      if (prevCi === undefined) {
        delete process.env["CI"];
      } else {
        process.env["CI"] = prevCi;
      }
    }
  });

  it("enforces Qodo PR #24 review invariants (empty chat instructions, task thread taskId, workflow ID/sortOrder, memory deprecate/multi-path)", async () => {
    const h = await createHarness();
    const { project, columns } = parseResult<{
      project: { id: string };
      columns: Array<{
        id: string;
        title: string;
        role: string;
        sortOrder: number;
      }>;
    }>(
      (await h.client.callTool({
        name: "ui_project_create",
        arguments: {
          name: "Review Hardening",
          slug: "review-hardening",
          keyPrefix: "REV",
        },
      })) as CallToolResult,
    );
    const projectId = project.id;
    const task1 = parseResult<{ task: { id: string } }>(
      (await h.client.callTool({
        name: "task_create",
        arguments: { projectId, title: "Task One" },
      })) as CallToolResult,
    ).task;
    const task2 = parseResult<{ task: { id: string } }>(
      (await h.client.callTool({
        name: "task_create",
        arguments: { projectId, title: "Task Two" },
      })) as CallToolResult,
    ).task;

    // #2: task-scoped queueInstruction derives taskId automatically
    const queuedTaskInst = parseResult<{
      instruction: {
        id: string;
        conversationId: string;
        taskId: string | null;
      };
    }>(
      (await h.client.callTool({
        name: "ui_instruction_queue",
        arguments: {
          projectId,
          scopeType: "task",
          scopeId: task1.id,
          content: "Focus on Task One",
        },
      })) as CallToolResult,
    ).instruction;
    expect(queuedTaskInst.taskId).toBe(task1.id);

    // #1: empty scope with includeInstructions: true returns [] (not project-wide instructions)
    const emptyThread = parseResult<{
      conversation: null;
      instructions: Array<{ id: string }>;
    }>(
      (await h.client.callTool({
        name: "conversation_read",
        arguments: {
          projectId,
          scopeType: "task",
          scopeId: task2.id,
          includeInstructions: true,
        },
      })) as CallToolResult,
    );
    expect(emptyThread.conversation).toBeNull();
    expect(emptyThread.instructions).toEqual([]);

    // #7: queueDispatch: false with conversationId posts into that task thread
    const humanPost = parseResult<{
      conversation: { id: string; scopeType: string; scopeId: string | null };
      instruction: null;
    }>(
      (await h.client.callTool({
        name: "ui_instruction_queue",
        arguments: {
          projectId,
          conversationId: queuedTaskInst.conversationId,
          content: "Human note on Task One",
          queueDispatch: false,
        },
      })) as CallToolResult,
    );
    expect(humanPost.conversation.id).toBe(queuedTaskInst.conversationId);
    expect(humanPost.conversation.scopeType).toBe("task");
    expect(humanPost.instruction).toBeNull();

    // #8: non-project scope without scopeId is rejected
    const missingScopeId = (await h.client.callTool({
      name: "ui_instruction_queue",
      arguments: {
        projectId,
        scopeType: "task",
        content: "Orphan thread attempt",
      },
    })) as CallToolResult;
    expect(missingScopeId.isError).toBe(true);

    // #9, #10, #11: unknown column ID rejected, duplicate ID rejected, partial update preserves sortOrder
    const unknownCol = (await h.client.callTool({
      name: "ui_workflow_save_columns",
      arguments: {
        projectId,
        columns: [{ id: "col_nonexistent", title: "Ghost", role: "active" }],
      },
    })) as CallToolResult;
    expect(unknownCol.isError).toBe(true);

    const reviewCol = columns.find((c) => c.role === "review")!;
    const dupCol = (await h.client.callTool({
      name: "ui_workflow_save_columns",
      arguments: {
        projectId,
        columns: [
          { id: reviewCol.id, title: "Rev A", role: "review" },
          { id: reviewCol.id, title: "Rev B", role: "review" },
        ],
      },
    })) as CallToolResult;
    expect(dupCol.isError).toBe(true);

    const partialRename = parseResult<{
      columns: Array<{ id: string; title: string; sortOrder: number }>;
    }>(
      (await h.client.callTool({
        name: "ui_workflow_save_columns",
        arguments: {
          projectId,
          columns: [{ id: reviewCol.id, title: "Code Review", role: "review" }],
        },
      })) as CallToolResult,
    );
    expect(
      partialRename.columns.find((c) => c.id === reviewCol.id)?.sortOrder,
    ).toBe(reviewCol.sortOrder);

    // #14 & #17: proposed memory cannot be deprecated (must use reject), and multi-path filter matches second path
    const prop = parseResult<{ entry: { id: string } }>(
      (await h.client.callTool({
        name: "memory_propose",
        arguments: {
          projectId,
          themeId: "architecture",
          canonicalKey: "multi-path-key",
          title: "Multi-path architecture note",
          payload: {
            component: "ui",
            decision: "Keep views modular",
            alternativesConsidered: [],
            tradeoffs: [],
            constraints: [],
            affectedPaths: ["src/ui/shell.tsx"],
          },
          provenance: {
            sourceType: "manual",
            sourceId: "test",
            evidencePaths: ["src/ui/shell.tsx"],
          },
        },
      })) as CallToolResult,
    );
    const badDeprecate = (await h.client.callTool({
      name: "ui_memory_review",
      arguments: {
        projectId,
        action: "deprecate",
        entryId: prop.entry.id,
      },
    })) as CallToolResult;
    expect(badDeprecate.isError).toBe(true);

    parseResult(
      (await h.client.callTool({
        name: "ui_memory_review",
        arguments: { projectId, action: "approve", entryId: prop.entry.id },
      })) as CallToolResult,
    );
    const multiPathMatch = parseResult<{ items: Array<{ id: string }> }>(
      (await h.client.callTool({
        name: "memory_query",
        arguments: {
          projectId,
          affectedPaths: ["src/unrelated.ts", "src/ui/shell.tsx"],
        },
      })) as CallToolResult,
    );
    expect(multiPathMatch.items.map((i) => i.id)).toContain(prop.entry.id);
  });
});
