# MyGestia — Droits d’accès et cloisonnement des sociétés

**Version 1 · 23 décembre 2026 · Référentiel de conception et de revue**

Ce document s’applique à chaque méthode HTTP de chaque route API et à chaque fonction serveur appelable par un client, y compris les fonctions réexportées. Les règles ci-dessous définissent la cible pour les développements et les revues. Leur publication ne modifie aucun droit en production et ne vaut pas attestation de conformité du code existant.

## 1. Décider d’un accès

Pour chaque opération, identifier **qui agit, pour quelle société, sur quelles ressources, avec quel droit et pour quel effet**. Refuser si une condition requise manque ou si sa vérification échoue. Ne jamais déduire une autorisation d’un écran visible, d’un identifiant connu, d’un abonnement ou d’une sélection dans le navigateur.

1. Identifier le type d’appelant dans le tableau ci-dessous. Vérifier son identité avant toute lecture métier privée. Une session en attente du second facteur ne donne aucun droit métier.
2. Valider les paramètres côté serveur. Choisir une seule source de société selon le contrat de l’opération. Refuser les identifiants contradictoires pour une même cible. Le cookie de société active exprime un choix utilisateur.
3. Vérifier le rattachement à cette société, les droits sur l’opération et les restrictions métier. Utiliser ensuite l’identité et le périmètre issus du contrôle serveur.
4. Limiter la requête, ses relations et chaque effet externe au périmètre autorisé. Vérifier aussi les champs consultables ou modifiables.
5. Retourner les seules données nécessaires. En cas de refus, arrêter avant tout effet métier, y compris envoi, génération de lien ou mise en file. La journalisation du refus reste possible.

### Choisir le contexte

| Opération | Preuve et portée requises |
|---|---|
| API de gestion | [requireActiveSocietyRouteContext](../src/lib/api-society.ts) avec le seuil prévu. Retourner immédiatement la réponse de refus. Une société explicite doit être autorisée par le contrat. |
| Action de gestion | [requireSocietyActionContext](../src/lib/action-society.ts) pour la société cible. Pour une sélection active, résoudre la société avec [active-society.ts](../src/lib/active-society.ts) et l’identité de session. Un contexte optionnel absent termine la lecture. |
| Compte personnel | [api-auth.ts](../src/lib/api-auth.ts) ou [action-auth.ts](../src/lib/action-auth.ts). Limiter aux données du compte connecté. Toute donnée de société exige son propre contrôle. |
| Portail locataire | Résoudre le locataire actif depuis la [session du portail](../src/lib/portal-auth.ts) et [son rattachement](../src/lib/portal-tenant.ts). Restreindre les résultats à ce locataire et à sa société. |
| Partage ou lien public | Vérifier le droit attaché au lien, sa validité, sa révocation, son échéance et le mot de passe applicable. Restreindre à la ressource et à l’opération prévues. Voir [partages](securite-partages.md). |
| API publique authentifiée | Déduire la société et les opérations permises de la clé validée. Contrôler sa validité, ses permissions et l’éligibilité de la société. |
| Webhook ou retour OAuth | Vérifier la preuve du fournisseur ou la liaison du retour à la demande initiale. Résoudre le compte externe côté serveur puis vérifier sa correspondance avec la société et la ressource. Dédupliquer les événements à effet métier. |
| Tâche planifiée ou service interne | Authentifier le service, limiter sa mission et traiter chaque société dans un contexte distinct. Les fonctions internes seules restent hors des exports « use server ». |
| Administration de plateforme ou consolidation | Exiger l’autorisation propre à l’opération. Déterminer côté serveur la liste des sociétés éligibles et appliquer les règles de chaque société avant agrégation. |
| Accès anonyme | Déclarer explicitement la finalité publique, les champs publics, les limites de volume et les effets autorisés. Inscription et récupération de compte restent limitées à leur étape. |

## 2. Combiner rôle et permission

