import { render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProjectMemoryView } from "../../src/ui/components/ProjectMemoryView";
import type {
  MemoryConflict,
  MemoryEntry,
  MemoryFullItem,
  MemoryIndexItem,
  MemoryRevision,
  MemoryThemeRecord,
} from "../../src/ui/services/domainTypes";
import type {
  McpToolCaller,
  ProjectSummary,
} from "../../src/ui/services/mcpClient";

const PROJECT: ProjectSummary = {
  id: "proj-1",
  slug: "kanban-v2",
  name: "Kanban V2",
  status: "active",
  workspacePath: "/tmp/kanban-v2",
  keyPrefix: "KB",
  projectRevision: 4,
  archivedAt: null,
};

const THEMES: ReadonlyArray<MemoryThemeRecord> = [
  "architecture",
  "domain_rule",
  "convention",
  "requirement",
  "constraint",
  "reference",
  "troubleshooting",
].map((id) => ({
  projectId: "proj-1",
  themeId: id,
  schemaVersion: 1,
  displayName: id
    .split("_")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" "),
  description: `Theme ${id}`,
  jsonSchema: "{}",
  canonicalKeyFields: ["component"],
  contradictionCheckFields: ["decision"],
  approvalPolicy:
    id === "reference" || id === "troubleshooting"
      ? "verify_with_evidence"
      : "approval_required",
  isActive: true,
  createdAt: "2026-12-15T10:00:00.000Z",
}));

const ENTRY_1: MemoryEntry = {
  id: "mem-1",
  projectId: "proj-1",
  themeId: "architecture",
  schemaVersion: 1,
  canonicalKey: "architecture:sqlite-wal",
  title: "SQLite WAL Concurrency",
  payload: {
    component: "storage",
    decision: "Use SQLite WAL with busy_timeout=5000",
    affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
  },
  tags: ["sqlite", "concurrency"],
  affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
  status: "proposed",
  reliability: "observed",
  approvedBy: null,
  approvedAt: null,
  supersededById: null,
  currentRevision: 2,
  pinned: false,
  legacyId: null,
  createdBy: "agent-1",
  updatedBy: "agent-1",
  createdAt: "2026-12-15T10:00:00.000Z",
  updatedAt: "2026-12-15T10:05:00.000Z",
};

const INDEX_ITEM_1: MemoryIndexItem = {
  id: ENTRY_1.id,
  themeId: ENTRY_1.themeId,
  canonicalKey: ENTRY_1.canonicalKey,
  title: ENTRY_1.title,
  status: ENTRY_1.status,
  reliability: ENTRY_1.reliability,
  tags: ENTRY_1.tags,
  affectedPaths: ENTRY_1.affectedPaths,
  currentRevision: ENTRY_1.currentRevision,
  oneLineSummary: "storage: Use SQLite WAL with busy_timeout=5000",
  openConflictCount: 1,
  pinned: false,
  score: 1,
};

const FULL_ITEM_1: MemoryFullItem = {
  ...INDEX_ITEM_1,
  entry: ENTRY_1,
  latestProvenance: {
    sourceType: "task",
    sourceId: "task-42",
    taskId: "task-42",
    commitSha: "abc1234",
    evidencePaths: ["src/server/storage/SqliteTransactionManager.ts"],
    excerpt: "WAL verified under TU-2",
  },
};

const REVISIONS: ReadonlyArray<MemoryRevision> = [
  {
    id: "rev-1",
    projectId: "proj-1",
    entryId: "mem-1",
    revisionNumber: 1,
    schemaVersion: 1,
    title: "SQLite WAL Concurrency",
    payload: {
      component: "storage",
      decision: "Use SQLite WAL",
    },
    previousPayload: null,
    statusAtRevision: "proposed",
    reliabilityAtRevision: "observed",
    changeType: "create",
    changeReason: "Initial observation",
    actorType: "agent",
    actorId: "agent-1",
    provenance: {
      sourceType: "task",
      sourceId: "task-42",
      evidencePaths: [],
    },
    createdAt: "2026-12-15T10:00:00.000Z",
  },
  {
    id: "rev-2",
    projectId: "proj-1",
    entryId: "mem-1",
    revisionNumber: 2,
    schemaVersion: 1,
    title: "SQLite WAL Concurrency",
    payload: {
      component: "storage",
      decision: "Use SQLite WAL with busy_timeout=5000",
      affectedPaths: ["src/server/storage/SqliteTransactionManager.ts"],
    },
    previousPayload: {
      component: "storage",
      decision: "Use SQLite WAL",
    },
    statusAtRevision: "proposed",
    reliabilityAtRevision: "observed",
    changeType: "enrich",
    changeReason: "Added busy_timeout and affected path",
    actorType: "agent",
    actorId: "agent-1",
    provenance: {
      sourceType: "task",
      sourceId: "task-42",
      evidencePaths: ["src/server/storage/SqliteTransactionManager.ts"],
    },
    createdAt: "2026-12-15T10:05:00.000Z",
  },
];

