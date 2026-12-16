# Kanban Gravity V2 — Dynamic Project Memory Specification

> **Maturity Status (`2026-12-16`):** `Specification Complete: Yes` | `Product Owner Approved: Yes` (`POD-04`, `POD-06`, `POD-07`, `POD-13` Approved in [V2_PRODUCT_OWNER_DECISIONS.md](../governance/V2_PRODUCT_OWNER_DECISIONS.md)) | `Technically Validated: M2 Verified` (`ADR-05` 7-theme FTS5 benchmark baseline recorded; numerical threshold ratification pending) | **Implementation Status: V2.0 Implemented (`M2` Merged)**  
> **Companion Product Document:** [PRD.md](../../PRD.md) (§3.4)  
> **Role of This Document:** Defines **Dynamic Project Memory** as a first-class domain of Kanban Gravity V2—continuously maintained by AI agents through theme-specific schemas, explicit provenance, reliability tiers, duplicate/contradiction guards, and layered FTS5 retrieval.

---

## 1. Memory Architecture Overview

V1 split durable project knowledge across flat `Decision` records (`proposed | approved | rejected | superseded`) and unreviewed `Note` cards (`pinned: true`), with zero schema validation, zero field-level history, and no duplicate or contradiction controls.

V2 unifies durable project knowledge under **`MemoryEntry`** backed by a **`MemoryThemeSchema`** registry, **`MemoryRevision`** immutable history, **`MemoryConflict`** tracking, **`EntityLink`** relationships, and incremental SQLite **FTS5** indexing (`fts_memory`).

### 1.1 Built-in Initial Themes (Extensible Registry)

Themes are stored in `memory_theme_schemas` and resolved at runtime via Zod validators. The following 7 built-in themes form the initial catalog—projects may register additional custom themes or evolve schema versions without altering SQL DDL:

| Theme ID          | Purpose                                                      | Canonical Key Fields      | Structured Payload Schema (`v1`)                                                                      | Default Governance Policy                        |
| :---------------- | :----------------------------------------------------------- | :------------------------ | :---------------------------------------------------------------------------------------------------- | :----------------------------------------------- |
| `architecture`    | Structural design & component boundaries                     | `component`, `area`       | `{ component, decision, alternativesConsidered[], tradeoffs[], constraints[], affectedPaths[] }`      | **Approval Required**                            |
| `domain_rule`     | Business invariants & domain logic rules                     | `domain`, `ruleName`      | `{ domain, ruleName, ruleStatement, invariants[], exceptions[], examples[] }`                         | **Approval Required**                            |
| `convention`      | Coding standards, naming, workflows                          | `area`, `topic`           | `{ area, topic, standard, rationale, enforcementHint? }`                                              | **Approval Required**                            |
| `requirement`     | Functional/non-functional product requirements               | `capability`, `scope`     | `{ capability, scope, goal, acceptanceCriteria[], nonGoals[], priority }`                             | **Approval Required**                            |
| `constraint`      | Technical, security, legal, or runtime limits                | `kind`, `subject`         | `{ kind: "technical"\|"security"\|"compliance"\|"runtime", subject, statement, impact, workaround? }` | **Approval Required**                            |
| `reference`       | Verified factual notes, API/system facts (absorbs V1 `Note`) | `topic`, `system`         | `{ topic, system?, summary, keyFacts[], references[] }`                                               | **Verify with Evidence** (human review optional) |
| `troubleshooting` | Root causes, failure modes, and fixes                        | `symptomKey`, `component` | `{ symptomKey, component, symptom, rootCause, resolution, prevention, affectedPaths[] }`              | **Verify with Evidence** (human review optional) |

### 1.2 Schema Validation & Schema Evolution

- **Validation:** Every `memory_propose` and `memory_mutate` call parses `payload` against the active Zod schema registered for `(themeId, schemaVersion)`. Invalid or incomplete structures fail loudly with `INVALID_MEMORY_SCHEMA` and field-level Zod diagnostics.
- **Schema Versioning & Non-Destructive Evolution:**
  - Each `MemoryEntry` persists `themeId` and `schemaVersion` alongside `payloadJson`.
  - When a theme evolves (`v1 → v2`, e.g., adding `enforcementHint` to `convention`), historical `v1` entries remain readable via `v1` upcasters (pure TypeScript normalizers `upcastPayload(themeId, fromVer, toVer, payload)`).
  - Historical `MemoryRevision` rows **never** mutate their stored `payloadJson` or `schemaVersion`, guaranteeing exact historical fidelity.
  - Adding a new custom theme (`MemoryThemeSchema`) requires only inserting a schema definition row (`projectId, themeId, schemaVersion = 1, jsonSchema, ...`); no database migration is needed.

