# Kanban Gravity V2

**Kanban Gravity V2** is a local-first Antigravity MCP App plugin for structured Kanban task management, Ideas exploration, dynamic 7-theme project memory, uncapped timeline auditing, scoped chat, and resumable agent session continuity.

## Features

- **4-Tab MCP App UI (`aux_pane` & `global`):** `Overview | Work (Board & Ideas) | Project Memory | Chat`.
- **Local-First SQLite + FTS5 Storage:** Persisted in Antigravity's `${PLUGIN_DATA}` directory using Node.js built-in `node:sqlite` (`WAL` mode, `BEGIN IMMEDIATE`, `PRAGMA foreign_keys = ON`).
- **Token-Efficient MCP v2 Wire Contract:** Compact TOON output by default for the 25 agent tools, pure JSON for the UI, `ContextSnapshot v2 <= 8 KB` inline, and `detail: "index"` search defaults.
- **Strict Human-Agent Trust Boundary:** 25 model-accessible tools + 13 `["app"]`-only privileged UI tools for human approvals, task completion/reopen, memory governance, column changes, project lifecycle, and shell actions.
- **Zero Runtime `node_modules`:** Ships self-contained server and UI bundles (`dist/kanban-mcp.mjs`, `dist/kanban-server.mjs`, `dist/ui/index.html`).

## Requirements

- **Node.js `>= 22.13.0`** (required for built-in `node:sqlite`).

## Installation

Install from a built local `plugin/` directory or an extracted GitHub release archive:

```bash
agy plugin install ./plugin
agy plugin enable kanban-gravity-v2
```

## Source Repository

[https://github.com/groovybronx/kanban-gravity-v2](https://github.com/groovybronx/kanban-gravity-v2)
