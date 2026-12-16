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
  const dir = mkdtempSync(join(tmpdir(), "kanban-lot1-"));
  const dbPath = join(dir, "kanban-v2.db");
  const runtime = await createKanbanServerRuntime({ dbPath });
  const server = createKanbanMcpServer(runtime);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({
    name: "lot1-regression-client",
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

function parseEnvelope(result: CallToolResult): {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message: string };
} {
  const textBlock = result.content.find((block) => block.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Expected text content in MCP tool result.");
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

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
) {
  const effectiveArgs =
    !name.startsWith("ui_") && args["format"] === undefined
      ? { ...args, format: "json" }
      : args;
  const raw = (await client.callTool({
    name,
    arguments: effectiveArgs,
  })) as CallToolResult;
  return parseEnvelope(raw);
}

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop()!;
    await h.close();
  }
});

describe("Lot 1 regressions (KBVT-25, KBVT-8, KBVT-9, KBVT-19, KBVT-18, KBVT-24)", () => {
  it("KBVT-8: session_start and project_get_context respect project.settings.defaultTokenBudget when tokenBudget is omitted", async () => {
    const h = await createHarness();
    const created = await callTool(h.client, "ui_project_create", {
      name: "Budget Project",
      keyPrefix: "BDG",
    });
    expect(created.ok).toBe(true);
    const projectId = (created.data!["project"] as { id: string }).id;

    // Default project budget is 6000 (not 4000)
    const started = await callTool(h.client, "session_start", {
      projectId,
      agentIdentity: "agent:test",
    });
    expect(started.ok).toBe(true);
    const startContext = started.data!["context"] as { tokenBudget: number };
    expect(startContext.tokenBudget).toBe(6000);

    // Update project defaultTokenBudget to 9500 and verify project_get_context uses it
    const updated = await callTool(h.client, "ui_project_update", {
      projectId,
      settings: { defaultTokenBudget: 9500 },
    });
    expect(updated.ok).toBe(true);

    const ctxRes = await callTool(h.client, "project_get_context", {
      projectId,
    });
    expect(ctxRes.ok).toBe(true);
    expect(ctxRes.data!["tokenBudget"]).toBe(9500);

    // Explicit tokenBudget still takes precedence
    const explicitRes = await callTool(h.client, "project_get_context", {
      projectId,
      tokenBudget: 2500,
    });
    expect(explicitRes.ok).toBe(true);
    expect(explicitRes.data!["tokenBudget"]).toBe(2500);
  });

  it("KBVT-25: session_end carries over prior checkpoint fields and preserves staleness detection on resume", async () => {
    const h = await createHarness();
    const created = await callTool(h.client, "ui_project_create", {
      name: "Checkpoint Project",
      keyPrefix: "CHK",
    });
    const projectId = (created.data!["project"] as { id: string }).id;

    // Propose an operational memory entry so we can reference its revision
    const memRes = await callTool(h.client, "memory_propose", {
      projectId,
      themeId: "reference",
      title: "API Contract",
      payload: {
        topic: "api-contract",
        system: "backend",
        summary: "Initial summary of the backend API contract.",
        keyFacts: ["Uses JSON envelopes"],
      },
      provenance: {
        sourceType: "manual",
        sourceId: "test-1",
        evidencePaths: ["src/server/index.ts"],
      },
    });
    expect(memRes.ok).toBe(true);
    const memEntry = memRes.data!["entry"] as {
      id: string;
      currentRevision: number;
    };

    const start1 = await callTool(h.client, "session_start", {
      projectId,
      agentIdentity: "agent:test",
    });
    expect(start1.ok).toBe(true);
    const sessionId = (start1.data!["session"] as { id: string }).id;

    const cp = await callTool(h.client, "session_checkpoint", {
      projectId,
      sessionId,
      objective: "Ship Lot 1",
      currentState: "Checkpoint saved with memoryRefs",
      completedWork: ["Analyzed root cause"],
      decisions: [
        { summary: "Carry over omitted fields", rationale: "Preserve state" },
      ],
      assumptions: ["DB schema unchanged"],
      memoryRefs: [
        { entryId: memEntry.id, revisionNumber: memEntry.currentRevision },
      ],
      nextAction: "Run regression suite",
      gitBranch: "fix/lot1",
      gitHeadSha: "abc1234",
    });
    expect(cp.ok).toBe(true);

    // End session without passing array fields or nextAction
    const ended = await callTool(h.client, "session_end", {
      projectId,
      sessionId,
      outcome: "paused",
      summary: "Pausing for user review",
    });
    expect(ended.ok).toBe(true);
    const endCheckpoint = ended.data!["checkpoint"] as {
      objective: string;
      completedWork: string[];
      decisions: Array<{ summary: string }>;
      assumptions: string[];
      memoryRefs: Array<{ entryId: string; revisionNumber: number }>;
      nextAction: string;
      gitBranch: string | null;
      gitHeadSha: string | null;
    };
    expect(endCheckpoint.objective).toBe("Ship Lot 1");
    expect(endCheckpoint.completedWork).toEqual(["Analyzed root cause"]);
    expect(endCheckpoint.decisions[0]?.summary).toBe(
      "Carry over omitted fields",
    );
    expect(endCheckpoint.assumptions).toEqual(["DB schema unchanged"]);
    expect(endCheckpoint.memoryRefs).toEqual([
      { entryId: memEntry.id, revisionNumber: memEntry.currentRevision },
    ]);
    expect(endCheckpoint.nextAction).toBe("Run regression suite");
    expect(endCheckpoint.gitBranch).toBe("fix/lot1");
    expect(endCheckpoint.gitHeadSha).toBe("abc1234");

    // Mutate the referenced memory so revision increments
    const mutated = await callTool(h.client, "memory_mutate", {
      projectId,
      entryId: memEntry.id,
      op: "enrich",
      patch: { keyFacts: ["Supports TOON soon"] },
      changeReason: "Add fact to trigger staleness",
      provenance: {
        sourceType: "manual",
        sourceId: "test-2",
        evidencePaths: ["src/server/index.ts"],
      },
    });
    expect(mutated.ok).toBe(true);

    // Resume session and verify freshness detects memory_revision_changed
    const resumed = await callTool(h.client, "session_start", {
      projectId,
      agentIdentity: "agent:test",
      resumeSessionId: sessionId,
    });
    expect(resumed.ok).toBe(true);
    expect(resumed.data!["freshness"]).toBe("stale");
    expect(resumed.data!["stalenessReasons"]).toContain(
      "memory_revision_changed",
    );
  });

  it("KBVT-9 & KBVT-19: canonicalKey normalizes Unicode accents (NFD), error cites forceCreate, and forceCreate is wired", async () => {
    const h = await createHarness();
    const created = await callTool(h.client, "ui_project_create", {
      name: "Memory Unicode Project",
      keyPrefix: "MEM",
    });
    const projectId = (created.data!["project"] as { id: string }).id;

    // First proposal with accented French words
    const first = await callTool(h.client, "memory_propose", {
      projectId,
      themeId: "convention",
      title: "Convention préfixes tâches",
      payload: {
        area: "Préfixes",
        topic: "Tâches parallèles",
        standard: "Toujours préfixer les tâches avec la clé projet.",
        rationale: "Facilite la correspondance entre l'agent et l'humain.",
      },
      provenance: { sourceType: "manual", sourceId: "u-1" },
    });
    expect(first.ok).toBe(true);
    const firstEntry = first.data!["entry"] as { canonicalKey: string };
    expect(firstEntry.canonicalKey).toBe(
      "convention:prefixes:taches-paralleles",
    );

    // Second proposal without accents should collide on canonicalKey and cite forceCreate
    const dup = await callTool(h.client, "memory_propose", {
      projectId,
      themeId: "convention",
      title: "Convention prefixes taches",
      payload: {
        area: "Prefixes",
        topic: "Taches paralleles",
        standard: "Autre formulation de la convention.",
        rationale: "Test de collision canonicalKey.",
      },
      provenance: { sourceType: "manual", sourceId: "u-2" },
    });
    expect(dup.ok).toBe(false);
    expect(dup.error?.code).toBe("DUPLICATE_OR_CONFLICT_DETECTED");
    expect(dup.error?.message).toContain("forceCreate");
    expect(dup.error?.message).not.toContain("allowConflictCreation");

    // Retrying with forceCreate: true succeeds and opens a conflict
    const forced = await callTool(h.client, "memory_propose", {
      projectId,
      themeId: "convention",
      title: "Convention prefixes taches (conflicting)",
      payload: {
        area: "Prefixes",
        topic: "Taches paralleles",
        standard: "Autre formulation de la convention.",
        rationale: "Test de collision canonicalKey.",
      },
      provenance: { sourceType: "manual", sourceId: "u-2" },
      forceCreate: true,
    });
    expect(forced.ok).toBe(true);
    const conflicts = forced.data!["conflictsCreated"] as unknown[];
    expect(conflicts.length).toBeGreaterThanOrEqual(1);
  });

  it("KBVT-18: callerOrigin='human_ui' attributes UI mutations to human while AuthorizationService stays fail-closed", async () => {
    const h = await createHarness();
    const created = await callTool(h.client, "ui_project_create", {
      name: "Audit Attribution Project",
      keyPrefix: "AUD",
    });
    const projectId = (created.data!["project"] as { id: string }).id;

    // Capture and promote an idea with callerOrigin: "human_ui"
    const ideaRes = await callTool(h.client, "idea_capture", {
      projectId,
      title: "Human UI Idea",
      callerOrigin: "human_ui",
    });
    expect(ideaRes.ok).toBe(true);
    const ideaId = (ideaRes.data!["idea"] as { id: string }).id;

    const promoted = await callTool(h.client, "idea_promote", {
      projectId,
      ideaId,
      tasks: [{ title: "Promoted from UI" }],
      callerOrigin: "human_ui",
    });
    expect(promoted.ok).toBe(true);
    const links = promoted.data!["links"] as Array<{ createdBy: string }>;
    expect(links[0]?.createdBy).toBe("human_ui");

    const promotedTasks = promoted.data!["tasks"] as Array<{ id: string }>;
    const taskId = promotedTasks[0]!.id;

    // Security invariant: passing callerOrigin="human_ui" on task_move to Done MUST still fail closed
    const forbiddenMove = await callTool(h.client, "task_move", {
      projectId,
      taskId,
      targetColumnId: "col_done",
      callerOrigin: "human_ui",
    });
    expect(forbiddenMove.ok).toBe(false);
    expect(forbiddenMove.error?.code).toBe("FORBIDDEN_APPROVAL_REQUIRED");
  });

  it("KBVT-24: approving a memory without content change preserves immutable approve revision with identical payload", async () => {
    const h = await createHarness();
    const created = await callTool(h.client, "ui_project_create", {
      name: "Approve Revision Project",
      keyPrefix: "APR",
    });
    const projectId = (created.data!["project"] as { id: string }).id;

    const proposed = await callTool(h.client, "memory_propose", {
      projectId,
      themeId: "architecture",
      title: "SQLite Storage",
      payload: {
        component: "sqlite-storage",
        decision: "Use node:sqlite in WAL mode",
        tradeoffs: ["Zero native dependencies"],
      },
      provenance: { sourceType: "manual", sourceId: "a-1" },
    });
    expect(proposed.ok).toBe(true);
    const entryId = (proposed.data!["entry"] as { id: string }).id;

    const approved = await callTool(h.client, "ui_memory_review", {
      projectId,
      action: "approve",
      entryId,
      reason: "Approved as-is",
    });
    expect(approved.ok).toBe(true);

    const detail = await callTool(h.client, "memory_query", {
      projectId,
      entryId,
      detail: "entry",
      includeRevisions: true,
    });
    expect(detail.ok).toBe(true);
    const revisions = detail.data!["revisions"] as Array<{
      changeType: string;
      payload: Record<string, unknown>;
      previousPayload: Record<string, unknown> | null;
    }>;
    const approveRev = revisions.find((r) => r.changeType === "approve");
    expect(approveRev).toBeDefined();
    expect(approveRev!.previousPayload).toEqual(approveRev!.payload);
  });
});