**Conventions du code.** [permissions.ts](../src/lib/permissions.ts) distingue le niveau minimal dans la société et les droits par module. Le premier suit l’ordre LECTURE, COMPTABLE, GESTIONNAIRE, ADMIN_SOCIETE, SUPER_ADMIN. Les droits par module dépendent du rattachement utilisateur–société. Quand un objet de permissions personnalisé est défini, il remplace la grille par défaut pour ce calcul. Un module absent de cet objet n’accorde aucun droit.

Le contrôle de société reconnaît le propriétaire direct ou lié par la fiche propriétaire comme ADMIN_SOCIETE dans cette société. Le contrôle par module lui accorde les permissions de cette société. L’accès consolidé et l’administration de plateforme ont leurs propres conditions. Seul un super-administrateur peut attribuer, modifier ou retirer le rôle SUPER_ADMIN.

### Grille par défaut des membres

L signifie lire, E écrire et S supprimer. Le tiret indique qu’aucun droit n’est accordé. Source de référence pour les valeurs par défaut dans [permissions-shared.ts](../src/lib/permissions-shared.ts).

| Modules | Lecture | Comptable | Gestionnaire | Admin société | Super admin |
|---|---|---|---|---|---|
| Patrimoine, baux, locataires, charges, documents, contacts | L | L | LE | LES | LES |
| Facturation, relances | L | LE | LE | LES | LES |
| Comptabilité, banque | L | LE | L | LES | LES |
| Tableau de bord | L | L | L | L | L |
| Rapports | L | L | L | LES | LES |
| RGPD | — | — | L | LES | LES |
| Utilisateurs, administration | — | — | — | LES | LES |
| Paramètres | — | — | — | LE | LES |

**Règle cible proposée pour les opérations de gestion.** Exiger le rattachement et la permission effective du module via la règle combinée de `requireSocietyAccess` ou un contrôle complémentaire `requireModulePermission`. Ajouter le seuil de rôle et les restrictions métier lorsqu’ils sont prescrits. Les conditions se cumulent. Un droit personnalisé ne lève pas un seuil obligatoire. Toute évolution des droits existants doit faire l’objet d’une décision métier explicite.

- Lecture, recherche, export et téléchargement exigent `read`. Définir les restrictions supplémentaires des exports et des pièces sensibles.
- Création, modification, import, invitation et envoi exigent `write`. Suppression physique ou logique exige `delete`. Pour une opération composée, vérifier chaque effet.
- **Exemple bancaire.** Pour une écriture bancaire ordinaire, un seuil COMPTABLE inclut aussi GESTIONNAIRE. La permission `banque.write` distingue les deux profils par défaut. Une pièce bancaire réservée aux administrateurs conserve sa restriction spécifique.
- **Exemple de changement de société.** Une personne gestionnaire de A et lectrice de B conserve les droits de lecture de B quand elle travaille dans B. Ne jamais retenir son rôle maximal toutes sociétés confondues.

### Utilisation dans le code

Définir la règle côté serveur. Les exemples ci-dessous utilisent les mêmes droits pour une lecture de fiche locataire.

```ts
const lectureFiche = {
  minRole: "GESTIONNAIRE", module: "locataires", permission: "read",
} as const;

// Action serveur
const context = await requireSocietyActionContext(societyId, lectureFiche);

// Route API
const route = await requireActiveSocietyRouteContext({
  minRole: lectureFiche.minRole,
  access: { module: lectureFiche.module, permission: lectureFiche.permission },
});
if (route instanceof NextResponse) return route;
```

Le contrôle combiné de [permissions.ts](../src/lib/permissions.ts) utilise le même rattachement pour le seuil et la permission. La décision est recalculée par opération. La règle doit contenir un module et une permission valides, y compris pour le propriétaire. Un objet personnalisé incomplet ne confère aucun droit sur les modules absents. Une liste mal formée est refusée pour le module concerné. La vérification de la société ne remplace jamais le filtre de la requête métier.

### Affectation des droits lors de la migration

Les droits ci-dessous s’ajoutent aux seuils métier. Ils ne changent ni les rattachements existants ni les valeurs stockées de `modulePermissions`.

