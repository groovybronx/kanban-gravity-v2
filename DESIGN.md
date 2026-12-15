# Kanban Gravity V2 — Visual Design System (`DESIGN.md`)

> **Status:** Approved Visual Baseline (`2026-12-15` — validated via interactive pre-M6 prototype)  
> **Target Stack:** React 19 Webview UI (Antigravity MCP App — `ADR-11`)  
> **Visual Direction:** Atmospheric Dark-Glass Telemetry (Midnight Slate + Subtle Ambient Blue/Teal/Indigo Glows + High-Precision Semantic Accents)

---

## 1. Visual Philosophy & Principles

1. **Calm, High-Density Precision:** Built for narrow-to-wide IDE side panes and full-width workspace tabs. Information is scannable at a glance without heavy drop shadows or noisy chrome.
2. **Atmospheric Depth, Not Flat Black:** The canvas uses a deep obsidian/midnight slate base (`#0B0E14`) enriched with subtle radial ambient gradients (deep cobalt, muted teal, soft indigo) so elevated surfaces feel crisp and layered.
3. **Strict Semantic Color Discipline:** Color carries meaning—never decoration. Every badge, left-accent border, and pill maps deterministically to a V2 domain state (`reliability`, `status`, `attention`, `workflow role`, or `delivery state`).
4. **Tabular Monospace for Telemetry:** All counts, IDs, WIP ratios, Git refs, timestamps, and tokens use `font-variant-numeric: tabular-nums` in a monospace face so columns and rows align cleanly.
5. **Dual-Width Responsiveness:** Every primary view (`Overview`, `Work`, `Project Memory`, `Chat`) adapts gracefully from a compact Antigravity side pane (`~420px–560px`) to a full desktop webview (`1280px+`).

---

## 2. Color Tokens & Atmospheric Surfaces

```css
:root {
  /* === Canvas & Ambient Atmosphere === */
  --bg-canvas: #0b0e14;
  --bg-canvas-elevated: #0f1420;
  --bg-ambient-radial:
    radial-gradient(
      620px 380px at 88% 12%,
      rgba(20, 184, 166, 0.14),
      transparent 70%
    ),
    radial-gradient(
      560px 360px at 14% 18%,
      rgba(59, 130, 246, 0.13),
      transparent 72%
    ),
    radial-gradient(
      680px 440px at 50% 82%,
      rgba(99, 102, 241, 0.08),
      transparent 75%
    );

  /* === Translucent Glass Surfaces === */
  --surface-card: rgba(18, 24, 38, 0.72);
  --surface-card-hover: rgba(24, 32, 52, 0.86);
  --surface-panel: rgba(15, 20, 32, 0.82);
  --surface-control: rgba(17, 23, 36, 0.78);
  --surface-chart: linear-gradient(
    125deg,
    rgba(24, 42, 74, 0.55) 0%,
    rgba(16, 36, 48, 0.45) 55%,
    rgba(13, 68, 66, 0.42) 100%
  );
  --surface-row: rgba(22, 27, 46, 0.62);
  --surface-row-hover: rgba(30, 37, 62, 0.78);
  --surface-modal: #111622;

  /* === Hairline Borders === */
  --border-subtle: rgba(148, 163, 184, 0.14);
  --border-default: rgba(148, 163, 184, 0.22);
  --border-strong: rgba(148, 163, 184, 0.34);
  --border-focus: rgba(79, 139, 255, 0.65);

  /* === Typography Colors === */
  --text-primary: #f1f5f9;
  --text-secondary: #cbd5e1;
  --text-muted: #94a3b8;
  --text-dim: #64748b;

  /* === Semantic Palette === */
  /* Blue: Active navigation, interactive focus, primary actions */
  --accent-blue: #4f8bff;
  --accent-blue-solid: #3b82f6;
  --accent-blue-bg: rgba(59, 130, 246, 0.14);
  --accent-blue-border: rgba(79, 139, 255, 0.42);

  /* Teal: Healthy, Approved, Verified, Done */
  --accent-teal: #2dd4bf;
  --accent-teal-solid: #14b8a6;
  --accent-teal-bg: rgba(45, 212, 191, 0.12);
  --accent-teal-border: rgba(45, 212, 191, 0.34);

  /* Amber: Proposed, Awaiting Review, Warning, Exploring */
  --accent-amber: #f59e0b;
  --accent-amber-soft: #fbbf24;
  --accent-amber-bg: rgba(245, 158, 11, 0.13);
  --accent-amber-border: rgba(245, 158, 11, 0.36);

  /* Coral/Red: Blocked, Contradiction, Error, Destructive, Delivery Unknown */
  --accent-red: #f87171;
  --accent-red-solid: #ef4444;
  --accent-red-bg: rgba(239, 68, 68, 0.14);
  --accent-red-border: rgba(248, 113, 113, 0.38);

  /* Indigo/Violet: Agent runs, checkpoints, secondary meta tags */
  --accent-indigo: #818cf8;
  --accent-indigo-soft: #a78bfa;
  --accent-indigo-bg: rgba(129, 140, 248, 0.14);
  --accent-indigo-border: rgba(129, 140, 248, 0.36);
}
```

