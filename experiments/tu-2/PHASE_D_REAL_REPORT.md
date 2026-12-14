# TU-2 — Phase D réelle : multi-process lease, liveness et fencing

## Statut de preuve

**En attente de réexécution sur le harness corrigé.** Le rapport JSON précédent décrit une exécution antérieure dont les conclusions de récupération étaient trop larges. Il est conservé comme archive historique, mais son verdict PASS ne valide pas la version corrigée du protocole.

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

| Test | Ce qu'il démontre | Statut |
|---|---|---|
| D1 | Un heartbeat frais d'un propriétaire vivant ne peut pas être récupéré | À réexécuter |
| D2 | Un heartbeat retardé dans la période de grâce ne permet pas d'évincer un processus vivant | À réexécuter |
| D3 | Un propriétaire confirmé mort et dont le lease est expiré peut être récupéré | À réexécuter |
| D4 | Un processus de remplacement reçoit une nouvelle instance et ne reprend pas implicitement l'identité de l'ancien | À réexécuter |
| D5 | Réutilisation réelle d'un PID OS avec identité de démarrage différente | **NOT TESTED** — aucune identité de démarrage OS portable n'est collectée par ce harness |
| D6 | Deux processus vivants sur le même hôte ne s'évincèrent pas parce que leurs instance IDs diffèrent | À réexécuter |
| D7 | Une contention SQLite retarde le heartbeat sans autoriser une récupération prématurée | À réexécuter |
| D8-A | Le heartbeat est validé avant une récupération qui utilise un snapshot obsolète : le CAS doit refuser | À réexécuter |
| D8-B | La vérification de récupération précède le heartbeat : un propriétaire vivant est conservé, puis son heartbeat réussit | À réexécuter |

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