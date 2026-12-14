# TU-2 — Phase D réelle : multi-process lease, liveness et fencing

## Statut de preuve

**Exécuté sur le harness IPC corrigé — verdict `PARTIAL_UNTESTED_D5` (run `22cf9090-25b0-4353-8adb-0180d5e17d63`, 2026-12-14).**

- **IPC validation suite (T1–T7)**: `PASS` (`reports/phase-d-ipc-tests-67f626d3-b3ca-4bc5-b21b-2af5b3a99b33.json`), 7/7 tests passing, 0 active workers remaining.
- **Phase D run (completed)**: `PARTIAL_UNTESTED_D5` (`reports/phase-d-real-report-22cf9090-25b0-4353-8adb-0180d5e17d63.json`), 34/34 workers reached `READY`, 16/16 executed scenarios `PASS` (`D1`, `D2`, `D3`, `D4`, `D6`, `D7`, `D8A`, `D8B` + 8 supplemental scenarios), `D5` explicitly `NOT_TESTED`, `quick_check: ok`, `foreign_key_check: ok`, `55` lease events, `4` protected writes (full `persistedWrites` ledger archived), `0` active workers remaining.
- **Observed D8-A same-millisecond flake (preserved evidence)**: `reports/phase-d-real-failure-ea451e64-8684-4924-a3cb-c6601eafb964.json` captured a genuine non-IPC timing race in `D8_A_HEARTBEAT_FIRST` where `ACQUIRE` and `HEARTBEAT` executed within the same millisecond (`1797268437830`), leaving `heartbeat_at` unchanged so `staleObservation` matched `current.heartbeat_at` and triggered `OWNER_ALIVE` instead of `LIVENESS_OBSERVATION_STALE_OR_UNKNOWN`. Business logic and scenarios were intentionally left unmodified during this IPC remediation.
- **Historical archives preserved**: `phase-d-real-report.json` (pre-remediation) and `phase-d-real-failure-d09aceb3...json` / `phase-d-real-failure-aa383815...json` (pre-IPC-fix macOS path-check failures).

### IPC Root Cause & Remediation Summary

1. **Root cause of initial `Worker A/B IPC disconnected` failures (`d09aceb3`, `aa383815`)**:
   - On macOS (`darwin`), `os.tmpdir()` returns `/var/folders/...` where `/var` is a symlink to `/private/var`.
   - In `--worker` startup validation, `fs.realpathSync(rootPath)` resolved to `/private/var/folders/...`, whereas `path.resolve(dbPath)` kept `/var/folders/...`, causing `path.resolve(dbPath) !== path.join(realRoot, "phase-d.sqlite")` to throw `Refusing database path outside the private experiment root` before SQLite initialization or `process.on("message")` registration.
   - Because the coordinator piped `stdout`/`stderr` without consuming them and rejected all pending calls immediately on `child.on("disconnect")` (which fires before `child.on("exit")` in Node.js), the real exception on `stderr` and `exitCode=1` were lost behind a bare `Worker A/B IPC disconnected` error.
2. **Remediation**:
   - Canonicalize `tempRoot` via `fs.realpathSync` and compare `fs.realpathSync(dbPath)` against `path.join(realRoot, "phase-d.sqlite")` while preserving `lstatSync` non-symlink checks on both root and DB file.
   - Added explicit `READY` handshake after SQLite initialization and IPC registration, request ID validation, bounded timeouts, safe post-disconnect handling, full per-worker diagnostic timelines (`stdout`, `stderr`, `exitCode`, `signal`, `uncaughtErrors`, `sendErrors`, `requests`, `lastStage`), and `close`-aware termination settlement so `disconnect` never masks `exit`/`stderr`.

Le code actuel ajoute une observation indépendante de vivacité côté coordinateur (état de sortie des processus enfants observé par le parent), puis compare atomiquement cette observation à l'identité du propriétaire, au fencing token et au heartbeat lus dans la transaction SQLite. Un propriétaire confirmé vivant n'est jamais évincé sur la seule base de l'expiration du TTL. Si l'observation est absente, inconnue ou obsolète, la récupération échoue de manière conservatrice.

## 1. Périmètre du harness