### 1.3 Memory Relationships

- **`supersededById` (Lineage DAG):** Replaced entries link forward to their replacement (`status = "superseded"`). Cycle detection (adapted from V1 `getDecisionGraphChain`) prevents cycles (`A → B → A`).
- **`EntityLink` (Canonical Direction: Derived Entity → Source / Authority):**
  - `Idea → MemoryEntry`: `derived_from` (when an Idea is created from a Memory entry; `relates_to` or `evidences` for lateral exploration links).
  - `Task → Idea`: `derived_from` (set on `idea_promote`).
  - `Task → MemoryEntry`: `implements` (implementing a rule/architecture/requirement; `derived_from` or `evidences` where applicable).
  - `MemoryEntry → MemoryEntry`: `depends_on`, `refines`, `relates_to`.
  - A single `MemoryEntry` can be referenced by **multiple Tasks and Ideas** (`M:N`), and links survive archival and restoration untouched (permanent deletion of a Task cleans up dangling `EntityLink` rows atomically via transaction + `AFTER DELETE` trigger).
- **Critical Separation Rule:** Creating a `Task` or `Idea` from a `MemoryEntry` creates an `EntityLink` and **never converts, deletes, archives, or strips provenance/revision history from** the `MemoryEntry`. Creating from Memory references immutable knowledge; promoting an `Idea` transitions the `Idea`'s own state to `promoted` while keeping the Idea intact.

---

## 2. Information Reliability & Governance Matrix

V2 separates **Lifecycle Status** (`proposed | active | deprecated | superseded | rejected`) from **Reliability Level** (`observed | verified | approved`) and **Human Approval Metadata** (`approvedBy`, `approvedAt`). The redundant boolean `humanVerified` is **removed** from V2: human validation is represented canonically by `reliability = "approved"` paired with invariant `(reliability = 'approved') <=> (approvedBy IS NOT NULL AND approvedAt IS NOT NULL)`.

| Reliability Tier | Meaning                                                                                                                                            | Authority in Context Assembly                                                                                                                                                  | How Achieved                                                                                                                                    |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| **`observed`**   | Fact or candidate rule discovered from code, logs, or conversation. Must carry provenance.                                                         | **Low / Advisory:** Excluded from authoritative rules unless explicitly queried (`includeObserved: true`) or awaiting review.                                                  | Default when an agent discovers something without corroborating checks/evidence, or proposes on a governed theme.                               |
| **`verified`**   | Fact corroborated by concrete evidence (verified file paths, passing test/command output, verified Git commit, or multiple corroborating sources). | **Operational:** Injected for operational themes (`reference`, `troubleshooting`) with `[verified]` badge; still non-authoritative for governed rule changes until `approved`. | Agent attaches concrete `provenance` evidence (`evidencePaths[]`, `commitSha`, `verifiedCheck`) on operational themes, or human marks verified. |
| **`approved`**   | Explicitly validated by a human reviewer (`approvedBy` & `approvedAt` non-null).                                                                   | **Authoritative:** Highest priority in `project_get_context`; treated as binding project truth.                                                                                | Human review only (`ui_memory_review` → `approve`). Agents can **never** set `reliability = "approved"`.                                        |

### Permitted vs. Forbidden (`status × reliability`) Combinations