Le test Chorus Pro exige une société active, le rôle minimal `ADMIN_SOCIETE` et le droit `parametres.write` avant tout appel à PISTE. Le paiement manuel et la saisie budgétaire vérifient que le compte bancaire ou comptable appartient à la société. Les lectures de détail écartent les rattachements inter-sociétés historiques.

| Opération | Règle retenue |
|---|---|
| Fiche locataire | Lecture ou écriture de Locataires. La suppression exige son droit propre. |
| Import de données | Écriture dans le module de destination. Les lots et immeubles relèvent de Patrimoine, les locataires de Locataires et les contacts de Contacts. Un type inconnu produit une erreur. |
| Fusion | Niveau Admin société, écriture et suppression sur le module cible. La recherche de doublons exige la lecture. |
| Consultation des notifications | Lecture du Tableau de bord et identité du destinataire pour consulter, marquer comme lu ou retirer une notification personnelle. L’envoi à un tiers demande le niveau Gestionnaire et l’écriture dans Relances. |
| Assistant IA | Lecture du Tableau de bord et de chaque module alimentant le contexte, via `alsoRead` pour Patrimoine, Baux, Locataires et Facturation. |
| Import de bail | Écriture dans Baux, lecture des fiches utilisées, écriture pour les nouvelles fiches de Patrimoine et Locataires. Lecture de Contacts si un mandataire est désigné. |
| Fil d’Ariane | Lecture du Tableau de bord puis du module de chaque segment. Omettre les libellés sans droit et désactiver la mise en cache de la réponse. |
| Audit et demandes RGPD | Lecture du journal via Administration. Lecture ou écriture de RGPD selon l’opération. Le seuil Admin société reste obligatoire. |
| Recherche globale | Déterminer les catégories lisibles pour l’utilisateur et la société avant de lancer les requêtes. Exclure les autres catégories des résultats. |
| Fichiers internes | Lecture de Facturation pour les factures et quittances, Baux pour les baux et Documents pour les dossiers documents, diagnostics et portail. Les restrictions bancaires restent cumulatives. |
| Dépôt signé | Écriture de Documents pour les pièces, Paramètres pour le logo. La lecture du logo relève du Tableau de bord. Pour les fichiers temporaires, distinguer la propriété personnelle du droit de lecture de Documents dans la société. |
| Banque et emprunts | Banque pour les comptes, les prêts, les imports bancaires et les prélèvements SEPA. Le gestionnaire qui doit effectuer une écriture bancaire a besoin du droit correspondant dans la société. |
| Factures fournisseurs | Charges pour la gestion de la pièce. Banque pour le paiement et le rapprochement bancaire. |
| Relevés et régularisations | Facturation pour les ajustements du compte locataire et les comptes rendus de gestion. Charges pour le calcul annuel qui crée des régularisations. |
| Abonnement et IA | Lecture des informations communes via Tableau de bord. Paramètres et seuil prévu pour modifier la configuration. |

**Avant mise en service**, vérifier avec les responsables métier les droits des utilisateurs qui effectuent des suppressions, importent des relevés bancaires ou régularisent des charges. Attribuer précisément les droits nécessaires dans chaque société. Une personnalisation remplace la grille de la société pour ce membre. Elle doit conserver les droits qui restent nécessaires.

Le [test de cohérence](../src/lib/society-policy.test.ts) compare API, actions et sélection de société active sur la grille par défaut. Il couvre aussi les droits personnalisés de deux sociétés et l’absence d’adhésion. Les scénarios métier qui exigent un droit supplémentaire l’accordent explicitement dans les données fictives. Les règles des utilisateurs réels ne sont jamais modifiées par ces tests.

**Périmètre.** Les fonctions de gestion imposent la règle par leur signature TypeScript et au moment de la décision. Le contrôle de rattachement réservé à la navigation ne vaut pas autorisation métier. ESLint restreint son import depuis les actions et routes. Les identités techniques, les accès personnels, les liens publics, les données consolidées et le portail ont des contrats distincts. La migration ne constitue pas une attestation opération par opération.

## 3. Maintenir le périmètre jusqu’au dernier effet

