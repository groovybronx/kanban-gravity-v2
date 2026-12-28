# End-to-End Task Lifecycle Example

Concrete sequence of MCP tool calls demonstrating **Playbook B (Plan-First)** + **Playbook C (Tracked Execution)** + **Playbook E (Memory Enrichment)** + **Playbook F (Scoped Chat)** for a realistic feature request.

> Replace `prj_...`, `KBNVT-5`, `mem_...`, `chk_...`, `sess_...`, `run_...`, and `<conversation-uuid>` with authoritative values returned by your server responses.

---

## 1. Orient & Discover Authoritative Columns (`project_open`)

```json
{
  "projectId": "prj_example"
}
```

Confirm `columns` (`col_todo` → `backlog`, `col_in_progress` → `active`, `col_review` → `review`, `col_done` → `done`) and inspect `attention.attentionInstructions`.

---

## 2. Create a Complete Task in `backlog` (`task_create`)

Include `description`, `acceptanceCriteria`, `priority`, `tags`, ordered `checklist`, and governing `linkedMemoryIds`:

```json
{
  "projectId": "prj_example",
  "columnId": "col_todo",
  "title": "Add test page displaying current time",
  "description": "Add a zero-dependency Node.js HTTP server (`src/timeServer.ts`) serving an HTML test page on `/` and JSON snapshot on `/api/time`, with unit/HTTP tests in `test/timeServer.test.ts`.",
  "acceptanceCriteria": "HTML page renders server time + live client clock on `/`, `/api/time` returns `{ iso, formatted, timezone }`, `npm run time-page` starts the server, and `npm test` passes.",
  "priority": "medium",
  "tags": ["http", "time-page", "test"],
  "checklist": [
    "Confirm design choices (runtime, port, UI language) with user",
    "Implement src/timeServer.ts with strict TypeScript types and zero external deps",
    "Add unit and HTTP tests in test/timeServer.test.ts",
    "Add time-page script in package.json and document command in README.md",
    "Verify tests pass, link Git files, enrich reference memory, and hand off to review"
  ],
  "linkedMemoryIds": ["mem_arch_runtime", "mem_conv_strict_ts"]
}
```

---

## 3. Post Proposed Plan & Open Questions in Task Chat (`conversation_post`)

Present the same concise plan in your reply to the user and **wait for confirmation** when the request has design choices or ambiguity:

```json
{
  "projectId": "prj_example",
  "scopeType": "task",
  "scopeId": "KBNVT-5",
  "content": "Proposed plan:\n- Zero-dependency `node:http` server (`src/timeServer.ts`) on port 3000 (`--port` / `PORT` override)\n- `/` renders HTML with live client clock; `/api/time` returns JSON `{ iso, formatted, timezone }`\n- Unit + HTTP tests in `test/timeServer.test.ts`\n\nOpen questions:\n1. HTML page text in English or French?\n2. Do you want a live ticking clock or a static server snapshot only?"
}
```

---

## 4. Start Tracked Session (`session_start`) After Confirmation

Always pass `taskId` so `run` is non-null:

```json
{
  "projectId": "prj_example",
  "taskId": "KBNVT-5",
  "agentIdentity": "agent:<conversation-uuid>",
  "externalConversationId": "<conversation-uuid>"
}
```

Verify `run !== null`, check `freshness` (`valid | stale | unverified`), and acknowledge any `pendingInstructions` immediately via `instruction_acknowledge`.

---

## 5. Move Task to `active` (`task_move`)

```json
{
  "projectId": "prj_example",
  "taskId": "KBNVT-5",
  "targetColumnId": "col_in_progress"
}
```

Verify returned `stageRole === "active"`.

---

## 6. Toggle Checklist Items Incrementally (`task_update`)

Check off steps as they complete (never wait until the end or leave items unchecked before `review`):

```json
{
  "projectId": "prj_example",
  "taskId": "KBNVT-5",
  "toggleChecklistItemIds": ["chk_1", "chk_2"]
}
```

