import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { createKanbanMcpServer } from "../../src/server/mcp/createMcpServer.js";
import {
  createKanbanServerRuntime,
  type KanbanServerRuntime,
} from "../../src/server/mcp/runtime.js";
import { AppShell } from "../../src/ui/app/AppShell";
import {
  enrichUiToolArgs,
  parseEnvelope,
  type McpToolCaller,
  type ToolCallEnvelope,
} from "../../src/ui/services/mcpClient";

describe("Acceptance #10 — End-to-End Memory Governance & Chat Recovery via Real MCP Server", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  async function bootRealStack(): Promise<{
    runtime: KanbanServerRuntime;
    mcpClient: McpToolCaller;
    projectId: string;
    entryId: string;
    conflictId: string;
    unknownInstructionId: string;
  }> {
    const runtime = await createKanbanServerRuntime({ dbPath: ":memory:" });
    const mcpServer = createKanbanMcpServer(runtime);
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const sdkClient = new Client({
      name: "acceptance-10-ui-test",
      version: "2.0.0",
    });

    await mcpServer.connect(serverTransport);
    await sdkClient.connect(clientTransport);

    cleanups.push(async () => {
      await sdkClient.close();
      await mcpServer.close();
      runtime.close();
    });

    const mcpClient: McpToolCaller = {
      getHostMode: () => "global",
      async callTool<TResult>(
        name: string,
        args: Record<string, unknown> = {},
      ): Promise<TResult> {
        const result = await sdkClient.callTool({
          name,
          arguments: enrichUiToolArgs(name, args),
        });
        return parseEnvelope<TResult>(result as ToolCallEnvelope);
      },
    };

    // Seed real project, two revisions of an architecture entry, an open conflict,
    // and a delivery_unknown instruction via the real services.
    const { project } = await runtime.projectService.createProject({
      slug: "acceptance10-project",
      name: "Acceptance10 Project",
      keyPrefix: "A10",
    });

    const proposed = await runtime.memoryService.propose(project.id, {
      themeId: "architecture",
      title: "SQLite Journal Mode",
      payload: {
        component: "sqlite",
        decision: "Use WAL journal mode",
        affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
      },
      tags: ["sqlite"],
      provenance: {
        sourceType: "manual",
        sourceId: "seed-1",
        evidencePaths: ["src/server/storage/SqliteTransactionManager.ts"],
        excerpt: "Initial WAL decision",
      },
    });

    await runtime.memoryService.mutate(project.id, {
      entryId: proposed.entry.id,
      op: "enrich",
      payloadPatch: {
        tradeoffs: ["Requires busy_timeout=5000 for concurrent writers"],
      },
      changeReason: "Document concurrency tradeoff",
      provenance: {
        sourceType: "manual",
        sourceId: "seed-2",
        evidencePaths: ["src/server/storage/SqliteTransactionManager.ts"],
      },
    });

    const conflicting = await runtime.memoryService.propose(project.id, {
      themeId: "architecture",
      title: "SQLite Rollback Mode",
      payload: {
        component: "sqlite",
        decision: "Use DELETE journal mode instead of WAL",
      },
      tags: ["sqlite"],
      allowConflictCreation: true,
      provenance: {
        sourceType: "manual",
        sourceId: "seed-3",
        evidencePaths: [],
      },
    });

    const openConflicts = runtime.memoryRetrievalService.query(project.id, {
      statuses: ["proposed", "active"],
      includeObserved: true,
      includeConflicts: true,
    }).openConflicts;
    expect(openConflicts.length).toBeGreaterThanOrEqual(1);
    expect(conflicting.entry.id).toBeTruthy();

    const queued = await runtime.conversationService.queueInstruction(
      project.id,
      {
        scopeType: "project",
        scopeId: null,
        content: "Verify memory approval before release",
        postHumanMessage: true,
      },
    );
    await runtime.conversationService.transitionDispatch(project.id, {
      instructionId: queued.id,
      state: "sending",
    });
    await runtime.conversationService.transitionDispatch(project.id, {
      instructionId: queued.id,
      state: "delivery_unknown",
      error: "Simulated host timeout",
    });

    return {
      runtime,
      mcpClient,
      projectId: project.id,
      entryId: proposed.entry.id,
      conflictId: openConflicts[0]!.id,
      unknownInstructionId: queued.id,
    };
  }

  it("verifies Memory diff inspection, approval, conflict resolution, and Chat recovery end-to-end", async () => {
    const user = userEvent.setup();
    const { runtime, mcpClient, projectId, entryId, unknownInstructionId } =
      await bootRealStack();

    const view = render(<AppShell client={mcpClient} />);

    // 1. Navigate to Project Memory tab
    await view.findByText(/Overview — Acceptance10 Project/);
    await user.click(view.getByRole("tab", { name: "Project Memory" }));

    expect(
      await view.findByRole("button", { name: "All Themes (7)" }),
    ).toBeInTheDocument();
    expect(await view.findByText("SQLite Journal Mode")).toBeInTheDocument();

    // 2. Open entry inspector, verify revision diff, approve entry, and resolve conflict
    await user.click(view.getByText("SQLite Journal Mode"));
    const dialog = await view.findByRole("dialog", {
      name: "Memory Entry Inspector",
    });

    await user.click(
      within(dialog).getByRole("tab", { name: "Revisions (2)" }),
    );
    const rev2 = await within(dialog).findByLabelText("Revision 2");
    expect(
      within(rev2).getByText(/Requires busy_timeout=5000/),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole("tab", { name: "Details" }));
    await user.click(
      within(dialog).getByRole("button", { name: "Approve Entry" }),
    );
    expect(await within(dialog).findByText("Approved")).toBeInTheDocument();

    // Verify persisted state in real SQLite DB
    const refreshedMemory = runtime.memoryRetrievalService.query(projectId, {
      entryId,
      detail: "entry",
      includeRevisions: true,
      includeConflicts: true,
      includeObserved: true,
    });
    expect(refreshedMemory.items[0]?.reliability).toBe("approved");
    expect(refreshedMemory.items[0]?.status).toBe("active");

    // Resolve open conflict via UI
    await user.click(
      within(dialog).getByRole("tab", { name: "Conflicts (1)" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Resolve Conflict" }),
    );
    expect(
      await within(dialog).findByText(
        "No open conflicts for this memory entry.",
      ),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    // 3. Navigate to Chat tab and recover delivery_unknown instruction
    await user.click(view.getByRole("tab", { name: "Chat" }));
    expect(
      (await view.findAllByText("Verify memory approval before release"))
        .length,
    ).toBeGreaterThanOrEqual(2);
    expect(view.getByText("Delivery Unknown")).toBeInTheDocument();

    await user.click(view.getByRole("button", { name: "Mark Acknowledged" }));
    expect(await view.findByText("Acknowledged")).toBeInTheDocument();

    const persistedInstructions = runtime.conversationService.listInstructions(
      projectId,
      { limit: 10 },
    );
    const updated = persistedInstructions.find(
      (i) => i.id === unknownInstructionId,
    );
    expect(updated?.state).toBe("acknowledged");
    expect(updated?.acknowledgedBy).toBe("human_ui");
  });
});