### Antigravity Host Integration Note (`ADR-11`)

- The plugin defaults to this dark-glass theme, matching Antigravity's dark host chrome.
- When running inside the MCP App webview, all surfaces remain self-contained via CSS custom properties so host theme changes or future light-mode overrides only require swapping the `:root` token set without touching component styles.

---

## 3. Typography & Spacing Scale

### Font Families

- **UI Sans:** `'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`
- **Telemetry Mono:** `'JetBrains Mono', 'SF Mono', ui-monospace, SFMono-Regular, Menlo, monospace`

### Type Scale

| Role               | Size     | Weight | Line Height | Font Family | Color Token                       |
| :----------------- | :------- | :----- | :---------- | :---------- | :-------------------------------- |
| Header Title       | `16px`   | `600`  | `1.3`       | UI Sans     | `--text-primary`                  |
| Section Heading    | `13px`   | `600`  | `1.35`      | UI Sans     | `--text-primary`                  |
| Card Title         | `13px`   | `600`  | `1.35`      | UI Sans     | `--text-primary`                  |
| Body / Description | `12px`   | `400`  | `1.45`      | UI Sans     | `--text-muted`                    |
| Tab / Nav Label    | `12.5px` | `500`  | `1.2`       | UI Sans     | `--text-muted` / `--text-primary` |
| Metric / Pill Mono | `11px`   | `600`  | `1.2`       | Mono        | Semantic accent                   |
| Micro Meta / ID    | `10.5px` | `500`  | `1.2`       | Mono        | `--text-dim`                      |

### Radii & Spacing

- **Spacing Unit:** `4px` base (`4 / 8 / 12 / 16 / 20 / 24px`).
- **Radii:**
  - Panels & Charts: `12px`
  - Cards & Rows: `10px`
  - Controls / Inputs / Icon Buttons: `8px`
  - Status Chips / Code Badges: `6px`
  - Filter Pills: `9999px` (full pill)

---

## 4. V2 Domain Semantic Mapping

Every V2 concept maps to a single, predictable visual token:

