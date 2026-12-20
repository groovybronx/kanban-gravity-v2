# Audit Complet — Kanban Gravity V2

> **Date :** 2026-12-18 (`archived into repository: 2026-12-20`)  
> **Branche auditée :** `docs/roadmap-mcp-ssot` (basée sur `develop` `4c0469e`, avec 9 fichiers doc modifiés/non commités en local ; `main` est à `714466c`, soit **13 commits en retard** sur `develop`)  
> **Méthodologie :** Audit strictement en **2 phases** — (1) analyse aveugle du code source (`src/`, `plugin/`, `scripts/`, `tests/`) assistée par **Graph-It-Live v1.21.3**, puis (2) confrontation systématique avec `PRD.md`, `DESIGN.md`, `ROADMAP.md`, `docs/specs/**` et `docs/governance/**`.

---

## 1. Synthèse Exécutive & État de Santé Global

| Dimension | Note | Verdict |
| :--- | :---: | :--- |
| **Architecture & Fondations SQLite** | **8.5 / 10** | Très solide (WAL, `BEGIN IMMEDIATE`, retries bornés, FTS5, migrations checksumées, 0 SQLi). Deux bugs silencieux en SQL/triggers à corriger en P0. |
| **Hygiène TypeScript & Tests** | **9 / 10** | Exemplaire : **0 `any`**, **0 `@ts-ignore`**, **0 `TODO`**, **0 `eslint-disable`** sur 32 726 lignes ; `typecheck` vert, **34/34 fichiers (198/198 tests)** verts en 4,7 s, seulement 6 dépendances runtime. |
| **Sécurité & Frontière Humain/Agent** | **7 / 10** | Frontière MCP (`25` model / `12` `["app"]`-only) et `ActionRunnerService` bien verrouillés, mais **`AuthorizationService` n'est câblé que sur 2/10 opérations privilégiées au niveau service**, `callerOrigin` est spoofable en audit et `memory_mutate(restore)` a une brèche sur les thèmes opérationnels rejetés. |
| **Frontend React 19 & Accessibilité** | **6 / 10** | Couverture fonctionnelle riche (4 onglets complets, zéro XSS), mais dette UX/a11y significative : focus-trap cassé dans `ModalDialog`, modals imbriqués en collision, classes CSS indéfinies, race conditions sans `seqRef`, duplication de types (`domainTypes.ts`), et erreurs réseau avalées silencieusement. |
| **Conformité PRD & Sync Doc** | **8 / 10** | Respect fidèle de la vision PRD et des 5 capacités cœur (Single Stage Authority, 4 onglets, 7 thèmes mémoire, 37 outils MCP, TOON/JSON). Des dérives concrètes existent néanmoins (plafond 8 KB contourné par `session_start`, `idempotencyKey` ignoré, `ROADMAP.md` et `V2_TARGET_ARCHITECTURE.md §6` en retard sur `KBG-35` et `V2.0.1 Lot 2`). |

**Verdict global : Projet sain, mature et bien conçu sur le fond (~7.8/10), mais arrivé à un palier où la vélocité des lots successifs (`V2.0.1` + `KBG-33/34/35`) a introduit des régressions silencieuses ciblées et une dette de modularité.** Aucun défaut architectural rédhibitoire ; une passe de stabilisation P0/P1 suffira à sécuriser une release V2.0.1 / V2.1 très propre.

---

## 2. Évolution du Projet & Hygiène Git

- **Trajectoire claire et disciplinée :** 52 commits structurés de `M1` à `M6` (`V2.0` sur `main` à `714466c`), suivis de 13 commits sur `develop` couvrant `V2.0.1 Lot 1` (hardening backend), `Lot 2` (TOON/JSON & ContextSnapshot v2 `<= 8 KB`), `Lot 3` (UI Board/Ideas), `KBG-33` (EntityLinks), `KBG-34` (multi-task run chaining), `KBG-35` (Autonomous Agent Bridge & hooks), et le split CI (`quick`/`full`/`docs`/`release`).
- **Points d'attention Git & Release :**
  - **Décalage `main` vs `develop` :** `main` n'inclut aucun des correctifs `V2.0.1` ni `KBG-33..35` (13 commits d'écart) et **aucun tag Git (`v2.0.0`, etc.)** n'est présent localement.
  - **Accumulation de branches obsolètes :** > 30 branches locales et > 40 branches distantes (`feat/m1-*`..`feat/m6-*`, `fix/*`, `docs/*`) non purgées après merge.
  - **Handoff Chronicle ouvert :** un reçu actif (`78c7b5e5_1797582713`) signale des modifications doc non commitées sur `docs/roadmap-mcp-ssot` (confirmé par `git status`).
  - **Avertissement Vitest 3 :** `environmentMatchGlobs` est déprécié dans [vitest.config.ts](../../vitest.config.ts) (migrer vers `test.projects`).

