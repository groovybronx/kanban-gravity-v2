# TU-2 — Phase A-Doc : Revue documentaire Antigravity & MCP

**Date de révision :** 2026-12-12  
**Statut :** Revue documentaire ciblée, sans test runtime ni modification du code applicatif.  
**Périmètre runtime visé :** Antigravity IDE utilisé comme hôte du serveur MCP local `stdio`. Les comportements de l'Antigravity App et du Python SDK ne sont pas assimilés à ceux de l'IDE.

---

## 1. Conclusion exécutive

La revue des ressources du dépôt, de la documentation Antigravity live et du dépôt public Google `google-antigravity/antigravity-sdk-python` confirme que **les incertitudes déterminantes pour TU-2 concernent toujours le cycle de vie réel du serveur MCP `stdio` dans Antigravity IDE, notamment entre plusieurs fenêtres**.

Deux corrections importantes sont apportées à l'analyse précédente :

1. **Le Python SDK expose bien un identifiant durable de conversation.** `Agent.conversation_id` est attribué par le runtime et peut être réutilisé pour reprendre une session. L'ancienne formulation générale « Antigravity ne documente aucun sessionId/conversationId » était donc trop large. Cette API appartient au SDK et ne prouve pas qu'un tel identifiant soit transmis au serveur MCP lancé par l'IDE.
2. **Les configurations MCP de l'IDE et du SDK doivent être distinguées.** La documentation live précise que le SDK reçoit ses serveurs via `mcp_servers=[...]` et ne charge pas automatiquement les fichiers `~/.gemini/config/mcp_config.json` ou `.agents/mcp_config.json`. Les ressources locales décrivent principalement la configuration des surfaces IDE/App et ne doivent pas être extrapolées au SDK.

**Décision pratique :** conserver une courte Phase A-Runtime, limitée à trois observations utiles (R1–R3). R4 devient conditionnel : ne pas tuer le véritable processus hôte Antigravity. Aucun nouvel approfondissement documentaire n'est requis avant ces observations.

---

## 2. Sources examinées et hiérarchie

### 2.1 Ressources du dépôt Kanban Gravity V2

Ressources ajoutées par le Product Owner dans le commit `e79b1c2b241cf50802ca942f6498baa3fd53a3a5` :

- `RESSOURCES/antigravity_guide/SKILL.md`
- `RESSOURCES/antigravity_guide/references/{app,ide,sdk,cli}.md`
- `RESSOURCES/agy-customizations/SKILL.md`
- `RESSOURCES/agy-customizations/docs/mcp_servers.md`
- Les références de création de plugins, MCP Apps et navigation UI.

Ces fichiers constituent notre **corpus local de référence fourni par le Product Owner**. Ils sont utiles pour l'orientation et les procédures, mais chaque affirmation doit rester attachée à la surface concernée (IDE, App, CLI ou SDK) et être vérifiée contre la documentation live lorsqu'elle touche au comportement runtime.

### 2.2 Documentation officielle Antigravity live

- MCP — documentation générale : <https://antigravity.google/docs/mcp/>
- MCP — Antigravity IDE : <https://antigravity.google/docs/ide/mcp>
- Getting Started : <https://antigravity.google/docs/getting-started/>
- SDK API reference : <https://antigravity.google/docs/sdk/reference/>
- SDK sessions and context : <https://antigravity.google/docs/sdk/sessions/>
- SDK quickstart : <https://antigravity.google/docs/sdk/quickstart/>

La documentation live distingue explicitement les surfaces Antigravity et décrit les options de configuration propres à chacune.

### 2.3 Dépôt public Google

- Dépôt : <https://github.com/google-antigravity/antigravity-sdk-python>
- Fichier `google/antigravity/agent.py` consulté au commit `97c5c53d0741c601ea8c2401497cad3b5ee8dc98` :
  <https://github.com/google-antigravity/antigravity-sdk-python/blob/97c5c53d0741c601ea8c2401497cad3b5ee8dc98/google/antigravity/agent.py>
