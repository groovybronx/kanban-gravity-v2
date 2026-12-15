import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { KanbanError, NotFoundError } from "../../shared/errors.js";
import type { KanbanServerRuntime } from "./runtime.js";

export function okToolResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(data, null, 2),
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
          text: JSON.stringify(
            {
              error: {
                code: error.code,
                message: error.message,
                details: error.details ?? null,
              },
            },
            null,
            2,
          ),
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
        text: JSON.stringify(
          {
            error: {
              code: "INTERNAL_ERROR",
              message,
            },
          },
          null,
          2,
        ),
      },
    ],
  };
}

export async function runToolSafely(
  fn: () => unknown,
): Promise<CallToolResult> {
  try {
    const result = await fn();
    return okToolResult(result);
  } catch (error: unknown) {
    return errorToolResult(error);
  }
}

export function resolveProjectId(
  runtime: KanbanServerRuntime,
  explicitProjectId?: string,
): string {
  if (explicitProjectId !== undefined && explicitProjectId.trim().length > 0) {
    return explicitProjectId;
  }
  const projects = runtime.projectService.listProjects({
    includeArchived: false,
  });
  const first = projects[0];
  if (first === undefined) {
    throw new NotFoundError(
      "No active project found. Create a project first via ui_project_create.",
    );
  }
  return first.id;
}