---

## 3. Cartographie Architecturale (Graph-It-Live v1.21.3)

`graph-it scan` a indexé **134/134 fichiers** (87 dans `src/`, 38 dans `tests/`, 6 dans `experiments/`, 2 dans `scripts/`), **433 arêtes d'imports**, **0 import hors workspace**.

### 3.1 Couches & Cycles d'Imports

- **Macro-architecture propre :** `graph-it architecture --level units` rapporte **0 cycle inter-unités** et **0 arête ascendante** (`tests -> src`, `src/server -> src/shared`, `src/ui -> src/shared`). Les 6 arêtes `ui -> server` proviennent exclusivement des tests d'intégration (`tests/ui/`), jamais du bundle `src/ui/`.
- **UI sans cycle :** `graph-it path src/ui/main.tsx` confirme `circularDependencies: []`.
- **[Medium] 4 cycles circulaires internes dans `src/server/mcp/` via le barrel `src/server/index.ts` :** détectés par `graph-it path src/server/mcp/cli.ts`. [src/server/index.ts](../../src/server/index.ts) concentre 45 imports sortants et ré-exporte les modules MCP tandis que [src/server/mcp/runtime.ts](../../src/server/mcp/runtime.ts) importe depuis `../index.ts` :
  - `registerModelTools.ts -> runtime.ts -> src/server/index.ts -> registerModelTools.ts`
  - `runtime.ts -> src/server/index.ts -> registerUiTools.ts -> runtime.ts`
  - `runtime.ts -> src/server/index.ts -> registerUiTools.ts -> toolHelpers.ts -> runtime.ts`
  - `createMcpServer.ts -> registerModelTools.ts -> runtime.ts -> src/server/index.ts -> createMcpServer.ts`

### 3.2 Hotspots de Complexité ("God Files")

Sur 32 726 lignes dans `src/`, 6 fichiers dépassent les 1 000 lignes et concentrent l'essentiel du risque de régression :

| Fichier | Lignes | Diagnostic |
| :--- | :---: | :--- |
| [registerModelTools.ts](../../src/server/mcp/registerModelTools.ts) | 1 806 | 25 outils inline + projections + logique de filtrage `timeline_query` qui devrait vivre dans `TimelineService`. |
| [MemoryService.ts](../../src/server/services/MemoryService.ts) | 1 736 | `mutate()` (665 L) et `review()` (580 L) dupliquent le boilerplate révision/timeline et exécutent du SQL brut hors repository. |
| [SessionService.ts](../../src/server/services/SessionService.ts) | 1 519 | Cycle de vie complet session/run/checkpoint/recovery/approval dans une seule classe. |
| [TaskDetailDrawer.tsx](../../src/ui/components/TaskDetailDrawer.tsx) | 1 111 | Formulaire, checklist, liens Git, exécution shell, checkpoint, timeline et approbation de run dans un seul composant. |
| [WorkView.tsx](../../src/ui/components/WorkView.tsx) | 1 101 | Board DnD, listes/archives, idées, modales et drawers sans extraction ni mémoïsation des cartes. |
| [base.css](../../src/ui/styles/base.css) | 1 092 | Feuille de style unique avec plusieurs classes manquantes par rapport aux composants TSX. |

### 3.3 Code Mort Confirmé (`graph-it tool scan_dead_code` + vérification manuelle)

Sur 44 exports signalés (majoritairement des alias de types publics dans `src/shared/schemas/*`), **4 éléments de code mort réel** sont confirmés (0 appelant dans `src/` et `tests/`) :