| V2 Domain Concept      | State / Value                                            | Accent Token      | Visual Treatment                                |
| :--------------------- | :------------------------------------------------------- | :---------------- | :---------------------------------------------- |
| **Workflow Role**      | `backlog`                                                | `--text-muted`    | Neutral slate dot & subtle border               |
|                        | `active`                                                 | `--accent-blue`   | Blue dot, blue lane accent                      |
|                        | `review`                                                 | `--accent-amber`  | Amber dot, amber review pill                    |
|                        | `done`                                                   | `--accent-teal`   | Teal dot, emerald completion bar                |
| **Memory Reliability** | `approved`                                               | `--accent-teal`   | Teal pill (`Approved`) + check icon             |
|                        | `verified`                                               | `--accent-blue`   | Blue pill (`Verified`) + evidence count         |
|                        | `observed`                                               | `--accent-amber`  | Amber pill (`Observed`)                         |
| **Attention Queue**    | Proposed memory / Awaiting review                        | `--accent-amber`  | `3px` solid amber left-accent card              |
|                        | Blocked task / Memory contradiction / `delivery_unknown` | `--accent-red`    | `3px` solid coral left-accent card              |
|                        | Active agent run / checkpoint                            | `--accent-indigo` | `3px` solid indigo left-accent card             |
| **Idea Status**        | `captured`                                               | `--text-muted`    | Neutral pill                                    |
|                        | `exploring`                                              | `--accent-indigo` | Indigo pill                                     |
|                        | `promoted`                                               | `--accent-teal`   | Teal pill + linked task count                   |
|                        | `archived`                                               | `--text-dim`      | Dimmed outline pill                             |
| **Chat Dispatch**      | `delivered` / `acknowledged`                             | `--accent-teal`   | Teal mono chip                                  |
|                        | `pending`                                                | `--accent-amber`  | Amber mono chip                                 |
|                        | `delivery_unknown` / `failed`                            | `--accent-red`    | Coral mono chip + `Resend` / `Mark Ack` buttons |

---

## 5. Signature Component Patterns

### 5.1 Shell Header & 4-Tab Navigation (`POD-01`)

- **Top Row:** Project title + active Git branch/workspace subtitle on the left; compact `30px` glass icon buttons on the right (`Pane View`, `Cmd+K` Search, `+ New` Quick Capture).
- **Context Selector Bar:** Full-width glass dropdown for active Project / Workspace selector + compact supervision mode selector on the right.
- **Underline Tab Bar:** 4 primary tabs (`Overview`, `Work`, `Project Memory`, `Chat`) with inline monospace counters. Active tab displays `#F1F5F9` text and a `2px` glowing `--accent-blue` bottom indicator.

### 5.2 Left-Accent Attention & Alert Cards

- Rounded `10px` glass card with a `3px` solid semantic left border (`amber`, `red`, or `indigo`).
- Header row: bold title on the left, tinted monospace pill on the right (e.g., `BLOCKED`, `CONTRADICTION`, `PROPOSED`, `delivery_unknown`).
- Body row: concise 1–2 line muted description + optional inline action buttons.

### 5.3 Telemetry / Progress Strip

- Translucent blue-to-teal gradient container (`--surface-chart`) with `1px` subtle border.
- Displays clean vertical progress bars by workflow role (`backlog`, `active`, `review`, `done`) with a minimal dot legend below.

### 5.4 Filter Pill Bar & Compact Data Rows

- Horizontal pill toggles (`All`, `Milestones`, `Human`, `Agent`, or 7 Memory themes) where the active pill uses `--accent-blue-bg` + `--accent-blue-border`.
- Compact `10px` glass rows (`--surface-row`) with left-aligned monospace ID/tag chips, primary title, and right-aligned semantic status badges.

### 5.5 Slide-Over Detail Drawer (Task / Idea / Memory)

- Anchored right-side panel (`480px` wide on desktop, full-screen sheet on narrow panes) with backdrop blur.
- Tabbed header:
  - **Task / Idea Drawer:** `Details` | `Links & Git` | `History & Agent`
  - **Memory Inspector:** `Structured Payload` | `Revision Diffs`

### 5.6 Column Deletion & Reassignment Modal (`POD-02`)

- Triggered from a column header action (`Delete Column`) or Workflow Settings.
- Clearly distinguishes:
  - **Active tasks count** (mandatory `reassignToColumnId` selector; confirm button disabled until a destination column is chosen).
  - **Archived tasks count** (guided fallback reassignment preserving `legacyColumnTitle` / `legacyColumnRole`).
- Uses a coral/red left-accent summary banner inside the modal so destructive intent and FK data-safety guarantees are unmistakable.