- Architecture SDK : <https://github.com/google-antigravity/antigravity-sdk-python/blob/main/skills/google-antigravity-sdk/references/architecture.md>
- Intégration MCP SDK : <https://github.com/google-antigravity/antigravity-sdk-python/blob/main/skills/google-antigravity-sdk/references/mcp_integration.md>
- API Conversation : <https://github.com/google-antigravity/antigravity-sdk-python/blob/main/google/antigravity/conversation/conversation.py>

**Limite de portée :** ce dépôt public est celui du Python SDK. Il n'est pas le code source de l'application Antigravity IDE ni de son Language Server. Il documente le comportement du SDK, pas le partage multi-fenêtres de l'IDE.

### 2.4 Spécification MCP

- Spécification : <https://modelcontextprotocol.io/specification>
- Les règles de protocole (`initialize`, `clientInfo`, capacités `roots`, `roots/list`, transport `stdio`) définissent ce qu'un client MCP peut envoyer, pas les valeurs ni les choix d'implémentation propres à Antigravity.

---

## 3. Conclusions corrigées

### A1 — Lancement et cycle de vie des serveurs MCP

- **IDE — serveur local `stdio` : DOCUMENTÉ.** La documentation Antigravity IDE décrit une commande locale configurée dans `mcp_config.json`, lancée comme processus serveur local et connectée par `stdin/stdout`.
- **IDE — configuration : DOCUMENTÉ.** La documentation live mentionne la configuration globale `~/.gemini/config/mcp_config.json` et la configuration workspace `.agents/mcp_config.json`. Les options exactes doivent être prises depuis la documentation live correspondant à la surface et à la version testées.
- **SDK — serveur `stdio` : DOCUMENTÉ séparément.** Le SDK accepte des configurations explicites `McpStdioServer` dans `LocalAgentConfig(mcp_servers=[...])` et lance/gère le processus MCP dans son propre pipeline.
- **SDK — chargement automatique de fichiers de configuration : NON.** La documentation live indique que le SDK ne charge pas automatiquement les fichiers MCP utilisateur ou workspace. Ne pas appliquer au SDK les règles de configuration IDE.
- **Partage ou isolation entre fenêtres IDE : NON DOCUMENTÉ.** Aucun document consulté ne garantit un processus par fenêtre ou un processus partagé.
- **Fermeture d'une fenêtre IDE : NON DOCUMENTÉ.** Les contrôles UI de gestion/redémarrage des serveurs ne spécifient pas précisément les signaux OS ou le délai d'arrêt à la fermeture d'une fenêtre.

### A2 — Identité de la fenêtre et du workspace

- **Identifiant de fenêtre transmis au serveur MCP : NON DOCUMENTÉ.**
- **`clientInfo` : DOCUMENTÉ au niveau MCP.** Il décrit le client logiciel et sa version, pas une fenêtre unique.
- **Capacité `roots` : DÉFINIE PAR MCP, émission par Antigravity à vérifier.** Il faut distinguer la déclaration de capacité `roots` dans `initialize`, l'éventuelle requête ultérieure `roots/list`, et les URI effectivement retournées.
- **Identité de processus : OBSERVABLE côté OS.** Le serveur peut relever son PID et son PPID, mais l'arborescence interne des processus Antigravity n'est pas déduite de la seule documentation.

### A3 — Identité de session/conversation

- **Correction importante — SDK : DOCUMENTÉ.** Le SDK expose `Agent.conversation_id` (et `Conversation.conversation_id`). La documentation API indique que l'identifiant est attribué par le runtime et peut être fourni à la configuration pour reprendre une session. Le code de `agent.py` indique qu'il devient disponible après démarrage et échange d'au moins un message.
- **SDK : une instance Agent crée une Conversation.** La documentation du SDK précise qu'une instance Agent crée une conversation et que plusieurs conversations indépendantes nécessitent plusieurs instances Agent.
- **IDE → serveur MCP : NON DOCUMENTÉ.** Rien dans les sources examinées ne démontre que l'identifiant de conversation SDK, ou un équivalent IDE, soit inclus dans les messages MCP, l'environnement du processus MCP ou les arguments de lancement.
- **Conséquence :** ne pas affirmer qu'Antigravity ne possède aucun identifiant de session. Affirmer uniquement que **l'exposition d'un tel identifiant au serveur MCP de l'IDE n'est pas documentée**.

