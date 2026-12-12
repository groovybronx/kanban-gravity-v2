# TU-2 — Phase A-Doc : Analyse documentaire Antigravity & MCP

**Date de consultation :** 2026-12-12  
**Statut :** Analyse documentaire uniquement (aucun test local, aucune modification de code ou de configuration).

---

## 1. Résumé exécutif

L'analyse de la documentation officielle de Google Antigravity (`antigravity.google/docs`) et de la spécification officielle du Model Context Protocol (`modelcontextprotocol.io/specification`) montre un écart important entre :

1. **Ce qui est garanti par le protocole MCP** (transports `stdio` et Streamable HTTP, négociation `initialize`/`clientInfo`, `ping`, autorisation OAuth 2.1 optionnelle pour HTTP).
2. **Ce qui est documenté par Antigravity** (lancement de sous-processus `stdio` ou connexion Streamable HTTP via `mcp_config.json` ou le SDK Python, gestion manuelle via l'UI Restart/Disable/Delete, arrêt automatique en fin de bloc `async with Agent(...)` dans le SDK).
3. **Ce qui reste non documenté par Antigravity** : le partage éventuel d'un serveur MCP entre plusieurs fenêtres IDE/App, le comportement exact à la fermeture d'une fenêtre IDE/App, la transmission d'un identifiant de fenêtre, d'un identifiant de session agent/conversation ou d'un identifiant utilisateur humain vérifié vers le serveur MCP.

**Conclusion principale :** Les mécanismes de `serverInstanceId`, de PID/identité de démarrage, de heartbeat et de lease doivent être conçus côté serveur MCP sans dépendre d'identifiants de fenêtre ou de session fournis par Antigravity, et **4 vérifications runtime minimales** restent nécessaires pour lever les incertitudes critiques sur le comportement réel d'Antigravity IDE/App.

---

## 2. Inventaire des sources officielles

| #   | Titre                                                                                   | URL exacte                                                                                                           | Éditeur                            | Date / Version                    | Date de consultation | Passages / éléments clés                                                                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Google Antigravity — Model Context Protocol (MCP)                                       | `https://antigravity.google/docs/mcp.md`                                                                             | Google                             | Documentation live                | 2026-12-12           | Support des serveurs locaux (`stdio`) et distants (Streamable HTTP) ; configuration via `mcp_config.json` ; contrôles UI (`Restart`, `Disable`, `Delete`) ; gestion des ressources `ui://` et exécution d'outils.                                                                             |
| S2  | Google Antigravity — Python SDK & Lifecycle                                             | `https://antigravity.google/docs/getting-started.md` (et référence SDK `McpStdioServer` / `McpStreamableHttpServer`) | Google                             | Documentation live                | 2026-12-12           | `McpStdioServer` lance un sous-processus local géré par le runtime avec fusion des variables d'environnement ; le sous-processus est arrêté automatiquement à la sortie du contexte `async with Agent(config) as agent:`.                                                                     |
| S3  | MCP Specification — Transports (`stdio` & Streamable HTTP)                              | `https://modelcontextprotocol.io/specification`                                                                      | Anthropic / Model Context Protocol | Révisions 2025-03-26 à 2026-07-28 | 2026-12-12           | `stdio` : le client lance le serveur en sous-processus, JSON-RPC délimité par `\n` sur `stdin`/`stdout`, durée de vie liée à la session client. Streamable HTTP : `POST`/`GET`, SSE optionnel, évolution vers une architecture stateless (`2026-07-28`) avec métadonnées `_meta` par requête. |
| S4  | MCP Specification — Lifecycle (`initialize`, `clientInfo`, `roots`, `ping`, `shutdown`) | `https://modelcontextprotocol.io/specification`                                                                      | Anthropic / Model Context Protocol | Révision 2025-03-26+              | 2026-12-12           | `initialize` transmet `clientInfo` (`name`, `version`) et `capabilities` (dont `roots`). `ping` vérifie la réactivité de la connexion. `shutdown` encadre la fermeture ordonnée.                                                                                                              |
| S5  | MCP Specification — Authorization (OAuth 2.1)                                           | `https://modelcontextprotocol.io/specification`                                                                      | Anthropic / Model Context Protocol | Documentation live                | 2026-12-12           | L'autorisation est **optionnelle**. Elle s'applique aux transports HTTP (OAuth 2.1, RFC 6750, RFC 9728, RFC 8707, PKCE). Les transports `stdio` ne doivent **pas** utiliser cette spécification et s'appuient sur les credentials locaux de l'environnement.                                  |

---

## 3. Analyse détaillée A1 à A6

### A1 — Cycle de vie et partage des serveurs MCP

- **Lancement des serveurs locaux (`DOCUMENTED`)** : Antigravity lance les serveurs `stdio` comme des sous-processus locaux gérés par le runtime, avec fusion des variables d'environnement configurées (S1, S2, S3).
- **Cycle de vie SDK vs IDE/App (`PARTIALLY_DOCUMENTED`)** : Dans le SDK Python, le sous-processus `stdio` est explicitement arrêté à la sortie du contexte `async with Agent(config) as agent:` (S2). Dans l'IDE/App, les actions manuelles `Restart`, `Disable` et `Delete` sont documentées (S1).
- **Rattachement à une fenêtre / partage entre fenêtres (`NOT_DOCUMENTED`)** : La documentation officielle d'Antigravity ne précise pas si deux fenêtres ouvertes partagent un même processus serveur MCP ou lancent chacune leur propre sous-processus.
- **Configuration globale vs par workspace (`PARTIALLY_DOCUMENTED`)** : `mcp_config.json` est documenté au niveau global (`~/.gemini/config/mcp_config.json` ou `~/.gemini/antigravity/mcp_config.json`), tandis que des configurations par workspace (`.agents/mcp_config.json`) sont mentionnées comme variant selon les versions/surfaces (S1).
- **Fermeture d'une fenêtre (`NOT_DOCUMENTED`)** : Aucune garantie documentée n'indique si la fermeture d'une fenêtre IDE/App envoie une fermeture propre (`stdin` EOF / `SIGTERM`) immédiatement, avec délai, ou uniquement à la fermeture complète de l'application.

### A2 — Identification de la fenêtre cliente

- **Identifiant explicite de fenêtre (`NOT_DOCUMENTED`)** : Ni la spécification MCP (S4) ni la documentation Antigravity (S1, S2) ne documentent d'identifiant de fenêtre transmis au serveur MCP (ni dans `initialize`, ni dans les headers HTTP, ni dans les variables d'environnement).
- **Identifiant du client logiciel (`DOCUMENTED` au niveau protocole)** : `initialize.params.clientInfo` (`name`, `version`) identifie le logiciel client (S4), mais pas une fenêtre particulière.
- **Workspace (`PARTIALLY_DOCUMENTED`)** : Le protocole MCP prévoit la capacité `roots` permettant au client d'exposer des répertoires de workspace (S4). Toutefois, Antigravity ne garantit pas dans sa documentation que `roots` est systématiquement renseigné ni qu'il permet de distinguer deux fenêtres ouvertes sur le même workspace.
- **Processus hôte / instance Antigravity (`NOT_DOCUMENTED`)** : Aucun identifiant d'instance Antigravity n'est documenté comme transmis au serveur MCP. Un serveur `stdio` peut techniquement observer son `ppid` OS, mais l'architecture de processus parent d'Antigravity (processus principal vs renderer/extension host) n'est pas documentée.

