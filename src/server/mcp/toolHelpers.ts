import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { encode as encodeToon } from "@toon-format/toon";
import { z } from "zod";
import {
  KanbanError,
  NotFoundError,
  ValidationError,
} from "../../shared/errors.js";
import type { KanbanServerRuntime } from "./runtime.js";

export type McpOutputFormat = "toon" | "json";

export const McpOutputFormatSchema = z
  .enum(["toon", "json"])
  .optional()
  .describe(
    "Output serialization format: 'toon' (default for agent callers, compact token-optimized) or 'json' (machine JSON, used by UI).",
  );

export function serializeToolPayload(
  data: unknown,
  format: McpOutputFormat = "json",
): string {
  if (format === "toon") {
    return encodeToon(data);
  }
  return JSON.stringify(data);
}

export function okToolResult(
  data: unknown,
  format: McpOutputFormat = "json",
): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: serializeToolPayload(data, format),
      },
    ],
  };
}

export function errorToolResult(error: unknown): CallToolResult {
  if (error instanceof KanbanError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: {
              code: error.code,
              message: error.message,
              details: error.details ?? null,
            },
          }),
        },
      ],
    };
  }

  const message =
    error instanceof Error ? error.message : "Unexpected internal error.";
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({
          error: {
            code: "INTERNAL_ERROR",
            message,
          },
        }),
      },
    ],
  };
}

export async function runToolSafely(
  fn: () => unknown,
  options?: { readonly format?: McpOutputFormat },
): Promise<CallToolResult> {
  try {
    const result = await fn();
    return okToolResult(result, options?.format ?? "json");
  } catch (error: unknown) {
    return errorToolResult(error);
  }
}

export function resolveProjectId(
  runtime: KanbanServerRuntime,
  explicitProjectId?: string,
  workspacePath?: string,
): string {
  if (explicitProjectId !== undefined && explicitProjectId.trim().length > 0) {
    return explicitProjectId;
  }

  const projects = runtime.projectService.listProjects({
    includeArchived: false,
  });

  if (workspacePath !== undefined && workspacePath.trim().length > 0) {
    const matched = runtime.projectService.findProjectByWorkspacePath(
      workspacePath,
      { includeArchived: false },
    );
    if (matched !== null) {
      return matched.id;
    }
    throw new NotFoundError(
      `No active project matches workspacePath "${workspacePath}". Pass an explicit projectId or verify the project's configured workspacePath.`,
      {
        workspacePath,
        availableProjects: projects.map(
          (project) =>
            `${project.id} (${project.name} [${project.keyPrefix}] — ${project.workspacePath ?? "no workspace"})`,
        ),
      },
    );
  }

  if (projects.length === 0) {
    throw new NotFoundError(
      "No active project found. Create a project first via ui_project_create.",
    );
  }

  if (projects.length === 1) {
    return projects[0]!.id;
  }

  throw new ValidationError(
    `Multiple active projects exist (${projects.length}). Pass projectId explicitly (or workspacePath on project_open, project_get_context, or session_start) to avoid cross-project ambiguity.`,
    {
      availableProjects: projects.map(
        (project) =>
          `${project.id} (${project.name} [${project.keyPrefix}] — ${project.workspacePath ?? "no workspace"})`,
      ),
    },
  );
}