| `status` \ `reliability` | `observed`                                                                               | `verified`                                                                     | `approved`                                                                                                       |
| :----------------------- | :--------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------- |
| **`proposed`**           | **Permitted** (new unverified or governed proposal)                                      | **Permitted** (governed proposal backed by evidence, awaiting human `approve`) | **Forbidden** (`proposed` cannot already be `approved`)                                                          |
| **`active`**             | **Permitted** (only if operational theme or migrated V1 `Note`; non-authoritative badge) | **Permitted** (operational theme w/ evidence; autonomous agent activation)     | **Permitted** (governed or promoted operational entry w/ `approvedBy` + `approvedAt`)                            |
| **`deprecated`**         | **Permitted** (deprecated prior to verification)                                         | **Permitted** (deprecated operational entry)                                   | **Permitted** (formerly `approved` entry deprecated via human approval; retains `approvedBy`/`approvedAt` audit) |
| **`superseded`**         | **Forbidden** (cannot supersede an unapproved proposal—reject instead)                   | **Permitted** (operational entry replaced by newer verified fact)              | **Permitted** (approved decision superseded by newer human-approved replacement)                                 |
| **`rejected`**           | **Permitted** (rejected proposal with `observed` provenance)                             | **Permitted** (evidence-backed proposal rejected on product/arch grounds)      | **Forbidden** (an `approved` entry is superseded/deprecated, never retroactively flagged `rejected`)             |

### Governance Policy by Theme & Operation

- **Governed Themes (`architecture`, `domain_rule`, `convention`, `requirement`, `constraint`):**
  - New entry (`memory_propose`) → starts `status: "proposed"`, `reliability: "observed"` (or `"verified"` if evidence attached), `approvedBy: null`, `approvedAt: null`. Cannot become `active` + `approved` without human approval.
  - **Enrichment** (appending `alternativesConsidered`, `examples`, `affectedPaths`, or `provenance` without altering normative fields `decision`/`ruleStatement`/`standard`/`statement`/`goal`) → allowed autonomously on `active` entries **only if non-contradictory**, preserving `reliability` (`"approved"` stays `"approved"` with original `approvedBy`/`approvedAt`; never silently downgraded to `"verified"`) and recording a new `MemoryRevision` surfaced in the Attention digest.
  - **Correction / Deprecation / Superseding** of a governed or `approved` entry → **Approval Required.** An agent must **never** silently overwrite an `approved` entry; instead `memory_mutate` stages a `proposed` correction/replacement linked to the `approved` entry and surfaces it to the human.
- **Operational Themes (`reference`, `troubleshooting`):**
  - Agents may create and enrich entries autonomously into `status: "active"` with `reliability: "verified"` when concrete provenance (`evidencePaths` or `commitSha` or `runId`) is supplied; without concrete evidence they stay `observed` (`active` or `proposed` tagged `unverified`). Correcting/deprecating an **`approved`** operational entry still requires human approval.

---

## 3. Information Lifecycle & Operations

```mermaid
flowchart TD
    Discover["Agent Discovers Information"] --> Search["1. Search FTS5 + Canonical Key"]
    Search --> Match{"2. Existing Entry Found?"}

    Match -- "No" --> Create["Create Entry (memory_propose)"]
    Match -- "Yes: Compatible Detail" --> Enrich["Enrich Entry (memory_mutate: enrich)"]
    Match -- "Yes: Inaccurate Detail" --> CheckAuth{"Is Entry Approved or Governed?"}
    Match -- "Yes: Conflicting Claim" --> Conflict["Create MemoryConflict + Propose Resolution"]

    CheckAuth -- "Yes" --> ProposeChange["Propose Correction / Superseding Entry"]
    CheckAuth -- "No (Operational / Unapproved)" --> Correct["Direct Correction + MemoryRevision"]

    Create --> Validate["Validate Theme Zod Schema + Duplicate/Conflict Check"]
    Enrich --> Validate
    Correct --> Validate
    ProposeChange --> Validate

    Validate --> Govern{"Theme Requires Approval?"}
    Govern -- "Yes" --> Proposed["Status: proposed / Pending Human Review"]
    Govern -- "No (Verified Operational)" --> Active["Status: active / Verified"]

    Proposed --> HumanReview{"Human Decision (ui_memory_review)"}
    HumanReview -- "Approve" --> Approved["Status: active / Approved"]
    HumanReview -- "Reject" --> Rejected["Status: rejected"]
    Conflict --> HumanResolve{"Human Resolves Conflict"}
    HumanResolve -- "Supersede Older" --> Superseded["Old Entry: superseded → New: approved"]

    classDef agent fill:#0f172a,stroke:#38bdf8,color:#f8fafc
    classDef gate fill:#312e81,stroke:#a78bfa,color:#f8fafc
    classDef ok fill:#064e3b,stroke:#34d399,color:#f8fafc
    classDef warn fill:#78350f,stroke:#fbbf24,color:#f8fafc
    class Discover,Search,Create,Enrich,Correct,ProposeChange,Validate agent
    class Match,CheckAuth,Govern,HumanReview,HumanResolve gate
    class Active,Approved,Superseded ok
    class Conflict,Proposed,Rejected warn
```