### A3 — Identification des sessions agent

- **Session agent / conversation (`NOT_DOCUMENTED`)** : Antigravity ne documente pas la transmission d'un `conversationId` ou `sessionId` d'agent vers les serveurs MCP lors des appels d'outils.
- **Identifiant de requête MCP (`DOCUMENTED` au niveau protocole)** : Chaque requête JSON-RPC possède un `id` de requête (S3, S4), mais il est strictement limité à la corrélation requête/réponse JSON-RPC et **ne constitue pas** une session agent durable.
- **Session Streamable HTTP (`PARTIALLY_DOCUMENTED`)** : Les versions 2025 du protocole MCP prévoyaient des sessions HTTP avec `Last-Event-ID`, mais la révision `2026-07-28` oriente Streamable HTTP vers une architecture **stateless** (S3).

### A4 — Authentification de l'utilisateur humain

- **Transport `stdio` (`DOCUMENTED` — pas d'authentification protocolaire)** : La spécification MCP précise explicitement que `stdio` ne doit **pas** utiliser le flux d'autorisation OAuth MCP et s'appuie uniquement sur l'environnement local du processus (S5). L'identité observable est celle du processus OS (`uid`/utilisateur système), pas une identité humaine vérifiée par protocole.
- **Transport Streamable HTTP (`PARTIALLY_DOCUMENTED`)** : MCP définit un mécanisme optionnel basé sur OAuth 2.1 (S5), permettant à un serveur HTTP protégé d'authentifier un compte via bearer token. Cependant, son utilisation est optionnelle et rien dans la documentation Antigravity ne garantit qu'un serveur MCP local reçoive un jeton d'identité humaine vérifiée par défaut.
- **Distinction critique** : L'utilisation d'Antigravity par un utilisateur connecté n'authentifie **pas** automatiquement l'utilisateur humain auprès d'un serveur MCP local.

### A5 — Détection de disparition et de déconnexion

- **Fermeture du canal `stdio` (`DOCUMENTED` au niveau protocole)** : En `stdio`, la fermeture de `stdin` (EOF) ou l'arrêt du sous-processus par le client marque la fin de la session (S3).
- **Test de réactivité (`DOCUMENTED` au niveau protocole)** : La méthode `ping` permet de vérifier si l'autre extrémité répond (S4).
- **Fermeture de fenêtre vs crash vs perte temporaire (`NOT_DOCUMENTED` côté Antigravity)** :
  - Une perte temporaire de communication HTTP ou un client occupé/endormi peut ne pas répondre immédiatement sans être arrêté.
  - En `stdio`, si Antigravity maintient le processus en vie après fermeture d'une fenêtre (partage multi-fenêtres), aucune déconnexion n'est observable à la fermeture de la fenêtre.
  - En cas de crash brutal du processus hôte, `stdin` EOF ou `SIGPIPE` peut être observé par l'OS, mais ce comportement dépend du modèle de processus d'Antigravity (non documenté).

### A6 — Conséquences pour notre architecture de lease

À partir des **seules garanties documentées** :

- **`serverInstanceId`** : Doit être généré localement par le serveur MCP à son démarrage (UUID/identifiant aléatoire), car Antigravity n'en fournit pas.
- **Identité de processus (PID et identité de démarrage)** : Le serveur connaît son propre `pid` et son heure de démarrage OS, ce qui permet de détecter un redémarrage de processus même si le PID est réutilisé.
- **Heartbeat & Lease** : Doivent être gérés **par le serveur MCP lui-même** (ou entre instances du serveur partageant un stockage), avec un TTL explicite, car Antigravity ne fournit ni heartbeat applicatif ni notification garantie de fermeture de fenêtre.
- **Détection de propriétaire vivant & récupération après crash** : Ne peuvent pas reposer sur un `windowId` ou `sessionId` Antigravity (absents). Ils doivent reposer sur l'état du lease + vérification de vivacité du processus détenteur (PID + identité de démarrage) + expiration de TTL.
- **Protection contre la reprise prématurée** : Un lease ne doit jamais être repris uniquement sur absence de requête récente ; il faut combiner TTL expiré et vérification que l'instance détentrice n'est plus active.

---

## 4. Tableau de synthèse des garanties

| Domaine | Garantie évaluée                                                       | Statut                                          | Source(s)  |
| ------- | ---------------------------------------------------------------------- | ----------------------------------------------- | ---------- |
| A1      | Lancement des serveurs `stdio` en sous-processus local                 | `DOCUMENTED`                                    | S1, S2, S3 |
| A1      | Arrêt automatique en fin de contexte `Agent` (SDK Python)              | `DOCUMENTED`                                    | S2         |
| A1      | Partage ou isolation d'un serveur MCP entre plusieurs fenêtres IDE/App | `NOT_DOCUMENTED`                                | —          |
| A1      | Comportement à la fermeture d'une fenêtre IDE/App                      | `NOT_DOCUMENTED`                                | —          |
| A2      | Transmission d'un `windowId` au serveur MCP                            | `NOT_DOCUMENTED`                                | S1, S4     |
| A2      | Transmission de `clientInfo` (`name`, `version`) à l'initialisation    | `DOCUMENTED`                                    | S4         |
| A2      | Exposition des `roots` (workspace) par Antigravity                     | `PARTIALLY_DOCUMENTED`                          | S4         |
| A3      | Transmission d'un `conversationId` / `sessionId` agent                 | `NOT_DOCUMENTED`                                | S1, S4     |
| A3      | `id` JSON-RPC par requête (non durable)                                | `DOCUMENTED`                                    | S3, S4     |
| A4      | Authentification humaine sur `stdio`                                   | `NOT_DOCUMENTED` (explicitement hors OAuth MCP) | S5         |
| A4      | OAuth 2.1 optionnel sur Streamable HTTP                                | `PARTIALLY_DOCUMENTED`                          | S5         |
| A5      | Détection de fermeture du canal `stdio` (EOF) et `ping` MCP            | `DOCUMENTED`                                    | S3, S4     |
| A5      | Distinction entre fermeture de fenêtre, crash hôte et pause            | `NOT_DOCUMENTED`                                | —          |

---

## 5. Lacunes documentaires

1. **Modèle de processus multi-fenêtres d'Antigravity IDE/App** : 1 serveur MCP par fenêtre ou 1 serveur partagé pour toute l'application ?
2. **Délai et mécanisme d'arrêt `stdio`** lors de la fermeture d'une fenêtre ou de l'application.
3. **Contenu réel de `initialize`** envoyé par Antigravity (`clientInfo`, `capabilities.roots`, éventuels champs `_meta`).
4. **Comportement réel de `mcp_config.json`** par workspace vs global dans la version installée.

---

## 6. Hypothèses qui ne doivent pas être considérées comme des faits

- ❌ « Chaque fenêtre Antigravity lance son propre serveur MCP `stdio`. » _(Non documenté.)_
- ❌ « Fermer une fenêtre Antigravity tue immédiatement le serveur MCP associé. » _(Non documenté.)_
- ❌ « Le serveur MCP reçoit un identifiant de fenêtre, de conversation ou d'utilisateur humain. » _(Non documenté.)_
- ❌ « Un `id` de requête JSON-RPC ou une session Streamable HTTP identifie une session agent durable. » _(Faux selon S3/S4.)_
- ❌ « L'utilisateur connecté à Antigravity est automatiquement authentifié auprès du serveur MCP. » _(Faux selon S5.)_

---

## 7. Liste minimale des vérifications locales restantes (Phase A-Runtime)

1. **R1 — Modèle multi-fenêtres (`1 serveur/fenêtre` vs `partagé`)**
   - **Question non résolue :** Ouvrir 2 fenêtres Antigravity lance-t-il 1 ou 2 processus serveur MCP `stdio` ?
   - **Pourquoi la doc ne suffit pas :** Non documenté (lacune 1).
   - **Observation minimale :** Ouvrir 2 fenêtres avec un serveur MCP `stdio` actif et lister les PIDs (`ps`).
   - **Résultat concluant :** 1 PID = serveur partagé ; 2 PIDs distincts = isolation par fenêtre.
   - **Limites :** Peut dépendre du mode (IDE vs App) ou du même workspace vs deux workspaces différents.

2. **R2 — Contenu réel de `initialize` et `roots`**
   - **Question non résolue :** Quels champs exacts (`clientInfo`, `roots`, `_meta`) Antigravity envoie-t-il à l'initialisation ?
   - **Pourquoi la doc ne suffit pas :** La spec MCP définit le format, pas les valeurs concrètes émises par Antigravity.
   - **Observation minimale :** Logger la requête `initialize` et `roots/list` reçue par un serveur MCP de test.
   - **Résultat concluant :** Présence ou absence de `roots` et de métadonnées permettant d'identifier le workspace.
   - **Limites :** Valable uniquement pour la version d'Antigravity testée.

3. **R3 — Comportement à la fermeture d'une fenêtre**
   - **Question non résolue :** La fermeture d'une fenêtre entraîne-t-elle immédiatement `stdin` EOF / `SIGTERM` sur le serveur MCP ?
   - **Pourquoi la doc ne suffit pas :** Non documenté pour l'IDE/App (lacune 2).
   - **Observation minimale :** Fermer une fenêtre et observer les logs de sortie/signal du processus serveur MCP avec horodatage.
   - **Résultat concluant :** Fermeture immédiate vs délai de grâce vs survie du processus.
   - **Limites :** Un processus orphelin peut survivre en cas de crash simulé différemment d'une fermeture propre.

4. **R4 — Comportement en cas de crash / `kill -9` de l'hôte**
   - **Question non résolue :** En cas de crash brutal du processus hôte, le serveur `stdio` reçoit-il immédiatement EOF sur `stdin` ?
   - **Pourquoi la doc ne suffit pas :** Dépend de l'arborescence de processus (processus intermédiaire ou direct).
   - **Observation minimale :** Vérifier `ppid` du serveur MCP et tester la détection EOF côté serveur.
   - **Résultat concluant :** Confirmation que le serveur détecte la perte du parent et peut libérer/expirer son lease proprement.
   - **Limites :** À tester sur un processus de test isolé uniquement.

---

## 8. Conclusion

- **Garanties utilisables dès maintenant pour concevoir l'architecture :**
  - Le serveur MCP `stdio` est un sous-processus local géré par le runtime, avec son propre PID et environnement OS.
  - Le protocole MCP garantit `stdin`/`stdout` JSON-RPC, `initialize`/`clientInfo` et `ping`, mais **aucune** identité de fenêtre, de session agent durable ou d'utilisateur humain vérifié.
  - L'architecture de lease doit donc être **auto-contenue côté serveur** (`serverInstanceId` généré, PID + identité de démarrage, heartbeat/TTL, récupération après expiration et vérification de processus).
- **Garanties devant encore être démontrées sur l'environnement Antigravity réel :**
  - L'isolation ou le partage du serveur MCP entre plusieurs fenêtres (R1).
  - Les métadonnées exactes (`roots`, `clientInfo`) transmises à l'initialisation (R2).
  - Le comportement exact de terminaison lors de la fermeture d'une fenêtre (R3) et lors d'un crash hôte (R4).
