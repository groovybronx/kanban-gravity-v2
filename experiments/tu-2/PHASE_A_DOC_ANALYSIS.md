# TU-2 — Phase A-Doc: Antigravity & MCP Documentation Review

**Review Date:** `2026-12-12` *(translated from French to English during `chore/docs-reorg`)*  
**Status:** Targeted documentation review — no runtime tests or application code changes.  
**Target Runtime Scope:** Antigravity IDE hosting the local `stdio` MCP server. Behaviors of the Antigravity App and Python SDK are not assumed identical to the IDE.

---

## 1. Executive Conclusion

Reviewing repository resources, live Antigravity documentation, and the public `google-antigravity/antigravity-sdk-python` repo confirms that **the decisive unknowns for TU-2 concern the actual lifecycle of the `stdio` MCP server inside Antigravity IDE, especially across multiple windows**.

Two important corrections to the prior analysis:

1. **The Python SDK exposes a durable conversation identifier.** `Agent.conversation_id` is assigned by the runtime and can be reused to resume a session. The earlier broad claim that "Antigravity documents no sessionId/conversationId" was overstated. However, this API belongs to the SDK and does not prove that such an identifier is forwarded to an IDE-launched MCP server.
2. **IDE and SDK MCP configurations must be distinguished.** Live docs specify that the SDK receives servers via `mcp_servers=[...]` and does not automatically load `~/.gemini/config/mcp_config.json` or `.agents/mcp_config.json`. Local corpus notes mainly describe IDE/App configuration and must not be extrapolated to the SDK.

**Practical decision:** Keep a short Phase A-Runtime scoped to three useful observations (`R1`–`R3`). Make `R4` conditional: never kill the real Antigravity host process. No further doc research is needed before running those observations.

---

## 2. Sources Reviewed & Hierarchy

### 2.1 Kanban Gravity V2 Repository Resources (Historical Commit `e79b1c2b`)

Local reference corpus added by the Product Owner in commit `e79b1c2b241cf50802ca942f6498baa3fd53a3a5` (since removed from repo root):

- `RESSOURCES/antigravity_guide/SKILL.md`
- `RESSOURCES/antigravity_guide/references/{app,ide,sdk,cli}.md`
- `RESSOURCES/agy-customizations/SKILL.md`
- `RESSOURCES/agy-customizations/docs/mcp_servers.md`
- References for plugin authoring, MCP Apps, and UI navigation.

Every claim must remain attached to its exact surface (IDE, App, CLI, or SDK) and verified against live docs when concerning runtime behavior.

### 2.2 Live Official Antigravity Documentation

- MCP overview: <https://antigravity.google/docs/mcp/>
- MCP — Antigravity IDE: <https://antigravity.google/docs/ide/mcp>
- Getting Started: <https://antigravity.google/docs/getting-started/>
- SDK API reference: <https://antigravity.google/docs/sdk/reference/>
- SDK sessions and context: <https://antigravity.google/docs/sdk/sessions/>
- SDK quickstart: <https://antigravity.google/docs/sdk/quickstart/>

### 2.3 Public Google Repository

- Repository: <https://github.com/google-antigravity/antigravity-sdk-python>
- `google/antigravity/agent.py` (commit `97c5c53d0741c601ea8c2401497cad3b5ee8dc98`)
- SDK architecture & MCP integration references, plus `conversation.py`.

**Scope limit:** This public repo is the Python SDK only — not the source code of Antigravity IDE or its Language Server. It does not document IDE multi-window process sharing.

### 2.4 MCP Specification

- Specification: <https://modelcontextprotocol.io/specification>
- Protocol rules (`initialize`, `clientInfo`, `roots`, `roots/list`, `stdio` transport) define what a client *may* send, not Antigravity-specific values or implementation choices.

---

## 3. Corrected Findings

### A1 — MCP Server Launch & Lifecycle