### Explicit Lifecycle Operations

1. **`Create` (`memory_propose`):** Mandatory pre-check via `memory_query` in agent instructions + server-side duplicate & contradiction check before insert.
2. **`Enrich` (`memory_mutate(op: "enrich")`):** Merges additive fields (`keyFacts`, `affectedPaths`, `examples`, `alternativesConsidered`, `references`, `tags`, additional provenance) into an existing entry and appends a `MemoryRevision`. Never drops existing array elements.
3. **`Correct` (`memory_mutate(op: "correct")`):** Updates inaccurate fields with a mandatory `changeReason` and `provenance`. On `approved` or governed entries, creates a `proposed` revision/replacement instead of mutating authoritative state directly.
4. **`Deprecate` (`memory_mutate(op: "deprecate")`):** Marks obsolete entries (`status: "deprecated"`, optional `supersededById`) with `changeReason`. On `approved` entries, creates a deprecation proposal requiring human confirmation.
5. **`Restore` (`memory_mutate(op: "restore", targetRevision?)`):** Re-activates a `deprecated` or `rejected` entry—or restores a historical revision's payload—by appending a **new forward `MemoryRevision`** copying the target payload (preserving immutable history). Restoring governed/`approved` entries requires human approval (`ui_memory_review`).
6. **`Propose Change` (`memory_propose` with `replacesEntryId`):** Explicitly links a new `proposed` entry as an intended successor to an existing `approved` entry.
7. **`Resolve Contradiction` (`ui_memory_review(op: "resolve_conflict")`):** Human picks winner (`supersede_a`, `supersede_b`, `merge`, or `dismiss_false_positive`), updating `MemoryConflict` and `TimelineEvent`.

### Deterministic 9-Operation Transition Matrix (Unified Across Agent, Service, UI & Migration)

