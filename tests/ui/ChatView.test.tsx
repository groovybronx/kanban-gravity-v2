import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChatView } from "../../src/ui/components/ChatView";
import type {
  Conversation,
  ConversationMessage,
  InstructionDispatch,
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
  projectRevision: 5,
  archivedAt: null,
};

const GENERAL_THREAD: Conversation = {
  id: "conv-general",
  projectId: "proj-1",
  scopeType: "project",
  scopeId: null,
  title: null,
  createdAt: "2026-12-15T10:00:00.000Z",
  updatedAt: "2026-12-15T10:10:00.000Z",
};

const TASK_THREAD: Conversation = {
  id: "conv-task-1",
  projectId: "proj-1",
  scopeType: "task",
  scopeId: "task-1",
  title: "KB-1: Implement Memory UI",
  createdAt: "2026-12-15T10:02:00.000Z",
  updatedAt: "2026-12-15T10:12:00.000Z",
};

const MESSAGES: ReadonlyArray<ConversationMessage> = [
  {
    id: "msg-1",
    projectId: "proj-1",
    conversationId: "conv-general",
    authorType: "human",
    authorId: "human_ui",
    content: "Please audit SQLite WAL checkpoints.",
    metadataJson: "{}",
    idempotencyKey: null,
    createdAt: "2026-12-15T10:01:00.000Z",
  },
];

const UNKNOWN_DISPATCH: InstructionDispatch = {
  id: "disp-unknown",
  projectId: "proj-1",
  conversationId: "conv-general",
  taskId: null,
  sessionId: null,
  content: "Run full migration check",
  state: "delivery_unknown",
  attemptCount: 1,
  lastError: "Bridge timeout",
  createdBy: "human_ui",
  acknowledgedBy: null,
  acknowledgedAt: null,
  createdAt: "2026-12-15T10:03:00.000Z",
  updatedAt: "2026-12-15T10:03:05.000Z",
};

describe("ChatView", () => {
  it("lists general and scoped threads and never auto-resends delivery_unknown", async () => {
    const user = userEvent.setup();
    const spy = vi.fn(async (name: string, args?: Record<string, unknown>) => {
      if (name === "conversation_read") {
        if (args?.listThreads === true) {
          return {
            threads: [GENERAL_THREAD, TASK_THREAD],
            instructions: [UNKNOWN_DISPATCH],
          };
        }
        return {
          conversation: GENERAL_THREAD,
          total: MESSAGES.length,
          messages: MESSAGES,
          instructions: [UNKNOWN_DISPATCH],
        };
      }
      if (name === "ui_dispatch_transition") {
        return {
          instruction: {
            ...UNKNOWN_DISPATCH,
            state: args?.state ?? "sending",
          },
        };
      }
      return {};
    });

    const sendMessage = vi.fn(async () => ({ isError: false }));

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      sendMessage,
      callTool: <TResult,>(
        name: string,
        args?: Record<string, unknown>,
      ): Promise<TResult> => spy(name, args) as Promise<TResult>,
    };

    const view = render(
      <ChatView
        client={client}
        project={PROJECT}
        onProjectMutated={async () => {}}
        onNotify={() => {}}
      />,
    );

    expect(
      await view.findByText("Please audit SQLite WAL checkpoints."),
    ).toBeInTheDocument();
    expect(view.getByText("KB-1: Implement Memory UI")).toBeInTheDocument();
    expect(view.getByText("Delivery Unknown")).toBeInTheDocument();

    // Critical invariant: never auto-resend delivery_unknown on mount
    expect(spy).not.toHaveBeenCalledWith(
      "ui_dispatch_transition",
      expect.anything(),
    );
    expect(sendMessage).not.toHaveBeenCalled();

    // Explicit human Resend sends allowResendUnknown: true
    await user.click(view.getByRole("button", { name: "Resend" }));
    expect(spy).toHaveBeenCalledWith("ui_dispatch_transition", {
      projectId: "proj-1",
      instructionId: "disp-unknown",
      state: "sending",
      allowResendUnknown: true,
    });
    expect(sendMessage).toHaveBeenCalledWith("Run full migration check");
    expect(spy).toHaveBeenCalledWith("ui_dispatch_transition", {
      projectId: "proj-1",
      instructionId: "disp-unknown",
      state: "delivered",
    });

    // Explicit Mark Acknowledged
    await user.click(view.getByRole("button", { name: "Mark Acknowledged" }));
    expect(spy).toHaveBeenCalledWith("ui_dispatch_transition", {
      projectId: "proj-1",
      instructionId: "disp-unknown",
      state: "acknowledged",
    });
  });

  it("queues instruction and transitions to delivery_unknown on uncertain bridge failure", async () => {
    const user = userEvent.setup();
    const spy = vi.fn(async (name: string, args?: Record<string, unknown>) => {
      if (name === "conversation_read") {
        if (args?.listThreads === true) {
          return { threads: [GENERAL_THREAD], instructions: [] };
        }
        return {
          conversation: GENERAL_THREAD,
          total: 0,
          messages: [],
          instructions: [],
        };
      }
      if (name === "ui_instruction_queue") {
        return {
          instruction: {
            ...UNKNOWN_DISPATCH,
            id: "disp-new",
            content: typeof args?.content === "string" ? args.content : "",
            state: "queued",
            attemptCount: 0,
            lastError: null,
          },
        };
      }
      if (name === "ui_dispatch_transition") {
        return { instruction: { ...UNKNOWN_DISPATCH, id: "disp-new" } };
      }
      return {};
    });

    const client: McpToolCaller = {
      getHostMode: () => "aux_pane",
      sendMessage: vi.fn(async () => {
        throw new Error("Host IPC disconnected mid-send");
      }),
      callTool: <TResult,>(
        name: string,
        args?: Record<string, unknown>,
      ): Promise<TResult> => spy(name, args) as Promise<TResult>,
    };

    const view = render(
      <ChatView
        client={client}
        project={PROJECT}
        onProjectMutated={async () => {}}
        onNotify={() => {}}
      />,
    );

    await view.findByRole("button", { name: /Project General/ });
    await user.type(
      view.getByLabelText("Message or instruction composer"),
      "Verify M6-3 tests",
    );
    await user.click(view.getByRole("button", { name: "Send Instruction" }));

    expect(spy).toHaveBeenCalledWith(
      "ui_instruction_queue",
      expect.objectContaining({
        projectId: "proj-1",
        content: "Verify M6-3 tests",
        postHumanMessage: true,
        queueDispatch: true,
      }),
    );
    expect(spy).toHaveBeenCalledWith(
      "ui_dispatch_transition",
      expect.objectContaining({
        instructionId: "disp-new",
        state: "delivery_unknown",
        error: "Host IPC disconnected mid-send",
      }),
    );
  });
});
