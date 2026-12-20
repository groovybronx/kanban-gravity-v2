import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { decode as decodeToon } from "@toon-format/toon";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildFlatContextSnapshotV2,
  MAX_INLINE_CONTEXT_BYTES,
} from "../../src/server/mcp/contextProjection.js";
import type { AssembledContextBundle } from "../../src/server/services/ContextAssembler.js";
import { createKanbanMcpServer } from "../../src/server/mcp/createMcpServer.js";
import {
  createKanbanServerRuntime,
  type KanbanServerRuntime,
} from "../../src/server/mcp/runtime.js";
import { estimateContextTokens } from "../../src/server/services/ContextAssembler.js";
import { enrichUiToolArgs } from "../../src/ui/services/mcpClient.js";

interface TestHarness {
  readonly dir: string;
  readonly runtime: KanbanServerRuntime;
  readonly client: Client;
  readonly close: () => Promise<void>;
}

const activeHarnesses: TestHarness[] = [];

async function createHarness(): Promise<TestHarness> {
  const dir = mkdtempSync(join(tmpdir(), "kanban-lot2-tokens-"));
  const dbPath = join(dir, "kanban-v2.db");
  const runtime = await createKanbanServerRuntime({ dbPath });
  const server = createKanbanMcpServer(runtime);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "lot2-test-client", version: "1.0.0" });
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

function getText(result: CallToolResult): string {
  const block = result.content.find((c) => c.type === "text");
  if (!block || block.type !== "text") {
    throw new Error("Expected text content in MCP CallToolResult.");
  }
  return block.text;
}