### A4 — Identité humaine et autorisation

- **Transport `stdio` :** le serveur reçoit un processus local et son environnement OS. Cela ne constitue pas, à lui seul, une preuve d'identité humaine applicative.
- **Transport HTTP :** les mécanismes d'authentification disponibles dépendent de la configuration du serveur distant et des capacités réellement activées.
- **Conclusion :** ne pas déduire qu'un utilisateur connecté à l'interface Antigravity est automatiquement authentifié auprès d'un serveur MCP local.

### A5 — Déconnexion et disparition du client

- **EOF sur stdin :** observable par un serveur `stdio` lorsque son entrée est fermée. Cela indique la fermeture du canal, mais ne permet pas à lui seul de distinguer fermeture d'une fenêtre, fermeture de l'application, crash d'un processus parent ou autre fermeture du pipe.
- **Signal OS et sortie du processus :** `SIGTERM`, EOF et code de sortie sont des observations distinctes. Les consigner séparément ; ne pas les présenter comme un même événement.
- **Processus encore vivant :** un serveur MCP peut survivre à la disparition d'une fenêtre si son parent ou un gestionnaire intermédiaire le conserve. Il faut observer le processus et tester l'accès depuis une fenêtre sœur.

### A6 — Conséquences pour le modèle de lease

Les conclusions d'architecture déjà identifiées restent valables, avec une précision supplémentaire :

- `serverInstanceId` est généré par chaque instance serveur au démarrage.
- L'identité de processus comprend au minimum PID et identité de démarrage, pour éviter de confondre un PID réutilisé avec l'ancien processus.
- Heartbeat et lease sont gérés côté serveur/stockage, sans dépendance à un identifiant de fenêtre non garanti.
- **Trois notions doivent rester distinctes :**
  1. processus serveur vivant ;
  2. client MCP encore connecté ;
  3. propriétaire autorisé à conserver ou reprendre le lease.
- Un TTL expiré ou un `serverInstanceId` différent ne prouve pas que l'ancien propriétaire est mort ni qu'il ne peut plus écrire. La reprise sûre exigera toujours une stratégie de fencing/CAS ou un mécanisme équivalent, étudié dans la vraie Phase D.

---

## 4. Phase A-Runtime minimale — à exécuter maintenant

Les tests visent **Antigravity IDE uniquement**, avec un serveur MCP de diagnostic jetable, sans base V1/V2 ni données personnelles. Ils doivent être exécutés dans une seule session contrôlée et produire un court rapport factuel.

### R1 — Topologie multi-fenêtres

**Question :** deux fenêtres Antigravity IDE utilisant le même serveur MCP configuré lancent-elles un processus serveur partagé ou des processus distincts ?

**Procédure minimale :**

1. Démarrer une fenêtre IDE avec le serveur MCP de diagnostic et relever le processus serveur (PID, PPID, commande, heure de démarrage).
2. Ouvrir une seconde fenêtre IDE avec le même workspace et la même configuration.
3. Relever à nouveau les processus, leurs parents et les connexions/canaux observables.
4. Appeler un outil de diagnostic depuis chaque fenêtre pour confirmer que chacune utilise bien le serveur observé.

**Interprétation :** ne pas conclure sur le seul nombre de PID. Comparer l'état avant/après l'ouverture de la seconde fenêtre, l'arbre de processus et l'activité des deux clients. Si le résultat dépend du workspace, noter ce fait sans élargir immédiatement la matrice de tests.

### R2 — Initialisation MCP et roots

**Question :** quelles informations Antigravity IDE transmet-il réellement au serveur ?

**Procédure minimale :**

