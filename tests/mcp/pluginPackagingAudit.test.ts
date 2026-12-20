import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadDefaultUiHtml } from "../../src/server/mcp/runtime.js";
import {
  formatUnsupportedNodeError,
  isSupportedNodeVersion,
  KANBAN_GRAVITY_VERSION,
  parseSemver,
} from "../../src/shared/version.js";

const REPO_ROOT = process.cwd();
const PLUGIN_ROOT = resolve(REPO_ROOT, "plugin");

const ALLOWED_PLUGIN_MANIFEST_KEYS = new Set([
  "name",
  "displayName",
  "version",
  "description",
  "logo",
  "suggestedPrompts",
  "author",
  "homepage",
  "repository",
  "disabled",
]);

interface PluginManifestShape {
  readonly name?: unknown;
  readonly displayName?: unknown;
  readonly version?: unknown;
  readonly description?: unknown;
  readonly logo?: unknown;
  readonly suggestedPrompts?: unknown;
  readonly author?: unknown;
  readonly homepage?: unknown;
  readonly repository?: unknown;
  readonly disabled?: unknown;
}

interface McpConfigShape {
  readonly mcpServers?: Record<
    string,
    {
      readonly command?: unknown;
      readonly args?: unknown;
    }
  >;
}

const cleanupDirs: string[] = [];
const originalUiHtmlEnv = process.env["KANBAN_GRAVITY_UI_HTML"];