async function seedKabanVibetestScaleProject(
  runtime: KanbanServerRuntime,
): Promise<{
  readonly projectId: string;
  readonly focusedTaskId: string;
  readonly sampleMemoryId: string;
  readonly sessionId: string;
}> {
  const { project } = await runtime.projectService.createProject({
    slug: "kaban-vibetest-scale",
    name: "KabanVibetest Scale Fixture",
    keyPrefix: "KBVT",
    description:
      "Realistic 30-task / 20-memory / 10-idea / 50-timeline benchmark fixture modeling live cold-resume token usage.",
  });

  let focusedTaskId = "";
  for (let i = 1; i <= 30; i += 1) {
    const task = await runtime.taskService.createTask(project.id, {
      title: `[QA-${i}] Remediate workflow, memory, and UI behavior #${i}`,
      description:
        `Detailed specification and reproduction notes for ticket #${i}. `.repeat(
          10,
        ),
      acceptanceCriteria: `Ticket #${i} passes automated unit, integration, and MCP acceptance checks.`,
      priority: i <= 3 ? "critical" : i <= 10 ? "high" : "medium",
      tags: ["lot-2", "qa", i % 2 === 0 ? "backend" : "ui"],
      checklist: [
        { text: `Investigate root cause for item #${i}`, done: false },
        { text: `Implement scoped fix for item #${i}`, done: false },
        { text: `Verify regression tests for item #${i}`, done: false },
      ],
    });
    if (i === 1) {
      focusedTaskId = task.id;
    }
  }

  let sampleMemoryId = "";
  for (let i = 1; i <= 20; i += 1) {
    const proposed = await runtime.memoryService.propose(project.id, {
      themeId: i % 2 === 0 ? "architecture" : "requirement",
      title: `Durable project decision #${i} for KabanVibetest`,
      payload:
        i % 2 === 0
          ? {
              component: `component-${i}`,
              decision: `Enforce deterministic boundary #${i} across MCP transport and storage layers with bounded payloads.`,
              alternativesConsidered: [`Unbounded JSON payload strategy #${i}`],
              tradeoffs: [`Adds projection layer #${i} to save tokens`],
              constraints: [`Must stay <= 8 KB inline on cold resume (#${i})`],
              affectedPaths: [`src/server/module-${i}.ts`],
            }
          : {
              capability: `Progressive disclosure requirement #${i}`,
              scope: `mcp-scope-${i}`,
              goal: `Keep agent context lean and actionable for workflow #${i}.`,
              acceptanceCriteria: [
                `Response stays compact and readable for workflow #${i}.`,
              ],
              nonGoals: [],
              priority: i <= 5 ? "high" : "medium",
            },
      tags: ["kbvt", "tokens", `entry-${i}`],
      provenance: {
        sourceType: "task",
        sourceId: focusedTaskId,
        taskId: focusedTaskId,
        evidencePaths: [`src/server/module-${i}.ts`],
      },
      allowConflictCreation: true,
    });
    await runtime.memoryService.review(project.id, {
      entryId: proposed.entry.id,
      action: "approve",
      actorId: "human_ui",
      channel: "human_ui",
    });
    if (i === 1) {
      sampleMemoryId = proposed.entry.id;
    }
  }

  for (let i = 1; i <= 10; i += 1) {
    await runtime.ideaService.captureIdea(project.id, {
      title: `Future exploration idea #${i}`,
      summary:
        `Exploratory notes and architectural hypotheses for future wave #${i}. `.repeat(
          6,
        ),
      tags: ["future", `wave-${i}`],
      pinned: i <= 2,
    });
  }

  for (let i = 1; i <= 50; i += 1) {
    await runtime.timelineService.record({
      projectId: project.id,
      category: "project",
      eventType: "benchmark.event",
      significance: i % 10 === 0 ? "milestone" : "normal",
      actorType: "agent",
      actorId: "agent:seed",
      summary: `Timeline audit event #${i} recorded during fixture setup`,
      payload: {
        step: i,
        details: `Verbose audit payload blob #${i} `.repeat(10),
      },
    });
  }

  const started = await runtime.sessionService.startSession(project.id, {
    agentIdentity: "agent:seed",
    taskId: focusedTaskId,
  });
  await runtime.sessionService.checkpoint(project.id, {
    sessionId: started.session.id,
    runId: started.run?.id,
    objective: "Resume KabanVibetest remediation with minimal token footprint",
    currentState: "Fixture seeded and ready for cold-resume measurement",
    completedWork: ["Seeded 30 tasks, 20 approved memories, 10 ideas"],
    decisions: [
      {
        summary: "Use TOON default for agent MCP responses (<= 8 KB inline)",
      },
    ],
    assumptions: ["Antigravity spills responses > ~10 KB to output.txt"],
    blockers: [],
    memoryRefs: [{ entryId: sampleMemoryId, revisionNumber: 2 }],
    nextAction: "Execute cold-resume benchmark and verify token budget",
  });
  await runtime.sessionService.endSession(project.id, {
    sessionId: started.session.id,
    runId: started.run?.id,
    outcome: "paused",
    summary: "Ready for cold resume",
  });

  return {
    projectId: project.id,
    focusedTaskId,
    sampleMemoryId,
    sessionId: started.session.id,
  };
}

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop()!;
    await h.close();
  }
});

