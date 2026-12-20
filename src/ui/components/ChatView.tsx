import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Conversation,
  ConversationMessage,
  ConversationReadResponse,
  ConversationScopeType,
  ConversationThreadsResponse,
  Idea,
  IdeaSearchResponse,
  InstructionDispatch,
  InstructionDispatchState,
  Task,
  TaskSearchResponse,
} from "../services/domainTypes";
import type { McpToolCaller, ProjectSummary } from "../services/mcpClient";

export interface ChatViewProps {
  readonly client: McpToolCaller;
  readonly project: ProjectSummary;
  readonly onProjectMutated: () => Promise<void>;
  readonly onNotify: (message: string, isError?: boolean) => void;
}

interface ThreadTarget {
  readonly conversationId?: string;
  readonly scopeType: ConversationScopeType;
  readonly scopeId: string | null;
  readonly label: string;
}

function threadLabel(thread: Conversation): string {
  if (thread.title) return thread.title;
  if (thread.scopeType === "project") return "Project General";
  return `${thread.scopeType}: ${thread.scopeId ?? "unknown"}`;
}

function dispatchBadgeLabel(state: InstructionDispatchState): string {
  if (state === "delivery_unknown") return "Delivery Unknown";
  return state.charAt(0).toUpperCase() + state.slice(1);
}