---

## 7. Record Verified Git State & Files (`task_link_git`)

```json
{
  "projectId": "prj_example",
  "taskId": "KBNVT-5",
  "files": [
    "src/timeServer.ts",
    "test/timeServer.test.ts",
    "package.json",
    "README.md"
  ]
}
```

---

## 8. Enrich Operational Memory (`memory_mutate`)

When adding a new command, endpoint, or verified fact to an existing operational `reference` entry:

```json
{
  "projectId": "prj_example",
  "entryId": "mem_ref_commands",
  "op": "enrich",
  "changeReason": "Document new npm run time-page command and /api/time endpoint",
  "payloadPatch": {
    "keyFacts": [
      "npm run time-page starts src/timeServer.ts on http://127.0.0.1:3000",
      "GET /api/time returns JSON { iso, formatted, timezone }"
    ]
  },
  "provenance": {
    "sourceType": "task",
    "sourceId": "KBNVT-5",
    "taskId": "KBNVT-5",
    "evidencePaths": ["package.json", "src/timeServer.ts"]
  }
}
```

---

## 9. Persist Resumable Checkpoint (`session_checkpoint`)

```json
{
  "projectId": "prj_example",
  "sessionId": "sess_example",
  "runId": "run_example",
  "taskId": "KBNVT-5",
  "objective": "Add zero-dependency HTTP time test page",
  "currentState": "Implementation complete; npm test passed (15/15)",
  "completedWork": [
    "Implemented src/timeServer.ts",
    "Added unit and HTTP integration tests in test/timeServer.test.ts",
    "Added time-page script in package.json and updated README.md"
  ],
  "decisions": [
    {
      "summary": "Used built-in node:http to preserve zero runtime dependencies",
      "memoryEntryId": "mem_arch_runtime"
    }
  ],
  "assumptions": [],
  "blockers": [],
  "memoryRefs": [
    { "entryId": "mem_arch_runtime", "revisionNumber": 2 },
    { "entryId": "mem_conv_strict_ts", "revisionNumber": 2 }
  ],
  "touchedFiles": [
    "src/timeServer.ts",
    "test/timeServer.test.ts",
    "package.json",
    "README.md"
  ],
  "staleIfPaths": [
    { "path": "src/timeServer.ts" },
    { "path": "test/timeServer.test.ts" },
    { "path": "package.json" }
  ],
  "nextAction": "Human reviews KBNVT-5 and approves run in Kanban UI."
}
```

---

## 10. Post Delivery Summary in Task Chat (`conversation_post`)

```json
{
  "projectId": "prj_example",
  "scopeType": "task",
  "scopeId": "KBNVT-5",
  "content": "Ready for review:\n- Added `src/timeServer.ts`, `test/timeServer.test.ts`, `package.json` (`npm run time-page`), and `README.md` docs.\n- Verified: `npm test` (15/15 passed).\n- Run locally: `npm run time-page` then open `http://127.0.0.1:3000` (JSON at `/api/time`)."
}
```

---

## 11. Move Task to `review` Explicitly (`task_move`)

`session_end` **never** moves columns — always call `task_move` first:

```json
{
  "projectId": "prj_example",
  "taskId": "KBNVT-5",
  "targetColumnId": "col_review"
}
```

Verify returned `stageRole === "review"`.

---

## 12. Finalize Run (`session_end`)

```json
{
  "projectId": "prj_example",
  "sessionId": "sess_example",
  "runId": "run_example",
  "outcome": "awaiting_review",
  "summary": "Added zero-dependency HTTP time test page, tests, script, and README docs. All 15 tests pass. KBNVT-5 moved to review.",
  "nextAction": "Human reviews KBNVT-5 in Overview -> Attention Queue or Task Detail -> History & Agent.",
  "touchedFiles": [
    "src/timeServer.ts",
    "test/timeServer.test.ts",
    "package.json",
    "README.md"
  ]
}
```