describe("Lot 2 — Token & MCP v2 Optimization (KBG-16..KBG-20)", () => {
  it("KBG-16: defaults model tools to TOON, supports format='json', keeps ui_* tools pure JSON, and enriches UI calls", async () => {
    const h = await createHarness();
    const { projectId } = await seedKabanVibetestScaleProject(h.runtime);

    // Default model tool returns valid TOON (not JSON)
    const toonRes = (await h.client.callTool({
      name: "project_list",
      arguments: {},
    })) as CallToolResult;
    expect(toonRes.isError).not.toBe(true);
    const toonText = getText(toonRes);
    expect(() => {
      JSON.parse(toonText);
    }).toThrow();
    const decoded = decodeToon(toonText) as {
      readonly activeProjectId: string;
      readonly projects: ReadonlyArray<{ readonly id: string }>;
    };
    expect(decoded.activeProjectId).toBe(projectId);
    expect(decoded.projects[0]?.id).toBe(projectId);

    // Opt-in format='json' returns valid compact JSON
    const jsonRes = (await h.client.callTool({
      name: "project_list",
      arguments: { format: "json" },
    })) as CallToolResult;
    const jsonText = getText(jsonRes);
    const parsed = JSON.parse(jsonText) as {
      readonly activeProjectId: string;
    };
    expect(parsed.activeProjectId).toBe(projectId);
    expect(jsonText).not.toContain("\n  ");

    // App-only ui_* tools always return pure JSON
    const uiRes = (await h.client.callTool({
      name: "ui_project_update",
      arguments: { projectId, description: "Updated via UI tool" },
    })) as CallToolResult;
    expect(uiRes.isError).not.toBe(true);
    expect(() => {
      JSON.parse(getText(uiRes));
    }).not.toThrow();

    // Errors stay deterministic JSON
    const errRes = (await h.client.callTool({
      name: "task_get",
      arguments: { projectId, taskId: "KBVT-99999" },
    })) as CallToolResult;
    expect(errRes.isError).toBe(true);
    const errParsed = JSON.parse(getText(errRes)) as {
      readonly error: { readonly code: string };
    };
    expect(errParsed.error.code).toBe("NOT_FOUND");

    // ExtAppsMcpClient argument enrichment injects format='json' + detail='full' + callerOrigin
    expect(enrichUiToolArgs("task_search", { projectId })).toEqual({
      projectId,
      format: "json",
      detail: "full",
    });
    expect(enrichUiToolArgs("task_create", { projectId, title: "X" })).toEqual({
      projectId,
      title: "X",
      format: "json",
      callerOrigin: "human_ui",
    });
    expect(enrichUiToolArgs("ui_task_complete", { projectId })).toEqual({
      projectId,
    });
  });

  it("KBG-17: project_get_context and session_start emit flat ContextSnapshot v2 strictly <= 8,192 bytes inline", async () => {
    const h = await createHarness();
    const { projectId, focusedTaskId, sessionId } =
      await seedKabanVibetestScaleProject(h.runtime);

    const ctxRes = (await h.client.callTool({
      name: "project_get_context",
      arguments: { projectId, taskId: focusedTaskId },
    })) as CallToolResult;
    expect(ctxRes.isError).not.toBe(true);
    const ctxText = getText(ctxRes);
    const ctxBytes = Buffer.byteLength(ctxText, "utf8");
    expect(ctxBytes).toBeLessThanOrEqual(MAX_INLINE_CONTEXT_BYTES);
    expect(ctxText).not.toContain("serializedContent");
    expect(ctxText).not.toContain("contentHash");

    const ctx = decodeToon(ctxText) as Record<string, unknown>;
    expect(ctx["project"]).toBeDefined();
    expect(ctx["focusedTask"]).toBeDefined();
    expect(ctx["checkpoint"]).toBeDefined();
    expect(ctx["availableCounts"]).toBeDefined();

    // session_start stays <= 8,192 bytes and does not duplicate checkpoint inside context
    const startRes = (await h.client.callTool({
      name: "session_start",
      arguments: {
        projectId,
        taskId: focusedTaskId,
        resumeSessionId: sessionId,
        agentIdentity: "agent:resume-bench",
      },
    })) as CallToolResult;
    expect(startRes.isError).not.toBe(true);
    const startText = getText(startRes);
    const startBytes = Buffer.byteLength(startText, "utf8");
    expect(startBytes).toBeLessThanOrEqual(MAX_INLINE_CONTEXT_BYTES);
    expect(startText).not.toContain("serializedContent");
    expect(startText).not.toContain("contentHash");

    const started = decodeToon(startText) as {
      readonly checkpoint: Record<string, unknown>;
      readonly context: Record<string, unknown>;
    };
    expect(started.checkpoint).toBeTruthy();
    expect(started.context["checkpoint"]).toBeUndefined();
    expect(started.context["focusedTask"]).toBeDefined();
    expect(started.context["availableCounts"]).toBeDefined();
  });

  it("KBG-18: defaults task_search, idea_search, timeline_query, and memory_query to detail='index' (>70% reduction) and fixes memory_query(entryId)", async () => {
    const h = await createHarness();
    const { projectId, sampleMemoryId } = await seedKabanVibetestScaleProject(
      h.runtime,
    );

    // task_search default index vs full JSON
    const indexTasksRes = (await h.client.callTool({
      name: "task_search",
      arguments: { projectId },
    })) as CallToolResult;
    const fullTasksJsonRes = (await h.client.callTool({
      name: "task_search",
      arguments: { projectId, detail: "full", format: "json" },
    })) as CallToolResult;

    const indexBytes = Buffer.byteLength(getText(indexTasksRes), "utf8");
    const fullJsonBytes = Buffer.byteLength(getText(fullTasksJsonRes), "utf8");
    const reductionRatio = 1 - indexBytes / fullJsonBytes;
    expect(reductionRatio).toBeGreaterThan(0.7);

    const decodedTasks = decodeToon(getText(indexTasksRes)) as {
      readonly detail: string;
      readonly total: number;
      readonly tasks: ReadonlyArray<Record<string, unknown>>;
    };
    expect(decodedTasks.detail).toBe("index");
    expect(decodedTasks.total).toBe(30);
    expect(decodedTasks.tasks[0]?.["description"]).toBeUndefined();
    expect(decodedTasks.tasks[0]?.["checklistTotal"]).toBe(3);

    // idea_search default index omits verbose summary
    const ideasRes = (await h.client.callTool({
      name: "idea_search",
      arguments: { projectId },
    })) as CallToolResult;
    const decodedIdeas = decodeToon(getText(ideasRes)) as {
      readonly detail: string;
      readonly ideas: ReadonlyArray<Record<string, unknown>>;
    };
    expect(decodedIdeas.detail).toBe("index");
    expect(decodedIdeas.ideas[0]?.["summary"]).toBeUndefined();

    // timeline_query default index omits raw payloadJson
    const timelineRes = (await h.client.callTool({
      name: "timeline_query",
      arguments: { projectId, limit: 20 },
    })) as CallToolResult;
    const decodedTimeline = decodeToon(getText(timelineRes)) as {
      readonly detail: string;
      readonly items: ReadonlyArray<Record<string, unknown>>;
    };
    expect(decodedTimeline.detail).toBe("index");
    expect(decodedTimeline.items[0]?.["payloadJson"]).toBeUndefined();

    // memory_query defaults to detail='index', and direct entryId lookup returns ONLY that entry
    const memIndexRes = (await h.client.callTool({
      name: "memory_query",
      arguments: { projectId },
    })) as CallToolResult;
    const decodedMemIndex = decodeToon(getText(memIndexRes)) as {
      readonly detail: string;
      readonly items: ReadonlyArray<Record<string, unknown>>;
    };
    expect(decodedMemIndex.detail).toBe("index");
    expect(decodedMemIndex.items[0]?.["entry"]).toBeUndefined();

    const memDirectRes = (await h.client.callTool({
      name: "memory_query",
      arguments: { projectId, entryId: sampleMemoryId },
    })) as CallToolResult;
    const decodedDirect = decodeToon(getText(memDirectRes)) as {
      readonly detail: string;
      readonly totalMatched: number;
      readonly items: ReadonlyArray<Record<string, unknown>>;
    };
    expect(decodedDirect.detail).toBe("entry");
    expect(decodedDirect.totalMatched).toBe(1);
    expect(decodedDirect.items).toHaveLength(1);
    expect(decodedDirect.items[0]?.["id"]).toBe(sampleMemoryId);
  });

  it("KBG-19: eliminates duplicated root fields in agent task_get and memory_query(detail='entry') while preserving JSON UI contracts", async () => {
    const h = await createHarness();
    const { projectId, focusedTaskId, sampleMemoryId } =
      await seedKabanVibetestScaleProject(h.runtime);

    // Agent TOON task_get has no root-level duplicated stageRole or checklist
    const agentTaskRes = (await h.client.callTool({
      name: "task_get",
      arguments: { projectId, taskId: focusedTaskId },
    })) as CallToolResult;
    const agentTask = decodeToon(getText(agentTaskRes)) as Record<
      string,
      unknown
    >;
    expect(agentTask["task"]).toBeDefined();
    expect(agentTask["stageRole"]).toBeUndefined();
    expect(agentTask["checklist"]).toBeUndefined();

    // UI JSON task_get preserves stageRole and checklist for TaskDetailDrawer
    const uiTaskRes = (await h.client.callTool({
      name: "task_get",
      arguments: { projectId, taskId: focusedTaskId, format: "json" },
    })) as CallToolResult;
    const uiTask = JSON.parse(getText(uiTaskRes)) as Record<string, unknown>;
    expect(uiTask["stageRole"]).toBe("backlog");
    expect(Array.isArray(uiTask["checklist"])).toBe(true);

    // Agent TOON memory_query(detail='entry') flattens item without nested item.entry duplication
    const agentMemRes = (await h.client.callTool({
      name: "memory_query",
      arguments: { projectId, entryId: sampleMemoryId, detail: "entry" },
    })) as CallToolResult;
    const agentMem = decodeToon(getText(agentMemRes)) as {
      readonly items: ReadonlyArray<Record<string, unknown>>;
    };
    expect(agentMem.items[0]?.["id"]).toBe(sampleMemoryId);
    expect(agentMem.items[0]?.["payload"]).toBeDefined();
    expect(agentMem.items[0]?.["entry"]).toBeUndefined();

    // UI JSON memory_query(detail='entry') preserves item.entry for ProjectMemoryView/MemoryEntryDrawer
    const uiMemRes = (await h.client.callTool({
      name: "memory_query",
      arguments: {
        projectId,
        entryId: sampleMemoryId,
        detail: "entry",
        format: "json",
      },
    })) as CallToolResult;
    const uiMem = JSON.parse(getText(uiMemRes)) as {
      readonly items: ReadonlyArray<Record<string, unknown>>;
    };
    expect(uiMem.items[0]?.["entry"]).toBeDefined();
  });

  it("KBG-20: cold-resume benchmark on KabanVibetest-scale fixture stays < 10,000 tokens in <= 2 MCP calls", async () => {
    const h = await createHarness();
    const { projectId, focusedTaskId, sessionId } =
      await seedKabanVibetestScaleProject(h.runtime);

    // Call 1: session_start (cold resume)
    const call1 = (await h.client.callTool({
      name: "session_start",
      arguments: {
        projectId,
        taskId: focusedTaskId,
        resumeSessionId: sessionId,
        agentIdentity: "agent:cold-resume",
      },
    })) as CallToolResult;
    const text1 = getText(call1);

    // Call 2: optional task_search(detail='index')
    const call2 = (await h.client.callTool({
      name: "task_search",
      arguments: { projectId },
    })) as CallToolResult;
    const text2 = getText(call2);

    const bytes1 = Buffer.byteLength(text1, "utf8");
    const bytes2 = Buffer.byteLength(text2, "utf8");
    const totalTokens =
      estimateContextTokens(text1) + estimateContextTokens(text2);

    console.info(
      `[Lot2 Benchmark] session_start=${bytes1}B (${estimateContextTokens(text1)} tok), task_search(index)=${bytes2}B (${estimateContextTokens(text2)} tok), total=${totalTokens} tok`,
    );

    expect(bytes1).toBeLessThanOrEqual(MAX_INLINE_CONTEXT_BYTES);
    expect(bytes2).toBeLessThanOrEqual(MAX_INLINE_CONTEXT_BYTES);
    expect(totalTokens).toBeLessThan(10_000);
  });

  it("KBG-21: Stage 1 compaction covers all 7 themes and sets truncated=true; corrupt JSON logs error; Stage 4 bounds only historical lists", () => {
    const sevenThemes = [
      {
        themeId: "architecture",
        payload: {
          component: "mcp",
          decision: "Use TOON by default for model tools",
        },
        expectedSnippet: "Use TOON by default",
      },
      {
        themeId: "domain_rule",
        payload: {
          ruleName: "single-stage",
          ruleStatement: "Task.columnId is the sole stage authority",
        },
        expectedSnippet: "sole stage authority",
      },
      {
        themeId: "convention",
        payload: {
          area: "typescript",
          standard: "Zero any allowed in strict TypeScript",
        },
        expectedSnippet: "Zero any allowed",
      },
      {
        themeId: "requirement",
        payload: {
          capability: "compact-search",
          goal: "Keep cold resume under 10k tokens",
        },
        expectedSnippet: "under 10k tokens",
      },
      {
        themeId: "constraint",
        payload: {
          category: "runtime",
          statement: "Must stay strictly <= 8192 bytes inline",
        },
        expectedSnippet: "8192 bytes inline",
      },
      {
        themeId: "reference",
        payload: {
          topic: "cli",
          summary: "Build bundles with npm run build",
        },
        expectedSnippet: "npm run build",
      },
      {
        themeId: "troubleshooting",
        payload: {
          symptomKey: "stale-cp",
          resolution: "Carry over omitted fields in session_end",
        },
        expectedSnippet: "Carry over omitted fields",
      },
    ] as const;

    const memoryBundle: AssembledContextBundle = {
      projectId: "prj_kbg21",
      triggerType: "context_request",
      estimatorContract: "utf8_bytes_div_4_ceil",
      tokenBudget: 6000,
      tokenEstimate: 1200,
      truncated: false,
      omittedCount: 0,
      availableCounts: {
        activeTasks: 1,
        memoryEntriesByTheme: { architecture: 1 },
        checkpoints: 1,
        totalMemoryEntries: 7,
      },
      items: sevenThemes.map((t, idx) => ({
        entityType: "memory" as const,
        entityId: `mem_${idx}`,
        revisionNumber: 1,
        contentHash: "h",
        section: "project_memory",
        tokens: 100,
        serializedContent: JSON.stringify({
          id: `mem_${idx}`,
          themeId: t.themeId,
          title: `Title ${t.themeId}`,
          reliability: "approved",
          payload: {
            ...t.payload,
            extraPadding: "X".repeat(300),
          },
        }),
      })),
    };

    // Budget forces Stage 1 compaction (full payloads > 1800B, compacted summaries < 1800B)
    const compacted = buildFlatContextSnapshotV2({
      snapshotId: "ctx_stage1",
      bundle: memoryBundle,
      format: "toon",
      maxBytes: 1800,
    });
    expect(compacted.truncated).toBe(true);
    expect(compacted.memory).toHaveLength(7);
    for (let i = 0; i < sevenThemes.length; i += 1) {
      const summary = compacted.memory?.[i]?.["summary"];
      expect(typeof summary).toBe("string");
      expect(summary).toContain(sevenThemes[i]!.expectedSnippet);
    }

    // Corrupt serializedContent must log explicitly and mark truncated=true (no silent drop)
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const corruptBundle: AssembledContextBundle = {
        ...memoryBundle,
        items: [
          {
            entityType: "memory",
            entityId: "mem_corrupt",
            contentHash: "h",
            section: "project_memory",
            tokens: 10,
            serializedContent: "{invalid-json",
          },
        ],
      };
      const corruptSnapshot = buildFlatContextSnapshotV2({
        snapshotId: "ctx_corrupt",
        bundle: corruptBundle,
        format: "toon",
      });
      expect(corruptSnapshot.truncated).toBe(true);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }

    // Stage 4 bounds pendingInstructions and checkpoint.recentActions without touching
    // focusedTask.acceptanceCriteria or checkpoint.nextAction/decisions/blockers
    const stage4Bundle: AssembledContextBundle = {
      ...memoryBundle,
      items: [
        {
          entityType: "checkpoint",
          entityId: "cp_1",
          contentHash: "h",
          section: "session_checkpoint",
          tokens: 200,
          serializedContent: JSON.stringify({
            id: "cp_1",
            objective: "Keep critical fields intact",
            currentState: "Testing Stage 4",
            nextAction: "PRESERVED_NEXT_ACTION",
            decisions: [{ summary: "PRESERVED_DECISION" }],
            blockers: ["PRESERVED_BLOCKER"],
            recentActions: Array.from({ length: 20 }, (_, i) => ({
              action: `Historical step #${i} ` + "Z".repeat(80),
            })),
          }),
        },
        {
          entityType: "task",
          entityId: "KBG-21",
          contentHash: "h",
          section: "focused_task",
          tokens: 100,
          serializedContent: JSON.stringify({
            id: "KBG-21",
            title: "Focused task",
            acceptanceCriteria: "PRESERVED_ACCEPTANCE_CRITERIA",
            stageRole: "active",
            priority: "high",
          }),
        },
      ],
    };
    const stage4Pending = Array.from({ length: 15 }, (_, i) => ({
      id: `inst_${i}`,
      content: `Pending instruction #${i} ` + "P".repeat(80),
    }));
    const stage4 = buildFlatContextSnapshotV2({
      snapshotId: "ctx_stage4",
      bundle: stage4Bundle,
      pendingInstructions: stage4Pending,
      format: "toon",
      maxBytes: 900,
    });
    expect(stage4.truncated).toBe(true);
    expect(stage4.focusedTask?.["acceptanceCriteria"]).toBe(
      "PRESERVED_ACCEPTANCE_CRITERIA",
    );
    expect(stage4.checkpoint?.["nextAction"]).toBe("PRESERVED_NEXT_ACTION");
    expect(stage4.checkpoint?.["decisions"]).toEqual([
      { summary: "PRESERVED_DECISION" },
    ]);
    expect(stage4.checkpoint?.["blockers"]).toEqual(["PRESERVED_BLOCKER"]);
    expect(stage4.pendingInstructions?.length ?? 0).toBeLessThan(
      stage4Pending.length,
    );
  });

  it("KBG-22: preserves lossless memory_query(entryId) metadata and applies safe default limit=50 on index searches", async () => {
    const h = await createHarness();
    const { projectId, sampleMemoryId } = await seedKabanVibetestScaleProject(
      h.runtime,
    );

    // 1. memory_query(entryId) preserves non-duplicated metadata fields
    const directRes = (await h.client.callTool({
      name: "memory_query",
      arguments: { projectId, entryId: sampleMemoryId },
    })) as CallToolResult;
    const directDecoded = decodeToon(getText(directRes)) as {
      readonly items: ReadonlyArray<Record<string, unknown>>;
    };
    const item = directDecoded.items[0]!;
    expect(item["id"]).toBe(sampleMemoryId);
    expect(item["entry"]).toBeUndefined();
    expect(item["schemaVersion"]).toBe(1);
    expect(typeof item["oneLineSummary"]).toBe("string");
    expect(typeof item["createdAt"]).toBe("string");
    expect(typeof item["createdBy"]).toBe("string");
    expect(typeof item["updatedBy"]).toBe("string");

    // 2. Seed 30 more tasks (total = 60) and confirm default index search caps at 50 while reporting total=60
    for (let i = 31; i <= 60; i += 1) {
      await h.runtime.taskService.createTask(projectId, {
        title: `[QA-${i}] Overflow pagination task #${i}`,
        priority: "medium",
      });
    }
    const pagedRes = (await h.client.callTool({
      name: "task_search",
      arguments: { projectId },
    })) as CallToolResult;
    const paged = decodeToon(getText(pagedRes)) as {
      readonly total: number;
      readonly tasks: ReadonlyArray<Record<string, unknown>>;
    };
    expect(paged.total).toBe(60);
    expect(paged.tasks).toHaveLength(50);

    // Full mode (used by UI) still returns all 60 when limit is omitted
    const fullRes = (await h.client.callTool({
      name: "task_search",
      arguments: { projectId, detail: "full", format: "json" },
    })) as CallToolResult;
    const full = JSON.parse(getText(fullRes)) as {
      readonly total: number;
      readonly tasks: ReadonlyArray<Record<string, unknown>>;
    };
    expect(full.total).toBe(60);
    expect(full.tasks).toHaveLength(60);
  });

  it("P0-4: caps oversized session_start pendingInstructions to <= 8192 UTF-8 bytes at top-level with context.truncated=true", async () => {
    const h = await createHarness();
    const { projectId, focusedTaskId } = await seedKabanVibetestScaleProject(
      h.runtime,
    );

    // Queue many large pending instructions targeting the focused task
    for (let i = 0; i < 20; i += 1) {
      await h.runtime.conversationService.queueInstruction(projectId, {
        scopeType: "task",
        scopeId: focusedTaskId,
        taskId: focusedTaskId,
        content: `Instruction #${i}: ${"Please verify invariant X carefully. ".repeat(18)}`,
        createdBy: "human",
      });
    }

    const res = (await h.client.callTool({
      name: "session_start",
      arguments: {
        projectId,
        agentIdentity: "agent:p0-cap-test",
        taskId: focusedTaskId,
        format: "toon",
      },
    })) as CallToolResult;
    expect(res.isError).not.toBe(true);
    const text = getText(res);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(8192);

    const decoded = decodeToon(text) as {
      readonly context: { readonly truncated: boolean };
      readonly pendingInstructions: ReadonlyArray<unknown>;
    };
    expect(decoded.context.truncated).toBe(true);
    expect(Array.isArray(decoded.pendingInstructions)).toBe(true);
    expect(decoded.pendingInstructions.length).toBeLessThan(20);
  });

  it("caps oversized inherited checkpoint recentActions on session_start resume to <= 8192 UTF-8 bytes", async () => {
    const h = await createHarness();
    const { projectId, focusedTaskId } = await seedKabanVibetestScaleProject(
      h.runtime,
    );

    const started = await h.runtime.sessionService.startSession(projectId, {
      agentIdentity: "agent:resume-source",
      taskId: focusedTaskId,
    });
    const nextAction =
      "Run verification suite and confirm all invariants stay green.";
    await h.runtime.sessionService.checkpoint(projectId, {
      sessionId: started.session.id,
      runId: started.run?.id,
      taskId: focusedTaskId,
      objective: "Complete checkpoint resume capping regression test.",
      currentState: `Progress note: ${"Validated storage invariants and projection pipeline. ".repeat(20)}`,
      recentActions: Array.from({ length: 20 }, (_, i) => ({
        action: `Executed verification command #${i} across repository packages and checks`,
        outcome: `Passed check #${i}: ${"all assertions green ".repeat(12)}`,
        timestamp: new Date(Date.now() - (20 - i) * 60_000).toISOString(),
      })),
      nextAction,
    });
    await h.runtime.sessionService.endSession(projectId, {
      sessionId: started.session.id,
      outcome: "paused",
      summary: "Paused before resume cap verification.",
      nextAction,
    });

    const res = (await h.client.callTool({
      name: "session_start",
      arguments: {
        projectId,
        agentIdentity: "agent:resume-target",
        resumeSessionId: started.session.id,
        taskId: focusedTaskId,
        format: "toon",
      },
    })) as CallToolResult;
    expect(res.isError).not.toBe(true);
    const text = getText(res);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(8192);

    const decoded = decodeToon(text) as {
      readonly context: { readonly truncated: boolean };
      readonly checkpoint: {
        readonly nextAction: string;
        readonly recentActions?: ReadonlyArray<unknown>;
      };
    };
    expect(decoded.context.truncated).toBe(true);
    expect(decoded.checkpoint.nextAction).toBe(nextAction);
    expect(decoded.checkpoint.recentActions?.length ?? 0).toBeLessThan(20);
  });
});