| Étape | Règle de mise en œuvre |
|---|---|
| Lecture | Filtrer par société et identifiant dans la requête. Appliquer le statut actif ou la règle d’archivage prévue. Pour une entité indirecte, suivre le parent, par exemple lot → immeuble → société. |
| Relations | Vérifier chaque référence reçue, y compris dans les mises à jour partielles et les relations imbriquées. Utiliser les [contrôles d’appartenance](../src/lib/society-ownership.ts). Valider séparément la présence des champs obligatoires. |
| Création | Construire les données depuis une liste de champs admis. Fixer la société et l’auteur depuis le contexte validé. Réserver les transferts de société à une opération dédiée. |
| Modification ou suppression | Conserver la condition de société dans l’écriture ou une garantie transactionnelle équivalente. Contrôler le nombre de lignes affectées. En cas de concurrence, préserver les conditions métier jusqu’à la validation. |
| Lots et imports | Comparer les identifiants distincts demandés au périmètre autorisé. Par défaut, annuler le lot entier si un élément est hors périmètre. Documenter tout traitement partiel et ses garanties. |
| Recherche et consolidation | Appliquer les limites avant calcul des totaux, pagination, suggestions, jointures et export. Une liste vide de sociétés autorisées produit un résultat vide. |
| Fichiers | Construire ou valider le chemin avec les [règles de stockage](../src/lib/society-storage-path.ts). Vérifier la catégorie, la société et l’objet avant toute signature. Pour un fichier temporaire, vérifier le titulaire. Les routes de consultation et de dépôt signé peuvent utiliser la société du chemin ou de la demande après validation. |
| Cache et tâches différées | Isoler les résultats par société et par portée de lecture, utilisateur compris si nécessaire. Après révocation, ne plus servir les données privées. Réévaluer les droits au traitement d’une tâche déléguée à un utilisateur. |
| Effets externes | Vérifier société, destinataire, compte fournisseur et pièces jointes avant envoi. Prévoir une clé d’idempotence liée à la société et à l’opération pour les effets non répétables. |

Les filtres automatiques Prisma et les politiques de base de données complètent les contrôles métier. Appliquer les mêmes règles aux requêtes SQL directes, aux téléchargements et aux réponses en flux.

## 4. Réponses, confidentialité et traçabilité

- Pour les API de gestion, utiliser 401 si la session manque, 400 si la société requise manque, 403 si le droit est refusé. Pour une ressource hors périmètre, renvoyer la même réponse que pour une ressource introuvable, généralement 404. Pour une action serveur, conserver le contrat d’erreur métier équivalent.
- Vérifier les protections d’origine applicables aux mutations par cookie. Réserver les lectures sans effet métier aux méthodes de consultation. Borner la taille des entrées, la pagination et la fréquence des opérations coûteuses.
- Sélectionner explicitement les champs retournés. Exclure secrets, jetons, données bancaires non nécessaires et erreurs internes des réponses, journaux et outils de suivi.
- Tracer les changements de droits, les exports sensibles, les opérations administratives et les refus significatifs. Conserver acteur ou service, société validée si connue, opération, référence interne, résultat, heure et identifiant de corrélation. Restreindre l’accès aux traces.

## 5. Critères d’acceptation

Utiliser des données fictives. Pour chaque méthode HTTP et action, conserver les références des tests applicables et justifier les cas sans objet.

| Situation | Résultat attendu |
|---|---|
| Identité valide, société et permission correctes | Seuls les champs et effets prévus sont produits. |
| Session absente ou second facteur en attente | Aucune donnée privée ni mutation métier. |
| Membre de A uniquement, ressource de B | Aucune donnée de B, y compris dans les totaux ou les fichiers. Aucun effet sur B. |
| Membre de A et B avec droits différents | Les droits et ressources de la société cible déterminent le résultat. |
| Rôle suffisant, permission personnalisée retirée | L’opération soumise à cette permission est refusée. |
| Permission présente, seuil obligatoire non atteint | L’opération est refusée. |
| Référence liée ou élément d’un lot hors périmètre | Le traitement respecte la règle d’atomicité déclarée. Aucun rattachement croisé. |
| Accès retiré, lien expiré ou tâche différée | La décision actuelle est respectée, y compris pour les données en cache. |
| Appel répété ou concurrent | Aucun effet externe en double et aucune modification hors du périmètre autorisé. |