const CONFLICT_1: MemoryConflict = {
  id: "conf-1",
  projectId: "proj-1",
  entryAId: "mem-1",
  entryBId: "mem-2",
  conflictType: "semantic_contradiction",
  reason: "Conflicting busy_timeout value",
  status: "open",
  resolutionNote: null,
  resolvedBy: null,
  createdAt: "2026-12-15T10:06:00.000Z",
  resolvedAt: null,
};

function createMockClient() {
  const spy = vi.fn(async (name: string, args?: Record<string, unknown>) => {
    if (name === "memory_list_themes") {
      return { themes: THEMES };
    }
    if (name === "memory_query") {
      if (args?.entryId === "mem-1") {
        return {
          detail: "entry",
          items: [FULL_ITEM_1],
          revisions: REVISIONS,
          openConflicts: [CONFLICT_1],
          totalMatched: 1,
          estimatedTokens: 300,
          truncated: false,
        };
      }
      return {
        detail: "index",
        items: [INDEX_ITEM_1],
        openConflicts: [CONFLICT_1],
        totalMatched: 1,
        estimatedTokens: 120,
        truncated: false,
      };
    }
    if (name === "ui_memory_review") {
      return { ok: true };
    }
    return {};
  });

  const client: McpToolCaller = {
    getHostMode: () => "aux_pane",
    callTool: <TResult,>(
      name: string,
      args?: Record<string, unknown>,
    ): Promise<TResult> => spy(name, args) as Promise<TResult>,
  };

  return { client, spy };
}

