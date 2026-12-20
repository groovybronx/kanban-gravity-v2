import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { decode as decodeToon } from "@toon-format/toon";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createKanbanMcpServer } from "../../src/server/mcp/createMcpServer.js";
import { createKanbanServerRuntime } from "../../src/server/mcp/runtime.js";

interface ToolMetaShape {
  readonly ui?: {
    readonly resourceUri?: string;
    readonly visibility?: ReadonlyArray<string>;
  };
}

interface ParsedToolError {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
  };
}

const EXPECTED_UI_ONLY_TOOLS = [
  "ui_dispatch_transition",
  "ui_instruction_queue",
  "ui_memory_review",
  "ui_pick_workspace",
  "ui_project_archive",
  "ui_project_create",
  "ui_project_delete",
  "ui_project_update",
  "ui_run_approve",
  "ui_run_shell_action",
  "ui_task_complete",
  "ui_task_delete",
  "ui_workflow_save_columns",
] as const;

const SECRET_PATTERNS: ReadonlyArray<{
  readonly name: string;
  readonly regex: RegExp;
}> = [
  { name: "GitHub PAT", regex: /\bghp_[A-Za-z0-9]{20,}\b/ },
  {
    name: "GitHub Fine-Grained PAT",
    regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  },
  { name: "AWS Access Key ID", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Google API Key", regex: /\bAIza[0-9A-Za-z\-_]{35}\b/ },
  {
    name: "PEM Private Key",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  },
  {
    name: "Anthropic/OpenAI Secret Key",
    regex: /\bsk-(?:ant-|proj-)?[A-Za-z0-9]{24,}\b/,
  },
];

const cleanupDirs: string[] = [];

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function createConnectedHarness() {
  const dir = mkdtempSync(join(tmpdir(), "kanban-m6-security-"));
  cleanupDirs.push(dir);
  const runtime = await createKanbanServerRuntime({
    dbPath: join(dir, "kanban-v2.db"),
  });
  const server = createKanbanMcpServer(runtime);
  const client = new Client({ name: "m6-security-audit", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    runtime,
    server,
    client,
    close: async () => {
      await client.close();
      await server.close();
      runtime.close();
    },
  };
}

function parsePayload<T>(result: unknown): T {
  const record = result as {
    readonly structuredContent?: unknown;
    readonly content?: ReadonlyArray<{ readonly text?: string }>;
  };
  if (record.structuredContent !== undefined) {
    return record.structuredContent as T;
  }
  const text = record.content?.[0]?.text;
  if (!text) {
    throw new Error("Expected JSON text payload in MCP tool response");
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return decodeToon(text) as T;
  }
}

function parseErrorCode(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const record = result as {
    readonly structuredContent?: unknown;
    readonly content?: ReadonlyArray<unknown>;
  };
  if (
    record.structuredContent &&
    typeof record.structuredContent === "object"
  ) {
    const sc = record.structuredContent as ParsedToolError;
    if (sc.error?.code) return sc.error.code;
  }
  const first: unknown = Array.isArray(record.content)
    ? record.content[0]
    : undefined;
  const text =
    first &&
    typeof first === "object" &&
    "text" in first &&
    typeof (first as { readonly text?: unknown }).text === "string"
      ? (first as { readonly text: string }).text
      : undefined;
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as ParsedToolError;
    return parsed.error?.code;
  } catch {
    return undefined;
  }
}

describe("M6-4 Security, Authorization & Production Bundle Audit", () => {
  it("preserves exact 38-tool contract with strict ['app'] visibility on all 13 ui_* tools", async () => {
    const harness = await createConnectedHarness();
    try {
      const { tools } = await harness.client.listTools();
      expect(tools).toHaveLength(38);

      const uiTools = tools.filter((t) => t.name.startsWith("ui_"));
      const modelTools = tools.filter((t) => !t.name.startsWith("ui_"));

      expect(modelTools).toHaveLength(25);
      expect(uiTools).toHaveLength(13);
      expect(uiTools.map((t) => t.name).sort()).toEqual([
        ...EXPECTED_UI_ONLY_TOOLS,
      ]);

      for (const tool of uiTools) {
        const meta = tool._meta as ToolMetaShape | undefined;
        expect(meta?.ui?.visibility).toEqual(["app"]);
      }

      const projectOpen = modelTools.find((t) => t.name === "project_open");
      const openMeta = projectOpen?._meta as ToolMetaShape | undefined;
      expect(openMeta?.ui?.resourceUri).toBe("ui://kanban/app.html");

      for (const tool of modelTools) {
        const meta = tool._meta as ToolMetaShape | undefined;
        expect(meta?.ui?.visibility ?? []).not.toEqual(["app"]);
      }
    } finally {
      await harness.close();
    }
  });

  it("blocks model tools from bypassing human-only completion, memory approval, and run approval", async () => {
    const harness = await createConnectedHarness();
    try {
      const created = await harness.client.callTool({
        name: "ui_project_create",
        arguments: { name: "Security Guardrails", keyPrefix: "SEC" },
      });
      expect(created.isError).not.toBe(true);
      const { project, columns } = parsePayload<{
        readonly project: { readonly id: string };
        readonly columns: ReadonlyArray<{
          readonly id: string;
          readonly role: string;
        }>;
      }>(created);
      const doneCol = columns.find((c) => c.role === "done");
      expect(doneCol).toBeDefined();

      // 1. Model task_create directly in `done` must be rejected
      const badCreate = await harness.client.callTool({
        name: "task_create",
        arguments: {
          projectId: project.id,
          columnId: doneCol!.id,
          title: "Attempt direct done creation",
        },
      });
      expect(badCreate.isError).toBe(true);
      expect(parseErrorCode(badCreate)).toBe("INVARIANT_VIOLATION");

      // 2. Create normal task, then verify model task_move to `done` is rejected
      const okCreate = await harness.client.callTool({
        name: "task_create",
        arguments: {
          projectId: project.id,
          title: "Normal task",
        },
      });
      expect(okCreate.isError).not.toBe(true);
      const { task } = parsePayload<{
        readonly task: { readonly id: string };
      }>(okCreate);

      const badMove = await harness.client.callTool({
        name: "task_move",
        arguments: {
          projectId: project.id,
          taskId: task.id,
          targetColumnId: doneCol!.id,
        },
      });
      expect(badMove.isError).toBe(true);
      expect(parseErrorCode(badMove)).toMatch(
        /FORBIDDEN|INVARIANT_VIOLATION|AUTHORIZATION/,
      );

      // Human-only ui_task_complete succeeds
      const humanComplete = await harness.client.callTool({
        name: "ui_task_complete",
        arguments: {
          projectId: project.id,
          taskId: task.id,
        },
      });
      expect(humanComplete.isError).not.toBe(true);

      // 3. Model memory_propose cannot self-approve; always stays `observed`
      const proposed = await harness.client.callTool({
        name: "memory_propose",
        arguments: {
          projectId: project.id,
          themeId: "architecture",
          title: "No agent self-approval",
          payload: {
            component: "authorization",
            decision: "Only human UI may approve memory entries",
            alternativesConsidered: ["Allow agent self-approval"],
            tradeoffs: ["Requires explicit human review"],
            constraints: ["POD-09 Option A"],
            affectedPaths: ["src/server/mcp/registerUiTools.ts"],
          },
          provenance: {
            sourceType: "task",
            sourceId: task.id,
            taskId: task.id,
            evidencePaths: ["src/server/mcp/registerUiTools.ts"],
          },
        },
      });
      expect(proposed.isError).not.toBe(true);
      const { entry } = parsePayload<{
        readonly entry: {
          readonly id: string;
          readonly reliability: string;
        };
      }>(proposed);
      expect(entry.reliability).not.toBe("approved");
      expect(entry.reliability).toBe("verified");

      // Human-only ui_memory_review promotes it to `approved`
      const reviewed = await harness.client.callTool({
        name: "ui_memory_review",
        arguments: {
          projectId: project.id,
          entryId: entry.id,
          action: "approve",
          reason: "Verified by human",
        },
      });
      expect(reviewed.isError).not.toBe(true);
      const reviewedBody = parsePayload<{
        readonly entry: { readonly reliability: string };
      }>(reviewed);
      expect(reviewedBody.entry.reliability).toBe("approved");

      // 4. Unauthorized agent actor (even spoofing claimedActorType/claimedVisibility) cannot bypass AuthorizationService
      const rogueCaller = {
        kind: "agent" as const,
        agentId: "agent-rogue",
        channel: "mcp_stdio" as const,
      };
      for (const operation of [
        "task_move_to_done",
        "memory_governed_approve",
        "run_approve",
      ] as const) {
        expect(() =>
          harness.runtime.authorizationService.assertAuthorized({
            projectId: project.id,
            caller: rogueCaller,
            operation,
            resourceType: "security_test",
            resourceId: task.id,
            claimedActorType: "human",
            claimedVisibility: ["app"],
          }),
        ).toThrow(/FORBIDDEN|approval|human|denied/i);
      }
    } finally {
      await harness.close();
    }
  });

  it("verifies plugin/dist bundles are self-contained, pre-check Node without static node:sqlite import, and are free of embedded secrets", () => {
    const uiBundlePath = resolve(process.cwd(), "plugin/dist/ui/index.html");
    const launcherBundlePath = resolve(
      process.cwd(),
      "plugin/dist/kanban-mcp.mjs",
    );
    const serverBundlePath = resolve(
      process.cwd(),
      "plugin/dist/kanban-server.mjs",
    );

    expect(
      existsSync(uiBundlePath),
      "plugin/dist/ui/index.html is missing. Run `npm run build` before `npm test`.",
    ).toBe(true);
    expect(
      existsSync(launcherBundlePath),
      "plugin/dist/kanban-mcp.mjs is missing. Run `npm run build` before `npm test`.",
    ).toBe(true);
    expect(
      existsSync(serverBundlePath),
      "plugin/dist/kanban-server.mjs is missing. Run `npm run build` before `npm test`.",
    ).toBe(true);

    const uiHtml = readFileSync(uiBundlePath, "utf8");
    const launcherBundle = readFileSync(launcherBundlePath, "utf8");
    const serverBundle = readFileSync(serverBundlePath, "utf8");

    // UI single-file bundle checks
    expect(uiHtml).toMatch(/<!doctype html>/i);
    expect(uiHtml).toMatch(/<script\b[^>]*type="module"/);
    expect(uiHtml).not.toMatch(/<script\b[^>]*src="https?:\/\//i);
    expect(uiHtml).not.toMatch(/<link\b[^>]*href="https?:\/\//i);
    expect(uiHtml).not.toContain("node_modules/");

    // Pre-flight launcher checks: must never statically import node:sqlite before version check
    expect(launcherBundle).not.toMatch(/from\s+["']node:sqlite["']/);
    expect(launcherBundle).toContain("kanban-server.mjs");

    // Server self-contained bundle checks
    expect(serverBundle.length).toBeGreaterThan(10_000);
    expect(serverBundle).not.toMatch(/from\s+["']\.\.\/src\//);

    // Zero secrets scan across all production bundles
    for (const pattern of SECRET_PATTERNS) {
      expect(
        pattern.regex.test(uiHtml),
        `Potential secret (${pattern.name}) found in plugin/dist/ui/index.html`,
      ).toBe(false);
      expect(
        pattern.regex.test(launcherBundle),
        `Potential secret (${pattern.name}) found in plugin/dist/kanban-mcp.mjs`,
      ).toBe(false);
      expect(
        pattern.regex.test(serverBundle),
        `Potential secret (${pattern.name}) found in plugin/dist/kanban-server.mjs`,
      ).toBe(false);
    }
  });
});