1. Journaliser la requête `initialize` reçue par le serveur de diagnostic.
2. Conserver `clientInfo` et les capacités annoncées, en particulier `roots`.
3. Observer séparément si le client envoie ensuite `roots/list` et quelles racines sont retournées.
4. Masquer les chemins personnels dans le rapport ; conserver seulement les éléments nécessaires à l'analyse (présence, nombre, type de workspace, même/différent).

**Important :** ne pas rechercher `_meta` comme si sa présence était garantie dans `initialize`. Journaliser les champs réellement présents sans imposer de champ non établi par le schéma MCP.

### R3 — Fermeture propre d'une fenêtre et impact sur la fenêtre sœur

**Question :** que devient le serveur MCP lorsqu'une seule fenêtre IDE est fermée alors qu'une seconde reste ouverte ?

**Procédure minimale :**

1. Avec les deux fenêtres ouvertes et fonctionnelles, fermer proprement une seule fenêtre.
2. Observer séparément EOF sur stdin, signal reçu, code de sortie, PID encore vivant et évolution de l'arbre de processus.
3. Depuis la fenêtre sœur, appeler de nouveau l'outil de diagnostic.
4. Si le serveur était propre à la fenêtre fermée, relever le délai entre fermeture et terminaison.

**Interprétation :** distinguer arrêt du client, arrêt du serveur et disponibilité du serveur pour la fenêtre restante. Ne pas assimiler fermeture d'une fenêtre à fermeture complète de l'application.

### R4 — Crash brutal : conditionnel, pas un test initial

Ne pas envoyer de `SIGKILL` au véritable processus Antigravity ni provoquer un crash de l'IDE actif.

R4 ne sera ajouté que si R1–R3 révèlent un processus serveur orphelin ou une ambiguïté qui change le choix de lease. Dans ce cas, utiliser un petit hôte parent jetable qui lance un serveur enfant de test, puis tuer uniquement ce parent contrôlé. Ce test caractérisera le comportement OS/pipe de ce montage isolé ; il ne sera pas présenté comme preuve du comportement interne d'Antigravity.

---

## 5. Critères de sortie et décision

La Phase A-Runtime est suffisante pour cette étape dès que :

- R1 établit la topologie réellement observée dans le scénario IDE testé ;
- R2 établit le contenu réel de `initialize` et le comportement effectif de `roots` ;
- R3 établit l'effet de la fermeture d'une fenêtre sur le serveur et sur la fenêtre sœur.

Le rapport doit contenir la version/build Antigravity, macOS, les observations brutes utiles (sans secrets ni chemins personnels), les limites et une conclusion par question.

**Pas de nouvelle préparation après ces trois tests.** Si un résultat reste indéterminé, consigner précisément l'incertitude et ne lancer qu'une expérience complémentaire justifiée par ce résultat.

Aucun changement d'ADR, de schéma, de protocole de lease ou de code produit n'est autorisé par cette revue documentaire. La Phase D réelle reste séparée et nécessaire pour valider liveness, fencing/CAS, récupération et protection des instances sœurs.

---

## 6. Éléments à ne plus considérer comme acquis

- « Antigravity n'a aucun identifiant de conversation » — **faux pour le Python SDK** ; non documenté pour son exposition au serveur MCP de l'IDE.
- « Le SDK charge automatiquement le fichier MCP global ou workspace » — **contredit par la documentation live actuelle du SDK**.
- « Un PID par fenêtre / deux PID pour deux fenêtres » — conclusion trop simpliste sans comparaison temporelle, arbre de processus et appels depuis chaque fenêtre.
- « EOF, SIGTERM et arrêt du processus sont équivalents » — faux ; ce sont des observations distinctes.
- « Un TTL expiré prouve que le propriétaire précédent est mort » — faux sans vérification indépendante et protection contre le split-brain.
- « Tuer le processus hôte Antigravity valide le comportement de crash » — non acceptable sur l'environnement utilisateur ; R4, si nécessaire, doit rester isolé et explicitement limité.