| Operation                 | Tool / Origin                                                              | Theme / Scope Precondition                                                   | Caller Rule                                                                                              | Resulting `status` & `reliability`                                                                                                                                            | Revision / Conflict / Timeline Side Effect                                                                                                                                  | Reject / Error Condition                                                                                        |
| :------------------------ | :------------------------------------------------------------------------- | :--------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| **1. `create`**           | `memory_propose` / V1 Migrator                                             | Valid theme Zod schema; no open exact `canonicalKey` duplicate               | Agent or Human                                                                                           | Governed: `proposed` + (`observed` \| `verified`)<br>Operational: `active` + `verified` (w/ evidence) or `observed`                                                           | Inserts `MemoryRevision` rev 1 (`create`), updates `fts_memory`, creates `MemoryConflict` if Layer 3/4 overlaps, emits `TimelineEvent`                                      | `INVALID_MEMORY_SCHEMA`, `DUPLICATE_OR_CONFLICT_DETECTED`                                                       |
| **2. `enrich`**           | `memory_mutate(op: "enrich")`                                              | Target entry is `active` (or `proposed`); patch touches additive fields only | Agent or Human                                                                                           | Operational: `observed → verified` (if evidence added); `approved` stays `approved` (normative fields locked)                                                                 | Appends `MemoryRevision` (`enrich`), merges arrays non-destructively, updates `fts_memory`                                                                                  | `MEMORY_NOT_FOUND`, `APPROVAL_REQUIRED` (if modifying normative fields), `VERSION_CONFLICT`                     |
| **3. `correct`**          | `memory_mutate(op: "correct")`                                             | Mandatory non-empty `changeReason` & `provenance`                            | Operational unapproved: Agent/Human<br>Governed or `approved`: Human directly, or Agent stages proposal  | Operational unapproved: keeps `active` (`verified` \| `observed`)<br>Governed/`approved` by Agent: leaves target unchanged & creates `proposed` successor (`replacesEntryId`) | Appends `MemoryRevision` (`correct` or staged proposal), updates `fts_memory`, emits `TimelineEvent(MemoryCorrected \| MemoryCorrectionProposed)`                           | `VERSION_CONFLICT`, `INVALID_MEMORY_SCHEMA`, `APPROVAL_REQUIRED` (if Agent attempts direct `approved` mutation) |
| **4. `approve`**          | `ui_memory_review(action: "approve")` / V1 Migrator (`decisions.approved`) | Target is `proposed` or `active` unapproved                                  | **Human UI only** (`POD-09` / `TU-1` gate)                                                               | `active` + `approved` (`approvedBy` & `approvedAt` non-null); if `replacesEntryId` set, promotes successor & transitions predecessor via `supersede`                          | Appends `MemoryRevision` (`approve`), emits `TimelineEvent(MemoryApproved)`                                                                                                 | `FORBIDDEN_APPROVAL_REQUIRED` (any agent call), `INVALID_STATE` (`rejected` \| `superseded`)                    |
| **5. `reject`**           | `ui_memory_review(action: "reject")` / V1 Migrator (`decisions.rejected`)  | Target is `proposed`                                                         | **Human UI only**                                                                                        | `rejected` + retains `observed` \| `verified` (never `approved`)                                                                                                              | Appends `MemoryRevision` (`reject` w/ rationale), excludes from active retrieval, emits `TimelineEvent(MemoryRejected)`                                                     | `FORBIDDEN_APPROVAL_REQUIRED`, `INVALID_STATE` (if already `active`/`approved`)                                 |
| **6. `deprecate`**        | `memory_mutate(op: "deprecate")` or `ui_memory_review`                     | Entry is `active`                                                            | Operational unapproved: Agent/Human<br>Governed or `approved`: **Human UI only** (Agent stages proposal) | `deprecated` + keeps historical `reliability` (`approved` if previously approved)                                                                                             | Appends `MemoryRevision` (`deprecate`), removes from active context unless explicitly requested, emits `TimelineEvent(MemoryDeprecated)`                                    | `APPROVAL_REQUIRED` (agent on governed/`approved`), `INVALID_STATE`                                             |
| **7. `supersede`**        | `ui_memory_review` (on approved `replacesEntryId`) / V1 Migrator           | New entry is `active`, cycle check (`isReachable`) passes                    | **Human UI only** for `approved`/governed; Agent allowed only on unapproved operational                  | Old entry → `superseded` (`supersededById = newId`); new entry → `active` + `approved` (or `verified`)                                                                        | Appends `MemoryRevision` (`supersede`) on predecessor, validates DAG acyclicity, emits `TimelineEvent(MemorySuperseded)`                                                    | `CYCLE_DETECTED`, `APPROVAL_REQUIRED`, `INVALID_STATE`                                                          |
| **8. `restore`**          | `memory_mutate(op: "restore", targetRevision?)` / `ui_memory_review`       | Target is `deprecated` \| `rejected` (or restoring earlier rev on `active`)  | Operational unapproved: Agent/Human<br>Governed or `approved`: **Human UI only**                         | Operational: `active` + (`observed` \| `verified`)<br>Governed/`approved`: `active` + `approved` (if human-approved)                                                          | Appends a **new forward `MemoryRevision`** (`restore`) copying `targetRevision` payload (never deletes intermediate revisions), updates `fts_memory`, emits `TimelineEvent` | `APPROVAL_REQUIRED`, `REVISION_NOT_FOUND`                                                                       |
| **9. `resolve_conflict`** | `ui_memory_review(action: "resolve_conflict")`                             | `MemoryConflict.status = "open"`                                             | **Human UI only**                                                                                        | `MemoryConflict → resolved \| dismissed`; winner `approved`, loser `superseded` or `deprecated` (per resolution: `supersede_a                                                 | supersede_b                                                                                                                                                                 | merge                                                                                                           | dismiss_false_positive`) | Appends `MemoryRevision`s on modified entries, resolves conflict record, emits `TimelineEvent(MemoryConflictResolved)` | `FORBIDDEN_APPROVAL_REQUIRED`, `CONFLICT_NOT_FOUND` |

### Agent Behavior Across 8 Information Scenarios