- **Harness** : [phase-d-harness.mjs](./phase-d-harness.mjs)
- **Base** : fichier SQLite créé exclusivement dans un répertoire temporaire privé (mkdtemp, permissions restrictives, création exclusive), jamais une base V1/V2.
- **Processus** : workers Node indépendants, chacun avec sa propre connexion DatabaseSync.
- **Oracle de vivacité** : état du processus enfant observé par le coordinateur (événement exit / exitCode), distinct du heartbeat SQLite. Ce test n'établit pas encore une mesure portable du process-start OS identity ni un OS boot ID.
- **Décision de récupération** : BEGIN IMMEDIATE, lecture de la ligne lease, comparaison avec l'observation préalablement collectée (owner, token, heartbeat), puis CAS sur ces mêmes champs. Un snapshot obsolète ou une vivacité inconnue est refusé.
- **Écriture protégée** : vérification owner/token/expiry et insertion dans la même transaction.
- **Évidence** : rapports uniques créés sans écrasement; répertoire temporaire conservé en cas d'échec et supprimé uniquement après archivage réussi.

## 2. Couverture attendue

| Test | Ce qu'il démontre                                                                                                      | Statut                                                                                   |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| D1   | Un heartbeat frais d'un propriétaire vivant ne peut pas être récupéré                                                  | **PASS** (`659e12b5`)                                                                    |
| D2   | Un heartbeat retardé dans la période de grâce ne permet pas d'évincer un processus vivant                              | **PASS** (`659e12b5`)                                                                    |
| D3   | Un propriétaire confirmé mort et dont le lease est expiré peut être récupéré                                           | **PASS** (`659e12b5`)                                                                    |
| D4   | Un processus de remplacement reçoit une nouvelle instance et ne reprend pas implicitement l'identité de l'ancien       | **PASS** (`659e12b5`)                                                                    |
| D5   | Réutilisation réelle d'un PID OS avec identité de démarrage différente                                                 | **NOT TESTED** — aucune identité de démarrage OS portable n'est collectée par ce harness |
| D6   | Deux processus vivants sur le même hôte ne s'évincèrent pas parce que leurs instance IDs diffèrent                     | **PASS** (`659e12b5`)                                                                    |
| D7   | Une contention SQLite retarde le heartbeat sans autoriser une récupération prématurée                                  | **PASS** (`659e12b5`)                                                                    |
| D8-A | Le heartbeat est validé avant une récupération qui utilise un snapshot obsolète : le CAS doit refuser                  | **PASS** (`659e12b5`; 1ms clock-tick race observed in `ea451e64`)                        |
| D8-B | La vérification de récupération précède le heartbeat : un propriétaire vivant est conservé, puis son heartbeat réussit | **PASS** (`659e12b5`)                                                                    |

Les cas d'acquisition initiale concurrente, de stale-write fencing et d'ordre write/takeover sont des tests complémentaires distincts; ils ne sont pas comptés comme couverture D1–D8.

## 3. Tests complémentaires

- Acquisition initiale concurrente.
- Refus de takeover d'un propriétaire vivant après expiration du TTL.
- Rejet d'une écriture/heartbeat avec un ancien fencing token après changement de propriétaire (appel DB simulant une opération retardée; ce n'est pas un processus mort qui reprend réellement l'exécution).
- Ordonnancement écriture/commit/recovery.
- Métadonnées PID synthétiques dupliquées avec des instance IDs différents. Ce cas ne valide pas l'inspection de PID reuse OS ni la comparaison d'une vraie heure de démarrage.

## 4. Paramètres

Les valeurs courtes de lease/grace sont des paramètres de test uniquement; elles ne sont pas des valeurs de production. Le harness utilise le busy_timeout SQLite configuré. Aucune politique de retry applicative n'est annoncée si elle n'est pas effectivement exécutée.

## 5. Verdict

Aucun verdict PASS complet ne peut être revendiqué tant que D5 (réutilisation réelle d'un PID OS avec identité de démarrage différente) reste non testé. Après exécution, le harness peut conclure PARTIAL_UNTESTED_D5 si les autres cas réussissent; le rapport doit inclure la matrice de couverture, les événements observés, les assertions exactes, l'intégrité SQLite et la provenance du run.

## 6. Limites

- Résultats limités à l'environnement réellement testé (Node.js, SQLite et OS indiqués dans le rapport).
- L'oracle de vivacité du harness est l'observation parentale des processus enfants; l'implémentation portable de production doit encore choisir et valider sa propre stratégie d'identité/liveness.
- syntheticProcessStartIdentity n'est pas une identité de démarrage OS; aucun hostname n'est utilisé comme boot ID.
- Les tests ne couvrent pas une perte d'alimentation, un crash noyau, ni le crash brutal complet de l'hôte Antigravity.
- Les anciens résultats D1–D9/PID_REUSE sont historiques et ne doivent pas être utilisés comme preuve des exigences D1–D8 ci-dessus.
