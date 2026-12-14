# TU-2 — Phase A-Runtime : Rapport d'exécution ciblée (R1–R3)

**Date d'exécution :** 2026-12-12  
**OS :** macOS `27.2` (Build `26B123`, `arm64`)  
**Surface testée :** **Antigravity IDE** (`2.10.0`, `/Applications/Antigravity IDE.app`)  
**Serveur de diagnostic :** Serveur MCP `stdio` jetable (`tu2-diag-mcp`, sans données personnelles)  
**Restauration de configuration :** `~/.gemini/config/mcp_config.json` sauvegardé avant test (`0o600`, SHA-256 `75495922f5aa...`), vérifié sans modification concurrente pendant le test, puis restauré à l'identique (`hash_match: True`, `mode: 0o600`).

---

## 1. R1 — Topologie multi-fenêtres et multi-surfaces

- **Surface testée :** Antigravity IDE `2.10.0` (processus principal `67488`).
- **Procédure effectivement exécutée :**
  1. Ajout temporaire de `tu2-diag` dans `mcp_config.json`.
  2. Ouverture d'une 1re fenêtre IDE sur le workspace du projet et appel de `tu2_diag_ping` (`ide-win-1`).
  3. Ouverture d'une 2e fenêtre IDE sur le même workspace et appel de `tu2_diag_ping` (`ide-win-2-check`).
  4. Relevé des processus (`ps`) et des journaux du serveur de diagnostic.
- **Observations factuelles :**
  - **Deux processus `tu2-diag` distincts** ont été lancés sous `Antigravity IDE.app` (`67488`), chacun sous son propre `Helper (Plugin)` et son propre processus `agy` :
    - Fenêtre 1 : `67488` (Electron) → `67532` (`Antigravity IDE Helper (Plugin)`) → `67535` (`agy`, démarré `21:27:40`) → `67730` (`tu2-diag`, `instance_id: 4421a2d6`, démarré `20:27:41 UTC`).
    - Fenêtre 2 : `67488` (Electron) → `67981` (`Antigravity IDE Helper (Plugin)`) → `67983` (`agy`, démarré `21:29:31`) → `68019` (`tu2-diag`, `instance_id: 4c14b663`, démarré `20:29:32 UTC`).
  - **Routage des appels observé :**
    - `ide-win-1` (`20:28:52 UTC`, `call_count: 1`) → `67730` (`4421a2d6`).
    - `ide-win-2` (`20:28:57 UTC`, `call_count: 2`, exécuté avant démarrage de `68019`) → `67730` (`4421a2d6`).
    - `ide-win-2-check` (`20:31:16 UTC`, `call_count: 3`, exécuté depuis la 2e fenêtre alors que `68019` était actif) → **`67730` (`4421a2d6`)**.
  - _(Observation collatérale passive : `Antigravity.app` `2.40.0`, déjà actif en arrière-plan via `language_server` PID `55442`, a également lancé une instance `68081` (`71d0e17a`) à `20:30:04 UTC` lors de la présence de `tu2-diag` dans la configuration globale.)_
- **Conclusion :** **INCONCLUSIVE** sur l'isolation effective du routage (mais **CONFIRMED** sur le lancement de processus distincts par fenêtre).
  - Antigravity IDE lance bien **un sous-processus serveur MCP distinct par fenêtre** (`67730` et `68019`), mais dans cette observation, **tous les appels d'outils — y compris `ide-win-2-check` depuis la 2e fenêtre — ont abouti sur le premier processus (`67730`)**.
- **Limites et anomalies :**
  - Le routage interne entre les deux fenêtres IDE et les deux processus `agy` (`67535` vs `67983`) n'a pas été instrumenté ; il est possible que les deux fenêtres partagent une même session/conversation ou qu'un routage inter-fenêtres ait redirigé l'appel vers `67730`.
  - Antigravity App (`2.40.0`) n'a pas été testé en multi-fenêtres dans ce protocole ciblé.