### Fiche à joindre à la revue de chaque opération

- [ ] Chemin et méthode HTTP ou nom et fichier de l’action, finalité et responsable.
- [ ] Type d’appelant, preuve d’identité, source de société et contrôle serveur.
- [ ] Module et permission, seuil éventuel, règles propres au propriétaire et au cumul de sociétés.
- [ ] Ressources, relations, champs, filtres de lecture et conditions d’écriture.
- [ ] Fichiers, cache, destinataires, tâches, erreurs et traces.
- [ ] Cas autorisé et refus applicables, références des tests et résultats.
- [ ] Pour chaque dérogation, justification, périmètre, mesure compensatoire, responsable, validation et date de réexamen.

Une revue conclut **conforme**, **écart à traiter** ou **non vérifié** pour chaque exigence applicable. Une conclusion de conformité requiert une preuve. Ne pas étendre le résultat d’une méthode aux autres méthodes du même fichier.

### Délégation des accès hors session de gestion

Le [registre des routes déléguées](../src/lib/delegated-routes.ts) définit les chemins que le proxy transmet sans imposer une session de gestion. Chaque route conserve la responsabilité d’autoriser l’opération. Le test du registre compare les chemins aux fichiers des six familles. Il ne valide ni les méthodes HTTP ni les filtres SQL.

| Famille | Règle |
|---|---|
| Portail locataire | La connexion, l’activation et le lien magique fixent la société du locataire dans la session signée. Le résolveur exige ce couple société et locataire, un accès actif et une adresse toujours habilitée. Les sessions antérieures doivent être renouvelées. |
| Partage de dataroom | Le partage doit désigner une société, être actif, protégé par mot de passe et non expiré. Les contrôles communs s’appliquent aussi à la vérification d’adresse. Les documents restent filtrés par société. La signature exige une autorisation globale et aucun blocage sur la pièce. Sinon seule la fiche est visible. |
| API v1 | Une clé doit porter une société et une valeur booléenne de lecture seule. La société provient de la clé. La documentation OpenAPI conserve son accès par session ou clé. |
| Recherche publique | La recherche SIRET reste anonyme et limitée par adresse IP. Elle ne donne aucun droit sur une société. |
| Tâches planifiées | Le secret de tâche autorise le service. Les traitements multisociétés conservent leurs règles de sélection. Les sondes utilisent leur propre secret et exigent Bearer. |
| Webhooks | Conserver la validation propre à chaque fournisseur et la résolution du rattachement métier dans le traitement. |

Les codes de connexion et d’activation sont consommés par une écriture conditionnelle sur la version du code, son échéance et le rattachement actif. Une seule mise à jour réussie autorise l’ouverture de session. En cas d’interruption après consommation, demander un nouveau code.

### Références

Consulter les [conventions MyGestia](../CLAUDE.md) et les recommandations OWASP sur [les autorisations](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) et [l’isolation entre clients](https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html).

### Tests de non-régression des accès

Les cinq suites suivantes utilisent les contrôles d’autorisation de l’application avec des sessions et des réponses Prisma fictives. Elles ne modifient aucune donnée réelle.

