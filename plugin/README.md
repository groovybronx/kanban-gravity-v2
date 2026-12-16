# Kanban Gravity V2

**Kanban Gravity V2** is a local-first Antigravity MCP App plugin for structured task management, Ideas exploration, dynamic 7-theme project memory, append-only timeline auditing, and resumable agent session continuity.

## Features

- **4-Tab MCP App UI (`aux_pane` & `global`):** `Overview | Work (Board & Ideas) | Project Memory | Chat`.
- **Local-First SQLite + FTS5 Storage:** Persisted in Antigravity's `${PLUGIN_DATA}` directory using Node.js built-in `node:sqlite` (`WAL` mode).
- **Strict Human-Agent Trust Boundary:** 25 model-accessible tools + 12 `["app"]`-only privileged UI tools for human approvals, task completion, memory review, and shell actions.
- **Zero Runtime `node_modules`:** Ships self-contained server and UI bundles (`dist/kanban-mcp.mjs`, `dist/kanban-server.mjs`, `dist/ui/index.html`).

## Requirements

- **Node.js `>= 22.13.0`** (required for built-in `node:sqlite`).

## Installation

Install a release archive or local built `plugin/` folder with the Antigravity CLI:

```bash
agy plugin install ./plugin
```

Or install from a release `.zip`:

```bash
agy plugin install https://github.com/groovybronx/kanban-gravity-v2/releases/latest/download/kanban-gravity-v2-v2.0.0.zip
```

## Source Repository

[https://github.com/groovybronx/kanban-gravity-v2](https://github.com/groovybronx/kanban-gravity-v2)
