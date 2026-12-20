# Kanban Gravity V2

**A local-first project workspace inside Antigravity, built for humans and AI coding agents.**

When AI agents work across multiple sessions, bare task trackers and ad-hoc markdown notes quickly break down: board state drifts, project rules turn into conflicting notes, decisions get buried in chat logs, and agents risk closing tasks or changing conventions without review.

**Kanban Gravity V2** keeps the **Kanban Board** at the center of your workflow, backed by structured project memory, a separate ideas inbox, a clean activity timeline, and resumable agent sessions.

---

## Five Core Capabilities

1. **Board** — Track active work across customizable columns (`To Do`, `In Progress`, `Review`, `Done`), flag blockers, and manage checklists without status drift.
2. **Ideas** — Capture exploratory thinking and future work in a dedicated inbox without cluttering your board, then promote ideas into tasks when ready.
3. **Dynamic Project Memory** — Maintain structured knowledge across 7 built-in themes (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`, `reference`, `troubleshooting`) with automatic duplicate/conflict detection.
4. **Timeline** — Preserve significant project events and decisions in an uncapped history, free of chat noise.
5. **Session Continuity & Scoped Chat** — Let agents resume interrupted work from validated checkpoints, alongside project-wide or task-specific conversation threads.

---

## Human-Agent Operating Contract

- **Agent autonomy:** Agents read relevant project context, progress tasks up to **Review**, capture ideas, propose memory updates, and save checkpoints.
- **Human control:** You retain exclusive authority over **Done** acceptance, core project rules and contradiction resolution, run approvals, and sensitive local actions.

---

## Installation

**Requirements:** Node.js `>= 22.13.0` and Antigravity (`agy`).

```bash
git clone https://github.com/groovybronx/kanban-gravity-v2.git
cd kanban-gravity-v2
npm ci && npm run build
agy plugin install ./plugin
agy plugin enable kanban-gravity-v2
```

Alternatively, run `npm run install:plugin` (or `npm run install:plugin -- --link` for live development), or install from a GitHub Release `.zip` with `agy plugin install <extracted-dir>`.

---

## Contributing

```bash
npm run typecheck   # TypeScript check
npm run test:fast   # Fast test suite
npm run build       # Build plugin bundle
```

For product requirements, specifications, release history, and development rules, see [PRD.md](./PRD.md), [docs/README.md](./docs/README.md), [CHANGELOG.md](./CHANGELOG.md), and [AGENTS.md](./AGENTS.md).