| Scenario                      | Required Agent Action                                                                                                | Server Enforcement & Persistence Outcome                                                                                                      |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| **New information**           | Search first (`memory_query`), then `memory_propose` with theme payload & provenance.                                | Validates Zod schema, runs 4-layer duplicate/conflict check; governed → `proposed`/`observed`, operational w/ evidence → `active`/`verified`. |
| **Duplicate information**     | Compare candidate returned by `memory_query` / Layer 1–2; call `memory_mutate(op: "enrich")` instead of duplicating. | Merges additive fields & provenance into existing entry + appends `MemoryRevision`; blocks exact `canonicalKey` collision.                    |
| **Contradictory information** | Never overwrite silently; submit `memory_propose` (or `replacesEntryId`) referencing conflict context.               | Layer 3/4 creates `MemoryConflict(status: "open")`; old entry stays untouched until human `ui_memory_review`.                                 |
| **Outdated information**      | Call `memory_mutate(op: "deprecate")` (or `memory_propose(replacesEntryId)`).                                        | Operational unapproved → `deprecated` + rev; `approved`/governed → staged proposal awaiting human confirmation.                               |
| **Incorrect information**     | Call `memory_mutate(op: "correct")` with `changeReason` and provenance.                                              | Operational unapproved → updated + rev; `approved`/governed → pending correction proposal (original `approved` entry stays intact).           |
| **Proposed correction**       | Surfacing pending correction (`pendingRevision` / replacement entry) with diff & rationale.                          | Appears in UI **Project Memory → Review & Conflicts** queue; does not alter authoritative context until approved.                             |
| **Rejected correction**       | Human rejects via `ui_memory_review`; agent inspects rejection rationale before retrying.                            | Proposal marked `rejected` (preserved in audit/revision history); original `approved` entry remains active and unaltered.                     |
| **Revision restoration**      | Request `memory_mutate(op: "restore", targetRevision)` (or human restores via UI).                                   | Appends a **new forward `MemoryRevision`** (never deletes intermediate revisions); requires human approval for governed/`approved` entries.   |

---

## 4. Provenance & Immutable Version History

Every `MemoryEntry` preserves:

- `id` (stable), `projectId`, `themeId`, `schemaVersion`, `canonicalKey`, `title`, `payloadJson`
- `status`, `reliability` (`observed | verified | approved`), `approvedBy`, `approvedAt`
- `createdBy`, `updatedBy`, `createdAt`, `updatedAt`, `currentRevision`
- **`MemoryRevision` rows** preserving `previousPayloadJson`, `nextPayloadJson`, `changeType`, `changeReason`, `actorType`, `actorId`, and `provenanceJson` (`sourceType`, `sourceId`, `taskId?`, `sessionId?`, `runId?`, `commitSha?`, `evidencePaths[]`, `excerpt?`).

**Explicit Exclusion Rule:** Complete conversation transcripts are **never** stored in `MemoryEntry` or `MemoryRevision`. Memory stores distilled, schema-validated knowledge plus short `excerpt`s (max 500 chars) and reference IDs (`conversationId` / `messageId`) pointing back to `conversations`/`messages`.

---

## 5. Layered Duplicate & Contradiction Detection

Never assume similar wording implies identical semantics, nor that contradictory assertions share identical phrasing. V2 uses a **4-layer pipeline** during `memory_propose` and `memory_mutate`:

1. **Layer 1 — Canonical Keys & Structural Matching (Deterministic):**
   - Compute `canonicalKey` from the theme's `canonicalKeyFields` (e.g., `architecture:sqlite-storage`, `convention:typescript-strictness`, `constraint:node-version`).
   - Exact `canonicalKey` collision with an `active`/`proposed` entry blocks silent creation: returns `DUPLICATE_OR_CONFLICT_DETECTED` with existing entry details so the agent chooses `enrich`, `correct`, or `replacesEntryId`.
2. **Layer 2 — Lexical FTS5 Search (`fts_memory`):**
   - Tokenize `title`, structured `payload` text, `tags`, and `affectedPaths`, and query `fts_memory` (`bm25`) scoped to `(projectId, themeId)`.
   - Top matches above a normalized score threshold are returned as `duplicateCandidates` (for `create`) or `relatedEntries`.
