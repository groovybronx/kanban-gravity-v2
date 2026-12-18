import type { App } from "@modelcontextprotocol/ext-apps";
import { encode as encodeToon } from "@toon-format/toon";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useProjectSync } from "../../src/ui/hooks/useProjectSync";
import {
  ExtAppsMcpClient,
  KanbanUiError,
  parseEnvelope,
  type McpToolCaller,
  type ProjectSummary,
} from "../../src/ui/services/mcpClient";

const PROJECT_A: ProjectSummary = {
  id: "proj-a",
  slug: "project-a",
  name: "Project A",
  status: "active",
  workspacePath: "/tmp/a",
  keyPrefix: "PA",
  projectRevision: 1,
  archivedAt: null,
};

const PROJECT_B: ProjectSummary = {
  id: "proj-b",
  slug: "project-b",
  name: "Project B",
  status: "active",
  workspacePath: "/tmp/b",
  keyPrefix: "PB",
  projectRevision: 2,
  archivedAt: null,
};

describe("parseEnvelope", () => {
  it("extracts nested server error objects from text envelopes", () => {
    expect(() =>
      parseEnvelope({
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: {
                code: "NOT_FOUND",
                message: "Task not found",
                details: { taskId: "t-99" },
              },
            }),
          },
        ],
      }),
    ).toThrowError(KanbanUiError);

    try {
      parseEnvelope({
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: {
                code: "NOT_FOUND",
                message: "Task not found",
                details: { taskId: "t-99" },
              },
            }),
          },
        ],
      });
    } catch (err) {
      expect(err).toBeInstanceOf(KanbanUiError);
      const uiErr = err as KanbanUiError;
      expect(uiErr.code).toBe("NOT_FOUND");
      expect(uiErr.message).toBe("Task not found");
      expect(uiErr.details).toEqual({ taskId: "t-99" });
    }
  });

  it("extracts nested error objects from structuredContent envelopes", () => {
    try {
      parseEnvelope({
        isError: true,
        structuredContent: {
          error: {
            code: "CONFLICT",
            message: "Revision mismatch",
          },
        },
      });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(KanbanUiError);
      const uiErr = err as KanbanUiError;
      expect(uiErr.code).toBe("CONFLICT");
      expect(uiErr.message).toBe("Revision mismatch");
    }
  });
});

describe("ExtAppsMcpClient", () => {
  it("retries connect() after an initial handshake failure", async () => {
    let attempts = 0;
    const fakeApp = {
      ontoolinput: undefined as
        ((params: { arguments?: Record<string, unknown> }) => void) | undefined,
      ontoolresult: undefined as ((params: unknown) => void) | undefined,
      connect: vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Transient handshake failure");
        }
      }),
      callServerTool: vi.fn(async () => ({
        content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
      })),
      getHostCapabilities: vi.fn(() => undefined),
    };

    const client = new ExtAppsMcpClient(fakeApp as unknown as App);

    await expect(client.callTool("project_list")).rejects.toThrow(
      "Transient handshake failure",
    );

    const result = await client.callTool<{ ok: boolean }>("project_list");
    expect(result).toEqual({ ok: true });
    expect(fakeApp.connect).toHaveBeenCalledTimes(2);
  });

  it("registers launch handlers before connect and captures launch projectId", () => {
    const fakeApp = {
      ontoolinput: undefined as
        ((params: { arguments?: Record<string, unknown> }) => void) | undefined,
      ontoolresult: undefined as ((params: unknown) => void) | undefined,
      connect: vi.fn(async () => undefined),
      callServerTool: vi.fn(),
      getHostCapabilities: vi.fn(() => undefined),
    };

    const client = new ExtAppsMcpClient(fakeApp as unknown as App);
    expect(fakeApp.ontoolinput).toBeTypeOf("function");
    expect(fakeApp.ontoolresult).toBeTypeOf("function");

    const received: string[] = [];
    const unsubscribe = client.subscribeInitialProjectId((id) => {
      received.push(id);
    });

    fakeApp.ontoolinput?.({ arguments: { projectId: "proj-b" } });
    expect(client.getInitialProjectId()).toBe("proj-b");
    expect(received).toEqual(["proj-b"]);

    // KBG-23: agent-initiated project_open serialized in TOON with a custom non-prj_ ID
    fakeApp.ontoolresult?.({
      content: [
        {
          type: "text",
          text: encodeToon({
            project: { id: "custom-workspace-42", name: "Custom Workspace" },
          }),
        },
      ],
    });
    expect(client.getInitialProjectId()).toBe("custom-workspace-42");
    expect(received).toEqual(["proj-b", "custom-workspace-42"]);

    unsubscribe();
  });
});