- `captureCurrentProcessIdentity` ([processIdentity.ts:416-420](../../src/server/runtime/processIdentity.ts#L416-L420))
- `getLatestPayloadFromRevisions` ([MemoryRepository.ts:728-733](../../src/server/storage/repositories/MemoryRepository.ts#L728-L733))
- `UnsupportedEntityTypeError` + code `"UNSUPPORTED_ENTITY_TYPE"` ([errors.ts:12,129-137](../../src/shared/errors.ts#L129-L137)) — vestige M1.
- Branche `win32` inaccessible dans `spawnBoundedShell` ([ActionRunnerService.ts:517-522](../../src/server/services/ActionRunnerService.ts#L517-L522)), bloquée en amont aux lignes 396-401.
- **Doublon d'erreurs :** `InvalidMemoryStateError` et `InvalidStateError` ([errors.ts:230-240](../../src/shared/errors.ts#L230-L240)) émettent toutes deux `"INVALID_STATE"`.

---

## 4. Audit Pur du Code — Findings Priorisés

### 4.1 Critiques (P0 — Bugs actifs ou failles d'accessibilité/intégrité)

1. **[Critique] Détection de dérive tâche (`task_column_changed`) cassée dans `CheckpointFreshnessService`**  
   - **Preuve :** [CheckpointFreshnessService.ts:305-323](../../src/server/services/CheckpointFreshnessService.ts#L305-L323) requête `event_type = 'task_moved'`, alors que [TaskService.ts:621](../../src/server/services/TaskService.ts#L621) enregistre `'TaskMoved'` et `'TaskReopened'`.
   - **Impact :** Lors d'un `session_start` ([registerModelTools.ts:1492](../../src/server/mcp/registerModelTools.ts#L1492)), la détection de fraîcheur d'un checkpoint via la timeline **ne se déclenche jamais** si la tâche a changé de colonne entre deux sessions.
2. **[Critique] `ModalDialog` : `disableEscape` dans les deps de `useEffect` casse le focus-trap**  
   - **Preuve :** [ModalDialog.tsx:81-151](../../src/ui/components/ModalDialog.tsx#L81-L151).
   - **Impact :** À chaque soumission (`submitting`/`busy` passe de `false` à `true`), le cleanup libère `inert`, rend le focus à l'opener puis le ré-accapare sur le 1er élément tout en perdant définitivement `openerRef.current`.
3. **[Critique] Collision focus-trap & `Escape` sur modals imbriqués (`IncompleteChecklistModal` dans `TaskDetailDrawer`)**  
   - **Preuve :** [TaskDetailDrawer.tsx:1099-1108](../../src/ui/components/TaskDetailDrawer.tsx#L1099-L1108) + [ModalDialog.tsx:99-140](../../src/ui/components/ModalDialog.tsx#L99-L140).
   - **Impact :** Les deux portails écoutent `keydown` en phase capture ; `TaskDetailDrawer` s'exécute en premier, ramène `Tab` hors de la modale de confirmation et ferme le drawer parent sur `Escape`.

### 4.2 Élevés (P1 — Fiabilité, sécurité, contrats, UX)

1. **[High] Triggers de la migration `0005` référençant des colonnes inexistantes**  
   - **Preuve :** [0005_m6_project_revision.ts:121-137](../../src/server/storage/migrations/0005_m6_project_revision.ts#L121-L137) vs [0003_m3_session_continuity.ts:68-70,146](../../src/server/storage/migrations/0003_m3_session_continuity.ts#L68-L70).
   - **Impact :** `failure_reason` (au lieu de `error`/`blocker_reason`/`interruption_reason`) et `staleness_reasons` (au lieu de `staleness_reasons_json`) sont acceptés silencieusement par SQLite dans `AFTER UPDATE OF ...`, mais n'incrémentent jamais `projects.project_revision` lors de ces mises à jour (l'UI peut rater des rafraîchissements).
2. **[High] `AuthorizationService` sous-utilisé au niveau service (2/10 opérations privilégiées)**  
   - **Preuve :** [AuthorizationService.ts:29-67](../../src/server/services/AuthorizationService.ts#L29-L67), [TaskService.ts:746-825](../../src/server/services/TaskService.ts#L746-L825), [ProjectService.ts:240,286](../../src/server/services/ProjectService.ts#L240), [WorkflowService.ts:340](../../src/server/services/WorkflowService.ts#L340).
   - **Impact :** Seuls `ActionRunnerService` et `task_move` passent par `AuthorizationService`. Les 8 autres opérations privilégiées reposent sur l'isolation MCP `["app"]` et des valeurs par défaut `actorType: "human"` / `channel: "human_ui"` (`TaskService.deleteTask` n'a aucun contrôle d'acteur). Défense en profondeur incomplète si un hôte MCP ne respecte pas `visibility: ["app"]`.
3. **[High] `session_start` contourne le plafond `<= 8 192` octets pour `pendingInstructions`**  
   - **Preuve :** [registerModelTools.ts:1520-1548](../../src/server/mcp/registerModelTools.ts#L1520-L1548) vs [contextProjection.ts:299-303](../../src/server/mcp/contextProjection.ts#L299-L303).
   - **Impact :** Contrairement à `project_get_context`, `session_start` place `pendingInstructions` sur l'enveloppe externe et ne les transmet pas au trimmer Stage 4, pouvant dépasser les 8 KB inline.
4. **[High] `idempotencyKey` accepté mais silencieusement ignoré**  
   - **Preuve :** [registerModelTools.ts:373,384-398](../../src/server/mcp/registerModelTools.ts#L373) (`task_create`) et [registerModelTools.ts:1179,1188-1202](../../src/server/mcp/registerModelTools.ts#L1179) (`memory_propose`). Idem pour `includeInactive` sur `memory_list_themes` (`:1057`).
   - **Impact :** Fausse promesse d'idempotence aux agents ; un retry réseau crée des doublons.
5. **[High] Race condition RMW non-atomique dans les hooks (`KBG-35`)**  
   - **Preuve :** [hookHandlers.ts:227-253,369-382,435-496](../../src/server/hooks/hookHandlers.ts#L227-L253).
   - **Impact :** Lecture/écriture directe de `.kanban_hook_state.json` sans lock ni `rename` atomique (et réécriture à chaque tour `PreInvocation`), exposant à une corruption JSON ou perte d'état sous appels concurrents.
6. **[High] Bugs fonctionnels & race conditions côté UI**  
   - **Validation `keyPrefix` incohérente :** [ProjectModal.tsx:136](../../src/ui/components/ProjectModal.tsx#L136) et [registerUiTools.ts:42-48](../../src/server/mcp/registerUiTools.ts#L42-L48) acceptent `[A-Z0-9]{2,10}` alors que [common.ts:82-88](../../src/shared/schemas/common.ts#L82-L88) impose `/^[A-Z][A-Z0-9]{0,7}$/`.
   - **Merge mémoire bloqué :** [MemoryEntryDrawer.tsx:184-205](../../src/ui/components/MemoryEntryDrawer.tsx#L184-L205) rejette le JSON pré-rempli si l'utilisateur ne l'édite pas manuellement.
   - **Approval Queue filtrée à tort + race `memory_query` :** [ProjectMemoryView.tsx:89-154](../../src/ui/components/ProjectMemoryView.tsx#L89-L154) dérive la file d'approbation des résultats filtrés de l'Explorer et lance `memory_query` à chaque frappe sans debounce ni `seqRef`.
   - **`ChatView` sans `seqRef` + perte du brouillon sur erreur :** [ChatView.tsx:84-146,287-292](../../src/ui/components/ChatView.tsx#L84-L146).
   - **Erreurs avalées silencieusement (violation "No Silent Fallbacks") :** [useProjectSync.ts:100-102](../../src/ui/hooks/useProjectSync.ts#L100-L102) (aucune bannière offline si le serveur MCP tombe), [mcpClient.ts:104-118](../../src/ui/services/mcpClient.ts#L104-L118) (`parseEnvelope` renvoie `{} as TResult` sur erreur `JSON.parse`), et [AuthorizationService.ts:510-537](../../src/server/services/AuthorizationService.ts#L510-L537) (`.catch(() => {})` sur l'écriture d'audit).
   - **Classes CSS indéfinies :** `.subview-tabs`, `.btn-primary`, `.btn-secondary`, `.danger`, `.attention-item.blue`, `.attention-item.amber` utilisées en TSX mais absentes de [base.css](../../src/ui/styles/base.css).

### 4.3 Moyens (P2 — Gouvernance, hygiène, packaging)

- **Brèche gouvernance mémoire `restore` :** [MemoryService.ts:1000-1016](../../src/server/services/MemoryService.ts#L1000-L1016) permet à un agent de réactiver (`active`) une entrée opérationnelle (`reference`/`troubleshooting`) **rejetée par un humain** (`status: "rejected"`).
- **Spoofing d'attribution d'audit via `callerOrigin` :** [registerModelTools.ts:47,115-123](../../src/server/mcp/registerModelTools.ts#L115-L123) permet à un agent de passer `callerOrigin: "human_ui"` sur 6 outils tâche/idée pour apparaître comme `actorType: "human"` dans la timeline.
- **Protection append-only incomplète sur `DELETE` :** `timeline_events` ([0001:248-252](../../src/server/storage/migrations/0001_m1_core_work_domain.ts#L248-L252)), `context_snapshots` et `context_retrieval_events` bloquent `BEFORE UPDATE` mais pas `BEFORE DELETE` (contrairement à `memory_revisions` et `session_checkpoints`).
- **Acyclicité non vérifiée dans `resolve_conflict` :** [MemoryService.ts:1514-1527,1632-1645](../../src/server/services/MemoryService.ts#L1514-L1527) ne vérifie pas `isSupersededReachable`. De plus, `Propose/Mutate/Review/QueryMemoryInputSchema` ([memory.ts:706-775](../../src/shared/schemas/memory.ts#L706-L775)) omettent `.strict()`.
- **Placeholders `(M6-3)` restants dans Overview :** [OverviewView.tsx:453-497](../../src/ui/components/OverviewView.tsx#L453-L497) affichent `<span>Memory workspace (M6-3)</span>` / `Chat workspace (M6-3)` au lieu de boutons de navigation vers les onglets.
- **Scripts de packaging/installation :** interpolation PowerShell non échappée dans [pack-plugin.mjs:144-150](../../scripts/pack-plugin.mjs#L144-L150), `rmSync` sans garde sur `--dir=.`/`$HOME` dans [install-plugin.mjs:171-208](../../scripts/install-plugin.mjs#L171-L208), et `ensureBuilt()` ne détecte pas un `dist/` obsolète.
- **`mcp/cli.ts` ignore `PLUGIN_DATA` :** [cli.ts:8-28](../../src/server/mcp/cli.ts#L8-L28) tombe sur `cwd/.local-data` (risque `/.local-data` en hôte GUI si `--data_dir` est vide).
- **Duplication de types UI :** [domainTypes.ts](../../src/ui/services/domainTypes.ts) (480 L) recopie ~31 types de `src/shared/schemas/` avec dérives (`ExecutionRun.taskId: string | null`, champs élargis en `string`).

---

## 5. Comparaison Code Réel vs PRD, DESIGN.md & Documentation

### 5.1 Conformité PRD : Ce qui est respecté à 100 %

- **Single Stage Authority (`PRD §3.2`, `ADR-01`) :** Respecté intégralement (`Task.columnId -> WorkflowColumn.role`, zéro `Task.status`, `ExecutionRun.status` isolé).
- **5 capacités cœur & 4 onglets (`PRD §1.3`, `§4.1`, `POD-01`) :** Board, Ideas (promotion répétable 1..N + `derived_from`), Dynamic Memory (7 thèmes, 4 couches dédup, FTS5), Timeline uncapped, Session Continuity, et UI 4 onglets (`Overview | Work | Project Memory | Chat`) + `⌘K` + `+ New` + Workspace Picker `TU-3`.
- **Surface MCP exacte (`PRD §6`, `POD-11`, `V2_TARGET_ARCHITECTURE §6`) :** Exactement **37 outils** (`25` model+app + `12` `["app"]`-only), 0 alias V1, TOON par défaut pour les agents + JSON pour l'UI, `detail: "index"` par défaut.
- **Packaging autonome (`PRD §6`, `ADR-12`) :** Bundle isolé `plugin/dist/` sans `node_modules` ni CDN, pré-vérification Node `>= 22.13.0`, versions synchronisées (`2.0.0`).
- **Gouvernance `enrich` sur mémoire `approved` (`V2_MEMORY_SPEC §3`) :** Le fait que `enrich` ajoute des champs additifs sans dégrader `approved` est **conforme à la spec** (vérifié dans `V2_MEMORY_SPEC §3`).

### 5.2 Écarts Code vs PRD / Specs (le code ne respecte pas encore pleinement la promesse)

| Exigence documentée | Source | Écart constaté dans le code |
| :--- | :--- | :--- |
| `session_start` strictement `<= 8 192` octets inline | [PRD.md §6](../../PRD.md#L312) | `pendingInstructions` n'est pas trimmé par Stage 4 dans `session_start` (`registerModelTools.ts:1520-1548`). |
| Détection de dérive tâche sur checkpoint | [V2_TARGET_ARCHITECTURE.md §3](../specs/V2_TARGET_ARCHITECTURE.md) | `hasTaskMovedAfter` cherche `'task_moved'` au lieu de `'TaskMoved'`/`'TaskReopened'`. |
| `AuthorizationService` fail-closed sur les opérations privilégiées | [PRD.md §3.6](../../PRD.md#L243), `POD-09` | Câblé sur seulement 2/10 opérations au niveau service ; `callerOrigin` spoofable en audit. |
| Zéro fallback silencieux / erreurs explicites | [PRD.md §8.2](../../PRD.md#L360) | `useProjectSync`, `mcpClient.ts:parseEnvelope`, `AuthorizationService.recordAuditEvent` avalent des erreurs. |
| `idempotencyKey` sur outils de mutation | [V2_TARGET_ARCHITECTURE.md §6.1](../specs/V2_TARGET_ARCHITECTURE.md) | Déclaré dans le schéma MCP de `task_create`/`memory_propose` mais jamais persisté ni appliqué (aucune table `idempotency_keys` en DDL). |
| Cartes Attention Queue navigables & tokens sémantiques | [DESIGN.md §4-§5](../../DESIGN.md#L141-L180) | Placeholders statiques `(M6-3)` dans `OverviewView.tsx` et classes `.attention-item.blue`/`.amber`, `.subview-tabs`, `.btn-primary`, `.danger` non définies dans `base.css`. |
| `TimelineEvent` strictement append-only | [PRD.md §3.5](../../PRD.md#L208) | Pas de trigger `BEFORE DELETE` sur `timeline_events`, `context_snapshots`, `context_retrieval_events`. |

### 5.3 Dérives de la Documentation vs Code Réel (la doc retarde ou se contredit)

1. **`ROADMAP.md` en retard sur `develop` :** [ROADMAP.md:76](../../ROADMAP.md#L76) indique encore `optional lifecycle hooks (plugin/hooks.json) deferred until live validation`, alors que `KBG-35` (PR #45) est déjà mergé. Les lots post-Lot 3 (`KBG-33`, `KBG-34`, `KBG-35`, split CI) et le compteur réel de tests (`34/34` fichiers, `198/198` tests rapides vs `29/162` dans `PRD.md:322` et `31/180` dans `ROADMAP.md:79`) ne sont pas à jour.
2. **`V2_TARGET_ARCHITECTURE.md §6` incomplet sur `V2.0.1 Lot 2` :** Ne documente pas encore TOON/JSON, `ContextSnapshot v2 <= 8 KB`, `detail: "index"`, ni `callerOrigin`, et mentionne encore `fts_work` (absent du code, comme reconnu au `§2.1`).
3. **Dérives dans la référence packagée `mcp-tools.md` :** [mcp-tools.md:44-45](../../plugin/skills/kanban-gravity-v2/references/mcp-tools.md#L44-L45) marque `provenance` et `changeReason` comme optionnels sur `memory_propose`/`memory_mutate` alors qu'ils sont **requis** par le schéma Zod.
4. **Incohérences internes entre docs de gouvernance :** `POD-05`/`POD-13` marqués `Proposed` dans `V2_PRODUCT_OWNER_DECISIONS.md` mais `Approved` ailleurs ; `ADR-09` marqué `Implemented` dans le tableau mais « non implémenté » dans le corps ; noms divergents `kanban-v2.db` vs `kanban_v2.db` et `ui://kanban/app.html` vs `ui://kanban-gravity/app.html`.
5. **Sondes post-V2.0 toujours honnêtement ouvertes :** `TU-2 D5` (réutilisation PID OS réelle `NOT_TESTED`, Windows `fail-closed`), `TU-4` (politique d'archivage `ContextSnapshot`), et `ADR-05` (seuils numériques FTS5 non ratifiés).

---

## 6. Plan de Remédiation Priorisé

### P0 — Correctifs rapides à fort impact (recommandés avant tout merge `develop -> main`)

1. Corriger `CheckpointFreshnessService.hasTaskMovedAfter` (`'TaskMoved'`, `'TaskReopened'`) + test de régression.
2. Ajouter une migration `0006` corrigeant les triggers `0005` (`error`/`blocker_reason`/`interruption_reason` et `staleness_reasons_json`) + triggers `BEFORE DELETE` sur `timeline_events` / `context_snapshots` / `context_retrieval_events`.
3. Corriger `ModalDialog.tsx` (`disableEscapeRef` au lieu d'une dépendance d'effet + pile de modals actifs pour éviter la collision `IncompleteChecklistModal` / `TaskDetailDrawer`).
4. Borner `pendingInstructions` dans `session_start` via `buildFlatContextSnapshotV2` (`<= 8 192` octets).
5. Synchroniser la regex `keyPrefix` (`ProjectModal.tsx` & `registerUiTools.ts`) sur `KeyPrefixSchema` (`/^[A-Z][A-Z0-9]{0,7}$/`).

> **Suivi P0 :** [P0_AUDIT_REMEDIATION_PLAN.md](../milestones/P0_AUDIT_REMEDIATION_PLAN.md) · [P0_AUDIT_REMEDIATION_WALKTHROUGH.md](../milestones/P0_AUDIT_REMEDIATION_WALKTHROUGH.md) (`fix/audit-p0-remediation`, PR #51).

### P1 — Consolidation Sécurité, Fiabilité & UX

1. **Défense en profondeur :** Router les 8 opérations privilégiées restantes vers `AuthorizationService` (supprimer les valeurs par défaut `actorType: "human"` dans les services) et bloquer la restauration agent sur `status === "rejected"` dans `MemoryService.restore`.
2. **Hooks atomiques :** Écrire `.kanban_hook_state.json` via fichier temporaire + `renameSync` et uniquement lorsqu'un changement survient.
3. **UI robustesse & finitions :** Dé-coupler l'Approval Queue des filtres Explorer + ajouter debounce/`seqRef` (`ProjectMemoryView`, `ChatView`), corriger le merge JSON pré-rempli (`MemoryEntryDrawer`), remplacer les placeholders `(M6-3)` (`OverviewView`), définir les classes CSS manquantes dans `base.css`, afficher un bandeau offline dans `useProjectSync` et lever une erreur explicite dans `mcpClient.ts:parseEnvelope`.
4. **Hygiène contrats :** Retirer ou implémenter réellement `idempotencyKey` (`task_create`, `memory_propose`) et `includeInactive` (`memory_list_themes`) ; corriger `mcp-tools.md`.

### P2 — Maintenabilité, Packaging & Dette Structurelle

1. **Casser les 4 cycles `src/server/index.ts`** en important les services/repositories directement dans `runtime.ts` (vérifiable par `graph-it path`).
2. **Découper les God files** (`registerModelTools.ts` par domaine, `MemoryService.ts`, `TaskDetailDrawer.tsx`, `WorkView.tsx`) et remplacer les types recopiés de `domainTypes.ts` par des `import type` depuis `src/shared/schemas/`.
3. **Durcir les scripts** (`pack-plugin.mjs` PowerShell escaping + rebuild auto si `dist/` stale, `install-plugin.mjs` garde `rmSync`) et nettoyer les 4 symboles morts + branches Git fusionnées.
4. **Resynchroniser la documentation** (`ROADMAP.md`, `PRD.md`, `V2_TARGET_ARCHITECTURE.md §6`, `POD-05/13`, `ADR-09`) dans la PR en cours `docs/roadmap-mcp-ssot`.