---

## 2. R2 — Initialisation MCP et `roots`

- **Surface testée :** Antigravity IDE `2.10.0` (et observation collatérale identique sur `language_server` d'Antigravity App `2.40.0`).
- **Procédure effectivement exécutée :**
  1. Journalisation de la requête `initialize` reçue au démarrage de chaque instance.
  2. Envoi d'une requête `roots/list` par le serveur juste après `notifications/initialized`.
- **Observations factuelles :**
  - Sur les **3 démarrages** enregistrés (`4421a2d6`, `4c14b663`, `71d0e17a`), la requête `initialize` était identique :
    - `protocolVersion`: `"2025-11-25"`
    - `clientInfo`: `{"name": "antigravity-client", "version": "v1.0.0"}`
    - `capabilities`:
      - `extensions`: `com.google.antigravity/ui` (`entrypoints: ["aux_pane", "global", "file"]`, `tabKeys: ["resourceUri"]`) et `io.modelcontextprotocol/ui` (`mimeTypes: ["text/html;profile=mcp-app"]`)
      - `elicitation`: `{"form": {}, "url": {}}`
    - **Absent :** aucun champ `_meta`, aucun `windowId`, aucun `conversationId`/`sessionId`, aucune capacité `roots`.
  - Réponse à `roots/list` : erreur JSON-RPC `{"code": -31001, "message": "client does not support roots"}` sur les 3 instances.
- **Conclusion :** **CONFIRMED**
  - Antigravity (`antigravity-client v1.0.0`) ne transmet **ni identifiant de fenêtre, ni identifiant de session/conversation, ni `roots`** au serveur MCP lors de l'initialisation.
- **Limites :**
  - Observation valide pour `Antigravity IDE 2.10.0` (et l'initialisation observée côté `Antigravity.app 2.40.0`) avec un serveur `stdio` standard.

---

## 3. R3 — Fermeture propre d'une fenêtre

- **Surface testée :** Antigravity IDE `2.10.0`.
- **Procédure effectivement exécutée :**
  1. Avec deux fenêtres IDE ouvertes (`67730` et `68019` actifs), fermeture propre de la 2e fenêtre IDE par l'utilisateur.
  2. Vérification immédiate des journaux (`diag_mcp.log`) et de l'arbre de processus (`ps`).
  3. Nouvel appel de `tu2_diag_ping` (`ide-win-1-after-close`) depuis la 1re fenêtre IDE restée ouverte.
- **Observations factuelles :**
  - **Aucun événement `stdin_eof`, `signal_received` (`SIGTERM`/`SIGINT`/`SIGHUP`) ni `exit`** n'a été enregistré pour `68019` (`4c14b663`) ni pour `67730` (`4421a2d6`).
  - Sur `ps`, **les deux sous-arbres de processus sont restés actifs (état `S`)** après la fermeture de la 2e fenêtre :
    - Fenêtre 1 : `67532` → `67535` → `67730` (`S`)
    - Fenêtre 2 : `67981` → `67983` → `68019` (`S`)
  - L'appel `ide-win-1-after-close` (`20:33:25 UTC`, `call_count: 4`) depuis la 1re fenêtre a répondu normalement via `67730` (`4421a2d6`).
- **Conclusion :** **CONFIRMED** (pas d'arrêt immédiat à la fermeture d'une fenêtre).
  - Fermer proprement une fenêtre IDE n'entraîne **pas** d'EOF immédiat sur `stdin` ni de `SIGTERM` immédiat sur le serveur MCP associé.
  - Le serveur de la fenêtre sœur reste pleinement disponible.
- **Limites :**
  - L'observation a été effectuée juste après la fermeture de la fenêtre : un arrêt différé (après un délai de grâce non mesuré) ou uniquement à la fermeture complète de l'application reste possible.

---

## 4. Synthèse globale (R1–R3)

### 1. Ce que R1–R3 permettent réellement d'affirmer

- **Multi-processus réel :** Antigravity IDE `2.10.0` peut lancer plusieurs processus serveur MCP `stdio` concurrents lorsque plusieurs fenêtres sont ouvertes (1 sous-arbre `Helper (Plugin)` → `agy` → serveur MCP par fenêtre), et `Antigravity.app` peut également lancer sa propre instance en parallèle sur la même configuration globale.
- **Champs absents des payloads observés :** Les requêtes `initialize` capturées contenaient `clientInfo: {"name": "antigravity-client", "version": "v1.0.0"}` et ne contenaient pas `roots`, `_meta`, `windowId` ou `conversationId`. Cette observation ne prouve pas l'absence de tout canal d'identité dans d'autres entrées de processus ou messages ultérieurs.
- **Survie après fermeture de fenêtre :** La fermeture propre d'une fenêtre IDE ne déclenche **pas** de terminaison immédiate (`stdin` EOF / `SIGTERM`) du serveur MCP associé.

### 2. Différences pertinentes entre App et IDE

- Sur le plan de la structure de processus observée passivement :
  - **Antigravity IDE (`2.10.0`)** lance les serveurs MCP sous `Antigravity IDE Helper (Plugin)` → `agy` → serveur MCP.
  - **Antigravity App (`2.40.0`)** lance les serveurs MCP sous `language_server` → serveur MCP.
- Les deux surfaces ont émis exactement la même requête `initialize` (`antigravity-client v1.0.0`, sans `roots`).
- Le comportement multi-fenêtres et de fermeture propre de **Antigravity App (`2.40.0`)** n'a pas encore été testé directement.

### 3. Conséquences pour l'architecture de lease

- **Concurrence multi-instances obligatoire :** Comme plusieurs processus serveur MCP (issus de plusieurs fenêtres IDE et/ou de l'App) peuvent coexister simultanément sur la même configuration globale et les mêmes données locales, l'architecture de lease **doit supporter plusieurs processus serveur concurrents** (verrouillage atomique, `serverInstanceId` unique par processus, PID + identité de démarrage).
- **Aucune dépendance à la fermeture de fenêtre ou aux `roots` :** Le lease ne doit pas dépendre de `stdin` EOF immédiat à la fermeture d'une fenêtre ni de champs `windowId`/`sessionId` non observés dans les payloads `initialize` capturés. D'autres canaux d'identité n'ont pas été exhaustivement inspectés; ne pas en dépendre sans preuve/documentation.
- **Heartbeat & TTL indispensables :** La détection de vivacité doit s'appuyer sur un heartbeat actif + TTL + vérification OS du processus détenteur.

### 4. Incertitudes restant à traiter dans la Phase D réelle

- Comprendre pourquoi `ide-win-2-check` depuis la 2e fenêtre IDE a abouti sur le serveur de la 1re fenêtre (`67730`) malgré la présence de `68019` (comportement de routage sur un même workspace vs deux workspaces différents).
- Vérifier si `68019` finit par recevoir `stdin` EOF / `SIGTERM` après un délai de grâce prolongé ou uniquement à l'arrêt complet d'Electron (`67488`).
- Vérifier le comportement en cas de crash brutal (R4, hors périmètre actuel).

### 5. Expérience complémentaire indispensable ?

- **Pour Antigravity IDE (`2.10.0`) :** Non indispensable pour concevoir le mécanisme de lease, car les résultats actuels imposent déjà l'hypothèse la plus contraignante (coexistence possible de plusieurs processus sans `windowId`/`roots` et sans arrêt immédiat à la fermeture de fenêtre).
- **Pour Antigravity App (`2.40.0`) :** Une vérification ciblée R1/R3 sur `Antigravity.app` reste utile uniquement si Kanban Gravity V2 doit garantir un comportement spécifique en multi-fenêtres sur l'App, bien que le modèle de lease multi-instances conçu à partir de ces constats couvre déjà les deux cas.
