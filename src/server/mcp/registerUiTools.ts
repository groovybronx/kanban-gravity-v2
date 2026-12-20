import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NotFoundError, ValidationError } from "../../shared/errors.js";
import {
  ConversationScopeTypeSchema,
  JsonObjectSchema,
  KeyPrefixSchema,
  MemoryConflictResolutionSchema,
  ProjectSettingsSchema,
  StageActionSchema,
  WorkflowRoleSchema,
} from "../../shared/schemas/index.js";
import { pickWorkspaceDirectory } from "../runtime/workspacePicker.js";
import type { KanbanServerRuntime } from "./runtime.js";
import { resolveProjectId, runToolSafely } from "./toolHelpers.js";

const APP_ONLY_META = {
  ui: {
    visibility: ["app"] as const,
  },
};

export function registerUiTools(
  server: McpServer,
  runtime: KanbanServerRuntime,
): void {
  server.registerTool(
    "ui_project_create",
    {
      title: "UI Create Project",
      description: "Create a new project and initial workflow columns.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(120),
        slug: z
          .string()
          .trim()
          .min(1)
          .max(80)
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
          .optional(),
        description: z.string().max(4000).optional(),
        workspacePath: z.string().min(1).nullable().optional(),
        keyPrefix: KeyPrefixSchema.optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const caller = runtime.mintAppUiPrincipal(
          "project_admin",
          args.workspacePath ?? args.name,
          "human_ui",
        );
        runtime.internalUiAuthService.assertAuthorized({
          caller,
          operation: "project_admin",
          resourceType: "project",
          resourceId: args.workspacePath ?? args.name,
        });
        const slug =
          args.slug ??
          args.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 60);
        return runtime.projectService.createProject({
          name: args.name,
          slug: slug.length > 0 ? slug : "project",
          description: args.description,
          workspacePath: args.workspacePath,
          keyPrefix: args.keyPrefix ?? "PRJ",
          actorType: "human",
          actorId: "human_ui",
        });
      }),
  );

  server.registerTool(
    "ui_project_update",
    {
      title: "UI Update Project",
      description:
        "Update project name, description, workspacePath, or settings.",
      inputSchema: z.object({
        projectId: z.string().min(1),
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(4000).optional(),
        workspacePath: z.string().min(1).nullable().optional(),
        settings: ProjectSettingsSchema.partial().strict().optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const caller = runtime.mintAppUiPrincipal(
          "project_admin",
          args.projectId,
          "human_ui",
        );
        runtime.internalUiAuthService.assertAuthorized({
          caller,
          operation: "project_admin",
          resourceType: "project",
          resourceId: args.projectId,
          projectId: args.projectId,
        });
        const project = await runtime.projectService.updateProject(
          args.projectId,
          {
            name: args.name,
            description: args.description,
            workspacePath: args.workspacePath,
            settings: args.settings,
            actorType: "human",
            actorId: "human_ui",
          },
        );
        return { project };
      }),
  );

  server.registerTool(
    "ui_project_archive",
    {
      title: "UI Archive Project",
      description: "Archive or restore a project.",
      inputSchema: z.object({
        projectId: z.string().min(1),
        archived: z.boolean(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const caller = runtime.mintAppUiPrincipal(
          "project_admin",
          args.projectId,
          "human_ui",
        );
        runtime.internalUiAuthService.assertAuthorized({
          caller,
          operation: "project_admin",
          resourceType: "project",
          resourceId: args.projectId,
          projectId: args.projectId,
        });
        const project = args.archived
          ? await runtime.projectService.archiveProject(args.projectId, {
              actorType: "human",
              actorId: "human_ui",
            })
          : await runtime.projectService.restoreProject(args.projectId, {
              actorType: "human",
              actorId: "human_ui",
            });
        return { project };
      }),
  );

  server.registerTool(
    "ui_project_delete",
    {
      title: "UI Delete Project",
      description:
        "Permanently delete a project and all its dependent data. Refuses deleting the last remaining active project.",
      inputSchema: z.object({
        projectId: z.string().min(1),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const caller = runtime.mintAppUiPrincipal(
          "project_admin",
          args.projectId,
          "human_ui",
        );
        runtime.internalUiAuthService.assertAuthorized({
          caller,
          operation: "project_admin",
          resourceType: "project",
          resourceId: args.projectId,
          projectId: args.projectId,
        });
        return runtime.projectService.deleteProject(args.projectId);
      }),
  );

  server.registerTool(
    "ui_workflow_save_columns",
    {
      title: "UI Save Workflow Columns",
      description:
        "Add, update, or delete workflow columns with POD-03 role-change confirmation.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        columns: z.array(
          z.object({
            id: z.string().min(1).optional(),
            title: z.string().trim().min(1).max(80),
            role: WorkflowRoleSchema,
            color: z.string().min(1).max(32).optional(),
            sortOrder: z.number().int().min(0).optional(),
            wipLimit: z.number().int().min(1).max(99).nullable().optional(),
            action: StageActionSchema.nullable().optional(),
            confirmRoleChange: z.boolean().optional(),
          }),
        ),
        deleteColumnIds: z.array(z.string().min(1)).optional(),
        reassignToColumnId: z.string().min(1).optional(),
        reassignArchivedToColumnId: z.string().min(1).optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const caller = runtime.mintAppUiPrincipal(
          "workflow_admin",
          projectId,
          "human_ui",
        );
        runtime.internalUiAuthService.assertAuthorized({
          caller,
          operation: "workflow_admin",
          resourceType: "workflow",
          resourceId: projectId,
          projectId,
        });
        const columns = await runtime.workflowService.saveColumns(projectId, {
          columns: args.columns,
          deleteColumnIds: args.deleteColumnIds,
          reassignToColumnId: args.reassignToColumnId,
          reassignArchivedToColumnId: args.reassignArchivedToColumnId,
          actorType: "human",
          actorId: "human_ui",
        });
        return { columns };
      }),
  );

  server.registerTool(
    "ui_pick_workspace",
    {
      title: "UI Pick Workspace",
      description:
        "Invoke cross-platform native workspace directory picker with deterministic headless fallback (TU-3).",
      inputSchema: z.object({
        prompt: z.string().trim().min(1).max(200).optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(() => pickWorkspaceDirectory({ prompt: args.prompt })),
  );

  server.registerTool(
    "ui_run_shell_action",
    {
      title: "UI Run Shell Action",
      description:
        "Execute a column shell_command action for a task from the isolated human UI.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        taskId: z.string().min(1),
        timeoutMs: z.number().int().min(100).max(300000).optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const caller = runtime.mintAppUiPrincipal(
          "shell_action_execute",
          args.taskId,
          "human_ui",
        );
        return runtime.uiActionRunnerService.runTaskColumnShellAction({
          projectId,
          taskId: args.taskId,
          caller,
          timeoutMs: args.timeoutMs,
        });
      }),
  );

  server.registerTool(
    "ui_memory_review",
    {
      title: "UI Review Memory",
      description:
        "Approve, reject, deprecate a memory entry or resolve an open memory conflict.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        action: z.enum(["approve", "reject", "deprecate", "resolve_conflict"]),
        entryId: z.string().min(1).optional(),
        replacesEntryId: z.string().min(1).optional(),
        conflictId: z.string().min(1).optional(),
        resolution: MemoryConflictResolutionSchema.optional(),
        mergedPayload: JsonObjectSchema.optional(),
        reason: z.string().max(1000).optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        if (args.action === "resolve_conflict") {
          if (args.conflictId === undefined || args.resolution === undefined) {
            throw new ValidationError(
              "conflictId and resolution are required for resolve_conflict.",
            );
          }
          const caller = runtime.mintAppUiPrincipal(
            "memory_governed_approve",
            args.conflictId,
            "human_ui",
          );
          runtime.internalUiAuthService.assertAuthorized({
            caller,
            operation: "memory_governed_approve",
            resourceType: "memory",
            resourceId: args.conflictId,
            projectId,
          });
          return runtime.memoryService.review(projectId, {
            action: "resolve_conflict",
            conflictId: args.conflictId,
            resolution: args.resolution,
            mergedPayload: args.mergedPayload,
            reason: args.reason,
            actorId: "human_ui",
            channel: "human_ui",
          });
        }
        if (args.entryId === undefined) {
          throw new ValidationError(
            `entryId is required for action "${args.action}".`,
          );
        }
        const op =
          args.action === "approve"
            ? "memory_governed_approve"
            : args.action === "reject"
              ? "memory_governed_reject"
              : "memory_governed_deprecate";
        const caller = runtime.mintAppUiPrincipal(op, args.entryId, "human_ui");
        runtime.internalUiAuthService.assertAuthorized({
          caller,
          operation: op,
          resourceType: "memory",
          resourceId: args.entryId,
          projectId,
        });
        return runtime.memoryService.review(projectId, {
          action: args.action,
          entryId: args.entryId,
          replacesEntryId: args.replacesEntryId,
          reason: args.reason,
          actorId: "human_ui",
          channel: "human_ui",
        });
      }),
  );

  server.registerTool(
    "ui_run_approve",
    {
      title: "UI Approve Execution Run",
      description:
        "Approve an awaiting_review ExecutionRun and optionally move the task to done.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        runId: z.string().min(1),
        allowDone: z.boolean().optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const runCaller = runtime.mintAppUiPrincipal(
          "run_approve",
          args.runId,
          "human_ui",
        );
        runtime.internalUiAuthService.assertAuthorized({
          caller: runCaller,
          operation: "run_approve",
          resourceType: "run",
          resourceId: args.runId,
          projectId,
        });
        const run = await runtime.sessionService.approveRun(projectId, {
          runId: args.runId,
          actorId: "human_ui",
          channel: "human_ui",
        });
        let movedTask = null;
        if (args.allowDone === true && run.taskId !== null) {
          const cols = runtime.workflowService.listColumns(projectId);
          const doneCol = cols.find((c) => c.role === "done");
          if (doneCol !== undefined) {
            movedTask = await runtime.taskService.moveTask(
              projectId,
              run.taskId,
              {
                targetColumnId: doneCol.id,
                actorType: "human",
                actorId: "human_ui",
                confirmDoneMove: true,
              },
            );
          }
        }
        return { run, task: movedTask };
      }),
  );

  server.registerTool(
    "ui_task_complete",
    {
      title: "UI Complete or Reopen Task",
      description:
        "Explicit human confirmation to move a task into a done-role column (action='complete', default) or reopen a done task into a non-done column (action='reopen').",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        taskId: z.string().min(1),
        targetColumnId: z.string().min(1).optional(),
        action: z.enum(["complete", "reopen"]).optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const action = args.action ?? "complete";
        const cols = runtime.workflowService.listColumns(projectId);

        if (action === "reopen") {
          const current = runtime.taskService.getTask(projectId, args.taskId);
          if (current.stageRole !== "done") {
            throw new ValidationError(
              `Task "${args.taskId}" is not in a done column and cannot be reopened.`,
              { projectId, taskId: args.taskId, stageRole: current.stageRole },
            );
          }
          const targetCol =
            args.targetColumnId !== undefined
              ? cols.find((c) => c.id === args.targetColumnId)
              : (cols.find((c) => c.role === "review") ??
                cols.find((c) => c.role === "active") ??
                cols.find((c) => c.role === "backlog"));
          if (targetCol === undefined) {
            throw new NotFoundError(
              "No target non-done workflow column found to reopen task.",
              { projectId, targetColumnId: args.targetColumnId ?? null },
            );
          }
          if (targetCol.role === "done") {
            throw new ValidationError(
              `Target column "${targetCol.id}" has role "done"; reopening requires a non-done column.`,
              { projectId, taskId: args.taskId, targetColumnId: targetCol.id },
            );
          }
          const taskCaller = runtime.mintAppUiPrincipal(
            "task_move_to_done",
            args.taskId,
            "human_ui",
          );
          runtime.internalUiAuthService.assertAuthorized({
            caller: taskCaller,
            operation: "task_move_to_done",
            resourceType: "task",
            resourceId: args.taskId,
            projectId,
          });
          const task = await runtime.taskService.moveTask(
            projectId,
            args.taskId,
            {
              targetColumnId: targetCol.id,
              actorType: "human",
              actorId: "human_ui",
              confirmDoneMove: true,
            },
          );
          return { task };
        }

        const doneCol =
          args.targetColumnId !== undefined
            ? cols.find((c) => c.id === args.targetColumnId)
            : cols.find((c) => c.role === "done");
        if (doneCol === undefined) {
          throw new NotFoundError("No target done workflow column found.", {
            projectId,
            targetColumnId: args.targetColumnId ?? null,
          });
        }
        const taskCaller = runtime.mintAppUiPrincipal(
          "task_move_to_done",
          args.taskId,
          "human_ui",
        );
        runtime.internalUiAuthService.assertAuthorized({
          caller: taskCaller,
          operation: "task_move_to_done",
          resourceType: "task",
          resourceId: args.taskId,
          projectId,
        });
        const task = await runtime.taskService.moveTask(
          projectId,
          args.taskId,
          {
            targetColumnId: doneCol.id,
            actorType: "human",
            actorId: "human_ui",
            confirmDoneMove: true,
          },
        );
        return { task };
      }),
  );

  server.registerTool(
    "ui_task_delete",
    {
      title: "UI Delete Task",
      description: "Hard-delete a task from the human UI.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        taskId: z.string().min(1),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const caller = runtime.mintAppUiPrincipal(
          "entity_hard_delete",
          args.taskId,
          "human_ui",
        );
        runtime.internalUiAuthService.assertAuthorized({
          caller,
          operation: "entity_hard_delete",
          resourceType: "task",
          resourceId: args.taskId,
          projectId,
        });
        await runtime.taskService.deleteTask(projectId, args.taskId, {
          actorType: "human",
          actorId: "human_ui",
        });
        return { deleted: true, taskId: args.taskId };
      }),
  );

  server.registerTool(
    "ui_instruction_queue",
    {
      title: "UI Queue Instruction",
      description:
        "Queue a human instruction and/or post a human message from the Chat UI.",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        conversationId: z.string().min(1).optional(),
        scopeType: ConversationScopeTypeSchema.optional(),
        scopeId: z.string().min(1).nullable().optional(),
        taskId: z.string().min(1).nullable().optional(),
        content: z.string().trim().min(1).max(16000),
        postHumanMessage: z.boolean().optional(),
        queueDispatch: z.boolean().optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        if (args.queueDispatch === false) {
          let scopeType = args.scopeType ?? "project";
          let scopeId = args.scopeId ?? null;
          if (args.conversationId !== undefined) {
            const conv = runtime.conversationService.getConversationById(
              projectId,
              args.conversationId,
            );
            scopeType = conv.scopeType;
            scopeId = conv.scopeId;
          }
          const posted = await runtime.conversationService.postMessage(
            projectId,
            {
              scopeType,
              scopeId,
              authorType: "human",
              authorId: "human_ui",
              content: args.content,
              metadata: args.taskId ? { taskId: args.taskId } : {},
            },
          );
          return {
            conversation: posted.conversation,
            message: posted.message,
            instruction: null,
          };
        }
        const instruction = await runtime.conversationService.queueInstruction(
          projectId,
          {
            conversationId: args.conversationId,
            scopeType: args.scopeType,
            scopeId: args.scopeId,
            taskId: args.taskId,
            content: args.content,
            createdBy: "human_ui",
            postHumanMessage: args.postHumanMessage ?? false,
          },
        );
        return { instruction };
      }),
  );

  server.registerTool(
    "ui_dispatch_transition",
    {
      title: "UI Transition Instruction Dispatch",
      description:
        "Transition InstructionDispatch bridge state (sending, delivered, delivery_unknown, acknowledged, failed).",
      inputSchema: z.object({
        projectId: z.string().min(1).optional(),
        instructionId: z.string().min(1),
        state: z.enum([
          "sending",
          "delivered",
          "delivery_unknown",
          "acknowledged",
          "failed",
        ]),
        error: z.string().max(2000).optional(),
        allowResendUnknown: z.boolean().optional(),
      }),
      _meta: APP_ONLY_META,
    },
    (args) =>
      runToolSafely(async () => {
        const projectId = resolveProjectId(runtime, args.projectId);
        const instruction =
          await runtime.conversationService.transitionDispatch(projectId, {
            instructionId: args.instructionId,
            state: args.state,
            error: args.error,
            allowResendUnknown: args.allowResendUnknown,
            actorId: "human_ui",
          });
        return { instruction };
      }),
  );
}
