# TU-3: Cross-Platform Workspace Picker Report

> **Date:** `2026-12-15`  
> **Host Environment:** `darwin` (macOS, French locale) · `Node v26.14.0`  
> **Harness:** [tu3_picker_probe.mjs](./tu3_picker_probe.mjs)  
> **Verdict:** **`PASS_DARWIN_VERIFIED_LINUX_WIN32_CONTRACT` (`5/5 PASS`)** — M6 `TU-3` gate satisfied with explicit platform limits recorded below.

---

## 1. Native Host Picker Capability Check

- Verified against [TU-1_HOST_TRUST_BOUNDARY_REPORT.md](../tu-1/TU-1_HOST_TRUST_BOUNDARY_REPORT.md) (`antigravity-client v1.0.0`) and the Antigravity MCP App specification:
  - The host exposes `elicitation: { form: {}, url: {} }` and App lifecycle callbacks (`ontoolinput`, `ontoolresult`, `ontoolcancelled`, `onhostcontextchanged`), but **does not expose a native OS directory-picker RPC**.
  - **Conclusion:** `ui_pick_workspace` (`visibility: ["app"]`) must invoke platform-specific OS adapters with deterministic headless/manual fallback in the React 19 UI.

---

## 2. Empirical Probe Results (`5/5 PASS`)

Command: `node experiments/tu-3/tu3_picker_probe.mjs`

| Check ID | Scope | Status | Observed Evidence |
| :--- | :--- | :--- | :--- |
| **`T1_DARWIN_OSASCRIPT_OK`** | macOS `osascript` execution & POSIX path return | **PASS** | `exitCode: 0`, `parsedPath: "/tmp"`, `stderr: ""` |
| **`T2_DARWIN_CANCEL_LOCALE_SAFE`** | Locale-independent AppleScript cancel detection | **PASS** | `stderr: "0:17: execution error: Annulé par l’utilisateur. (-128)"` → `{ supported: true, cancelled: true, fallbackRequired: false, path: null }` |
| **`T3_SERVER_PATH_VALIDATION`** | Server-side directory existence & type checks | **PASS** | Valid dir → `valid: true`; file → `PATH_NOT_DIRECTORY`; missing → `PATH_NOT_FOUND` |
| **`T4_HEADLESS_AND_MISSING_TOOL_FALLBACK`** | CI, SSH, Linux no-`DISPLAY`, and `ENOENT` fallback | **PASS** | All four cases deterministically return `headless: true` / `{ fallbackRequired: true, path: null, reason }` |
| **`T5_LINUX_WIN32_CONTRACT_MOCKED`** | Linux (`exit 1`) & Windows (`exit 0`, empty stdout) cancel parsing | **PASS** *(mocked)* | Both deterministically map to `{ supported: true, cancelled: true, path: null }` |

### Key Empirical Finding

- **Never match English `"User canceled"` on macOS `stderr`:** On non-English macOS systems (observed here in French: `Annulé par l’utilisateur. (-128)`), string matching fails. Matching the AppleScript error code `(-128)` works deterministically across all locales.

---

## 3. Target `ui_pick_workspace` Contract for M6

### Response Shape

```ts
interface WorkspacePickResult {
  supported: boolean;
  cancelled: boolean;
  fallbackRequired: boolean;
  path: string | null;
  reason: string | null;
}
```

### Platform Adapter Matrix & Verification Status

| Platform | Primary Command | Cancel Signal | Verification Status |
| :--- | :--- | :--- | :--- |
| **`darwin`** | `osascript -e 'POSIX path of (choose folder with prompt "Select Workspace")'` | Non-zero exit + `stderr` contains `(-128)` | **Empirically verified (`2026-12-15`)** |
| **`linux`** | `zenity --file-selection --directory` (fallback `kdialog --getexistingdirectory`) | Exit code `1` with empty `stdout` | **Contract-verified / mocked** *(not executed on a Linux desktop host)* |
| **`win32`** | `powershell -NoProfile -Command "...FolderBrowserDialog..."` | Exit code `0` with empty `stdout` | **Contract-verified / mocked** *(not executed on a Windows host)* |
| **Headless / SSH / CI / `ENOENT`** | None (short-circuited before spawn or on `ENOENT`) | N/A | **Empirically verified (`2026-12-15`)** → `{ fallbackRequired: true, path: null, reason }` |

### UI & Server Guarantees

1. **Never throw on cancellation:** User cancel returns `{ supported: true, cancelled: true, fallbackRequired: false, path: null, reason: null }`.
2. **Always validate server-side:** Both native-picked paths and manually entered fallback paths pass through `validateWorkspaceDirectory()` (`fs.statSync(resolved).isDirectory()`) before persisting `workspacePath` on a `Project`.
3. **Graceful UI fallback:** When `fallbackRequired: true`, the M6 React 19 modal displays the `reason` chip and focuses a validated manual workspace path input field.