describe("useProjectSync", () => {
  it("selects the host-provided second project instead of defaulting to the first", async () => {
    const callTool = vi.fn(
      async (name: string, _args?: Record<string, unknown>) => {
        if (name === "project_list") {
          return {
            activeProjectId: PROJECT_A.id,
            projects: [PROJECT_A, PROJECT_B],
          };
        }
        return {};
      },
    );

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      getInitialProjectId: () => PROJECT_B.id,
      callTool: <T,>(name: string, args?: Record<string, unknown>) =>
        callTool(name, args) as Promise<T>,
    };

    const { result } = renderHook(() => useProjectSync(client, 60_000));

    await waitFor(() => {
      expect(result.current.activeProject?.id).toBe(PROJECT_B.id);
    });
    expect(result.current.projects).toHaveLength(2);
  });

  it("evicts an archived project when it disappears from project_list", async () => {
    let activeList: ReadonlyArray<ProjectSummary> = [PROJECT_A, PROJECT_B];
    const callTool = vi.fn(
      async (name: string, _args?: Record<string, unknown>) => {
        if (name === "project_list") {
          return { projects: activeList };
        }
        if (name === "project_open") {
          return { project: PROJECT_B };
        }
        return {};
      },
    );

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      callTool: <T,>(name: string, args?: Record<string, unknown>) =>
        callTool(name, args) as Promise<T>,
    };

    const { result } = renderHook(() => useProjectSync(client, 60_000));
    await waitFor(() => {
      expect(result.current.activeProject?.id).toBe(PROJECT_A.id);
    });

    await act(async () => {
      await result.current.selectProject(PROJECT_B.id);
    });
    expect(result.current.activeProject?.id).toBe(PROJECT_B.id);

    activeList = [PROJECT_A];
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.activeProject?.id).toBe(PROJECT_A.id);
  });

  it("avoids calling project_open during idle polling and preserves view on transient poll errors", async () => {
    let failNextList = false;
    const callTool = vi.fn(
      async (name: string, _args?: Record<string, unknown>) => {
        if (name === "project_list") {
          if (failNextList) {
            throw new Error("Transient DB busy");
          }
          return { projects: [PROJECT_A] };
        }
        return {};
      },
    );

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      callTool: <T,>(name: string, args?: Record<string, unknown>) =>
        callTool(name, args) as Promise<T>,
    };

    const { result } = renderHook(() => useProjectSync(client, 60_000));
    await waitFor(() => {
      expect(result.current.activeProject?.id).toBe(PROJECT_A.id);
    });

    expect(
      callTool.mock.calls.filter(([name]) => name === "project_open"),
    ).toHaveLength(0);

    failNextList = true;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(result.current.activeProject?.id).toBe(PROJECT_A.id);
    expect(result.current.error).toBeNull();
  });

  it("ignores stale out-of-order responses from earlier project switches", async () => {
    let resolveFirstOpen!: (val: unknown) => void;
    let resolveSecondOpen!: (val: unknown) => void;
    const firstOpenPromise = new Promise((resolve) => {
      resolveFirstOpen = resolve;
    });
    const secondOpenPromise = new Promise((resolve) => {
      resolveSecondOpen = resolve;
    });

    const callTool = vi.fn(
      async (name: string, args?: Record<string, unknown>) => {
        if (name === "project_list") {
          return { projects: [PROJECT_A, PROJECT_B] };
        }
        if (name === "project_open") {
          return args?.projectId === PROJECT_A.id
            ? firstOpenPromise
            : secondOpenPromise;
        }
        return {};
      },
    );

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      callTool: <T,>(name: string, args?: Record<string, unknown>) =>
        callTool(name, args) as Promise<T>,
    };

    const { result } = renderHook(() => useProjectSync(client, 60_000));
    await waitFor(() => {
      expect(result.current.activeProject?.id).toBe(PROJECT_A.id);
    });

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    act(() => {
      p1 = result.current.selectProject(PROJECT_A.id);
      p2 = result.current.selectProject(PROJECT_B.id);
    });

    // Resolve the newer selection first, then the stale selection second
    await act(async () => {
      resolveSecondOpen({ project: PROJECT_B });
      await p2;
    });
    expect(result.current.activeProject?.id).toBe(PROJECT_B.id);

    await act(async () => {
      resolveFirstOpen({ project: PROJECT_A });
      await p1;
    });
    // Stale response must NOT overwrite PROJECT_B
    expect(result.current.activeProject?.id).toBe(PROJECT_B.id);
  });

  it("selects workspace-matched activeProjectId on sidebar launch and follows workspace switches until manual selection", async () => {
    let matchedId: string | null = PROJECT_B.id;
    const callTool = vi.fn(
      async (name: string, args?: Record<string, unknown>) => {
        if (name === "project_list") {
          return {
            activeProjectId: matchedId ?? PROJECT_A.id,
            matchedProjectId: matchedId,
            projects: [PROJECT_A, PROJECT_B],
          };
        }
        if (name === "project_open") {
          return {
            project: args?.projectId === PROJECT_A.id ? PROJECT_A : PROJECT_B,
          };
        }
        return {};
      },
    );

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      getInitialProjectId: () => null,
      callTool: <T,>(name: string, args?: Record<string, unknown>) =>
        callTool(name, args) as Promise<T>,
    };

    const { result } = renderHook(() => useProjectSync(client, 60_000));
    await waitFor(() => {
      expect(result.current.activeProject?.id).toBe(PROJECT_B.id);
    });

    // Workspace switch updates matchedProjectId -> follows automatically before manual selection
    matchedId = PROJECT_A.id;
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.activeProject?.id).toBe(PROJECT_A.id);

    // Once user manually selects PROJECT_B, workspace hint no longer overrides their choice
    await act(async () => {
      await result.current.selectProject(PROJECT_B.id);
    });
    expect(result.current.activeProject?.id).toBe(PROJECT_B.id);

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.activeProject?.id).toBe(PROJECT_B.id);
  });
});
