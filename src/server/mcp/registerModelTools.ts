import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ValidationError } from "../../shared/errors.js";
import {
  ActorTypeSchema,
  CheckpointActionSchema,
  CheckpointDecisionSchema,
  CheckpointMemoryRefSchema,
  CheckpointStalePathSchema,
  ContextTriggerTypeSchema,
  ConversationScopeTypeSchema,
  CreateCheckpointInputSchema,
  EndSessionInputSchema,
  IdeaStatusSchema,
  InstructionDispatchStateSchema,
  MemoryProvenanceSchema,
  MemoryReliabilitySchema,
  MemoryStatusSchema,
  TaskLinkInputSchema,
  TaskPrioritySchema,
  TimelineCategorySchema,
  TimelineEntityTypeSchema,
  TimelineSignificanceSchema,
  WorkflowRoleSchema,
} from "../../shared/schemas/index.js";
import type { KanbanServerRuntime } from "./runtime.js";
import { findExactWorkspaceMatch } from "../services/workspaceMatcher.js";
import {
  buildFlatContextSnapshotV2,
  projectFlatMemoryEntryItem,
  projectTaskIndex,
  stripEmptyFields,
} from "./contextProjection.js";
import {
  type McpOutputFormat,
  McpOutputFormatSchema,
  resolveProjectId,
  runToolSafely,
} from "./toolHelpers.js";

export const UI_APP_RESOURCE_URI = "ui://kanban/app.html";

const MODEL_AND_APP_VISIBILITY = {
  ui: { visibility: ["model", "app"] as const },
};

const AuditCallerOriginSchema = z.enum(["agent", "human_ui"]).optional();
const DEFAULT_INDEX_SEARCH_LIMIT = 50;
const SearchDetailSchema = z
  .enum(["index", "full"])
  .optional()
  .describe(
    "Response verbosity: 'index' (default, compact summary without verbose bodies) or 'full' (complete records).",
  );

function resolveFormat(format?: McpOutputFormat): McpOutputFormat {
  return format ?? "toon";
}

function projectIdeaIndex(idea: {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly pinned: boolean;
  readonly tags: ReadonlyArray<string>;
}): Record<string, unknown> {
  return stripEmptyFields({
    id: idea.id,
    title: idea.title,
    status: idea.status,
    pinned: idea.pinned ? true : undefined,
    tags: idea.tags,
  });
}

function projectTimelineEventIndex(event: {
  readonly id: string;
  readonly category: string;
  readonly significance: string;
  readonly eventType: string;
  readonly summary: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly actorType: string;
  readonly createdAt: string;
}): Record<string, unknown> {
  return stripEmptyFields({
    id: event.id,
    category: event.category,
    significance: event.significance,
    eventType: event.eventType,
    summary: event.summary,
    entityType: event.entityType,
    entityId: event.entityId,
    actorType: event.actorType,
    createdAt: event.createdAt,
  });
}

function agentIdFromExtra(extra: {
  readonly _meta?: Record<string, unknown>;
}): string {
  const convId = extra._meta?.["antigravity.google/conversation_id"];
  if (typeof convId === "string" && convId.trim().length > 0) {
    return `agent:${convId}`;
  }
  return "Antigravity_AI";
}

/**
 * Resolve audit-only actor attribution for shared ["model", "app"] mutation tools.
 * NEVER use this for privileged authorization — AuthorizationService always
 * receives an untrusted agent principal on model-visible tools (fail-closed).
 */
function resolveAuditActor(
  extra: { readonly _meta?: Record<string, unknown> },
  callerOrigin?: "agent" | "human_ui",
): { readonly actorType: "agent" | "human"; readonly actorId: string } {
  if (callerOrigin === "human_ui") {
    return { actorType: "human", actorId: "human_ui" };
  }
  return { actorType: "agent", actorId: agentIdFromExtra(extra) };
}

export interface RegisterModelToolsOptions {
  readonly resolveHostWorkspacePaths?: () => Promise<ReadonlyArray<string>>;
}