3. **Layer 3 — Theme-Specific Validation & Conflict Rules:**
   - Check structural overlap on `affectedPaths[]` + `component` / `domain` / `kind`:
     - Example (`constraint`): Two entries with `kind = "runtime"` and `subject = "node-version"` asserting different minimum versions → auto-creates a `MemoryConflict(conflictType: "semantic_contradiction")`.
     - Example (`architecture`): Two `active` entries for the same `component` with distinct `decision` strings without `replacesEntryId` → creates `MemoryConflict` (`status: "open"`).
4. **Layer 4 — Optional Agent/Semantic Comparison:**
   - When Layers 1–3 surface candidate entries (`relatedEntries`), the server returns their summaries to the calling agent so the agent can evaluate semantic equivalence or conflict before confirming `forceCreate` or invoking `memory_mutate(enrich | correct)`—and uncertain collisions are logged in `MemoryConflict` for human resolution in the **Project Memory → Review & Conflicts** queue.

---

## 6. Layered Retrieval Architecture (`FTS5 First`)

Agents must **never** dump the full project memory at session start. V2 implements **3-tier progressive retrieval** backed by SQLite FTS5 (`bm25`) and structured SQL indexes (zero external vector database):

1. **Tier 1 — Index & Summaries (`memory_query(detail: "index")` / `project_get_context`):**
   - Returns compact headers only (`id`, `themeId`, `canonicalKey`, `title`, `status`, `reliability`, `tags`, `currentRevision`, `oneLineSummary`, `openConflictCount`).
2. **Tier 2 — Relevant Structured Entries (`memory_query(detail: "entry")`):**
   - Fetches full `payloadJson` + latest `provenance` only for entries matching filters:
     - `themes[]`, `status[]`, `reliability[]` (`approved`, `verified`, `observed`)
     - `query` (SQLite FTS5 `bm25` across `title`, `payload_text`, `tags`, `affected_paths`)
     - `taskId` (boosts entries linked via `EntityLink` or sharing tags/`affectedPaths` with `task.linkedFiles`)
     - `component` / `affectedPath` / `canonicalKey`
     - `limit` (default `15`, max `50`) and `tokenBudget` enforcement.
3. **Tier 3 — Full Historical Revisions (`memory_query(includeRevisions: true, entryId)`):**
   - Loaded strictly on demand when inspecting why a rule changed or auditing provenance.

---

## 7. Dynamic Maintenance Cycle by Agents & Error Recovery

1. **Discover:** Agent uncovers a design choice, rule, constraint, or troubleshooting lesson during execution.
2. **Classify Theme:** Agent calls `memory_list_themes` (cached per session) to select the matching `themeId` and schema.
3. **Retrieve Related:** Agent calls `memory_query({ theme, query, affectedPath, detail: "index" })`.
4. **Compare:** Agent checks whether existing entries cover, partially cover, or contradict the new finding.
5. **Select Operation:** Choose `memory_mutate(enrich)` (additive), `memory_mutate(correct)` (fix), `memory_propose` (new), or `memory_propose(replacesEntryId)` (supersede proposal).
6. **Schema Validate:** Server validates against `MemoryThemeSchema` Zod definition.
7. **Attach Provenance:** Record `sessionId`, `runId`, `taskId`, `commitSha`, `evidencePaths[]`, and `changeReason`.
8. **Preserve Revision:** Server atomically inserts `MemoryRevision` inside `BEGIN IMMEDIATE` before updating `memory_entries`.
9. **Update FTS5 Index:** Server updates `fts_memory` inside the same SQLite transaction.
10. **Record Timeline Event:** Server emits `TimelineEvent` (`MemoryProposed`, `MemoryEnriched`, `MemoryCorrected`, `MemoryConflictDetected`) when significant.

**Failure & Retry Handling:**

- Validation errors (`INVALID_MEMORY_SCHEMA`), duplicate collisions (`DUPLICATE_OR_CONFLICT_DETECTED`), and permission rejections (`APPROVAL_REQUIRED`) roll back the SQLite transaction completely and return structured error payloads (`candidates[]`, `zodIssues[]`) so the agent can retry cleanly without corrupting memory or leaving orphaned revisions.
- Transient `SQLITE_BUSY` errors retry with bounded jitter or fail loudly without silent fallback; `idempotencyKey` prevents duplicate creations on MCP client retries.