- **IDE — local `stdio` server (Documented):** Antigravity IDE documents a local command configured in `mcp_config.json`, launched over `stdin`/`stdout`.
- **IDE — configuration (Documented):** Live docs mention global `~/.gemini/config/mcp_config.json` and workspace `.agents/mcp_config.json`.
- **SDK — `stdio` server (Documented separately):** Accepts explicit `McpStdioServer` entries in `LocalAgentConfig(mcp_servers=[...])` and does **not** auto-load user/workspace config files.
- **Sharing/isolation across IDE windows (Undocumented):** No consulted doc guarantees one process per window or one shared process.
- **Closing an IDE window (Undocumented):** UI server-management docs do not specify OS signals or shutdown delay on window close.

### A2 — Window & Workspace Identity

- **Window ID sent to MCP server:** Undocumented.
- **`clientInfo`:** Documented at MCP level; describes software name/version, not a unique window.
- **`roots` capability:** Defined by MCP; whether Antigravity emits it must be verified empirically.
- **Process identity:** Observable at OS level (PID, PPID), though Antigravity's internal process tree cannot be deduced from docs alone.

### A3 — Session / Conversation Identity

- **SDK (Documented):** Exposes `Agent.conversation_id` (and `Conversation.conversation_id`) after startup and at least one exchanged message; one `Agent` instance creates one `Conversation`.
- **IDE → MCP server (Undocumented):** Nothing examined proves the SDK conversation ID or an IDE equivalent is sent in MCP messages, env vars, or CLI args.
- **Consequence:** Do not claim Antigravity has no session ID; state only that **exposing it to an IDE MCP server is undocumented**.

### A4 — Human Identity & Authorization

- **`stdio` transport:** Provides a local process and OS environment — not proof of application-level human identity.
- **Conclusion:** Never assume a signed-in Antigravity UI user is cryptographically authenticated to a local MCP server.

### A5 — Client Disconnect & Disappearance

- **`stdin` EOF:** Signals pipe closure, not whether a window closed, the app quit, or a parent crashed.
- **OS signal & exit code:** `SIGTERM`, EOF, and exit code are distinct observations and must be logged separately.
- **Surviving process:** An MCP server may survive window close if kept alive by a parent or intermediary manager.

### A6 — Consequences for the Lease Model

- Each server instance generates `serverInstanceId` on startup.
- Process identity includes at minimum PID + OS start identity (to guard against PID reuse).
- Keep three concepts distinct: (1) live server process, (2) connected MCP client, (3) authorized lease owner.
- An expired TTL or different `serverInstanceId` does not prove the prior owner is dead; safe recovery requires fencing/CAS plus independent liveness verification (covered in Phase D real).

---

## 4. Minimal Phase A-Runtime Scope (`R1`–`R3`, Conditional `R4`)

Execute against **Antigravity IDE only**, using a disposable diagnostic MCP server (no V1/V2 DB or personal data):

- **R1 — Multi-window topology:** Launch two IDE windows on the same workspace and record PID, PPID, command, start time, and which server instance receives calls from each window.
- **R2 — MCP initialization & `roots`:** Log `initialize` (`clientInfo`, capabilities including `roots`) and separately test `roots/list`. Redact personal paths.
- **R3 — Clean window close & sibling impact:** Close one IDE window while leaving the second open; log `stdin` EOF, OS signals, exit code, surviving PIDs, and sibling responsiveness.
- **R4 — Brutal crash (conditional, out of initial scope):** Never `SIGKILL` the real Antigravity host process. Only test with a disposable parent wrapper if `R1`–`R3` expose an ambiguity changing lease design.

---

## 5. Exit Criteria

Phase A-Runtime completes once `R1` establishes observed IDE topology, `R2` captures actual `initialize`/`roots` behavior, and `R3` records window-close effects on both server and sibling window. No ADR, schema, lease protocol, or product code change is authorized by this doc review alone.

---

## 6. Assumptions No Longer Treated as Given

- "Antigravity has no conversation ID" — **false for Python SDK**; undocumented for IDE MCP exposure.
- "SDK auto-loads global/workspace MCP config" — **contradicted by live SDK docs**.
- "One PID per window" — too simplistic without timeline, process tree, and per-window tool calls.
- "EOF, `SIGTERM`, and process exit are equivalent" — false; distinct observations.
- "Expired TTL proves previous owner is dead" — false without independent check and split-brain protection.
- "Killing the real Antigravity host validates crash handling" — unsafe on user environments.