export function registerModelTools(
  server: McpServer,
  runtime: KanbanServerRuntime,
  options?: RegisterModelToolsOptions,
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
        workspacePath: z.string().trim().min(1).optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: {
        ui: {
          resourceUri: UI_APP_RESOURCE_URI,
          visibility: ["model", "app"],
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            {
              type: "aux_pane",
              title: "Kanban Gravity",
              hideFloatingComposer: true,
            },
            { type: "global", title: "Kanban Gravity" },
          ],
        },
      },
    },
    (args) =>
      runToolSafely(
        () => {
          const projects = runtime.projectService.listProjects({
            includeArchived: false,
          });
          if (
            projects.length === 0 &&
            args.projectId === undefined &&
            args.workspacePath === undefined
          ) {
            return {
              project: null,
              columns: [],
              gitSnapshot: null,
              counts: { tasks: 0, ideas: 0, blockedTasks: 0 },
              attention: {
                blockedTasks: [],
                awaitingReviewRuns: [],
                proposedMemoryCount: 0,
                proposedMemoryIds: [],
                openConflictCount: 0,
                openConflictIds: [],
                attentionInstructions: [],
              },
            };
          }
          const projectId = resolveProjectId(
            runtime,
            args.projectId,
            args.workspacePath,
          );
          const project = runtime.projectService.getProject(projectId);
          const columns = runtime.workflowService.listColumns(projectId);
          const tasks = runtime.taskService.listTasks(projectId, {});
          const ideas = runtime.ideaService.listIdeas(projectId, {});
          const gitSnapshot =
            project.workspacePath !== null
              ? runtime.gitService.getWorkspaceSnapshot(project.workspacePath)
              : null;
          const blockedTasks = tasks
            .filter((t) => t.blocked)
            .map((t) => ({
              id: t.id,
              title: t.title,
              blockerReason: t.blockerReason,
            }));
          const awaitingReviewRuns =
            runtime.sessionService.listAwaitingReviewRunSummaries(projectId);
          const memoryAttention =
            runtime.memoryService.getAttentionSummary(projectId);
          const attentionInstructions =
            runtime.conversationService.listInstructions(projectId, {
              states: ["delivery_unknown", "failed"],
              limit: 50,
            });
          return {
            project,
            columns,
            gitSnapshot,
            counts: {
              tasks: tasks.length,
              ideas: ideas.length,
              blockedTasks: blockedTasks.length,
            },
            attention: {
              blockedTasks,
              awaitingReviewRuns,
              proposedMemoryCount: memoryAttention.proposedCount,
              proposedMemoryIds: memoryAttention.proposedEntryIds,
              openConflictCount: memoryAttention.openConflictCount,
              openConflictIds: memoryAttention.openConflictIds,
              attentionInstructions,
            },
          };
        },
        { format: resolveFormat(args.format) },
      ),
  );

  server.registerTool(
    "project_list",
    {
      title: "List Projects",
      description: "List Kanban Gravity projects with summary metadata.",
      inputSchema: z.object({
        includeArchived: z.boolean().optional(),
        workspacePath: z.string().trim().min(1).optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(
        async () => {
          const projects = runtime.projectService.listProjects({
            includeArchived: args.includeArchived,
          });
          let matchedProject =
            args.workspacePath !== undefined
              ? runtime.projectService.findProjectByWorkspacePath(
                  args.workspacePath,
                  { includeArchived: args.includeArchived },
                )
              : null;
          if (
            args.workspacePath === undefined &&
            options?.resolveHostWorkspacePaths !== undefined
          ) {
            const hostPaths = await options.resolveHostWorkspacePaths();
            if (hostPaths.length > 0) {
              matchedProject = findExactWorkspaceMatch(projects, hostPaths);
            }
          }
          return {
            activeProjectId:
              matchedProject?.id ??
              (projects.filter((p) => p.archivedAt === null).length === 1
                ? (projects.find((p) => p.archivedAt === null)?.id ?? null)
                : null),
            ...(args.workspacePath !== undefined || matchedProject !== null
              ? { matchedProjectId: matchedProject?.id ?? null }
              : {}),
            projects,
          };
        },
        { format: resolveFormat(args.format) },
      ),
  );

  server.registerTool(
    "project_get_context",
    {
      title: "Get Bounded Project Context",
      description:
        "Assemble bounded, traceable project/task context (flat ContextSnapshot v2 <= 8 KB inline) and persist a ContextSnapshot.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        workspacePath: z.string().trim().min(1).optional(),
        taskId: z.string().min(1).optional(),
        sessionId: z.string().min(1).optional(),
        runId: z.string().min(1).optional(),
        triggerType: ContextTriggerTypeSchema.optional(),
        tokenBudget: z.number().int().min(200).max(128000).optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) => {
      const format = resolveFormat(args.format);
      return runToolSafely(
        async () => {
          const projectId = resolveProjectId(
            runtime,
            args.projectId,
            args.workspacePath,
          );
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
          return buildFlatContextSnapshotV2({
            snapshotId: assembled.snapshot.id,
            bundle: assembled.bundle,
            pendingInstructions,
            format,
          });
        },
        { format },
      );
    },
  );

  // =========================================================================
  // Namespace: task_* (6)
  // =========================================================================

  server.registerTool(
    "task_create",
    {
      title: "Create Task",
      description:
        "Create a new Task in a non-done workflow column with optional checklist, linked files, and linked memory IDs.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        columnId: z.string().min(1).optional(),
        title: z.string().trim().min(1).max(200),
        description: z.string().max(16000).optional(),
        acceptanceCriteria: z.string().max(8000).optional(),
        priority: TaskPrioritySchema.optional(),
        tags: z.array(z.string().trim().min(1).max(64)).optional(),
        linkedFiles: z.array(z.string().trim().min(1)).optional(),
        linkedMemoryIds: z.array(z.string().trim().min(1)).optional(),
        checklist: z.array(z.string().trim().min(1).max(500)).optional(),
        assignee: z.string().trim().min(1).max(120).nullable().optional(),
        dueDate: z.string().datetime({ offset: true }).nullable().optional(),
        idempotencyKey: z.string().min(1).max(128).optional(),
        callerOrigin: AuditCallerOriginSchema,
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const actor = resolveAuditActor(extra, args.callerOrigin);
          const task = await runtime.taskService.createTask(projectId, {
            columnId: args.columnId,
            title: args.title,
            description: args.description,
            acceptanceCriteria: args.acceptanceCriteria,
            priority: args.priority,
            tags: args.tags,
            linkedFiles: args.linkedFiles,
            linkedMemoryIds: args.linkedMemoryIds,
            assignee: args.assignee,
            dueDate: args.dueDate,
            checklist: args.checklist?.map((text) => ({ text })),
            idempotencyKey: args.idempotencyKey,
            actorType: actor.actorType,
            actorId: actor.actorId,
          });
          return { task, stageRole: task.stageRole };
        },
        { format: resolveFormat(args.format) },
      ),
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
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) => {
      const format = resolveFormat(args.format);
      return runToolSafely(
        () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const task = runtime.taskService.getTask(projectId, args.taskId);
          const links = runtime.entityLinkService.listLinksForEntity(
            projectId,
            "task",
            task.id,
          );
          const runs = runtime.sessionService.listRunsByTask(
            projectId,
            task.id,
          );
          const activeRun =
            runs.find(
              (r) => r.status === "running" || r.status === "blocked",
            ) ?? null;
          const latestCheckpoint =
            runtime.sessionService.getLatestCheckpointForTask(
              projectId,
              task.id,
            );
          const gitLinks = runtime.timelineService
            .listEvents(projectId, {
              category: "git",
              entityType: "task",
              entityId: task.id,
              limit: 50,
            })
            .items.map((ev) => {
              let parsed: Record<string, unknown> = {};
              try {
                const raw: unknown = JSON.parse(ev.payloadJson);
                if (
                  raw !== null &&
                  typeof raw === "object" &&
                  !Array.isArray(raw)
                ) {
                  parsed = raw as Record<string, unknown>;
                }
              } catch {
                parsed = {};
              }
              return {
                id: ev.id,
                eventType: ev.eventType,
                summary: ev.summary,
                createdAt: ev.createdAt,
                payload: parsed,
              };
            });
          if (format === "json") {
            return {
              task,
              stageRole: task.stageRole,
              checklist: task.checklist,
              entityLinks: links,
              activeRun,
              runs,
              latestCheckpoint,
              gitLinks,
            };
          }
          // Agent-facing TOON projection: avoid duplicating task.stageRole and
          // task.checklist at the root level and strip empty/null noise.
          return stripEmptyFields({
            task,
            entityLinks: links,
            activeRun,
            runs,
            latestCheckpoint,
            gitLinks,
          });
        },
        { format },
      );
    },
  );

  server.registerTool(
    "task_update",
    {
      title: "Update Task",
      description:
        "Safely update task fields, append/remove tags, linked files, or entity links, toggle checklist items, block/unblock, or archive/restore.",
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
        addLinks: z.array(TaskLinkInputSchema).optional(),
        removeLinks: z.array(z.string().trim().min(1)).optional(),
        blocked: z.boolean().optional(),
        blockerReason: z.string().trim().min(1).max(2000).nullable().optional(),
        archived: z.boolean().optional(),
        callerOrigin: AuditCallerOriginSchema,
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const actor = resolveAuditActor(extra, args.callerOrigin);
          let task = runtime.taskService.getTask(projectId, args.taskId);

          if (
            args.blocked === true &&
            (args.blockerReason === undefined ||
              args.blockerReason === null ||
              args.blockerReason.trim().length === 0)
          ) {
            throw new ValidationError(
              "A non-empty blockerReason is required when blocking a task.",
            );
          }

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
            args.removeChecklistItemIds !== undefined ||
            args.addLinks !== undefined ||
            args.removeLinks !== undefined;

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
            task = await runtime.taskService.updateTask(
              projectId,
              args.taskId,
              {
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
                checklistOps:
                  checklistOps.length > 0 ? checklistOps : undefined,
                addLinks: args.addLinks,
                removeLinks: args.removeLinks,
                actorType: actor.actorType,
                actorId: actor.actorId,
              },
            );
          }

          if (args.blocked !== undefined) {
            task = await runtime.taskService.setBlocked(
              projectId,
              args.taskId,
              args.blocked,
              args.blockerReason ?? null,
              actor,
            );
          }

          if (args.archived !== undefined) {
            task = await runtime.taskService.setArchived(
              projectId,
              args.taskId,
              args.archived,
              actor,
            );
          }

          return { task, stageRole: task.stageRole };
        },
        { format: resolveFormat(args.format) },
      ),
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
        callerOrigin: AuditCallerOriginSchema,
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const agentActorId = agentIdFromExtra(extra);
          const auditActor = resolveAuditActor(extra, args.callerOrigin);
          const before = runtime.taskService.getTask(projectId, args.taskId);
          const cols = runtime.workflowService.listColumns(projectId);
          const targetCol = cols.find((c) => c.id === args.targetColumnId);

          if (targetCol?.role === "done" || before.stageRole === "done") {
            runtime.authorizationService.assertAuthorized({
              projectId,
              caller: runtime.authorizationService.createAgentPrincipal(
                agentActorId,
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
              actorType: auditActor.actorType,
              actorId: auditActor.actorId,
            },
          );
          return {
            task: moved.task,
            fromColumnId: before.columnId,
            toColumnId: moved.task.columnId,
            stageRole: moved.task.stageRole,
          };
        },
        { format: resolveFormat(args.format) },
      ),
  );

  server.registerTool(
    "task_search",
    {
      title: "Search Tasks",
      description:
        "Search tasks by text query, column, stage role, blocked flag, priority, tag, or assignee. Defaults to compact detail='index'.",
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
        detail: SearchDetailSchema,
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(
        () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const detail = args.detail ?? "index";
          const effectiveLimit =
            args.limit ??
            (detail === "index" ? DEFAULT_INDEX_SEARCH_LIMIT : undefined);
          const result = runtime.taskService.searchTasks(projectId, {
            query: args.query,
            columnId: args.columnId,
            stageRole: args.stageRole,
            blocked: args.blocked,
            priority: args.priority,
            tag: args.tag,
            assignee: args.assignee,
            includeArchived: args.includeArchived,
            limit: effectiveLimit,
            offset: args.offset,
          });
          if (detail === "full") {
            return result;
          }
          return {
            detail: "index" as const,
            total: result.total,
            tasks: result.tasks.map(projectTaskIndex),
          };
        },
        { format: resolveFormat(args.format) },
      ),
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
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const actorId = agentIdFromExtra(extra);
          const project = runtime.projectService.getProject(projectId);
          const gitSnapshot =
            project.workspacePath !== null
              ? runtime.gitService.getWorkspaceSnapshot(project.workspacePath)
              : null;

          let task = runtime.taskService.getTask(projectId, args.taskId);
          if (args.files !== undefined && args.files.length > 0) {
            task = await runtime.taskService.updateTask(
              projectId,
              args.taskId,
              {
                addLinkedFiles: args.files,
                actorType: "agent",
                actorId,
              },
            );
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
        },
        { format: resolveFormat(args.format) },
      ),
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
        callerOrigin: AuditCallerOriginSchema,
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const actor = resolveAuditActor(extra, args.callerOrigin);
          const idea = await runtime.ideaService.captureIdea(projectId, {
            title: args.title,
            summary: args.summary,
            explorationNotes: args.explorationNotes,
            tags: args.tags,
            priority: args.priority,
            pinned: args.pinned,
            actorType: actor.actorType,
            actorId: actor.actorId,
          });
          return { idea };
        },
        { format: resolveFormat(args.format) },
      ),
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
        callerOrigin: AuditCallerOriginSchema,
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const actor = resolveAuditActor(extra, args.callerOrigin);
          const idea = await runtime.ideaService.updateIdea(
            projectId,
            args.ideaId,
            {
              title: args.title,
              summary: args.summary,
              explorationNotes: args.explorationNotes,
              status: args.status,
              priority: args.priority,
              tags: args.tags,
              pinned: args.pinned,
              archived: args.archived,
              actorType: actor.actorType,
              actorId: actor.actorId,
            },
          );
          return { idea };
        },
        { format: resolveFormat(args.format) },
      ),
  );

  server.registerTool(
    "idea_search",
    {
      title: "Search Ideas",
      description:
        "Search ideas by text query, status, tag, or pinned flag. Defaults to compact detail='index'.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        query: z.string().trim().min(1).max(200).optional(),
        status: IdeaStatusSchema.optional(),
        tag: z.string().trim().min(1).max(64).optional(),
        pinnedOnly: z.boolean().optional(),
        includeArchived: z.boolean().optional(),
        detail: SearchDetailSchema,
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(
        () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const detail = args.detail ?? "index";
          const effectiveLimit =
            args.limit ??
            (detail === "index" ? DEFAULT_INDEX_SEARCH_LIMIT : undefined);
          const result = runtime.ideaService.searchIdeas(projectId, {
            query: args.query,
            status: args.status,
            tag: args.tag,
            pinnedOnly: args.pinnedOnly,
            includeArchived: args.includeArchived,
            limit: effectiveLimit,
            offset: args.offset,
          });
          if (detail === "full") {
            return {
              ...result,
              ideas: result.ideas.map((idea) => ({
                ...idea,
                entityLinks: runtime.entityLinkService.listLinksForEntity(
                  projectId,
                  "idea",
                  idea.id,
                ),
              })),
            };
          }
          return {
            detail: "index" as const,
            total: result.total,
            ideas: result.ideas.map(projectIdeaIndex),
          };
        },
        { format: resolveFormat(args.format) },
      ),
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
        targetColumnId: z.string().min(1).optional(),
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
        callerOrigin: AuditCallerOriginSchema,
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const actor = resolveAuditActor(extra, args.callerOrigin);
          const draftColumnIds = [
            ...new Set(
              args.tasks
                .map((task) => task.columnId)
                .filter((id): id is string => id !== undefined),
            ),
          ];

          if (args.targetColumnId !== undefined) {
            const conflicting = draftColumnIds.find(
              (id) => id !== args.targetColumnId,
            );
            if (conflicting !== undefined) {
              throw new ValidationError(
                "Conflicting destination columns between targetColumnId and task columnId.",
                { targetColumnId: args.targetColumnId, columnId: conflicting },
              );
            }
          } else if (draftColumnIds.length > 1) {
            throw new ValidationError(
              "idea_promote requires a single targetColumnId for all promoted tasks.",
              { columnIds: draftColumnIds },
            );
          }

          const resolvedTargetColumnId =
            args.targetColumnId ?? draftColumnIds[0] ?? undefined;

          const normalizedTasks = args.tasks.map(
            ({ columnId: _ignoredColumnId, ...task }) => task,
          );

          return runtime.ideaService.promoteIdea(projectId, args.ideaId, {
            targetColumnId: resolvedTargetColumnId,
            tasks: normalizedTasks,
            actorType: actor.actorType,
            actorId: actor.actorId,
          });
        },
        { format: resolveFormat(args.format) },
      ),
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
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(
        () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const themes = runtime.txManager.runReadOnly((db) =>
            runtime.memoryThemeRepo.listThemes(db, projectId, {
              includeInactive: args.includeInactive,
            }),
          );
          return { themes };
        },
        { format: resolveFormat(args.format) },
      ),
  );

  server.registerTool(
    "memory_query",
    {
      title: "Query Project Memory",
      description:
        "Layered FTS5 + facet search across project memory (defaults to compact detail='index'; auto-upgrades to 'entry' when entryId is given).",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        entryId: z.string().min(1).optional(),
        query: z.string().trim().min(1).max(500).optional(),
        themes: z.array(z.string().min(1)).optional(),
        statuses: z.array(MemoryStatusSchema).optional(),
        reliabilities: z.array(MemoryReliabilitySchema).optional(),
        includeObserved: z.boolean().optional(),
        taskId: z.string().min(1).optional(),
        affectedPaths: z.array(z.string().min(1)).optional(),
        tags: z.array(z.string().min(1)).optional(),
        detail: z.enum(["index", "entry"]).optional(),
        includeRevisions: z.boolean().optional(),
        includeConflicts: z.boolean().optional(),
        includeAllOpenConflicts: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
        offset: z.number().int().min(0).optional(),
        tokenBudget: z.number().int().min(200).max(50000).optional(),
        sessionId: z.string().min(1).optional(),
        runId: z.string().min(1).optional(),
        snapshotId: z.string().min(1).optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) => {
      const format = resolveFormat(args.format);
      return runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const effectiveDetail =
            args.detail ?? (args.entryId !== undefined ? "entry" : "index");
          const result = runtime.memoryRetrievalService.query(projectId, {
            entryId: args.entryId,
            query: args.query,
            themes: args.themes,
            statuses: args.statuses,
            reliabilities: args.reliabilities,
            includeObserved: args.includeObserved,
            taskId: args.taskId,
            affectedPaths: args.affectedPaths,
            tags: args.tags,
            detail: effectiveDetail,
            includeRevisions: args.includeRevisions,
            includeConflicts: args.includeConflicts,
            includeAllOpenConflicts: args.includeAllOpenConflicts,
            limit: args.limit,
            offset: args.offset,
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
                detail: effectiveDetail,
              },
              returnedEntityIds: result.items.map((item) => item.id),
            });
          }

          if (format === "json") {
            return result;
          }

          // Agent-facing TOON projection: eliminate duplicated metadata between
          // root item and nested `entry.*` when detail='entry', and strip empty fields.
          return stripEmptyFields({
            ...result,
            items:
              result.detail === "entry"
                ? result.items.map(projectFlatMemoryEntryItem)
                : result.items.map((item) => stripEmptyFields(item)),
          });
        },
        { format },
      );
    },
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
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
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
            allowConflictCreation: args.forceCreate,
            idempotencyKey: args.idempotencyKey,
            actorType: "agent",
            actorId: agentIdFromExtra(extra),
            channel: "agent_tool",
          });
        },
        { format: resolveFormat(args.format) },
      ),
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
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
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
        },
        { format: resolveFormat(args.format) },
      ),
  );

  // =========================================================================
  // Namespace: timeline_* (2)
  // =========================================================================

  server.registerTool(
    "timeline_query",
    {
      title: "Query Timeline Events",
      description:
        "Query project or entity timeline events with pagination. Defaults to compact detail='index' without raw payloadJson.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        category: TimelineCategorySchema.optional(),
        significance: TimelineSignificanceSchema.optional(),
        actorType: ActorTypeSchema.optional(),
        entityType: TimelineEntityTypeSchema.optional(),
        entityId: z.string().min(1).optional(),
        search: z.string().trim().min(1).max(200).optional(),
        detail: SearchDetailSchema,
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
        cursor: z
          .object({
            createdAt: z.string().min(1),
            id: z.string().min(1),
          })
          .optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(
        () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const detail = args.detail ?? "index";
          const effectiveLimit =
            args.limit ??
            (detail === "index" ? DEFAULT_INDEX_SEARCH_LIMIT : undefined);
          const rawPage = (() => {
            if (args.search !== undefined) {
              const pageLimit = effectiveLimit ?? 50;
              const pageOffset =
                args.cursor !== undefined ? 0 : (args.offset ?? 0);
              const fetchCap = Math.min(1000, pageOffset + pageLimit + 200);
              const matched = runtime.timelineService.searchEvents(
                projectId,
                args.search,
                fetchCap,
              );
              const filtered = matched.filter((event) => {
                if (
                  args.category !== undefined &&
                  event.category !== args.category
                ) {
                  return false;
                }
                if (
                  args.significance !== undefined &&
                  event.significance !== args.significance
                ) {
                  return false;
                }
                if (
                  args.actorType !== undefined &&
                  event.actorType !== args.actorType
                ) {
                  return false;
                }
                if (
                  args.entityType !== undefined &&
                  event.entityType !== args.entityType
                ) {
                  return false;
                }
                if (
                  args.entityId !== undefined &&
                  event.entityId !== args.entityId
                ) {
                  return false;
                }
                if (args.cursor !== undefined) {
                  if (
                    event.createdAt > args.cursor.createdAt ||
                    (event.createdAt === args.cursor.createdAt &&
                      event.id >= args.cursor.id)
                  ) {
                    return false;
                  }
                }
                return true;
              });
              const sliced = filtered.slice(
                pageOffset,
                pageOffset + pageLimit + 1,
              );
              const hasMore = sliced.length > pageLimit;
              const items = hasMore ? sliced.slice(0, pageLimit) : sliced;
              const last = items[items.length - 1];
              return {
                items,
                nextCursor:
                  hasMore && last !== undefined
                    ? { createdAt: last.createdAt, id: last.id }
                    : null,
              };
            }
            return runtime.timelineService.listEvents(projectId, {
              category: args.category,
              significance: args.significance,
              actorType: args.actorType,
              entityType: args.entityType,
              entityId: args.entityId,
              limit: effectiveLimit,
              offset: args.offset,
              cursor: args.cursor,
            });
          })();

          if (detail === "full") {
            return rawPage;
          }
          return {
            detail: "index" as const,
            items: rawPage.items.map(projectTimelineEventIndex),
            nextCursor: rawPage.nextCursor,
          };
        },
        { format: resolveFormat(args.format) },
      ),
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
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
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
        },
        { format: resolveFormat(args.format) },
      ),
  );

  // =========================================================================
  // Namespace: session_* & Communication (6)
  // =========================================================================

  server.registerTool(
    "session_start",
    {
      title: "Start or Resume Session",
      description:
        "Start or resume an AgentSession and ExecutionRun, validate checkpoint freshness, and assemble flat ContextSnapshot v2 (<= 8 KB inline).",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        workspacePath: z.string().trim().min(1).optional(),
        taskId: z.string().min(1).optional(),
        resumeSessionId: z.string().min(1).optional(),
        agentIdentity: z.string().trim().min(1).max(160).optional(),
        externalConversationId: z.string().min(1).nullable().optional(),
        gitBranch: z.string().trim().min(1).max(200).nullable().optional(),
        gitCommitSha: z.string().trim().min(1).max(64).nullable().optional(),
        tokenBudget: z.number().int().min(200).max(128000).optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) => {
      const format = resolveFormat(args.format);
      return runToolSafely(
        async () => {
          const projectId = resolveProjectId(
            runtime,
            args.projectId,
            args.workspacePath,
          );
          const hostConvId =
            typeof extra._meta?.["antigravity.google/conversation_id"] ===
            "string"
              ? extra._meta["antigravity.google/conversation_id"]
              : null;
          const resolvedAgentIdentity =
            args.agentIdentity ??
            (args.externalConversationId !== undefined &&
            args.externalConversationId !== null &&
            args.externalConversationId.trim().length > 0
              ? `agent:${args.externalConversationId.trim()}`
              : agentIdFromExtra(extra));
          const started = await runtime.sessionService.startSession(projectId, {
            agentIdentity: resolvedAgentIdentity,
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

          const cleanCheckpoint =
            started.inheritedCheckpoint !== null
              ? stripEmptyFields(started.inheritedCheckpoint)
              : null;

          const buildEnvelope = (
            flatContext: ReturnType<typeof buildFlatContextSnapshotV2>,
          ): Record<string, unknown> => {
            const {
              pendingInstructions: boundedPending,
              checkpoint: boundedCheckpoint,
              ...contextWithoutLifted
            } = flatContext;
            return {
              session: stripEmptyFields(started.session),
              ...(started.run !== null
                ? { run: stripEmptyFields(started.run) }
                : {
                    run: null,
                    warning:
                      "Session started without taskId: no ExecutionRun was created. To create a run and run-linked checkpoints for a task, bind via session_start({ resumeSessionId, taskId }). Alternatively, pass taskId directly to session_checkpoint to make an individual checkpoint task-visible without creating a run.",
                  }),
              checkpoint: boundedCheckpoint ?? null,
              freshness: freshness?.freshness ?? null,
              stalenessReasons: freshness?.stalenessReasons ?? [],
              contextSnapshotId: context.snapshot.id,
              context: contextWithoutLifted,
              pendingInstructions: boundedPending ?? [],
              alreadyActive: started.alreadyActive,
            };
          };

          const flatContext = buildFlatContextSnapshotV2({
            snapshotId: context.snapshot.id,
            bundle: context.bundle,
            pendingInstructions,
            checkpointOverride: cleanCheckpoint ?? undefined,
            omitCheckpoint: true,
            format,
            wrapForSizeCheck: buildEnvelope,
          });

          return buildEnvelope(flatContext);
        },
        { format },
      );
    },
  );

  const checkpointSharedShape = CreateCheckpointInputSchema.shape;
  const endSessionSharedShape = EndSessionInputSchema.shape;

  server.registerTool(
    "session_checkpoint",
    {
      title: "Save Session Checkpoint",
      description:
        "Persist a structured SessionCheckpoint, update run heartbeat, and record agent-reported memory references.",
      // Built from CreateCheckpointInputSchema.shape so shared fields (sessionId,
      // runId, taskId, touchedFiles) stay single-source-of-truth. MCP-specific
      // overrides below add payload size bounds (.max) and optional defaults
      // for model callers (objective/currentState default in the handler).
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        sessionId: checkpointSharedShape.sessionId,
        runId: checkpointSharedShape.runId,
        taskId: checkpointSharedShape.taskId,
        // MCP-bounded & optional (defaults to "Continue task" / "In progress" in handler)
        objective: z.string().trim().min(1).max(2000).optional(),
        currentState: z.string().trim().min(1).max(4000).optional(),
        // MCP-bounded per-item lengths and optional (omitted defaults to [] in service)
        completedWork: z.array(z.string().trim().min(1).max(1000)).optional(),
        recentActions: z.array(CheckpointActionSchema).optional(),
        decisions: z.array(CheckpointDecisionSchema).optional(),
        assumptions: z.array(z.string().trim().min(1).max(1000)).optional(),
        blockers: z.array(z.string().trim().min(1).max(1000)).optional(),
        memoryRefs: z.array(CheckpointMemoryRefSchema).optional(),
        // MCP-bounded length
        nextAction: z.string().trim().min(1).max(2000),
        gitBranch: z.string().trim().min(1).max(200).nullable().optional(),
        gitHeadSha: z.string().trim().min(1).max(64).nullable().optional(),
        staleIfPaths: z.array(CheckpointStalePathSchema).optional(),
        touchedFiles: checkpointSharedShape.touchedFiles,
        // MCP-bounded key length
        idempotencyKey: z.string().trim().min(1).max(128).optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          return runtime.sessionService.checkpoint(projectId, {
            sessionId: args.sessionId,
            runId: args.runId,
            taskId: args.taskId,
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
            touchedFiles: args.touchedFiles,
            idempotencyKey: args.idempotencyKey,
          });
        },
        { format: resolveFormat(args.format) },
      ),
  );

  server.registerTool(
    "session_end",
    {
      title: "End Session",
      description:
        "Finish a session/run with outcome awaiting_review, paused, blocked, or failed (never marks task done).",
      // Built from EndSessionInputSchema.shape so shared fields (sessionId,
      // runId, keepSessionActive, outcome, touchedFiles) stay single-source-of-truth.
      // Text fields keep explicit MCP payload size bounds (.max).
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        sessionId: endSessionSharedShape.sessionId,
        runId: endSessionSharedShape.runId,
        keepSessionActive: endSessionSharedShape.keepSessionActive,
        outcome: endSessionSharedShape.outcome,
        // MCP-bounded text lengths
        summary: z.string().trim().min(1).max(4000),
        result: z.string().max(8000).nullable().optional(),
        error: z.string().max(4000).nullable().optional(),
        blockerReason: z.string().max(2000).nullable().optional(),
        nextAction: z.string().trim().min(1).max(2000).optional(),
        touchedFiles: endSessionSharedShape.touchedFiles,
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          return runtime.sessionService.endSession(projectId, {
            sessionId: args.sessionId,
            runId: args.runId,
            keepSessionActive: args.keepSessionActive,
            outcome: args.outcome,
            summary: args.summary,
            result: args.result,
            error: args.error,
            blockerReason: args.blockerReason,
            nextAction: args.nextAction,
            touchedFiles: args.touchedFiles,
          });
        },
        { format: resolveFormat(args.format) },
      ),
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
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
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
        },
        { format: resolveFormat(args.format) },
      ),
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
        listThreads: z.boolean().optional(),
        includeInstructions: z.boolean().optional(),
        instructionStates: z.array(InstructionDispatchStateSchema).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args) =>
      runToolSafely(
        () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          if (args.listThreads === true) {
            const threads =
              runtime.conversationService.listConversations(projectId);
            if (args.includeInstructions === true) {
              const instructions = runtime.conversationService.listInstructions(
                projectId,
                {
                  states: args.instructionStates,
                  limit: args.limit ?? 100,
                },
              );
              return { threads, instructions };
            }
            return { threads };
          }
          const readResult = runtime.conversationService.readMessages(
            projectId,
            {
              scopeType: args.scopeType,
              scopeId: args.scopeId,
              conversationId: args.conversationId,
              limit: args.limit,
              offset: args.offset,
            },
          );
          if (args.includeInstructions === true) {
            if (readResult.conversation === null) {
              return { ...readResult, instructions: [] };
            }
            const instructions = runtime.conversationService.listInstructions(
              projectId,
              {
                conversationId: readResult.conversation.id,
                states: args.instructionStates,
                limit: args.limit ?? 100,
              },
            );
            return { ...readResult, instructions };
          }
          return readResult;
        },
        { format: resolveFormat(args.format) },
      ),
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
        format: McpOutputFormatSchema,
      }),
      _meta: MODEL_AND_APP_VISIBILITY,
    },
    (args, extra) =>
      runToolSafely(
        async () => {
          const projectId = resolveProjectId(runtime, args.projectId);
          const instruction =
            await runtime.conversationService.acknowledgeInstruction(
              projectId,
              {
                instructionId: args.instructionId,
                sessionId: args.sessionId,
                actor: agentIdFromExtra(extra),
              },
            );
          return { instruction };
        },
        { format: resolveFormat(args.format) },
      ),
  );
}