describe("ProjectMemoryView", () => {
  it("loads 7 themes dynamically, runs FTS5 search, and inspects revision diffs", async () => {
    const user = userEvent.setup();
    const { client, spy } = createMockClient();
    const onMutated = vi.fn(async () => {});
    const onNotify = vi.fn();

    const view = render(
      <ProjectMemoryView
        client={client}
        project={PROJECT}
        onProjectMutated={onMutated}
        onNotify={onNotify}
      />,
    );

    expect(
      await view.findByRole("button", { name: "All Themes (7)" }),
    ).toBeInTheDocument();
    expect(
      view.getByRole("button", { name: "Architecture" }),
    ).toBeInTheDocument();
    expect(
      view.getByRole("button", { name: "Troubleshooting" }),
    ).toBeInTheDocument();

    // FTS5 search (debounced)
    const searchInput = view.getByLabelText("Search project memory");
    await user.type(searchInput, "WAL");
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith(
        "memory_query",
        expect.objectContaining({ query: "WAL", projectId: "proj-1" }),
      );
    });

    // Open entry inspector
    await user.click(view.getByText("SQLite WAL Concurrency"));
    const dialog = await view.findByRole("dialog", {
      name: "Memory Entry Inspector",
    });
    expect(
      within(dialog).getByText("Use SQLite WAL with busy_timeout=5000"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/WAL verified under TU-2/),
    ).toBeInTheDocument();

    // Inspect immutable Revision Diff viewer
    await user.click(
      within(dialog).getByRole("tab", { name: "Revisions (2)" }),
    );
    const rev2 = within(dialog).getByLabelText("Revision 2");
    expect(within(rev2).getAllByText("Before:").length).toBeGreaterThan(0);
    expect(within(rev2).getByText("Use SQLite WAL")).toBeInTheDocument();
    expect(within(rev2).getAllByText("After:").length).toBeGreaterThan(0);
    expect(
      within(rev2).getByText("Use SQLite WAL with busy_timeout=5000"),
    ).toBeInTheDocument();

    // Approve via ui_memory_review
    await user.click(within(dialog).getByRole("tab", { name: "Details" }));
    await user.type(
      within(dialog).getByLabelText("Review reason"),
      "Verified in TU-2",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Approve Entry" }),
    );

    expect(spy).toHaveBeenCalledWith("ui_memory_review", {
      projectId: "proj-1",
      action: "approve",
      entryId: "mem-1",
      reason: "Verified in TU-2",
    });
    expect(onMutated).toHaveBeenCalled();

    // Resolve conflict via ui_memory_review
    await user.click(
      within(dialog).getByRole("tab", { name: "Conflicts (1)" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Resolve Conflict" }),
    );
    expect(spy).toHaveBeenCalledWith(
      "ui_memory_review",
      expect.objectContaining({
        projectId: "proj-1",
        action: "resolve_conflict",
        conflictId: "conf-1",
        resolution: "supersede_a",
      }),
    );
  });

  it("supports Approval & Conflict Queue inline review via ui_memory_review", async () => {
    const user = userEvent.setup();
    const { client, spy } = createMockClient();

    const view = render(
      <ProjectMemoryView
        client={client}
        project={PROJECT}
        onProjectMutated={async () => {}}
        onNotify={() => {}}
      />,
    );

    await user.click(
      await view.findByRole("tab", { name: /Approval & Conflicts \(2\)/i }),
    );
    await user.click(view.getByRole("button", { name: "Approve" }));

    expect(spy).toHaveBeenCalledWith("ui_memory_review", {
      projectId: "proj-1",
      action: "approve",
      entryId: "mem-1",
    });
  });

  it("paginates approval queue by 50 and requests all open conflicts independently of proposed filter", async () => {
    const spy = vi.fn(
      async (tool: string, args: Record<string, unknown> = {}) => {
        if (tool === "memory_list_themes") {
          return { themes: [] };
        }
        if (tool === "memory_query") {
          const offset = typeof args.offset === "number" ? args.offset : 0;
          if (args.includeAllOpenConflicts === true || offset > 0) {
            const batchSize = offset === 0 ? 50 : 1;
            const items = Array.from({ length: batchSize }, (_, i) => ({
              id: `mem-p-${offset + i}`,
              themeId: "architecture",
              schemaVersion: 1,
              canonicalKey: `k-${offset + i}`,
              title: `Proposed ${offset + i}`,
              status: "proposed" as const,
              reliability: "observed" as const,
              pinned: false,
              tags: [],
              affectedPaths: [],
              currentRevision: 1,
              openConflictCount: 0,
              updatedAt: "2026-12-15T10:00:00.000Z",
            }));
            return {
              detail: "index",
              items,
              openConflicts:
                offset === 0
                  ? [
                      {
                        id: "conf-active",
                        projectId: "proj-1",
                        entryAId: "active-a",
                        entryBId: "active-b",
                        conflictType: "semantic_contradiction",
                        reason: "Two active entries disagree",
                        status: "open",
                        resolutionNote: null,
                        resolvedBy: null,
                        createdAt: "2026-12-15T10:00:00.000Z",
                        resolvedAt: null,
                      },
                    ]
                  : [],
              totalMatched: 51,
              estimatedTokens: 100,
              truncated: false,
            };
          }
          return {
            detail: "index",
            items: [],
            openConflicts: [],
            totalMatched: 0,
            estimatedTokens: 0,
            truncated: false,
          };
        }
        return {};
      },
    );

    const view = render(
      <ProjectMemoryView
        client={{
          callTool: async <TResult,>(
            tool: string,
            args?: Record<string, unknown>,
          ): Promise<TResult> => (await spy(tool, args)) as TResult,
          getHostMode: () => "aux_pane",
        }}
        project={PROJECT}
        onProjectMutated={async () => {}}
        onNotify={() => {}}
      />,
    );

    expect(
      await view.findByRole("tab", { name: /Approval & Conflicts \(52\)/i }),
    ).toBeInTheDocument();

    expect(spy).toHaveBeenCalledWith(
      "memory_query",
      expect.objectContaining({
        statuses: ["proposed"],
        includeConflicts: true,
        includeAllOpenConflicts: true,
        limit: 50,
        offset: 0,
      }),
    );
    expect(spy).toHaveBeenCalledWith(
      "memory_query",
      expect.objectContaining({
        statuses: ["proposed"],
        includeConflicts: false,
        includeAllOpenConflicts: false,
        limit: 50,
        offset: 50,
      }),
    );
  });
});
