import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  CheckpointActionSchema,
  CheckpointDecisionSchema,
  CheckpointStalePathSchema,
  ContextTriggerTypeSchema,
  ConversationScopeTypeSchema,
  IdeaStatusSchema,
  MemoryProvenanceSchema,
  MemoryReliabilitySchema,
  MemoryStatusSchema,
  SessionEndOutcomeSchema,
  TaskPrioritySchema,
  TimelineCategorySchema,
  TimelineEntityTypeSchema,
  TimelineSignificanceSchema,
  WorkflowRoleSchema,
} from "../../shared/schemas/index.js";
import type { KanbanServerRuntime } from "./runtime.js";
import { resolveProjectId, runToolSafely } from "./toolHelpers.js";

export const UI_APP_RESOURCE_URI = "ui://kanban/app.html";

const MODEL_AND_APP_VISIBILITY = {
  ui: { visibility: ["model", "app"] as const },
};

function agentIdFromExtra(extra: {
  readonly _meta?: Record<string, unknown>;
}): string {
  const convId = extra._meta?.["antigravity.google/conversation_id"];
  if (typeof convId === "string" && convId.trim().length > 0) {
    return `agent:${convId}`;
  }
  return "agent:mcp_stdio";
}

export function registerModelTools(
  server: McpServer,
  runtime: KanbanServerRuntime,
): void {
  // =========================================================================
  // Namespace: project_* (3)
  // =========================================================================

  server.registerTool(
    "project_open",
    {
      title: "Open Kanban Project",
      description:
        "Open or focus the Kanban Gravity UI and return a lightweight project overview.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
      }),
      _meta: {
        ui: {
          resourceUri: UI_APP_RESOURCE_URI,
          visibility: ["model", "app"],
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Kanban Gravity" },
            { type: "global", title: "Kanban Gravity" },
          ],
        },
      },
    },
    (args) =>
      runToolSafely(() => {
        const projects = runtime.projectService.listProjects({
          includeArchived: false,
        });
        if (projects.length === 0 && args.projectId === undefined) {
          return {
            project: null,
            columns: [],
            counts: { tasks: 0, ideas: 0 },
          };
        }
        const projectId = resolveProjectId(runtime, args.projectId);
        const project = runtime.projectService.getProject(projectId);
        const columns = runtime.workflowService.listColumns(projectId);
        const tasks = runtime.taskService.listTasks(projectId, {});
        const ideas = runtime.ideaService.listIdeas(projectId, {});
        return {
          project,
          columns,
          counts: {
            tasks: tasks.length,
            ideas: ideas.length,
            blockedTasks: tasks.filter((t) => t.blocked).length,
          },
        };
      }),
  );

  server.registerTool(
    "project_list",
    {
      title: "List Projects",
      description: "List Kanban Gravity projects with summary metadata.",
      inputSchema: z.object({
        includeArchived: z.boolean().optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(() => {
        const projects = runtime.projectService.listProjects({
          includeArchived: args.includeArchived,
        });
        return {
          activeProjectId:
            projects.find((p) => p.archivedAt === null)?.id ?? null,
          projects,
        };
      }),
  );

  server.registerTool(
    "project_get_context",
    {
      title: "Get Bounded Project Context",
      description:
        "Assemble bounded, traceable project/task context and persist a ContextSnapshot.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        taskId: z.string().min(1).optional(),
        sessionId: z.string().min(1).optional(),
        runId: z.string().min(1).optional(),
        triggerType: ContextTriggerTypeSchema.optional(),
        tokenBudget: z.number().int().min(200).max(128000).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const assembled = await runtime.contextAssembler.assembleContext(
          projectId,
          {
            triggerType: args.triggerType ?? "context_request",
            taskId: args.taskId,
            sessionId: args.sessionId,
            runId: args.runId,
            tokenBudget: args.tokenBudget,
          },
        );
        const pendingInstructions =
          runtime.conversationService.listPendingInstructions(
            projectId,
            args.taskId,
          );
        return {
          snapshotId: assembled.snapshot.id,
          projectId: assembled.bundle.projectId,
          items: assembled.bundle.items,
          availableCounts: assembled.bundle.availableCounts,
          providedCount: assembled.snapshot.providedItems.length,
          tokenEstimate: assembled.bundle.tokenEstimate,
          tokenBudget: assembled.bundle.tokenBudget,
          truncated: assembled.bundle.truncated,
          pendingInstructions,
        };
      }),
  );

  // =========================================================================
  // Namespace: task_* (6)
  // =========================================================================

  server.registerTool(
    "task_create",
    {
      title: "Create Task",
      description:
        "Create a new Task in a non-done workflow column with optional checklist and linked files.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        columnId: z.string().min(1).optional(),
        title: z.string().trim().min(1).max(200),
        description: z.string().max(16000).optional(),
        acceptanceCriteria: z.string().max(8000).optional(),
        priority: TaskPrioritySchema.optional(),
        tags: z.array(z.string().trim().min(1).max(64)).optional(),
        linkedFiles: z.array(z.string().trim().min(1)).optional(),
        checklist: z.array(z.string().trim().min(1).max(500)).optional(),
        assignee: z.string().trim().min(1).max(120).nullable().optional(),
        dueDate: z.string().datetime({ offset: true }).nullable().optional(),
        idempotencyKey: z.string().min(1).max(128).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const task = await runtime.taskService.createTask(projectId, {
          columnId: args.columnId,
          title: args.title,
          description: args.description,
          acceptanceCriteria: args.acceptanceCriteria,
          priority: args.priority,
          tags: args.tags,
          linkedFiles: args.linkedFiles,
          checklist: args.checklist?.map((text) => ({ text })),
          actorType: "agent",
          actorId: agentIdFromExtra(extra),
        });
        return { task, stageRole: task.stageRole };
      }),
  );

  server.registerTool(
    "task_get",
    {
      title: "Get Task Details",
      description:
        "Fetch full task details, checklist, entity links, runs, and latest checkpoint.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        taskId: z.string().min(1),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(() => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const task = runtime.taskService.getTask(projectId, args.taskId);
        const links = runtime.entityLinkService.listLinksForEntity(
          projectId,
          "task",
          task.id,
        );
        const runs = runtime.sessionService.listRunsByTask(projectId, task.id);
        const activeRun =
          runs.find((r) => r.status === "running" || r.status === "blocked") ??
          null;
        return {
          task,
          stageRole: task.stageRole,
          checklist: task.checklist,
          entityLinks: links,
          activeRun,
          runs,
        };
      }),
  );

  server.registerTool(
    "task_update",
    {
      title: "Update Task",
      description:
        "Safely update task fields, append/remove tags or linked files, toggle checklist items, block/unblock, or archive/restore.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        taskId: z.string().min(1),
        title: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(16000).optional(),
        acceptanceCriteria: z.string().max(8000).optional(),
        priority: TaskPrioritySchema.optional(),
        assignee: z.string().trim().min(1).max(120).nullable().optional(),
        dueDate: z.string().datetime({ offset: true }).nullable().optional(),
        addTags: z.array(z.string().trim().min(1).max(64)).optional(),
        removeTags: z.array(z.string().trim().min(1).max(64)).optional(),
        addLinkedFiles: z.array(z.string().trim().min(1)).optional(),
        removeLinkedFiles: z.array(z.string().trim().min(1)).optional(),
        addChecklistItems: z
          .array(z.string().trim().min(1).max(500))
          .optional(),
        toggleChecklistItemIds: z.array(z.string().min(1)).optional(),
        removeChecklistItemIds: z.array(z.string().min(1)).optional(),
        blocked: z.boolean().optional(),
        blockerReason: z.string().trim().min(1).max(2000).nullable().optional(),
        archived: z.boolean().optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const actorId = agentIdFromExtra(extra);
        let task = runtime.taskService.getTask(projectId, args.taskId);

        const hasFieldPatch =
          args.title !== undefined ||
          args.description !== undefined ||
          args.acceptanceCriteria !== undefined ||
          args.priority !== undefined ||
          args.assignee !== undefined ||
          args.dueDate !== undefined ||
          args.addTags !== undefined ||
          args.removeTags !== undefined ||
          args.addLinkedFiles !== undefined ||
          args.removeLinkedFiles !== undefined ||
          args.addChecklistItems !== undefined ||
          args.toggleChecklistItemIds !== undefined ||
          args.removeChecklistItemIds !== undefined;

        if (hasFieldPatch) {
          const checklistOps: Array<
            | { readonly op: "add"; readonly text: string }
            | { readonly op: "toggle"; readonly itemId: string }
            | { readonly op: "remove"; readonly itemId: string }
          > = [
            ...(args.addChecklistItems ?? []).map((text) => ({
              op: "add" as const,
              text,
            })),
            ...(args.toggleChecklistItemIds ?? []).map((itemId) => ({
              op: "toggle" as const,
              itemId,
            })),
            ...(args.removeChecklistItemIds ?? []).map((itemId) => ({
              op: "remove" as const,
              itemId,
            })),
          ];
          task = await runtime.taskService.updateTask(projectId, args.taskId, {
            title: args.title,
            description: args.description,
            acceptanceCriteria: args.acceptanceCriteria,
            priority: args.priority,
            assignee: args.assignee,
            dueDate: args.dueDate,
            addTags: args.addTags,
            removeTags: args.removeTags,
            addLinkedFiles: args.addLinkedFiles,
            removeLinkedFiles: args.removeLinkedFiles,
            checklistOps: checklistOps.length > 0 ? checklistOps : undefined,
            actorType: "agent",
            actorId,
          });
        }

        if (args.blocked !== undefined) {
          task = await runtime.taskService.setBlocked(
            projectId,
            args.taskId,
            args.blocked,
            args.blockerReason ?? null,
            { actorType: "agent", actorId },
          );
        }

        if (args.archived !== undefined) {
          task = await runtime.taskService.setArchived(
            projectId,
            args.taskId,
            args.archived,
            { actorType: "agent", actorId },
          );
        }

        return { task, stageRole: task.stageRole };
      }),
  );

  server.registerTool(
    "task_move",
    {
      title: "Move Task",
      description:
        "Move or reorder a task across workflow columns (moving to a done column is blocked for agent callers).",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        taskId: z.string().min(1),
        targetColumnId: z.string().min(1),
        targetOrder: z.number().int().min(0).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const actorId = agentIdFromExtra(extra);
        const before = runtime.taskService.getTask(projectId, args.taskId);
        const cols = runtime.workflowService.listColumns(projectId);
        const targetCol = cols.find((c) => c.id === args.targetColumnId);

        if (targetCol?.role === "done") {
          runtime.authorizationService.assertAuthorized({
            projectId,
            caller: runtime.authorizationService.createAgentPrincipal(
              actorId,
              "mcp_stdio",
            ),
            operation: "task_move_to_done",
            resourceType: "task",
            resourceId: args.taskId,
          });
        }

        const moved = await runtime.taskService.moveTask(
          projectId,
          args.taskId,
          {
            targetColumnId: args.targetColumnId,
            sortOrder: args.targetOrder,
            actorType: "agent",
            actorId,
          },
        );
        return {
          task: moved.task,
          fromColumnId: before.columnId,
          toColumnId: moved.task.columnId,
          stageRole: moved.task.stageRole,
        };
      }),
  );

  server.registerTool(
    "task_search",
    {
      title: "Search Tasks",
      description:
        "Search tasks by text query, column, stage role, blocked flag, priority, tag, or assignee.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        query: z.string().trim().min(1).max(200).optional(),
        columnId: z.string().min(1).optional(),
        stageRole: WorkflowRoleSchema.optional(),
        blocked: z.boolean().optional(),
        priority: TaskPrioritySchema.optional(),
        tag: z.string().trim().min(1).max(64).optional(),
        assignee: z.string().trim().min(1).max(120).optional(),
        includeArchived: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(() => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const tasks = runtime.taskService.listTasks(projectId, {
          columnId: args.columnId,
          includeArchived: args.includeArchived,
        });
        return { total: tasks.length, tasks };
      }),
  );

  server.registerTool(
    "task_link_git",
    {
      title: "Link Git State to Task",
      description:
        "Inspect read-only Git workspace metadata and link branch/files to a task.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        taskId: z.string().min(1),
        files: z.array(z.string().trim().min(1)).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const actorId = agentIdFromExtra(extra);
        const project = runtime.projectService.getProject(projectId);
        const gitSnapshot =
          project.workspacePath !== null
            ? runtime.gitService.getWorkspaceSnapshot(project.workspacePath)
            : null;

        let task = runtime.taskService.getTask(projectId, args.taskId);
        if (args.files !== undefined && args.files.length > 0) {
          task = await runtime.taskService.updateTask(projectId, args.taskId, {
            addLinkedFiles: args.files,
            actorType: "agent",
            actorId,
          });
        }

        await runtime.timelineService.record({
          projectId,
          category: "git",
          eventType: "task_git_linked",
          significance: "normal",
          actorType: "agent",
          actorId,
          summary: `Linked Git context to task ${task.id}`,
          entityType: "task",
          entityId: task.id,
          payload: {
            branch: gitSnapshot?.branch ?? null,
            headSha: gitSnapshot?.headSha ?? null,
            addedFiles: args.files ?? [],
          },
        });

        return {
          task,
          gitSnapshot,
          addedFiles: args.files ?? [],
        };
      }),
  );

  // =========================================================================
  // Namespace: idea_* (4)
  // =========================================================================

  server.registerTool(
    "idea_capture",
    {
      title: "Capture Idea",
      description: "Capture a new Idea outside workflow board lanes.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        title: z.string().trim().min(1).max(200),
        summary: z.string().max(4000).optional(),
        explorationNotes: z.string().max(16000).optional(),
        tags: z.array(z.string().trim().min(1).max(64)).optional(),
        priority: TaskPrioritySchema.optional(),
        pinned: z.boolean().optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const idea = await runtime.ideaService.captureIdea(projectId, {
          title: args.title,
          summary: args.summary,
          explorationNotes: args.explorationNotes,
          tags: args.tags,
          priority: args.priority,
          pinned: args.pinned,
          actorType: "agent",
          actorId: agentIdFromExtra(extra),
        });
        return { idea };
      }),
  );

  server.registerTool(
    "idea_update",
    {
      title: "Update Idea",
      description:
        "Refine idea notes, status, tags, pinned flag, or archive/restore.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        ideaId: z.string().min(1),
        title: z.string().trim().min(1).max(200).optional(),
        summary: z.string().max(4000).optional(),
        explorationNotes: z.string().max(16000).optional(),
        status: IdeaStatusSchema.optional(),
        priority: TaskPrioritySchema.optional(),
        tags: z.array(z.string().trim().min(1).max(64)).optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const idea = await runtime.ideaService.updateIdea(
          projectId,
          args.ideaId,
          {
            title: args.title,
            summary: args.summary,
            explorationNotes: args.explorationNotes,
            priority: args.priority,
            tags: args.tags,
            pinned: args.pinned,
            archived: args.archived,
            actorType: "agent",
            actorId: agentIdFromExtra(extra),
          },
        );
        return { idea };
      }),
  );

  server.registerTool(
    "idea_search",
    {
      title: "Search Ideas",
      description: "Search ideas by text query, status, tag, or pinned flag.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        query: z.string().trim().min(1).max(200).optional(),
        status: IdeaStatusSchema.optional(),
        tag: z.string().trim().min(1).max(64).optional(),
        pinnedOnly: z.boolean().optional(),
        includeArchived: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(() => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const ideas = runtime.ideaService.listIdeas(projectId, {
          status: args.status,
          includeArchived: args.includeArchived,
        });
        return { total: ideas.length, ideas };
      }),
  );

  server.registerTool(
    "idea_promote",
    {
      title: "Promote Idea to Tasks",
      description:
        "Promote an Idea into 1..N linked Tasks while preserving the Idea and derived_from links.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        ideaId: z.string().min(1),
        tasks: z
          .array(
            z.object({
              title: z.string().trim().min(1).max(200),
              description: z.string().max(16000).optional(),
              columnId: z.string().min(1).optional(),
              priority: TaskPrioritySchema.optional(),
              tags: z.array(z.string().trim().min(1).max(64)).optional(),
              acceptanceCriteria: z.string().max(8000).optional(),
            }),
          )
          .min(1)
          .max(20),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        return runtime.ideaService.promoteIdea(projectId, args.ideaId, {
          tasks: args.tasks,
          actorType: "agent",
          actorId: agentIdFromExtra(extra),
        });
      }),
  );

  // =========================================================================
  // Namespace: memory_* (4)
  // =========================================================================

  server.registerTool(
    "memory_list_themes",
    {
      title: "List Memory Themes",
      description:
        "List registered project memory themes, schemas, versions, and governance policies.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        includeInactive: z.boolean().optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(() => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const themes = runtime.txManager.runReadOnly((db) =>
          runtime.memoryThemeRepo.listThemes(db, projectId),
        );
        return { themes };
      }),
  );

  server.registerTool(
    "memory_query",
    {
      title: "Query Project Memory",
      description:
        "Layered FTS5 + facet search across project memory (index, full entries, revisions, conflicts).",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        query: z.string().trim().min(1).max(500).optional(),
        themes: z.array(z.string().min(1)).optional(),
        statuses: z.array(MemoryStatusSchema).optional(),
        reliabilities: z.array(MemoryReliabilitySchema).optional(),
        taskId: z.string().min(1).optional(),
        affectedPaths: z.array(z.string().min(1)).optional(),
        tags: z.array(z.string().min(1)).optional(),
        detail: z.enum(["index", "entry"]).optional(),
        includeRevisions: z.boolean().optional(),
        includeConflicts: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
        tokenBudget: z.number().int().min(200).max(64000).optional(),
        sessionId: z.string().min(1).optional(),
        runId: z.string().min(1).optional(),
        snapshotId: z.string().min(1).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const result = runtime.memoryRetrievalService.query(projectId, {
          query: args.query,
          themes: args.themes,
          statuses: args.statuses,
          reliabilities: args.reliabilities,
          taskId: args.taskId,
          affectedPath: args.affectedPaths?.[0],
          detail: args.detail,
          includeRevisions: args.includeRevisions,
          limit: args.limit,
          tokenBudget: args.tokenBudget,
        });

        if (args.sessionId !== undefined || args.runId !== undefined) {
          await runtime.contextAssembler.recordSystemRetrieval(projectId, {
            sessionId: args.sessionId ?? null,
            runId: args.runId ?? null,
            snapshotId: args.snapshotId ?? null,
            toolName: "memory_query",
            queryParams: {
              query: args.query ?? null,
              themes: args.themes ?? null,
              detail: args.detail ?? "entry",
            },
            returnedEntityIds: result.items.map((item) => item.id),
          });
        }

        return result;
      }),
  );

  server.registerTool(
    "memory_propose",
    {
      title: "Propose Memory Entry",
      description:
        "Propose a structured memory entry with 4-layer duplicate/conflict detection.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        themeId: z.string().min(1),
        title: z.string().trim().min(1).max(200),
        payload: z.record(z.string(), z.unknown()),
        tags: z.array(z.string().trim().min(1).max(64)).optional(),
        provenance: MemoryProvenanceSchema,
        replacesEntryId: z.string().min(1).optional(),
        forceCreate: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(128).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        return runtime.memoryService.propose(projectId, {
          themeId: args.themeId,
          title: args.title,
          payload: args.payload as Record<
            string,
            string | number | boolean | null | ReadonlyArray<string>
          >,
          tags: args.tags,
          provenance: args.provenance,
          replacesEntryId: args.replacesEntryId,
          actorType: "agent",
          actorId: agentIdFromExtra(extra),
          channel: "agent_tool",
        });
      }),
  );

  server.registerTool(
    "memory_mutate",
    {
      title: "Mutate Memory Entry",
      description:
        "Enrich, correct, deprecate, or restore an existing memory entry (governed/approved overwrites stage a proposal rather than silently mutating).",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        entryId: z.string().min(1),
        op: z.enum(["enrich", "correct", "deprecate", "restore"]),
        payloadPatch: z.record(z.string(), z.unknown()).optional(),
        title: z.string().trim().min(1).max(200).optional(),
        tags: z.array(z.string().trim().min(1).max(64)).optional(),
        targetRevision: z.number().int().min(1).optional(),
        expectedRevision: z.number().int().min(1).optional(),
        supersededById: z.string().min(1).optional(),
        changeReason: z.string().trim().min(1).max(1000),
        provenance: MemoryProvenanceSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        return runtime.memoryService.mutate(projectId, {
          entryId: args.entryId,
          op: args.op,
          payloadPatch: args.payloadPatch as
            | Record<
                string,
                string | number | boolean | null | ReadonlyArray<string>
              >
            | undefined,
          title: args.title,
          tags: args.tags,
          targetRevision: args.targetRevision,
          expectedRevision: args.expectedRevision,
          supersededById: args.supersededById,
          changeReason: args.changeReason,
          provenance: args.provenance,
          actorType: "agent",
          actorId: agentIdFromExtra(extra),
          channel: "agent_tool",
        });
      }),
  );

  // =========================================================================
  // Namespace: timeline_* (2)
  // =========================================================================

  server.registerTool(
    "timeline_query",
    {
      title: "Query Timeline Events",
      description: "Query project or entity timeline events with pagination.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        category: TimelineCategorySchema.optional(),
        significance: TimelineSignificanceSchema.optional(),
        entityType: TimelineEntityTypeSchema.optional(),
        entityId: z.string().min(1).optional(),
        search: z.string().trim().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(() => {
        const projectId = resolveProjectId(runtime, args.projectId);
        return runtime.timelineService.listEvents(projectId, {
          category: args.category,
          entityType: args.entityType,
          entityId: args.entityId,
          limit: args.limit,
        });
      }),
  );

  server.registerTool(
    "timeline_record",
    {
      title: "Record Timeline Event",
      description: "Append a project milestone or observation to the timeline.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        category: TimelineCategorySchema,
        eventType: z.string().trim().min(1).max(100).optional(),
        significance: TimelineSignificanceSchema.optional(),
        summary: z.string().trim().min(1).max(1000),
        entityType: TimelineEntityTypeSchema.nullable().optional(),
        entityId: z.string().min(1).nullable().optional(),
        sessionId: z.string().min(1).nullable().optional(),
        runId: z.string().min(1).nullable().optional(),
        payload: z.record(z.string(), z.unknown()).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const event = await runtime.timelineService.record({
          projectId,
          category: args.category,
          eventType: args.eventType ?? "agent_observation",
          significance: args.significance ?? "normal",
          actorType: "agent",
          actorId: agentIdFromExtra(extra),
          summary: args.summary,
          entityType: args.entityType ?? null,
          entityId: args.entityId ?? null,
          sessionId: args.sessionId ?? null,
          runId: args.runId ?? null,
          payload: args.payload as
            | Record<
                string,
                string | number | boolean | null | ReadonlyArray<string>
              >
            | undefined,
        });
        return { event };
      }),
  );

  // =========================================================================
  // Namespace: session_* & Communication (6)
  // =========================================================================

  server.registerTool(
    "session_start",
    {
      title: "Start or Resume Session",
      description:
        "Start or resume an AgentSession and ExecutionRun, validate checkpoint freshness, and assemble context.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        taskId: z.string().min(1).optional(),
        resumeSessionId: z.string().min(1).optional(),
        agentIdentity: z.string().trim().min(1).max(160),
        externalConversationId: z.string().min(1).nullable().optional(),
        gitBranch: z.string().trim().min(1).max(200).nullable().optional(),
        gitCommitSha: z.string().trim().min(1).max(64).nullable().optional(),
        tokenBudget: z.number().int().min(200).max(128000).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const hostConvId =
          typeof extra._meta?.["antigravity.google/conversation_id"] ===
          "string"
            ? extra._meta["antigravity.google/conversation_id"]
            : null;
        const started = await runtime.sessionService.startSession(projectId, {
          agentIdentity: args.agentIdentity,
          taskId: args.taskId,
          resumeSessionId: args.resumeSessionId,
          externalConversationId:
            args.externalConversationId !== undefined
              ? args.externalConversationId
              : hostConvId,
          gitBranch: args.gitBranch,
          gitCommitSha: args.gitCommitSha,
        });

        const freshness =
          started.inheritedCheckpoint !== null
            ? await runtime.checkpointFreshnessService.validateCheckpoint(
                projectId,
                started.inheritedCheckpoint.id,
              )
            : null;

        const context = await runtime.contextAssembler.assembleContext(
          projectId,
          {
            triggerType: "session_start",
            sessionId: started.session.id,
            runId: started.run?.id,
            taskId: args.taskId ?? started.session.activeTaskId ?? undefined,
            tokenBudget: args.tokenBudget,
          },
        );

        const pendingInstructions =
          runtime.conversationService.listPendingInstructions(
            projectId,
            args.taskId ?? started.session.activeTaskId,
          );

        return {
          session: started.session,
          run: started.run,
          checkpoint: started.inheritedCheckpoint,
          freshness: freshness?.freshness ?? null,
          stalenessReasons: freshness?.stalenessReasons ?? [],
          contextSnapshotId: context.snapshot.id,
          context: context.bundle,
          pendingInstructions,
          alreadyActive: started.alreadyActive,
        };
      }),
  );

  server.registerTool(
    "session_checkpoint",
    {
      title: "Save Session Checkpoint",
      description:
        "Persist a structured SessionCheckpoint, update run heartbeat, and record agent-reported memory references.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        sessionId: z.string().min(1),
        runId: z.string().min(1).optional(),
        objective: z.string().trim().min(1).max(2000).optional(),
        currentState: z.string().trim().min(1).max(4000).optional(),
        completedWork: z.array(z.string().trim().min(1).max(1000)).optional(),
        recentActions: z.array(CheckpointActionSchema).optional(),
        decisions: z.array(CheckpointDecisionSchema).optional(),
        assumptions: z.array(z.string().trim().min(1).max(1000)).optional(),
        blockers: z.array(z.string().trim().min(1).max(1000)).optional(),
        memoryRefs: z
          .array(
            z.object({
              entryId: z.string().min(1),
              revisionNumber: z.number().int().min(1),
            }),
          )
          .optional(),
        nextAction: z.string().trim().min(1).max(2000),
        gitBranch: z.string().trim().min(1).max(200).nullable().optional(),
        gitHeadSha: z.string().trim().min(1).max(64).nullable().optional(),
        staleIfPaths: z.array(CheckpointStalePathSchema).optional(),
        idempotencyKey: z.string().min(1).max(128).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        return runtime.sessionService.checkpoint(projectId, {
          sessionId: args.sessionId,
          runId: args.runId,
          objective: args.objective ?? "Continue task",
          currentState: args.currentState ?? "In progress",
          completedWork: args.completedWork,
          recentActions: args.recentActions,
          decisions: args.decisions,
          assumptions: args.assumptions,
          blockers: args.blockers,
          memoryRefs: args.memoryRefs,
          nextAction: args.nextAction,
          gitBranch: args.gitBranch,
          gitHeadSha: args.gitHeadSha,
          staleIfPaths: args.staleIfPaths,
          idempotencyKey: args.idempotencyKey,
        });
      }),
  );

  server.registerTool(
    "session_end",
    {
      title: "End Session",
      description:
        "Finish a session/run with outcome awaiting_review, paused, blocked, or failed (never marks task done).",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        sessionId: z.string().min(1),
        runId: z.string().min(1).optional(),
        outcome: SessionEndOutcomeSchema,
        summary: z.string().trim().min(1).max(4000),
        result: z.string().max(8000).nullable().optional(),
        error: z.string().max(4000).nullable().optional(),
        blockerReason: z.string().max(2000).nullable().optional(),
        nextAction: z.string().trim().min(1).max(2000).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        return runtime.sessionService.endSession(projectId, {
          sessionId: args.sessionId,
          runId: args.runId,
          outcome: args.outcome,
          summary: args.summary,
          result: args.result,
          error: args.error,
          blockerReason: args.blockerReason,
          nextAction: args.nextAction,
        });
      }),
  );

  server.registerTool(
    "conversation_post",
    {
      title: "Post Conversation Message",
      description:
        "Append a message to a scoped conversation thread (project, task, idea, or memory).",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        scopeType: ConversationScopeTypeSchema,
        scopeId: z.string().min(1).nullable().optional(),
        content: z.string().trim().min(1).max(32000),
        metadata: z.record(z.string(), z.unknown()).optional(),
        idempotencyKey: z.string().min(1).max(128).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        return runtime.conversationService.postMessage(projectId, {
          scopeType: args.scopeType,
          scopeId: args.scopeId,
          authorType: "agent",
          authorId: agentIdFromExtra(extra),
          content: args.content,
          metadata: args.metadata,
          idempotencyKey: args.idempotencyKey,
        });
      }),
  );

  server.registerTool(
    "conversation_read",
    {
      title: "Read Conversation Messages",
      description: "Read paginated messages from a conversation thread.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        scopeType: ConversationScopeTypeSchema.optional(),
        scopeId: z.string().min(1).nullable().optional(),
        conversationId: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(() => {
        const projectId = resolveProjectId(runtime, args.projectId);
        return runtime.conversationService.readMessages(projectId, {
          scopeType: args.scopeType,
          scopeId: args.scopeId,
          conversationId: args.conversationId,
          limit: args.limit,
          offset: args.offset,
        });
      }),
  );

  server.registerTool(
    "instruction_acknowledge",
    {
      title: "Acknowledge Instruction",
      description: "Acknowledge a queued/delivered InstructionDispatch.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        instructionId: z.string().min(1),
        sessionId: z.string().min(1).optional(),
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const instruction =
          await runtime.conversationService.acknowledgeInstruction(projectId, {
            instructionId: args.instructionId,
            sessionId: args.sessionId,
            actor: agentIdFromExtra(extra),
          });
        return { instruction };
      }),
  );
}
