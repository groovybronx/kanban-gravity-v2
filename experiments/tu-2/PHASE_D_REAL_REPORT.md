# TU-2 — Phase D réelle : Multi-process Lease & Fencing

## 1. Environnement

- **Branche** : `experiment/tu-2-protocol`
- **Runtime** : Node.js `v26.14.0` (`node:sqlite` natif, `DatabaseSync`)
- **Plateforme** : macOS (`darwin`)
- **Base de données** : SQLite temporaire jetable en mode `WAL` (`PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`), supprimée en fin d'exécution.
- **Rapport JSON archivé** : `experiments/tu-2/reports/phase-d-real-report.json`

## 2. Architecture du harness

Le harness [phase-d-harness.mjs](file:///Users/davidmichels/antigravity/PLUGINS/Kaban_gravity_v2/experiments/tu-2/phase-d-harness.mjs) orchestre plusieurs processus Node.js indépendants via `child_process.fork` et des barrières IPC :

- **Coordinateur** : initialise le schéma SQLite temporaire (`project_leases`, `protected_writes`, `lease_events`), lance les workers, synchronise les scénarios (D1 à D9 + simulation de réutilisation de PID) et exécute les assertions finales (`PRAGMA quick_check`, `PRAGMA foreign_key_check`, réconciliation des écritures et événements).
- **Workers (`--worker`)** : chaque worker ouvre sa propre connexion `DatabaseSync` indépendante vers la base SQLite temporaire. Son identité comprend `serverInstanceId` et le PID observé ; `syntheticProcessStartIdentity` est un marqueur généré par le harness (pas l'heure de démarrage OS du processus) et `hostName` est le nom de machine (pas un identifiant de démarrage OS).
- **Protocoles atomiques** : toutes les opérations d'acquisition, de renouvellement (`heartbeat`) et d'écriture protégée (`protectedWrite`) s'exécutent dans des transactions `BEGIN IMMEDIATE` avec vérification conditionnelle de `owner_instance_id`, `fencing_token` et de la validité temporelle.

## 3. Paramètres expérimentaux

| Paramètre             | Valeur                              |
| --------------------- | ----------------------------------- |
| `leaseDurationMs`     | `600 ms`                            |
| `heartbeatIntervalMs` | `150 ms`                            |
| `gracePeriodMs`       | `150 ms`                            |
| `busyTimeoutMs`       | `2000 ms`                           |
| `retryPolicy`         | `maxRetries: 5`, `backoffMs: 25 ms` |

## 4. Résultats des scénarios (D1 à D9 + PID Reuse)

| Scénario      | Description                                             | Statut   | Faits observés                                                                                                                                                                        |
| ------------- | ------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1**        | Acquisition concurrente initiale (A vs B)               | **PASS** | Un seul gagnant obtient `fencing_token = 1`, l'autre est refusé (`LEASE_ACTIVE`).                                                                                                     |
| **D2**        | Propriétaire actif (B actif, A tente d'acquérir)        | **PASS** | B renouvelle son heartbeat ; A est refusé (`LEASE_ACTIVE`).                                                                                                                           |
| **D3**        | Ancien serveur vivant après expiration                  | **PASS** | Après expiration + grâce, A acquiert `fencing_token = 2`. B reste vivant (`PING` OK) mais ses écritures et heartbeats sont rejetés (`STALE_OWNER`), tandis que A écrit normalement.   |
| **D4**        | Écriture tardive de l'ancien propriétaire               | **PASS** | 3 tentatives d'écriture tardives de B avec `token = 1` sont toutes rejetées (`STALE_OWNER`) ; `0` ligne dans `protected_writes`.                                                      |
| **D5**        | Heartbeat tardif de l'ancien propriétaire               | **PASS** | Le heartbeat tardif de B est rejeté (`STALE_OWNER`) ; le lease de A reste inchangé.                                                                                                   |
| **D6**        | Mort réelle du propriétaire (`SIGKILL`)                 | **PASS** | B est tué par `SIGKILL`. Après expiration + grâce, A acquiert `fencing_token = 2` et écrit avec succès.                                                                               |
| **D7**        | Deux récupérations concurrentes (A vs C)                | **PASS** | Après `SIGKILL` de B et expiration, A et C tentent simultanément ; un seul gagne (`fencing_token = 2`).                                                                               |
| **D8**        | Course entre écriture (B) et reprise (A) (5 itérations) | **PASS** | Sur 5 exécutions concurrentes, chaque écriture de B acceptée a été commitée avant la reprise de A, et toute écriture après reprise a été rejetée (`STALE_OWNER` / `LEASE_EXPIRED`).   |
| **D9**        | Heartbeat retardé par contention SQLite                 | **PASS** | Un verrou `BEGIN IMMEDIATE` de `250 ms` retarde le heartbeat de B ; grâce à `busy_timeout = 2000 ms`, le heartbeat réussit et A ne prend pas le lease prématurément (`LEASE_ACTIVE`). |
| **PID_REUSE** | Simulation de réutilisation de PID                      | **PASS** | B et A partagent le même PID simulé (`99999`) avec des `syntheticProcessStartIdentity` et `serverInstanceId` distincts ; l'écriture de B avec l'ancien token est rejetée (`STALE_OWNER`).      |

## 5. Intégrité et assertions finales

- `PRAGMA quick_check` : `ok`
- `PRAGMA foreign_key_check` : `ok` (0 violation)
- Monotonie du `fencing_token` : vérifiée sur tous les scénarios.
- Aucune écriture obsolète acceptée dans `protected_writes`.
- Preuves JSON : chaque scénario dans `phase-d-real-report.json` inclut désormais les identités complètes des workers (`serverInstanceId`, PID, `syntheticProcessStartIdentity`, `hostName`) et la totalité des événements `lease_events` du scénario.
- Nettoyage sur échec contrôlé (`--simulate-failure`) : vérifié ; le bloc `finally` termine les workers actifs (`EXIT` puis `SIGKILL` borné) avant de fermer `db` et de supprimer les fichiers SQLite/WAL/SHM.

## 6. Verdict

**PASS** — L'ensemble des scénarios D1 à D9 et la simulation de réutilisation de PID valident le protocole atomique de lease et de fencing multi-processus sous `node:sqlite`.

## 7. Limites

- Les durées (`600 ms` de lease, `150 ms` de grâce) sont volontairement courtes pour le déterminisme expérimental et ne doivent pas être utilisées telles quelles en production.
- `syntheticProcessStartIdentity` est un marqueur de test, pas une mesure de l'heure de démarrage du processus ; `hostName` est un hostname, pas un OS boot ID. Le scénario `PID_REUSE` valide la distinction via des identifiants synthétiques, pas la collecte d'identifiants OS réels.
- Les horodatages des opérations de lease, heartbeat et écriture protégée sont lus après l'acquisition du verrou `BEGIN IMMEDIATE`, afin qu'une attente de verrou ne rende pas l'heure de décision obsolète.
- Le schéma SQLite utilisé est strictement expérimental et ne constitue pas une proposition de schéma V2 définitif.