export function ChatView({
  client,
  project,
  onProjectMutated,
  onNotify,
}: ChatViewProps): React.ReactElement {
  const [threads, setThreads] = useState<ReadonlyArray<Conversation>>([]);
  const [allInstructions, setAllInstructions] = useState<
    ReadonlyArray<InstructionDispatch>
  >([]);
  const [selectedTarget, setSelectedTarget] = useState<ThreadTarget>({
    scopeType: "project",
    scopeId: null,
    label: "Project General",
  });

  const [messages, setMessages] = useState<ReadonlyArray<ConversationMessage>>(
    [],
  );
  const [threadInstructions, setThreadInstructions] = useState<
    ReadonlyArray<InstructionDispatch>
  >([]);
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(true);
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const error = messagesError ?? threadsError;
  const threadsSeqRef = useRef(0);
  const activeThreadSeqRef = useRef(0);
  const pickerSeqRef = useRef(0);

  const [composerText, setComposerText] = useState("");
  const [composerMode, setComposerMode] = useState<"instruction" | "note">(
    "instruction",
  );
  const [sending, setSending] = useState(false);
  const [busyDispatchId, setBusyDispatchId] = useState<string | null>(null);

  const [showNewThread, setShowNewThread] = useState(false);
  const [newThreadScope, setNewThreadScope] = useState<"task" | "idea">("task");
  const [availableTasks, setAvailableTasks] = useState<ReadonlyArray<Task>>([]);
  const [availableIdeas, setAvailableIdeas] = useState<ReadonlyArray<Idea>>([]);
  const [pickedScopeId, setPickedScopeId] = useState("");

  const hostMode = client.getHostMode();

  const loadThreads = useCallback(async () => {
    const reqId = ++threadsSeqRef.current;
    setLoadingThreads(true);
    setThreadsError(null);
    try {
      const res = await client.callTool<ConversationThreadsResponse>(
        "conversation_read",
        {
          projectId: project.id,
          listThreads: true,
          includeInstructions: true,
          limit: 100,
        },
      );
      if (reqId !== threadsSeqRef.current) return;
      setThreads(res.threads ?? []);
      setAllInstructions(res.instructions ?? []);
    } catch (err: unknown) {
      if (reqId !== threadsSeqRef.current) return;
      setThreadsError(
        err instanceof Error
          ? err.message
          : "Failed to load conversation threads.",
      );
    } finally {
      if (reqId === threadsSeqRef.current) {
        setLoadingThreads(false);
      }
    }
  }, [client, project.id]);

  const loadActiveThread = useCallback(async () => {
    const reqId = ++activeThreadSeqRef.current;
    setLoadingMessages(true);
    setMessagesError(null);
    try {
      const args: Record<string, unknown> = {
        projectId: project.id,
        includeInstructions: true,
        limit: 100,
      };
      if (selectedTarget.conversationId) {
        args.conversationId = selectedTarget.conversationId;
      } else {
        args.scopeType = selectedTarget.scopeType;
        args.scopeId = selectedTarget.scopeId;
      }
      const res = await client.callTool<ConversationReadResponse>(
        "conversation_read",
        args,
      );
      if (reqId !== activeThreadSeqRef.current) return;
      setMessages(res.messages ?? []);
      setThreadInstructions(res.instructions ?? []);
    } catch (err: unknown) {
      if (reqId !== activeThreadSeqRef.current) return;
      setMessagesError(
        err instanceof Error ? err.message : "Failed to load thread messages.",
      );
    } finally {
      if (reqId === activeThreadSeqRef.current) {
        setLoadingMessages(false);
      }
    }
  }, [client, project.id, selectedTarget]);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads, project.projectRevision]);

  useEffect(() => {
    void loadActiveThread();
  }, [loadActiveThread, project.projectRevision]);

  const openNewThreadPicker = async () => {
    setShowNewThread((prev) => !prev);
    if (!showNewThread) {
      const reqId = ++pickerSeqRef.current;
      try {
        const [tasksRes, ideasRes] = await Promise.all([
          client.callTool<TaskSearchResponse>("task_search", {
            projectId: project.id,
            limit: 50,
          }),
          client.callTool<IdeaSearchResponse>("idea_search", {
            projectId: project.id,
            limit: 50,
          }),
        ]);
        if (reqId !== pickerSeqRef.current) return;
        setAvailableTasks(tasksRes.tasks ?? []);
        setAvailableIdeas(ideasRes.ideas ?? []);
      } catch (err: unknown) {
        if (reqId !== pickerSeqRef.current) return;
        onNotify(
          err instanceof Error
            ? err.message
            : "Failed to load tasks/ideas for scoped thread.",
          true,
        );
      }
    }
  };

  const handleSelectNewScopedThread = () => {
    if (!pickedScopeId) return;
    if (newThreadScope === "task") {
      const task = availableTasks.find((t) => t.id === pickedScopeId);
      setSelectedTarget({
        scopeType: "task",
        scopeId: pickedScopeId,
        label: task ? `${task.id}: ${task.title}` : `task: ${pickedScopeId}`,
      });
    } else {
      const idea = availableIdeas.find((i) => i.id === pickedScopeId);
      setSelectedTarget({
        scopeType: "idea",
        scopeId: pickedScopeId,
        label: idea ? `Idea: ${idea.title}` : `idea: ${pickedScopeId}`,
      });
    }
    setShowNewThread(false);
    setPickedScopeId("");
  };

  const dispatchViaHostBridge = async (
    instruction: InstructionDispatch,
    allowResendUnknown: boolean,
  ): Promise<void> => {
    await client.callTool("ui_dispatch_transition", {
      projectId: project.id,
      instructionId: instruction.id,
      state: "sending",
      allowResendUnknown: allowResendUnknown || undefined,
    });

    if (hostMode === "aux_pane" && typeof client.sendMessage === "function") {
      try {
        const hostRes = await client.sendMessage(instruction.content);
        if (hostRes.isError) {
          await client.callTool("ui_dispatch_transition", {
            projectId: project.id,
            instructionId: instruction.id,
            state: "failed",
            error: "Host rejected chat bridge message.",
          });
          onNotify("Host rejected the instruction.", true);
        } else {
          await client.callTool("ui_dispatch_transition", {
            projectId: project.id,
            instructionId: instruction.id,
            state: "delivered",
          });
          onNotify("Instruction delivered to host chat.");
        }
      } catch (err: unknown) {
        await client.callTool("ui_dispatch_transition", {
          projectId: project.id,
          instructionId: instruction.id,
          state: "delivery_unknown",
          error:
            err instanceof Error
              ? err.message
              : "Uncertain transport error during host dispatch.",
        });
        onNotify(
          "Delivery state unknown — verify before resending to avoid duplicates.",
          true,
        );
      }
    } else {
      onNotify(
        allowResendUnknown
          ? "Instruction moved to sending for resend."
          : "Instruction moved to sending.",
      );
    }
  };

  const handleSend = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = composerText.trim();
    if (!trimmed || sending) return;

    const target = selectedTarget;
    setSending(true);
    try {
      let savedInstruction: InstructionDispatch | null = null;
      if (composerMode === "note") {
        await client.callTool("ui_instruction_queue", {
          projectId: project.id,
          conversationId: target.conversationId,
          scopeType: target.scopeType,
          scopeId: target.scopeId,
          taskId: target.scopeType === "task" ? target.scopeId : undefined,
          content: trimmed,
          queueDispatch: false,
        });
        setComposerText("");
        onNotify("Human note posted.");
      } else {
        const queued = await client.callTool<{
          readonly instruction: InstructionDispatch;
        }>("ui_instruction_queue", {
          projectId: project.id,
          conversationId: target.conversationId,
          scopeType: target.scopeType,
          scopeId: target.scopeId,
          taskId: target.scopeType === "task" ? target.scopeId : undefined,
          content: trimmed,
          postHumanMessage: true,
          queueDispatch: true,
        });
        setComposerText("");
        savedInstruction = queued.instruction;
      }

      try {
        if (savedInstruction !== null) {
          if (
            hostMode === "aux_pane" &&
            typeof client.sendMessage === "function"
          ) {
            await dispatchViaHostBridge(savedInstruction, false);
          } else {
            onNotify("Instruction queued.");
          }
        }
        await loadThreads();
        await loadActiveThread();
        await onProjectMutated();
      } catch (postErr: unknown) {
        onNotify(
          `Message saved, but dispatch/refresh failed: ${postErr instanceof Error ? postErr.message : String(postErr)}`,
          true,
        );
      }
    } catch (err: unknown) {
      onNotify(
        err instanceof Error ? err.message : "Failed to send message.",
        true,
      );
    } finally {
      setSending(false);
    }
  };

  const handleResend = async (instruction: InstructionDispatch) => {
    if (busyDispatchId !== null) return;
    setBusyDispatchId(instruction.id);
    try {
      await dispatchViaHostBridge(
        instruction,
        instruction.state === "delivery_unknown",
      );
      await loadThreads();
      await loadActiveThread();
      await onProjectMutated();
    } catch (err: unknown) {
      onNotify(
        err instanceof Error ? err.message : "Failed to resend instruction.",
        true,
      );
    } finally {
      setBusyDispatchId(null);
    }
  };

  const handleMarkAcknowledged = async (instruction: InstructionDispatch) => {
    if (busyDispatchId !== null) return;
    setBusyDispatchId(instruction.id);
    try {
      await client.callTool("ui_dispatch_transition", {
        projectId: project.id,
        instructionId: instruction.id,
        state: "acknowledged",
      });
      onNotify("Instruction marked acknowledged.");
      await loadThreads();
      await loadActiveThread();
      await onProjectMutated();
    } catch (err: unknown) {
      onNotify(
        err instanceof Error
          ? err.message
          : "Failed to mark instruction acknowledged.",
        true,
      );
    } finally {
      setBusyDispatchId(null);
    }
  };

  const generalThread = threads.find(
    (t) => t.scopeType === "project" && t.scopeId === null,
  );
  const scopedThreads = threads.filter(
    (t) => !(t.scopeType === "project" && t.scopeId === null),
  );
  const unresolvedDispatches = allInstructions.filter(
    (d) => d.state === "delivery_unknown" || d.state === "failed",
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {unresolvedDispatches.length > 0 ? (
        <div className="attention-item severity-amber" role="status">
          <strong>
            {unresolvedDispatches.length} instruction(s) need recovery
          </strong>{" "}
          (delivery_unknown / failed). Review below before resending — never
          auto-resent.
        </div>
      ) : null}

      <div className="chat-layout">
        <aside className="glass-panel chat-sidebar" aria-label="Chat threads">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 8,
            }}
          >
            <strong style={{ fontSize: 13 }}>Threads</strong>
            <button type="button" onClick={() => void openNewThreadPicker()}>
              + Scoped
            </button>
          </div>

          {showNewThread ? (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                marginBottom: 10,
                padding: 8,
                borderRadius: "var(--radius-sm)",
                background: "var(--bg-canvas)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <select
                className="field-select"
                aria-label="Scoped thread type"
                value={newThreadScope}
                onChange={(e) => {
                  setNewThreadScope(e.target.value as "task" | "idea");
                  setPickedScopeId("");
                }}
              >
                <option value="task">Task Thread</option>
                <option value="idea">Idea Thread</option>
              </select>
              <select
                className="field-select"
                aria-label="Select target entity"
                value={pickedScopeId}
                onChange={(e) => setPickedScopeId(e.target.value)}
              >
                <option value="">Select {newThreadScope}...</option>
                {newThreadScope === "task"
                  ? availableTasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.id}: {t.title}
                      </option>
                    ))
                  : availableIdeas.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.title}
                      </option>
                    ))}
              </select>
              <button
                type="button"
                className="primary"
                disabled={!pickedScopeId}
                onClick={handleSelectNewScopedThread}
              >
                Open Thread
              </button>
            </div>
          ) : null}

          {loadingThreads ? (
            <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
              Loading threads...
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <button
                type="button"
                className={`thread-item${selectedTarget.scopeType === "project" && selectedTarget.scopeId === null ? " active" : ""}`}
                onClick={() =>
                  setSelectedTarget({
                    conversationId: generalThread?.id,
                    scopeType: "project",
                    scopeId: null,
                    label: "Project General",
                  })
                }
              >
                <span>Project General</span>
                {generalThread ? (
                  <span className="badge mono">
                    {
                      allInstructions.filter(
                        (i) => i.conversationId === generalThread.id,
                      ).length
                    }
                  </span>
                ) : null}
              </button>

              {scopedThreads.map((thread) => {
                const isSelected =
                  selectedTarget.conversationId === thread.id ||
                  (selectedTarget.scopeType === thread.scopeType &&
                    selectedTarget.scopeId === thread.scopeId);
                const alertCount = allInstructions.filter(
                  (i) =>
                    i.conversationId === thread.id &&
                    (i.state === "delivery_unknown" || i.state === "failed"),
                ).length;
                return (
                  <button
                    key={thread.id}
                    type="button"
                    className={`thread-item${isSelected ? " active" : ""}`}
                    onClick={() =>
                      setSelectedTarget({
                        conversationId: thread.id,
                        scopeType: thread.scopeType,
                        scopeId: thread.scopeId,
                        label: threadLabel(thread),
                      })
                    }
                  >
                    <span>{threadLabel(thread)}</span>
                    {alertCount > 0 ? (
                      <span className="badge conflict-badge">{alertCount}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        <div className="chat-main">
          <section className="glass-panel">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                marginBottom: 8,
              }}
            >
              <div>
                <strong style={{ fontSize: 14 }}>{selectedTarget.label}</strong>
                <div
                  className="mono"
                  style={{ fontSize: 11, color: "var(--text-muted)" }}
                >
                  scope: {selectedTarget.scopeType}
                  {selectedTarget.scopeId ? `:${selectedTarget.scopeId}` : ""} ·
                  bridge: {hostMode}
                </div>
              </div>
              <button type="button" onClick={() => void loadActiveThread()}>
                Refresh
              </button>
            </div>

            {error ? (
              <div
                role="alert"
                style={{ color: "var(--accent-red)", marginBottom: 8 }}
              >
                {error}
              </div>
            ) : null}

            <div className="chat-messages" aria-label="Message history">
              {loadingMessages ? (
                <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                  Loading messages...
                </div>
              ) : messages.length === 0 ? (
                <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                  No messages in this thread yet.
                </div>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`chat-message author-${msg.authorType}`}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: 11,
                        color: "var(--text-muted)",
                        marginBottom: 4,
                      }}
                    >
                      <span className="mono">
                        {msg.authorType}:{msg.authorId}
                      </span>
                      <span className="mono">{msg.createdAt}</span>
                    </div>
                    <div style={{ whiteSpace: "pre-wrap", fontSize: 13 }}>
                      {msg.content}
                    </div>
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => void handleSend(e)}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                marginTop: 10,
              }}
            >
              <textarea
                className="field-textarea"
                aria-label="Message or instruction composer"
                placeholder={
                  composerMode === "instruction"
                    ? "Write an instruction to queue for the agent..."
                    : "Post a human note to this thread..."
                }
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                disabled={sending}
              />
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className={`subview-tab${composerMode === "instruction" ? " active" : ""}`}
                    aria-pressed={composerMode === "instruction"}
                    onClick={() => setComposerMode("instruction")}
                  >
                    Queue Instruction
                  </button>
                  <button
                    type="button"
                    className={`subview-tab${composerMode === "note" ? " active" : ""}`}
                    aria-pressed={composerMode === "note"}
                    onClick={() => setComposerMode("note")}
                  >
                    Post Note Only
                  </button>
                </div>
                <button
                  type="submit"
                  className="primary"
                  disabled={sending || !composerText.trim()}
                >
                  {sending
                    ? "Sending..."
                    : composerMode === "instruction"
                      ? "Send Instruction"
                      : "Post Note"}
                </button>
              </div>
            </form>
          </section>

          <section className="glass-panel">
            <h3 style={{ margin: "0 0 8px", fontSize: 13 }}>
              Instruction Dispatches ({threadInstructions.length})
            </h3>
            {threadInstructions.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                No instruction dispatches for this thread.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {threadInstructions.map((dispatch) => {
                  const isBusy = busyDispatchId === dispatch.id;
                  const isUnknown = dispatch.state === "delivery_unknown";
                  const isFailed = dispatch.state === "failed";
                  const isAck = dispatch.state === "acknowledged";
                  return (
                    <article
                      key={dispatch.id}
                      className={`dispatch-card state-${dispatch.state}`}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <span className={`badge dispatch-${dispatch.state}`}>
                          {dispatchBadgeLabel(dispatch.state)}
                        </span>
                        <span
                          className="mono"
                          style={{ fontSize: 11, color: "var(--text-muted)" }}
                        >
                          attempts: {dispatch.attemptCount}
                          {dispatch.acknowledgedBy
                            ? ` · ack by ${dispatch.acknowledgedBy}`
                            : ""}
                        </span>
                      </div>
                      <p style={{ margin: "6px 0", fontSize: 12 }}>
                        {dispatch.content}
                      </p>
                      {dispatch.lastError ? (
                        <div
                          className="mono"
                          style={{
                            fontSize: 11,
                            color: "var(--accent-red)",
                            marginBottom: 6,
                          }}
                        >
                          Error: {dispatch.lastError}
                        </div>
                      ) : null}
                      {isUnknown ? (
                        <div
                          style={{
                            fontSize: 11,
                            color: "var(--accent-amber)",
                            marginBottom: 6,
                          }}
                        >
                          Delivery state is unknown — verify in host chat before
                          resending to avoid duplicate execution.
                        </div>
                      ) : null}
                      {!isAck ? (
                        <div
                          style={{
                            display: "flex",
                            gap: 8,
                            flexWrap: "wrap",
                          }}
                        >
                          {isUnknown ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleResend(dispatch)}
                            >
                              Resend
                            </button>
                          ) : null}
                          {isFailed ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleResend(dispatch)}
                            >
                              Retry
                            </button>
                          ) : null}
                          {dispatch.state === "queued" &&
                          hostMode === "aux_pane" ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleResend(dispatch)}
                            >
                              Dispatch Now
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="primary"
                            disabled={isBusy}
                            onClick={() =>
                              void handleMarkAcknowledged(dispatch)
                            }
                          >
                            Mark Acknowledged
                          </button>
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