| Suite | Contrats exercés | Cas |
|---|---|---:|
| [Accès de gestion](../src/test/access-contracts.test.ts) | Contrôles communs des routes et actions, sur 16 modules et trois permissions. A possède le droit demandé, B possède les autres droits avec un rôle supérieur, C ne possède aucun rattachement. | 48 |
| Même suite | GET et PATCH des notifications, GET des catégories de charges, GET de la liste et du détail des catégories de société, six actions de notification. Vérification des filtres Prisma et des refus sans traitement métier. | 44 |
| [Portail locataire](../src/test/portal-scope.test.ts) | Treize méthodes HTTP et modification des coordonnées. Les trois scénarios sont la révocation, le changement de société et un autre dossier à la même adresse électronique. | 42 |
| [Gestion et administration](../src/test/management-contracts.test.ts) | GET du journal et de son export, GET et POST des demandes RGPD, GET de leur export et POST de leur traitement. | 24 |
| Même suite | Six actions de contacts, cinq de modèles de bail, quatre de correspondances comptables et attestation d’identité RGPD. | 60 |
| [Emprunts](../src/test/loan-contracts.test.ts) | Les 16 actions exportées par le module Emprunts et POST de lecture PDF. Les droits Banque sont attribués séparément dans deux sociétés. La simulation de quota interrompt le parcours autorisé avant tout envoi de PDF. | 51 |
| [Navigation entre sociétés](../src/test/society-navigation.test.ts) | GET des contacts, du détail d’un contact, des modèles de bail, de la recherche documentaire et du fil d’Ariane. Vérification des libellés au retour dans la société initiale. | 13 |

Pour les exécuter, lancer `npx vitest run src/test/access-contracts.test.ts src/test/portal-scope.test.ts src/test/management-contracts.test.ts src/test/loan-contracts.test.ts src/test/society-navigation.test.ts`. Un cas sur un contrôle commun ne vaut pas exécution de chaque fonction qui l’utilise. Les tests de filtres Prisma ne remplacent pas une validation des résultats en base.

### Parcours métier complémentaires

Les [tests fonctionnels des API et actions serveur](tests-fonctionnels-api-actions.md) complètent ces scénarios avec des bases PostgreSQL en mémoire et des services simulés. Leur mesure de couverture porte sur les fonctions exécutées. Elle ne modifie pas les critères d’acceptation des autorisations.

### Affichage et personnalisation

La fiche utilisateur transmet les 16 modules définis dans `permissions-shared.ts`. La validation accepte cette grille et les grilles partielles, sans compléter les modules absents. Pour les pages de gestion, `requirePageSocietyContext` renvoie le rattachement vérifié et transforme un refus en page introuvable. Les commandes de révision, de signature et de restauration exigent aussi l’écriture dans leur module respectif. Les actions serveur répètent le contrôle indépendamment de l’affichage.

### Invitations et contributions de dataroom

GET et POST sur /api/dataroom/[token] partagent les contrôles de société, échéance, statut, mot de passe, engagement et droits de groupe. Une invitation exige le code de l’adresse liée. Le POST sert les fichiers à la demande, collecte les questions privées et accepte les pièces des contributeurs en mode masqué. Les opérations internes de préparation, publication et invitation exigent documents.write et le rôle gestionnaire. L’état locatif exige aussi patrimoine.read et baux.read. Voir [le guide](dataroom.md).

En mode signature Enterprise, le serveur lie le défi à l’accord et au nom déclaré. Une transaction sous verrou de salle vérifie le partage et enregistre la preuve avec une empreinte unique du défi. Le jeton de lecture est lié à la référence du justificatif. Les routes de lecture et de dépôt contrôlent le sceau. La suppression applicative d’une salle signée est bloquée sous le même verrou.

### Parcours avancés de dataroom

Les routes envelope, invest et workspace sous /api/dataroom/[token] sont déléguées. La première contrôle l’invitation avant signature et le retour DocuSign est traité par le webhook authentifié. Les deux autres imposent une invitation et les contrôles du visiteur. Vérifier les droits de publication pour chaque destinataire. Les notes sont privées par invitation. Les actions de clôture exigent un gestionnaire avec documents en écriture. Voir [le guide](dataroom-plus.md).

### Transferts

La page /transfer/[token] et POST /api/transfer/[token] utilisent une invitation personnelle et la vérification par code e-mail. La gestion via /transferts requiert documents en écriture et un gestionnaire de la société active. Aucun accès public au stockage. La tâche /api/cron/transfers-purge vérifie le secret de tâche avant toute écriture. Voir [le guide](dataroom-lot-13.md) pour le service d’analyse séparé et les limites de révocation.

## Mesures du 26 décembre 2026