afterEach(() => {
  if (originalUiHtmlEnv === undefined) {
    delete process.env["KANBAN_GRAVITY_UI_HTML"];
  } else {
    process.env["KANBAN_GRAVITY_UI_HTML"] = originalUiHtmlEnv;
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Antigravity plugin packaging, manifest, and launcher contract", () => {
  it("keeps plugin/plugin.json strictly aligned with /plugin schema and synced with package.json & runtime version", () => {
    const manifestPath = join(PLUGIN_ROOT, "plugin.json");
    const packageJsonPath = join(REPO_ROOT, "package.json");

    expect(existsSync(manifestPath)).toBe(true);
    expect(existsSync(join(REPO_ROOT, "plugin.json"))).toBe(false);
    expect(existsSync(join(REPO_ROOT, "mcp_config.json"))).toBe(false);

    const manifest = JSON.parse(
      readFileSync(manifestPath, "utf8"),
    ) as PluginManifestShape & Record<string, unknown>;
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
      readonly version?: unknown;
    };

    const keys = Object.keys(manifest);
    for (const key of keys) {
      expect(
        ALLOWED_PLUGIN_MANIFEST_KEYS.has(key),
        `Unsupported top-level key "${key}" in plugin/plugin.json`,
      ).toBe(true);
    }

    expect(manifest.name).toBe("kanban-gravity-v2");
    expect(manifest.displayName).toBe("Kanban Gravity V2");
    expect(manifest.version).toBe(KANBAN_GRAVITY_VERSION);
    expect(pkg.version).toBe(KANBAN_GRAVITY_VERSION);
    expect(parseSemver(String(manifest.version))).not.toBeNull();
    expect(typeof manifest.description).toBe("string");
    expect(String(manifest.description).length).toBeGreaterThan(20);

    expect(manifest.logo).toBe("assets/logo.svg");
    expect(existsSync(join(PLUGIN_ROOT, String(manifest.logo)))).toBe(true);

    expect(Array.isArray(manifest.suggestedPrompts)).toBe(true);
    const prompts = manifest.suggestedPrompts as ReadonlyArray<unknown>;
    expect(prompts).toHaveLength(3);
    for (const prompt of prompts) {
      expect(typeof prompt).toBe("string");
      expect(String(prompt).trim().length).toBeGreaterThan(10);
    }
  });

  it("configures plugin/mcp_config.json with portable ${PLUGIN_ROOT}/${PLUGIN_DATA} and short 'kanban' server key", () => {
    const mcpConfigPath = join(PLUGIN_ROOT, "mcp_config.json");
    expect(existsSync(mcpConfigPath)).toBe(true);

    const config = JSON.parse(
      readFileSync(mcpConfigPath, "utf8"),
    ) as McpConfigShape;
    expect(config.mcpServers).toBeDefined();
    expect(Object.keys(config.mcpServers ?? {})).toEqual(["kanban"]);

    const serverConfig = config.mcpServers?.["kanban"];
    expect(serverConfig?.command).toBe("node");
    expect(serverConfig?.args).toEqual([
      "${PLUGIN_ROOT}/dist/kanban-mcp.mjs",
      "--data_dir=${PLUGIN_DATA}",
    ]);
  });

  it("ships valid plugin/hooks.json wiring SessionStart, PreInvocation, and Stop to dist/kanban-hook.mjs", () => {
    const hooksPath = join(PLUGIN_ROOT, "hooks.json");
    expect(existsSync(hooksPath)).toBe(true);

    const parsed = JSON.parse(readFileSync(hooksPath, "utf8")) as Record<
      string,
      Record<
        string,
        ReadonlyArray<{
          readonly type?: string;
          readonly command?: string;
          readonly timeout?: number;
        }>
      >
    >;
    const bridge = parsed["kanban-gravity-bridge"];
    expect(bridge).toBeDefined();

    for (const eventName of ["SessionStart", "PreInvocation", "Stop"]) {
      const handlers = bridge?.[eventName];
      expect(Array.isArray(handlers)).toBe(true);
      expect(handlers).toHaveLength(1);
      expect(handlers?.[0]?.type).toBe("command");
      expect(handlers?.[0]?.command).toBe("node ./dist/kanban-hook.mjs");
      expect(handlers?.[0]?.timeout).toBeLessThanOrEqual(10);
    }
  });

  it("ships concise V2 runtime rules and progressive-disclosure skill files inside plugin/", () => {
    const rulesPath = join(PLUGIN_ROOT, "rules", "AGENTS.md");
    const skillPath = join(
      PLUGIN_ROOT,
      "skills",
      "kanban-gravity-v2",
      "SKILL.md",
    );
    const refPath = join(
      PLUGIN_ROOT,
      "skills",
      "kanban-gravity-v2",
      "references",
      "mcp-tools.md",
    );
    const uiRefPath = join(
      PLUGIN_ROOT,
      "skills",
      "kanban-gravity-v2",
      "references",
      "ui-tools.md",
    );
    const readmePath = join(PLUGIN_ROOT, "README.md");

    expect(existsSync(rulesPath)).toBe(true);
    expect(existsSync(skillPath)).toBe(true);
    expect(existsSync(refPath)).toBe(true);
    expect(existsSync(uiRefPath)).toBe(true);
    expect(existsSync(readmePath)).toBe(true);

    const rulesBytes = readFileSync(rulesPath);
    const rulesText = rulesBytes.toString("utf8");
    expect(rulesBytes.byteLength).toBeLessThan(3_500);
    expect(rulesText.startsWith("---")).toBe(false);
    expect(rulesText).toContain("kanban-gravity-v2");
    expect(rulesText).toContain("session_start");
    expect(rulesText).toContain("instruction_acknowledge");
    expect(rulesText).not.toContain("kanban_move_card");
    expect(rulesText).not.toContain("kanban_create_card");

    const skillText = readFileSync(skillPath, "utf8");
    expect(skillText).toMatch(/^---\nname:\s*kanban-gravity-v2\n/m);
    expect(skillText).toContain("./references/mcp-tools.md");
    expect(skillText).toContain("./references/ui-tools.md");
    expect(skillText).toContain("`valid`");
    expect(skillText).toContain("`stale`");
    expect(skillText).toContain("`unverified`");
    expect(skillText).not.toContain("`fresh`");

    const mcpRefText = readFileSync(refPath, "utf8");
    expect(mcpRefText).toContain("Antigravity_AI");
    expect(mcpRefText).toContain("MemoryProvenance");
    expect(mcpRefText).not.toContain("agent:mcp_stdio");

    const uiRefText = readFileSync(uiRefPath, "utf8");
    for (const uiTool of [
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
    ]) {
      expect(uiRefText).toContain(`\`${uiTool}\``);
    }

    const readmeText = readFileSync(readmePath, "utf8");
    expect(readmeText).toContain('13 `["app"]`-only');
  });

  it("enforces Node.js >= 22.13.0 version gating accurately", () => {
    expect(isSupportedNodeVersion("20.18.0")).toBe(false);
    expect(isSupportedNodeVersion("22.12.9")).toBe(false);
    expect(isSupportedNodeVersion("22.13.0")).toBe(true);
    expect(isSupportedNodeVersion("v22.13.1")).toBe(true);
    expect(isSupportedNodeVersion("22.14.0-nightly.1")).toBe(true);
    expect(isSupportedNodeVersion("23.0.0")).toBe(true);
    expect(isSupportedNodeVersion("invalid")).toBe(false);

    const msg = formatUnsupportedNodeError("20.18.0", "/usr/bin/node");
    expect(msg).toContain("v20.18.0");
    expect(msg).toContain("22.13.0");
    expect(msg).toContain("node:sqlite");
  });

  it("supports KANBAN_GRAVITY_UI_HTML override and fails loudly on missing override path", () => {
    const dir = mkdtempSync(join(tmpdir(), "kanban-ui-html-override-"));
    cleanupDirs.push(dir);

    const customHtmlPath = join(dir, "custom.html");
    writeFileSync(customHtmlPath, "<!doctype html><title>Override UI</title>");
    process.env["KANBAN_GRAVITY_UI_HTML"] = customHtmlPath;
    expect(loadDefaultUiHtml()).toContain("Override UI");

    process.env["KANBAN_GRAVITY_UI_HTML"] = join(dir, "does-not-exist.html");
    expect(() => loadDefaultUiHtml()).toThrow(/KANBAN_GRAVITY_UI_HTML/);
  });
});
