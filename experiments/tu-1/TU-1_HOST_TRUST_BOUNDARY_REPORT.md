# TU-1 — Antigravity Host Trust Boundary Assessment Report

> **Date:** `2026-12-15`  
> **Baseline Commit:** `4b5f346` (`main`)  
> **Status:** **Documentation-grounded assessment complete; runtime host probe remains pending for unverified capabilities (`POD-09` stays fail-closed — privileged human operations remain blocked in M3).**  
> **Sources:**
>
> - Official Antigravity MCP App Development reference (`mcp-app-development` built-in skill)
> - Prior empirical `TU-2` Phase A IDE runtime report ([PHASE_A_RUNTIME_REPORT.md](../tu-2/PHASE_A_RUNTIME_REPORT.md))
> - V1 legacy audit ([V2_LEGACY_AUDIT.md](../../docs/legacy/V2_LEGACY_AUDIT.md))

---

## 1. Evidence Classification Rule

Per Gate **G0-A** in [M3_IMPLEMENTATION_PLAN.md](../../docs/milestones/M3_IMPLEMENTATION_PLAN.md), every host capability is explicitly labeled as one of:

- **Confirmed by official documentation**
- **Confirmed experimentally**
- **Assumed but unverified**
- **Unsupported / unavailable**

> **Security Rule:** Network reachability and client-declared UI metadata (`_meta.ui.visibility`) alone do **not** prove human origin or server-side authorization.

---

## 2. Capability Matrix (`TU-1` Items 1–6)

| #     | Capability / Question                                                                                        | Classification                                                                                                                                                                                                                                      | Evidence & Engineering Consequence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| :---- | :----------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **App-only tools (`_meta.ui.visibility: ["app"]`) absent from model catalog and direct model calls blocked** | **Catalog hiding:** Confirmed by official documentation.<br>**Direct/forged model call blocking at host router:** **Assumed but unverified.**                                                                                                       | Official Antigravity MCP App docs state: _"`["app"]` tools are hidden from the model; tools without `"app"` cannot be called by the app."_ However, no isolated disposable runtime test has yet proven whether the Antigravity MCP router rejects a forged/direct model `tools/call` targeting an `["app"]`-only tool name over shared `stdio`. Therefore, `_meta.ui.visibility: ["app"]` **must not** be treated as server-side authentication.                                                                                                                                                     |
| **2** | **Trustworthy server-side caller attribution or host-mediated human confirmation / elicitation**             | **Unsupported / unavailable**                                                                                                                                                                                                                       | `StdioServerTransport` carries zero per-caller identity. Official Antigravity MCP App docs document no host-attested caller-origin `_meta` on `tools/call` and no interactive human `elicitation` channel. `TU-2` Phase A empirically confirmed that incoming MCP requests omit `_meta`, `windowId`, and `conversationId`.                                                                                                                                                                                                                                                                           |
| **3** | **Host-attested session / conversation identity via `_meta` or `getHostContext()`**                          | **Unsupported / unavailable**                                                                                                                                                                                                                       | Official docs enumerate the exact `getHostContext()` fields: `theme`, `styles.variables`, `platform: "web"`, `displayMode: "inline"`, `locale`, `timeZone`, and `containerDimensions.maxHeight`. No `conversationId`, `sessionId`, or actor identity is exposed. `TU-2` Phase A empirically confirmed `_meta` and `roots` (`-31001`) do not carry host session identity.                                                                                                                                                                                                                             |
| **4** | **Loopback IPC (`127.0.0.1`) reachability from UI WebView & out-of-band secret delivery**                    | **CSP declaration syntax:** Confirmed by official documentation.<br>**Actual loopback reachability from WebView:** **Assumed but unverified.**<br>**Out-of-band secret delivery inaccessible to model:** **Assumed but unverified (unsolved gap).** | Default WebView CSP is `default-src 'none'` (blocks `fetch`/WebSocket). Official docs confirm `_meta.ui.csp.connectDomains` accepts bare `http(s)`/`ws(s)` origins with an optional port. However: (a) actual loopback `127.0.0.1` fetch from the iframe has not been empirically probed; and (b) because the UI HTML is served via an MCP `ui://` resource (`resources/read`), embedding a secret in the HTML is unsafe if the model can invoke `resources/read`. Without an out-of-band secret delivery mechanism inaccessible to model callers, loopback IPC does **not** establish human origin. |
| **5** | **`notifications/resources/updated` delivery for live UI updates**                                           | **Assumed but unverified**                                                                                                                                                                                                                          | Official docs document host-to-app notifications (`ontoolinput`, `ontoolresult`, `ontoolcancelled`, `onhostcontextchanged`) and do not document forwarding MCP `notifications/resources/updated` to the WebView iframe. Live UI synchronization must not depend on it (plan for `projectRevision` polling / focus refresh).                                                                                                                                                                                                                                                                          |
| **6** | **`ui/message(target: "new")` reliably returning `conversationId` across UI modes**                          | **`aux_pane` / `inline` mode:** Confirmed by official documentation (runtime verification pending).<br>**`global` sidebar mode:** **Unsupported / unavailable.**                                                                                    | Official docs confirm `app.sendMessage()` with `_meta: {"com.google.antigravity/message": {"target": "new"}}` starts a background conversation in the same project and returns `conversationId` in the same `_meta` key, **but explicitly state**: _"A global view has no conversation, so `message` and `updateModelContext` are absent there."_                                                                                                                                                                                                                                                    |

---

## 3. Resulting Gate G0-B (`POD-09`) Security Posture for Milestone M3

Because **no trustworthy human authorization channel** (neither experimentally proven host-router isolation nor an out-of-band authenticated localhost IPC secret delivery path) has been established:

1. **`POD-09` remains `Pending PO decision` (blocked on disposable host runtime probe) for enabling privileged human operations.**
2. **Fail-Closed M3 Enforcement (Unconditional):**
   - `AuthorizationService` MUST enforce all server-side domain guards unconditionally on every mutating service call (never trusting caller-supplied `actorType`, role, permission, or `_meta.ui.visibility`).
   - Model-accessible paths MUST unconditionally deny:
     - approval, rejection, or deprecation of governed memory or `approved` entries;
     - approval of an `ExecutionRun`;
     - transitioning a `Task` into a `done`-role column;
     - hard-deleting protected entities;
     - shell execution (`actionRunner`) or project/workflow administration.
   - **Privileged human operations remain disabled/blocked over untrusted channels in M3** until a disposable Antigravity host probe empirically validates either (a) host-enforced isolation **together with** trusted human confirmation of each specific privileged action, or (b) a full out-of-band authenticated localhost IPC channel meeting the architecture requirements, and `POD-09` is formally approved. Host isolation alone proves only that model calls are blocked; it does not prove that a person authorized the action, so it is never sufficient on its own.
3. **Zero Impact on Non-Privileged M3 Workstreams:**
   - Schema & storage (PR M3-1), session lifecycle & D5-backed recovery (PR M3-2), context transparency (PR M3-3), freshness & read-only `GitService` (PR M3-4), and fail-closed `AuthorizationService` (PR M3-4) proceed cleanly without enabling any unverified privileged channel.