- Une session gestionnaire expire côté serveur après dix minutes sans activité signalée. La date de référence est signée dans le JWT. Le navigateur envoie une mise à jour lors des interactions, espacée de 30 secondes au minimum, et à la demande explicite de maintien. Une simple lecture ne prolonge rien. L’expiration ne protège pas contre l’utilisation active d’une session déjà compromise.
- L’écriture conditionnelle du compteur de connexion vérifie l’état, l’empreinte du mot de passe et le verrou courant. Cinq échecs verrouillent le compte quinze minutes. Un conflit déclenche une relecture. Le portail effectue les deux recherches d’identité et une comparaison bcrypt, puis traite les demandes de courriel après la réponse.
- Les POST de pages sans session complète partagent dix demandes par minute par IP, en plus des quotas spécialisés. Les inscriptions et renvois partagent trois demandes par heure par adresse. La réinitialisation de mot de passe dispose d’un quota distinct de trois demandes par heure. Le renvoi ne rétablit pas les cinq essais de confirmation par quart d’heure.
- Les appels cron partagent un quota de 120 demandes par minute par IP. Les téléchargements et dépôts participent au quota API de 60 requêtes par dix secondes par utilisateur connecté. L’enregistrement de documents a un quota dédié de 60 par minute et par utilisateur. Vérifier les pointes des imports groupés avant mise en service. Les compteurs en mémoire restent locaux à une instance sans Upstash. Hors Vercel, configurer uniquement un en-tête IP réécrit par le proxy de confiance.
- Un secret cron défini de moins de 32 caractères empêche la validation de la configuration en production. La réparation des abonnements exige aussi le rôle super administrateur et répond avec les seuls compteurs. Le test de courriels est désactivé en production et sans destinataire configuré.
- Powens utilise un état aléatoire valable trente minutes, lié à l’auteur et à la connexion, consommé une fois. Les retours ouverts avant la mise à jour doivent être relancés. Les contrôles de société et de rôle restent nécessaires.
- Après contrôle de signature, DocuSign et GoCardless acceptent les événements datés de sept jours au plus, avec cinq minutes de tolérance dans le futur. La table VerificationToken réserve chaque événement pendant cinq minutes, puis conserve son empreinte pendant la fenêtre de rejeu. Une erreur libère la réservation. Une livraison tardive rejetée nécessite une vérification métier. La purge RGPD supprime les marques expirées et les états Powens inutilisés.
- Les chemins sont vérifiés avant signature ou téléchargement. Le portail utilise des liens applicatifs. Le classement bancaire enregistré en base survit aux changements de métadonnées et se propage aux contrôles des versions. La détection repose sur les indices disponibles. Une image sans texte, sans métadonnées bancaires et sans lecture exploitable ne peut pas être classée automatiquement avec certitude.

Voir les [contrôles complémentaires et risques résiduels](securite-vague2.md).

La [suite de la revue indépendante](securite-vague2.md#suite-de-la-revue-indépendante) complète les conditions de reprise des notifications, les délais de sélection d’un dossier, le contrôle du PDF à signer et le traitement des quotas pendant une interruption Redis.

## PDF du bail après plusieurs dépôts

Après un dépôt confirmé, la fiche garde la même référence pour « Voir » et la signature. Si un rafraîchissement annonce un autre PDF, `getCurrentLeasePdf` relit le bail non supprimé de la société avec le droit de lecture des baux. En l’absence de fichier direct, la même sélection GED que sur la fiche s’applique. Seule la référence interne ou une absence de fichier est retournée.

Une réponse antérieure à un nouveau dépôt est ignorée. Si la relecture échoue, la fiche signale l’erreur et conserve la dernière référence confirmée. Rechargez la fiche avant de signer. Voir `lease-detail-tabs.test.tsx` et `src/actions/lease.test.ts`.

### Courrier papier
Actions postalOrder, postalHistory et postalStatus sous société active, hors démo, GESTIONNAIRE avec relances.write ou baux.write pour les demandes triennales. Le webhook Stripe signé contrôle session, devise, montant, taxes et environnement avant réservation atomique. GET /api/cron/postal-proofs vérifie CRON_SECRET, exclut les démos et ne peut pas expédier.
