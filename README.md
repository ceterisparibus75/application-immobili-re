# MyGestia — Application SaaS de gestion locative

## Portail locataire · coordonnées et assurance

[Guide des vingt changements](docs/portail-profil-assurance.md). Les formulaires se réinitialisent au changement de dossier. Le profil n’envoie que les champs modifiés. Le dépôt d’assurance exige une confirmation datée et distingue les réponses incertaines. Aucun nouveau droit ni stockage local.

## Suivi de trésorerie et des prêts

Dans Prévisionnel, chaque prêt signalé dispose du lien « Ouvrir la fiche », y compris sans tableau. Vérifiez la société et le prêteur. La navigation sélectionne cette société. Dans la fiche, choisissez « Retour au prévisionnel » pour reprendre la société initiale, les filtres et la simulation dans le même onglet. Actualiser le prévisionnel conserve aussi les réglages et hypothèses valides dans le stockage temporaire de cet onglet. Seul un enregistrement explicite modifie le plan partagé. Une version plus récente du plan garde la priorité. Actualiser la fiche ouverte depuis une alerte conserve aussi le retour dans cet onglet. Dans Suivi des échéances, filtrez par date, sens ou nature et cherchez un libellé. Les totaux portent sur les résultats affichés, avant décalage du scénario. Effacer les filtres conserve la simulation. Dans Emprunts, recherchez un prêt, filtrez le prêteur ou la tâche et classez les prochaines échéances. Le sous-total des lignes connues reste provisoire en cas d’alerte. Dans Prévisionnel, la vue à 30 jours compare les deux minima et indique les jours en négatif. Choisissez une date ou une des trois plus grosses sorties pour lire les mouvements du scénario. Dans Prévisionnel, ouvrez « Tester un mouvement » pour estimer les effets d’une dépense ou d’une entrée supplémentaire sur 30 jours. Choisissez un seuil et une date. L’essai est temporaire et indépendant du plan. Dans Emprunts, ouvrez « Calendrier des prêts sélectionnés » pour examiner les parts encore ouvertes du mois courant aux onze mois suivants. Dans la liste, choisissez capital, intérêts ou assurance, indiquez un minimum en euros et triez les montants. Totaux par jour suit cette sélection. Réinitialiser la liste conserve le périmètre et le scénario. La fiche du prêt sépare les dates passées à vérifier de la prévision sur 30 jours. Les montants issus d’un tableau incomplet sont provisoires. Abandonner ce brouillon revient au dernier plan chargé ou enregistré de la société sélectionnée après confirmation.

Un échéancier à vérifier rend la prévision provisoire. Comparez les périodes, les dates, les composantes et le capital restant dû au tableau du prêteur. Les lignes payées et celles au-delà de la projection servent au contrôle. Les montants prévus restent fondés sur les parts saisies encore ouvertes. Aucune échéance ne se crée ni ne se supprime automatiquement.

Dans Prévisionnel, ouvrez « Comprendre le manque » sous le minimum négatif pour lire le solde avant les mouvements du jour, les entrées et les sorties du scénario. Si le groupe est positif, choisissez le compte débiteur. Les prêts sans tableau sont signalés et leurs mensualités ne sont pas incluses. Dans Emprunts, vérifiez la date passée la plus ancienne et le détail du prochain montant à régler. Les parts déjà réglées sont exclues.

Sur mobile, faites défiler la fenêtre Modifier pour enregistrer ou annuler. Renommer seul conserve les dates et les échéances. Dans Banque, l’onglet Prêts présente le détail puis le montant et la commande de rapprochement sur petit écran.

Sur téléphone, les avis bancaires affichent séparément les dates de réussite, de tentative et de consentement. Dans le prévisionnel, toucher le compte en déficit affiche son identité complète sous les filtres. Les encours sont regroupés en fiches par établissement sous 768 pixels de largeur. Les flux bancaires suivent la même présentation par compte. Sur petit écran, la fiche du prêt place les actions sous son titre.

[Guide de lecture](docs/tresorerie-groupe.md) pour les imports anciens, le premier découvert projeté et les échéances sur 30 jours. Les indicateurs restent en lecture seule. La date de tentative ne remplace jamais celle du dernier succès. Les montants des échéances passées restent séparés de la fenêtre à venir.

## Huit simulations de gestion temporaires

Les [notes de version et modes opératoires](docs/recette22.md) couvrent les baux, les emprunts, la facturation, les documents, les sinistres, les envois incertains, les cessions et la reprise de portefeuille. Les exercices restent temporaires. Conserver les contrôles de société des écrans et réinitialiser les hypothèses au changement de dossier. Aucun abonnement, envoi, partage, engagement ni mouvement financier ne doit résulter de ces simulations.

Intégration sur `9e98e272` — Les partages conservent les invitations, les deux modes de signature et le choix de langue. La présentation de l’espace et le logo sont chargés après validation de l’accès. Conserver le nonce sur les liens de transfert et la purge horaire. Les références aux bases antérieures décrivent les recettes précédentes.


La [revue de sécurité du 26 décembre](docs/securite-vague2.md) relie les constats aux contrôles et aux tests. Avant toute livraison, vérifier les quotas, le routage IP et la migration de classement bancaire. La RLS reste un chantier indépendant.

Le [suivi de la revue indépendante](docs/securite-vague2.md#suite-de-la-revue-indépendante) précise les contrôles de version avant signature, la reprise des imports et des notifications, le choix du dossier locataire et la seconde migration de classement bancaire.

Les accès hors session de gestion suivent le [référentiel de sécurité](docs/referentiel-securite-api-actions.md). La mise à jour du portail impose une reconnexion aux locataires dont la session ne contient pas la société.

Application multi-tenant de gestion locative immobilière (baux, factures, locataires, comptabilité, open banking, signatures électroniques).

Le test de connexion Chorus Pro est réservé aux administrateurs autorisés à modifier les paramètres de la société active. En dataroom, bloquer le téléchargement limite la consultation à la fiche du document.

## Stack technique

- **Next.js 16** — App Router, Server Components, Server Actions, Turbopack
- **React 19** + TypeScript strict
- **Prisma 6** + PostgreSQL (Supabase)
- **NextAuth v5** — JWT 24h, 2FA TOTP
- **Tailwind CSS v4** + shadcn/ui
- **Resend** (emails), **Supabase Storage** (fichiers), **Upstash Redis** (cache)
- **Stripe** (abonnements), **DocuSign** (signatures), **GoCardless/Powens/Qonto** (open banking)
- **Vitest** (tests unitaires), **Playwright** (E2E)

---

## Notifications

Dans la cloche et sur la page Notifications, cliquez sur la ligne pour ouvrir le dossier associé, même après lecture. La coche permet de marquer la notification comme lue sans ouvrir le dossier.

## Protection des factures

Le tri reconnaît la raison sociale avec ou sans espaces. Le pilote MTG OI INVEST écarte les mentions concurrentes de MTG France Invest, MTG Holding et AJ Hold. Le [facturier achats et ventes](docs/facturier.md) permet de retrouver une pièce par tiers, mois, état, origine ou nature. La présélection Apple Mail se fait sur le Mac, en lecture seule.

Pour modifier les mentions légales, le signataire ou le nom affiché du locataire, saisir le mot de passe actuel. Les coordonnées bancaires restent réservées aux paramètres bancaires. Si un logo historique ne peut pas être associé à la société, le remplacer depuis sa fiche. Le script `npx tsx scripts/review-society-logos.ts` effectue un inventaire en lecture seule par défaut.

Le contrôle indépendant de la veille GitHub prévient contact@mygestia.immo après deux heures sans signal automatique. Vérifier les événements `schedule` du dépôt privé de supervision avant de conclure à une panne du site.

### Ventilation des encaissements

Les suggestions utilisent le reste disponible après paiements et reprises de solde. Une ventilation ouverte doit être vérifiée de nouveau si le disponible change. Un règlement déjà saisi ne peut être rapproché en totalité que sur un virement encore intact.

### Rapprochement des débits fournisseurs

Le rapprochement exclut les paiements en préparation et la ventilation compare les dates sur le jour comptable de Paris. Les prêts ne peuvent reprendre un débit déjà rapproché. Dans Banque, la recherche porte sur les mouvements chargés. Les suggestions couvrent les 100 derniers mouvements en attente. Le mode « Ventiler un débit fournisseur » réutilise une écriture BQUE en brouillon du même jour, équilibrée sur deux lignes (512 et 401 ou F), en exercice ouvert. Le comptable vérifie le bénéficiaire et la référence du justificatif. Il choisit jusqu’à 50 factures validées en euros du même fournisseur parmi les 100 affichées et détaille jusqu’à 20 compléments explicatifs. Aucun ordre de paiement ni écriture supplémentaire. La transaction sérialisable de `src/actions/supplier-split.ts` vérifie les versions, les montants en centimes et les liens, puis solde les charges et factures et journalise la ventilation. Le détail reste consultable via les références de paiement dans les 50 derniers débits rapprochés de fournisseurs.

## Tableau de bord

Chaque tâche modifiable propose une action métier dans un panneau ou une attribution à un membre habilité. Le menu secondaire permet de classer une tâche pour soi sans modifier le dossier.

Une refacturation échue et déjà envoyée sans bail peut faire l’objet d’un rappel amiable depuis « À traiter ». Le destinataire est celui de la fiche locataire et le solde est vérifié avant l’envoi.

Les filtres d’« À traiter » regroupent la facturation, la banque, les charges, les imports en erreur, le RGPD et les tâches de location et de patrimoine selon vos droits. Un échec de livraison passe avant un envoi ou une relance pour la même pièce. Après correction des lignes rejetées, marquez le lot d’import traité. Seuls les rejets consignés avec leur nombre sont visibles.

La carte « À traiter » ouvre `/a-traiter` pour la société active. La page affiche 50 tâches à la fois après tri et filtrage. Le badge et la carte comptent toutes les tâches ouvertes de l’utilisateur. La cloche indique les tâches ouvertes affectées à la personne connectée et ouvre « Mes tâches assignées ». Le destinataire doit avoir un compte actif, avoir accès au tableau de bord et pouvoir réaliser l’action. Une affectation rouvre la tâche pour son destinataire et conserve son ancien état en historique. Le tableau multi-sociétés du propriétaire conserve son sélecteur de société.

Dans « Location et patrimoine », examinez une révision précise ou enregistrez un renouvellement convenu à loyer inchangé. Le congé et la sortie restent accessibles dans le même panneau.

Depuis « À traiter » ou Banque, la ventilation propose le montant encore disponible. Le surplus reste ouvert sauf choix explicite de clôture. Les prêts ne proposent le rapprochement que pour une échéance ou une composante disponible du même montant.

**Avant le déploiement**, appliquer `scripts/20261226_work_item_state.sql` (copie de la migration `20261227060000_work_item_state`). Vérifier les deux index uniques partiels et régénérer le client Prisma. La lecture sans table ne permet aucun suivi persistant. Les tests `work-items-postgres`, `work-queue-volume` et `work-queue-badge` couvrent la migration, les volumes et le rafraîchissement du compteur.

## Vérifications des traitements automatiques

La migration `20261220180000_tenant_retention_rotation` ajoute une date facultative pour reprendre les dossiers de conservation en échec. Avant déploiement, exécuter `scripts/20261220_tenant_retention_rotation.sql` et vérifier la colonne nullable. La migration Prisma peut ensuite être rejouée. Un bilan HTTP 207 nécessite une vérification des erreurs par étape.

`npm run test:coverage` mesure les bibliothèques, actions et validations. `npm run test:interfaces -- src/app src/components` produit le rapport complémentaire dans `coverage-interfaces/`. Exécuter Vitest sans option globale de taille du tas V8 pour tester la limite mémoire du lecteur PDF.

Le test de création d’un locataire exige un seul formulaire visible avec le bouton de création. Pour les parcours métier locaux avec MFA, consulter la procédure de `CLAUDE.md` et utiliser uniquement le secret temporaire du compte de test local (`E2E_LOCAL_TOTP_SECRET`).

## Démarrage développeur

> ⚠️ Ne jamais travailler dans un dossier Google Drive File Stream (ex. `G:\Mon Drive\…`). Next.js + Turbopack crée des junction points Windows qui échouent sur Drive. Cloner sur disque local (ex. `C:\dev\mygestia`).

```bash
# 1. Variables d'environnement
cp .env.example .env.local
# Remplir les valeurs obligatoires (voir tableau ci-dessous)

# 2. Installation
npm install          # installe les dépendances (legacy-peer-deps configuré dans .npmrc)

# 3. Base de données
npm run db:generate  # générer le client Prisma
npm run db:push      # synchroniser le schéma (dev uniquement)
npm run db:seed      # données de test

# 4. Serveur de développement
npm run dev
```

L'application tourne sur [http://localhost:3000](http://localhost:3000).

---

## Commandes

```bash
# Développement
npm run dev              # Serveur dev (Turbopack)
npm run build            # Build production
npm run start            # Serveur production
npm run lint             # ESLint
npx tsc --noEmit         # Vérification TypeScript

# Tests unitaires (Vitest)
npm test                                          # Tous les tests
npm test -- src/actions/invoice.test.ts          # Un seul fichier
npm run test:watch                               # Mode watch
npm run test:coverage                            # Avec couverture (seuils : 75%)

# Tests E2E (Playwright)
npm run test:e2e          # Build + start + tests automatiques
npm run test:e2e:a11y     # Audit accessibilité Axe
npm run test:e2e:business # Parcours métier complet (nécessite secrets E2E_*)
npm run test:e2e:mobile   # Audit mobile
npm run test:e2e:ui       # Mode UI Playwright

# Base de données
npm run db:generate      # Régénérer client Prisma après modif schéma
npm run db:push          # Appliquer schéma sans migration (dev)
npm run db:migrate       # Créer et appliquer une migration versionnée
npm run db:seed          # Données de test
npm run db:seed:staging  # Données demo/staging réalistes
npm run db:studio        # Interface Prisma Studio
```

---

## Variables d'environnement

Toutes les variables sont validées au démarrage via `src/lib/env.ts` (Zod). Une variable obligatoire manquante empêche le démarrage.

### Obligatoires

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | PostgreSQL via pooler PgBouncer Supabase (port 6543) |
| `DIRECT_URL` | Connexion directe PostgreSQL (port 5432, pour migrations) |
| `AUTH_SECRET` | Secret NextAuth — `openssl rand -base64 32` |
| `AUTH_URL` | URL publique de l'application (ex. `https://app.mygestia.immo`) |
| `ENCRYPTION_KEY` | Chiffrement AES-256 IBAN/BIC — 32 bytes base64 (`openssl rand -base64 32`) |
| `RESEND_API_KEY` | Envoi d'emails transactionnels |
| `EMAIL_FROM` | Adresse expéditeur vérifiée dans Resend |
| `NEXT_PUBLIC_APP_NAME` | Nom affiché dans l'interface (`MyGestia`) |
| `INSEE_API_KEY` / `INSEE_API_SECRET` | Optionnelles, non utilisées : les indices IRL/ILC/ILAT/ICC viennent de l’API BDM INSEE publique (sans authentification) |
| `CRON_SECRET` | Authentification des jobs cron Vercel |

### Paiements (Stripe)

| Variable | Description |
|----------|-------------|
| `STRIPE_SECRET_KEY` | Clé secrète Stripe |
| `STRIPE_WEBHOOK_SECRET` | Secret webhook Stripe |
| `STRIPE_PORTAL_CONFIGURATION_ID` | Optionnel : configuration du portail client Stripe (`bpc_…`) où le changement de formule est désactivé |
| `STRIPE_PRICE_STARTER_MONTHLY` / `_YEARLY` | IDs prix Stripe plan Starter |
| `STRIPE_PRICE_PRO_MONTHLY` / `_YEARLY` | IDs prix Stripe plan Pro |
| `STRIPE_PRICE_ENTERPRISE_MONTHLY` / `_YEARLY` | IDs prix Stripe plan Enterprise |

### Infrastructure (optionnels)

| Variable | Description |
|----------|-------------|
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | Cache + rate limiting (fallback mémoire si absent) |
| `NEXT_PUBLIC_SUPABASE_URL` | URL Supabase pour Storage |
| `SUPABASE_SERVICE_ROLE_KEY` | Clé service Supabase (server-side uniquement) |
| `NEXT_PUBLIC_SENTRY_DSN` | Monitoring Sentry (production) |
| `SENTRY_ORG` / `SENTRY_PROJECT` | Destination des cartes de source, par défaut `mtg-holding/javascript-nextjs` (projet `4511098621198416`) |
| `SENTRY_AUTH_TOKEN` | Secret de compilation Vercel de la même organisation que le DSN de production |
| `NEXT_PUBLIC_ZENDESK_KEY` | Clé du widget Classic. Avec la clé seule, Aide ouvre le formulaire de contact. |
| `NEXT_PUBLIC_ZENDESK_ENABLED` | Laisser à false tant que le compte est indisponible. Après vérification du chat Classic en préproduction, passer à true et reconstruire le site. |

### Intégrations optionnelles

Voir `src/lib/env.ts` pour la liste complète avec types (GoCardless, DocuSign, Qonto, Powens, Chorus Pro, Plateforme Agréée B2B, Anthropic/OpenAI/Gemini, Braintrust, DocuSign).

---

## Déploiement

Le projet est déployé sur **Vercel** (plan Pro requis pour les cron jobs).

1. Connecter le repo GitHub à un projet Vercel
2. Configurer toutes les variables d'environnement dans **Settings → Environment Variables**
3. Chaque push sur `main` déclenche un déploiement automatique

Les cron jobs sont déclarés dans [vercel.json](vercel.json) et s'exécutent en UTC. Ils sont protégés par `CRON_SECRET` (header `Authorization: Bearer <CRON_SECRET>`).

### Pipeline CI (GitHub Actions)

Le workflow `.github/workflows/ci.yml` s'exécute sur chaque push/PR vers `main` :

1. **Lint & Type Check** — ESLint + `tsc --noEmit`
2. **Unit Tests** — Vitest avec couverture (rapport uploadé en artifact)
3. **E2E Tests** — Playwright (build complet + Chromium)
4. **Build** — dépend de Lint, Tests ET E2E — bloque le merge en cas d'échec

---

## Architecture

Voir [CLAUDE.md](CLAUDE.md) pour la documentation architecture complète destinée aux développeurs (patterns Server Actions, multi-tenant, RBAC, modules métier, etc.).

---

## Repères fonctionnels récents

- Le solde affiché sur la fiche et les PDF de facturation couvre le compte du locataire dans la société. Un virement réparti entre plusieurs factures est compté une seule fois. La quittance ne crée aucune demande de paiement.

- GoCardless enregistre le montant confirmé une seule fois par prélèvement, tient compte des avoirs et contre-passe les rejets. Vérifier les paiements historiques avant toute reprise.
- La recherche des quittances distingue les baux du même locataire. Le calendrier des révisions personnalisées retrouve le 29 février en année bissextile.

- Les paiements, avoirs émis et ventilations bancaires utilisent le solde net de la facture. La génération d’un lien Stripe vérifie la session sur le compte connecté et remplace les liens ouverts au mauvais montant.
- Dans Charges, « Importer des factures » lit plusieurs PDF avec l’IA et enregistre les postes vérifiés par immeuble et catégorie. Chaque original est archivé dans la GED avec des liens vers tous ses postes, y compris pour un dépôt depuis Nouvelle charge. La vue « Immeubles et lots » détaille les parts avant provisions. « Décomptes et facturation » sépare calcul, finalisation, facture ou avoir et envoi.
- Les décomptes indiquent les provisions appelées et la clé appliquée par poste. MyGestia rapproche le texte des justificatifs, les factures fournisseurs et les clauses de chaque bail avant diffusion et facturation, bloque la régularisation résidentielle pendant le mois suivant la communication confirmée et signale les échéances commerciales. Les cas ambigus exigent une relecture motivée par dépense. Vérifiez les forfaits et les annexes. Le bail mobilité est exclu. Voir [les contrôles réglementaires](docs/charges-reglementation.md).
- Le recalcul annuel conserve les décomptes de charges finalisés et les signale dans les avertissements.
- La transmission automatique du statut « Encaissée » sans détail exige des paiements enregistrés couvrant le TTC. Contrôler séparément les règlements mixtes (avoir et versement) et les encaissements nets des mandataires.

- **Fusions de doublons fiabilisées** (`/administration/fusions`) : immeubles, lots et locataires fusionnés sans perte (acquisitions complémentaires, valorisations, relevés de tiers, propriétaires des lots, ajustements de solde, accès au portail…), dans une seule transaction ; la page liste exactement ce qui est transféré et la fusion est refusée en cas de conflit (même numéro de lot, propriétaires des deux côtés). Inventaire : `src/lib/merge-relations.ts`.
- **Vie du bail** : la fiche bail regroupe désormais les actions de statut, les événements juridiques, les états des lieux et l'historique des titulaires successifs.
- **Changement de locataire en cours de bail** : une cession de fonds, cession du droit au bail, substitution ou fusion peut changer le titulaire sans recréer le bail ni consommer un nouveau numéro.
- **Facturation de masse clarifiée** : le module Facturation est organisé en onglets `À traiter`, `Brouillons`, `Factures`, `Relances` et `Quittances`. `À traiter` porte les actions de masse ; `Factures` et `Quittances` sont des registres de consultation.
- **Listes paginées côté serveur** : recherche, filtres, tri et pagination sont appliqués en base et repris dans l'adresse (partageable, bouton retour fonctionnel) — registres `Factures` et `Quittances` d'abord (toute facture retrouvable, même ancienne ou d'un locataire parti), mécanisme commun `src/lib/list-query.ts` + `src/components/lists/`.
- **Renvoi manuel d'une facture** : depuis le détail d'une facture déjà envoyée, le bouton `Renvoyer au locataire` renvoie l'email sans modifier la date du premier envoi, avec audit log dédié.
- **Facturation côté locataire** : la fiche locataire centralise les factures MyGestia et la situation du compte locataire.
- **Compte locataire enrichi** : reprise de solde précédent et import de relevés historiques depuis un ancien logiciel, sans génération de facture.
- **Documents côté locataire** : la fiche locataire donne accès aux documents filtrés sur ce locataire et permet d'ajouter une pièce déjà pré-rattachée.
- **Preuves d'envoi transversales** : les emails sensibles (factures, quittances, décomptes de charges, courriers) créent une preuve consultable depuis `Documents > Preuves d'envoi`, avec statut Resend, horodatages, empreinte HTML/PDF, historique webhook et exports PDF/CSV/JSON.
- **GED enrichie** : catégories regroupées par thème, recherche plein texte, tags, dates d'expiration, versioning, actions de masse, prévisualisation et navigation par thèmes.
- **Rapports renforcés** : suivi mensuel enrichi par locataire, calculs corrigés du résultat net et du taux de recouvrement, situation locative, vacance locative et rapport annuel de trésorerie/cash-flow.

---

## Sécurité

Pour chaque méthode HTTP et chaque action serveur, utiliser le [référentiel des droits d’accès et du cloisonnement entre sociétés](docs/referentiel-securite-api-actions.md) et sa fiche de revue.

Les contrôles de gestion imposent un module et une permission dans la société cible. Tout seuil de rôle déclaré reste obligatoire. Les opérations migrées contrôlent les droits dans la société cible, y compris pour les imports, les fusions et les catégories de la recherche globale. Avant déploiement, vérifier les habilitations bancaires et de suppression dans chaque société. Les tests de cohérence se lancent avec `npm test -- src/lib/society-policy.test.ts`.

- **2FA TOTP** : obligatoire pour les administrateurs et les propriétaires de sociétés de toute formule, facultative pour les autres utilisateurs, codes 6 chiffres / 30s, codes de récupération
- **Verrouillage compte** : 5 tentatives échouées → verrouillage 15 min
- [Facturation, courriers, téléchargements et surveillance continue](docs/securite-partages.md) — procédure de nettoyage et contrôles de santé.
- [Contrôles bancaires et supervision](docs/controle-bancaire.md) — authentification, alerte puis 48 h minimum dès la première saisie, y compris pour les fournisseurs. La validation sans IBAN demande confirmation.
- **Chiffrement AES-256-GCM** : IBAN, BIC, codes 2FA chiffrés en base
- **Rate limiting** : login (3/10s), API (60/10s par utilisateur connecté, 10/10s par IP sinon), IA (5/min), 2FA (5/60s), portail (5/5min), webhooks, API publique v1 (100 lectures / 30 écritures par minute et par clé) — via Upstash Redis avec fallback mémoire
- **API publique v1 (Enterprise)** : clés API par société (empreinte SHA-256 seulement, affichées une fois, révocables), isolement strict par société, webhooks signés HMAC-SHA256 avec protection SSRF (événements patrimoine, baux, factures, règlements ; désactivation automatique après 15 échecs d'affilée, administrateurs prévenus), clés en lecture seule, contrôle d'offre mis en cache 60 s ; voir `CLAUDE.md` › « API publique v1 » et `/api-docs`. Tables créées par `scripts/20261217_api_publique.sql`, complétées par `scripts/20261218_api_ameliorations.sql` (à exécuter avant le déploiement)
- **Audit log** : toute mutation sensible est tracée (`AuditLog`)
- **CSP avec nonce** : politique stricte injectée par le middleware
- **Soft delete** : locataires, baux, documents sont archivés, jamais supprimés physiquement
- **Clé API compromise** : la révoquer dans Paramètres › Clés API et webhooks (effet immédiat), puis en créer une nouvelle

### En cas de suspicion de compromission

1. Révoquer immédiatement `SUPABASE_SERVICE_ROLE_KEY` dans la console Supabase → régénérer
2. Changer `AUTH_SECRET` → toutes les sessions existantes sont invalidées
3. Révoquer `STRIPE_SECRET_KEY` dans le tableau de bord Stripe
4. Auditer les logs Sentry et Supabase sur la fenêtre suspecte
5. Si des données personnelles sont concernées, déclencher immédiatement la [procédure de violation](docs/runbook-pra.md#36-brèche-de-données-personnelles-rgpd) selon le rôle de MyGestia.

---

## Conformité

- **RGPD** : purge automatique des données périmées (cron `/api/cron/data-retention-cleanup` hebdomadaire le dimanche 3h), traçabilité des consentements, export des données personnelles (`/rgpd`)
- **Facturation électronique** : Chorus Pro (B2G) + Plateforme Agréée (B2B, réforme sept. 2026), norme EN 16931 / Factur-X
- **Durées de conservation** : 5 ans locataires archivés (après la dernière sortie effective, tous baux confondus, sans impayé, procédure ni activité récente — `src/lib/tenant-retention.ts`), 10 ans données bancaires, 1 an audit logs, 3 ans consentements

---

## Procédures d'urgence

### Rollback d'un déploiement Vercel

Dans le tableau de bord Vercel → **Deployments** → sélectionner le déploiement stable → **Promote to Production**.

### Restauration de la base et des documents

Suivre le [plan de reprise](docs/runbook-pra.md) et la [procédure Storage](docs/pra-storage.md). Valider ensemble la base, les pièces et leurs droits avant bascule. Tester chaque trimestre une interruption inférieure à 4 h et une perte inférieure à 24 h. Tester localement avec `python3 -B scripts/test_pra.py` (age requis).

Pour la revue des fournisseurs, exécuter `node scripts/revue-prestataires.mjs` dans le contexte cible et compléter le [registre interne](docs/dpa-registry.md).

### Rollback de schéma Prisma

En cas de migration échouée en production :

```bash
# Vérifier l'état des migrations
npm run db:migrate -- --skip-generate

# Si la migration a partiellement échoué :
# 1. Corriger manuellement via Prisma Studio ou psql
# 2. Marquer la migration comme appliquée ou la résoudre
```

### Job cron bloqué

Les crons peuvent être déclenchés manuellement avec :

```bash
curl -X POST https://app.mygestia.immo/api/cron/<nom-du-job> \
  -H "Authorization: Bearer <CRON_SECRET>"
```

### Contacts d'urgence

- **Supabase** : https://supabase.com/dashboard/support
- **Vercel** : https://vercel.com/help
- **Stripe** : https://support.stripe.com

## Automatisations, tickets et interventions

Depuis Workflows, un administrateur peut configurer une notification, un email ou un webhook HTTPS. Le calendrier utilise cinq champs numériques UTC. Le déploiement doit autoriser une invocation par minute de `/api/cron/run-workflows`. Un même créneau est réservé une seule fois, sans rattrapage automatique. Vérifier les fréquences et les destinataires des anciennes configurations avant activation.

Les événements disponibles sont la création d’un ticket du portail et le passage en retard par la tâche de relance d’une facture envoyée avec un solde restant. Les filtres permettent de retenir les tickets urgents ou un montant strictement supérieur à un seuil. Les étapes non prises en charge signalent une erreur. Les actions déjà exécutées restent acquises.

Les tickets utilisent une séquence annuelle globale. Le premier message est enregistré avec le ticket. Les modifications partielles des interventions préservent les dates absentes et la synthèse Excel sépare les immeubles homonymes.

### Contrôle et rapprochement des charges

MIGRATION-GATED. Appliquer `scripts/20261222_charge_bank.sql` avant mise en production. La migration idempotente `20261222180000_charge_bank` ajoute la référence facultative et indexée `Charge.bankTransactionId`. Aucun paiement existant ne change.

- La page « Contrôle mensuel » du fil d’Ariane (`/charges/controle`) sépare les dépenses par début de période, les débits par date bancaire (tous immeubles) et les décomptes annuels. Les anomalies sont indicatives. Les montants des décomptes sont ceux des baux entiers.
- `/charges/import` compare le total, le net et les postes. Un report reste dans le justificatif sans devenir une charge. La période peut différer par poste. L’adresse et les lots suggérés ne remplacent pas les clés des catégories.
- `/charges/[id]` recherche les débits disponibles et compare jusqu’à huit candidats, avec les habitudes du fournisseur par immeuble. L’IA facultative consomme une lecture et compare les données saisies, les extraits disponibles et le relevé GED choisi. Une proposition ne vaut jamais confirmation. Seul le rapprochement exact après vérification comptable peut solder les lignes du même import. L’action sérialisable vérifie versions, société, disponibilité du débit, exercice et journal. Elle réutilise une écriture compatible ou prépare un brouillon et consigne les liens. Les paiements partiels et groupés restent à contrôler. Les rapprochements directs protègent le montant, le paiement et la suppression de la charge.
- `/charges/budget` affiche le coût estimé annuel de chaque actif après imputation, le détail des dépenses et les provisions. Ne pas additionner les provisions des lots du même bail. Les postes dont la clé est incomplète sont signalés.

## Prévention et fusion des doublons de charges

Dans Charges, cliquez sur « Comparer et fusionner » à côté d’un doublon possible. Ouvrez les justificatifs, contrôlez le règlement et choisissez la ligne dont vous souhaitez conserver le libellé, le fournisseur, la période et la catégorie. Vérifiez le résultat, cochez la case et confirmez la fusion définitive. Une seule dépense reste comptée. Les pièces et les liens de paiement sont conservés. Une charge réglée reste réglée. La fusion ne déclenche aucun virement et ne modifie pas les écritures. Les brouillons indiqués à l’écran sont retirés et doivent être recalculés. Deux factures fournisseurs liées, un virement en cours, un relevé de tiers ou un décompte finalisé ou transmis bloquent la fusion.

La validation d’une facture fournisseur peut créer une charge même si la dépense a déjà été saisie dans Charges. Avant la création, les trois parcours (validation fournisseur, saisie manuelle et import PDF) recherchent le même immeuble, le même jour et le même montant, y compris le total ventilé d’un PDF lié à la GED. En cas d’alerte, ouvrez la charge existante et comparez la facture. Annulez si elle correspond. Confirmez uniquement pour deux dépenses distinctes. Les anciennes lignes restent comptées jusqu’à vérification.

## Dataroom

L’option Enterprise de signature électronique simple lie l’accord au nom déclaré et au code envoyé à l’adresse du visiteur. Le justificatif texte est téléchargeable dans Rapports et par le signataire. Les dossiers signés doivent être archivés.

Consulter le [guide de préparation et de partage](docs/dataroom.md). Les cinq onglets couvrent la préparation assistée par IA, les documents, les invitations, les questions et les rapports. Les imports depuis la fiche restent masqués avant publication. La migration 20261226180000_dataroom_invites précède la mise à jour.

Dans Documents, utilisez l’arborescence par immeuble, le fil d’Ariane et les boutons Précédent, Suivant et Dossier parent. Une recherche ou une catégorie inclut les sous-dossiers. « Tous les fichiers » donne accès aux filtres transversaux. Déposez un dossier, vérifiez les fichiers retenus et choisissez le rattachement avant de confirmer. Les sous-dossiers contenant des fichiers importés sont conservés. Les dossiers vides et les fichiers cachés sont ignorés. Vous pouvez aussi déposer des dossiers entiers dans Charges, retirer certains PDF puis lancer la lecture IA. Les sous-dossiers sont conservés sous « Factures de charges » dans la GED après validation.

Le filtre des échéances proches couvre les sept prochains jours. Dans une dataroom, « À traiter » renvoie vers les actions en attente. Recherchez une pièce par nom ou numéro. L’index interne suit les sections. Chaque invité dispose d’un index par catégorie limité aux pièces autorisées. Les numéros peuvent différer entre les deux vues.

Les ajouts individuels et groupés partagent le même traitement. Une pièce déjà présente ne déclenche aucun email. Le partage exige une dataroom active, un mot de passe (12 caractères minimum à la saisie) et une échéance future. Les questions et les déplacements sont sérialisés par dossier. Les anciennes positions identiques sont départagées lors du prochain déplacement.

Le [mode opératoire de sauvegarde sur Mac](docs/pra-storage.md#exploitation-sur-mac-avec-google-drive) précise les alertes et les limites de la synchronisation Drive.

L’aperçu de facture masque le PDF précédent pendant le chargement d’une autre facture ou société. La fermeture du panneau efface son état local.

## Contrôles administratifs et supervision

Appliquer la migration 20261222100000_security avant de publier le serveur. Elle ajoute notamment le compteur de sessions, le suivi Stripe et les attestations RGPD. Les procédures de surveillance et de reprise figurent dans docs/controle-bancaire.md.

### Validation et notification des révisions
Dans Révisions, ouvrir la proposition et choisir « Valider et notifier ». La confirmation contrôle les loyers et les avenants, valide puis envoie le PDF. « Valider » reste disponible sans envoi. Si le courriel échoue, vérifier la preuve avant de reprendre depuis la révision validée. Une anomalie dans l’historique bloque aussi les notifications séparées.

## Tableau de bord locataire
Les factures échues avec solde locataire nul ou créditeur sont classées dans « Factures à rapprocher ». Le détail du compte précise le montant bancaire déjà crédité qui reste à affecter. Ce classement visuel ne modifie ni les écritures ni les relances automatisées.
Dans Banque, la section Rapprochements effectués permet aux comptables de ventiler un reliquat déjà crédité au même locataire. Le serveur vérifie de nouveau le disponible en centimes.

## Préparation des sondes privées et des approbations fournisseurs
Avant la mise en service, appliquer la migration 20261222110000_supplier_approval. Garder MYGESTIA_BANK_DUAL_APPROVAL désactivée. Installer un même jeton dédié aléatoire de 32 octets encodé en hexadécimal dans MYGESTIA_PROBE_TOKEN sur Vercel et dans les secrets des deux dépôts GitHub. Installer les clients de supervision avant de protéger les routes. Vérifier les réponses 401 sans jeton et 204 en bonne santé avec jeton, puis le contrôle interne bank-watch. En cas de retour arrière conserver la colonne nullable et les clients compatibles.

### Protection des dossiers et des échanges du 21 décembre 2026

La fiche complète reste côté serveur. Les choix de bail sont limités à la société active et au rôle GESTIONNAIRE ou supérieur. Le masquage et le contrôle bancaire prennent en compte la ponctuation. L’attestation RGPD et l’annulation Stripe exigent une nouvelle vérification du mot de passe. Sans verdict fiable sur le domaine expéditeur, chaque nouvelle pièce fournisseur requiert une revue administrative, même pour les adresses déjà enregistrées.

Les compteurs de courriel du portail et des codes de salle de données utilisent un HMAC avec AUTH_SECRET. Sa rotation renouvelle les compteurs. Le traitement du mot de passe oublié est différé et les refus de connexion utilisent aussi bcrypt. Les messages et valeurs des exceptions Sentry côté serveur sont masqués. Le chargement de Zendesk est limité aux pages vitrine sélectionnées après consentement.

En production hors Vercel, configurer TRUSTED_IP_HEADER uniquement derrière un proxy qui réécrit cet en-tête et empêche tout accès direct. Les requêtes soumises à une limite par IP sans adresse fiable reçoivent une erreur 503. Le serveur local Playwright simule ce proxy. La révocation des sessions reste assurée par le déclencheur SQL, sans double incrément applicatif. Garder les préférences locales Claude hors du dépôt.

### Régions de stockage vérifiées le 21 décembre 2026

Upstash Redis utilise Londres (Royaume-Uni, AWS eu-west-2) comme région principale. Sentry utilise la région Union européenne pour le stockage des événements. À chaque changement, comparer la configuration de production aux consoles des prestataires puis actualiser /dpa, /aide/securite et docs/dpa-registry.md. Distinguer stockage principal, réplication et traitements annexes. Ne jamais publier les identifiants de connexion.

### Extranets des syndics

Dans Charges → Extranets des syndics, enregistrer le portail officiel de chaque immeuble puis ouvrir le site du syndic pour s’y identifier. Utiliser les fichiers téléchargés, un dossier local dédié ou l’extension facultative Chrome et Edge. L’extension transfère les liens PDF visibles de même origine choisis par l’utilisateur. Confirmer l’archivage des originaux puis qualifier les exercices ambigus. Pas de collecte hors navigateur. Appliquer `scripts/20261222_syndic_direct.sql` après `scripts/20261222_syndic_sync.sql`. Régénérer l’archive avec `node scripts/package-syndics.mjs` après modification de l’extension.

### Suivi annuel des charges

Dans Charges → Suivi annuel, vérifier chaque bail avant calcul et consigner les références des régularisations déjà adressées. Le suivi repère des clauses dans le texte GED, les décomptes de syndic et les paiements associés aux appels. Le rapprochement exige une confirmation distincte. Les rappels internes se règlent par bail. Après contrôle, préparer les brouillons autorisés et ouvrir le décompte pour validation. Appliquer également `scripts/20261222_charge_target.sql` après la création du suivi annuel. Appliquer `scripts/20261222_charge_year_review.sql` avant la première livraison.

### Conservation des PDF et rapprochement documentaire

La fiche facture présente l’historique des empreintes et indique leur correspondance avec les preuves de messagerie. Un envoi prépare une nouvelle archive privée. La consultation conserve le lien existant. Les quittances automatiques sont archivées même sans adresse électronique. La GED signale les empreintes déjà enregistrées par une importation de la même société et conserve les copies.

Le contrôle documentaire quotidien distingue les objets examinés des nouveaux écarts et recherche les baux actifs et quittances sans PDF permanent. L’équipe habilitée peut consulter les identifiants avec `scripts/controle-documents.sql`. Aucune suppression automatique.

### Collecte des syndics en arrière-plan (bêta)
Dans Charges → Extranets des syndics, l’administrateur active chaque immeuble avec un compte autorisé et une référence unique imprimée sur les pièces. Le serveur tente une première lecture, puis un passage quotidien sur les portails compatibles. Vérifier le résultat sur chaque espace privé. Si une vérification interactive est demandée, la collecte est suspendue. La révocation supprime les identifiants conservés dans MyGestia et conserve les originaux. Le dépôt manuel reste disponible.

Dans chaque fiche activée, **Tester la connexion** vérifie l’accès sans import. **Synchroniser maintenant** lance immédiatement un passage en arrière-plan. Les administrateurs déclenchent les opérations. Les gestionnaires consultent l’historique par immeuble et les liens GED, y compris les ajouts effectués avant une interruption. Un échec de connexion suspend la collecte. Après vérification du portail, relancer la synchronisation pour reprendre.

### Accès aux documents et nettoyage des liens

Les invitations depuis les contacts suivent le même périmètre que la création d’utilisateurs. Les dépôts et reclassements GED vérifient la catégorie côté serveur. Les exports CSV de la GED, des relevés locatifs, du grand livre et des révisions neutralisent les formules dans les champs de texte.

Les nouveaux dépôts GED, baux, diagnostics et courriers utilisent un chemin stable ou un lien interne. Après mise à jour des instances, sauvegarder la base puis exécuter [le nettoyage des liens Supabase](scripts/20261222_purge_liens_signes.sql). Vérifier les trois compteurs restants et rapprocher les pièces sans chemin fiable avant toute correction manuelle. Cette opération ne révoque pas les liens déjà diffusés.

En cas de secret versionné, révoquer les accès concernés chez le fournisseur, remplacer les valeurs dans les environnements utilisés, contrôler les journaux d’utilisation et coordonner le nettoyage des copies et de l’historique partagé. Ne jamais joindre les valeurs aux tickets. Les anciens journaux Powens peuvent contenir des codes de connexion.

Pour chaque syndic, vérifier la référence proposée sur les PDF et attendre la mention « Accès enregistré ». Les erreurs d’activation conservent les champs dans la page ouverte. Les bilans annuels Foncia et situations de compte pour une année civile entière sont classés selon la période du fichier, indépendamment de leur date de publication.

Sur Citya Nord de France, si le portail propose plusieurs comptes, MyGestia vérifie la référence et la qualité de copropriétaire avant de sélectionner la fiche. Une liste vide ou ambiguë suspend le passage. Sur MyFoncia, la collecte examine le bilan annuel et le relevé général des dépenses. Les PDF sans référence confirmée restent exclus.

La collecte Foncia utilise directement le formulaire MyFoncia et ses deux passerelles client. Pour Lens, vérifier que le compte copropriétaire est visible dans Powimo avant de relancer la collecte.

Chaque test ou synchronisation manuelle Powimo vérifie la concordance avec les deux appels fournisseurs les plus récents. MyFoncia signale les échecs de chargement avant la connexion.

Powimo permet à un administrateur de remplacer un identifiant en cas de suspension après confirmation de la réutilisation du mot de passe existant et concordance de deux appels distincts. MyFoncia prend en charge le choix explicite de la connexion par mot de passe.

L’historique des collectes distingue les refus du portail, les validations de sécurité, les champs invalides et les erreurs de service.

Administra ouvre les années de publication du dossier Appels de Fonds. Les apurements sont classés selon leur exercice. Les appels trimestriels restent hors du montant à régulariser.

La collecte vérifie la saisie avant soumission et suspend le passage si les champs sont incomplets. Une adresse électronique peut être normalisée en minuscules par le formulaire.

Si la fenêtre de collecte ne reçoit pas les frappes, MyGestia complète uniquement un champ visible, vide et modifiable du portail autorisé avant sa validation normale.

Le parcours MyFoncia revient au sommaire pour ouvrir les relevés sans adresse directe. Administra confirme la présence du dossier Appels de Fonds.

MyFoncia accepte les PDF en téléchargement direct ou dans une fenêtre de lecture. Les bilans et relevés doivent porter le nom attendu et correspondre à la référence de l’immeuble.

## Contrôle des révisions et des surplus bancaires

La validation verrouille le bail puis relit son historique avec la proposition. Une échéance ou un même indice trimestriel déjà utilisé sur ce bail bloque la validation. La validation unitaire et groupée vérifie de nouveau le doublon sous verrou et recalcule les appels à période complète. Le même contrôle précède les envois de factures par action ou route PDF. Il compare les lignes de loyer et de provisions avec les montants du bail par échéance, y compris au trimestre, les avenants et le prorata de révision. Les occupations partielles, franchises et transferts de titulaire nécessitent une revue séparée.

Le contrôle quotidien signale les écarts et les provisions sans relais entre J−30 et J+60. Comparer les lignes de la pièce avec le bail signé et les avenants. Vérifier ensuite les paiements, avoirs, soldes repris et compléments. Pour une facture émise, conserver le PDF initial. Un complément doit mentionner en fin de ligne « — numéro de la facture » ou « — complément numéro de la facture ». Seules les lignes nommant exactement la pièce du même bail et du même locataire sont prises en compte. Un avoir mentionnant une indexation doit être rattaché à son origine. Rien n’est automatiquement refacturé.

La ventilation bancaire recalcule le disponible sous verrou au centime et vérifie le locataire. Un reliquat déjà intégré au compte ne doit pas créer une seconde reprise de solde. Une écriture bancaire en brouillon reste à valider en comptabilité.

La collecte MyFoncia accepte des lots de deux ou trois PDF vérifiés par nom, puis reprend individuellement si nécessaire. Administra prend en charge les espaces ouverts dans un nouvel onglet du portail.

L’historique MyFoncia indique le type et l’exercice des pièces écartées quand le nom est reconnu.
La collecte PDF distingue les boutons de sélection groupée et les exports de tableurs des téléchargements individuels.

### Dates des provisions de charges — 23 décembre 2026

La fiche bail et la facturation partagent le calcul des dates inclusives dans `src/lib/provision-dates.ts`. Les composants client importent directement ce module pour éviter de charger Prisma dans le navigateur.

MyGestia reconnaît les anciens libellés de bilans Foncia. Si l’accueil Administra reste vide, il tente une seule nouvelle lecture de cette page sans renvoyer le formulaire.
Les boutons PDF MyFoncia sans nom reconnu ni lien direct restent signalés dans l’historique à chaque passage. Un échec de téléchargement d’un PDF reconnu suspend toujours la collecte.

### Tests fonctionnels des API et actions serveur

Les [parcours sur données fictives](docs/tests-fonctionnels-api-actions.md) utilisent PostgreSQL embarqué, Prisma et des services externes simulés. La documentation précise la commande de test et la portée des résultats. La matrice de `src/test/access-contracts.test.ts` vérifie les contrôles communs des 16 modules avec deux sociétés fictives. Son décompte reste distinct de la couverture individuelle des routes et actions. Les tests de `src/test/role-defaults.test.ts` comparent les droits par défaut et personnalisés des cinq rôles. Les parcours à deux sociétés couvrent aussi les changements de rôle entre requêtes, les quotas, les places et les relevés de locataires homonymes. Le retrait et le rétablissement des droits ainsi que les imports identiques dans deux sociétés sont décrits dans les parcours fonctionnels.

La suite financière vérifie les échéanciers, comptes courants et budgets homonymes dans deux sociétés fictives. La matrice unitaire vérifie le cumul du rôle minimum et des permissions locales. Les tests couvrent aussi la remise à zéro des grilles personnalisées et le rapprochement entre balance et grand livre dans deux sociétés. Le fichier `src/test/bank-workflows-postgres.test.ts` vérifie les imports de relevés avec des comptes manuels et des comptes synchronisés fictifs. Les parcours de charges locatives vérifient les taux de récupération propres à chaque société et la part des lots vacants. Le budget distingue les provisions contractuelles des montants appelés et tient compte des avoirs validés. Les tests de permissions simulent aussi une indisponibilité temporaire lors de la lecture des adhésions.

Les [parcours de tickets](src/test/ticket-workflows-postgres.test.ts) utilisent deux sociétés fictives avec des locataires homonymes. Les courriels, notifications et automatisations sont simulés. Les tests de grilles vérifient aussi que chaque modification locale reste indépendante des autres copies. La suite `directory-workflows-postgres.test.ts` couvre les contacts homonymes et les échéances des attestations d’assurance. Les tests d’encaissement vérifient les règlements partiels et la reprise après un refus comptable. Les tests de visibilité de l’annuaire combinent les cinq rôles dans deux sociétés.

Les 16 scénarios d’isolation entre sociétés se lancent avec `npx vitest run src/test/society-isolation-postgres.test.ts`. GitHub Actions vérifie leur exécution intégrale dans « Unit Tests ». Ils utilisent PostgreSQL en mémoire et simulent le stockage et Chorus Pro.

### Facturation des régularisations

Depuis Charges → Comptes rendus, générez la facture ou l’avoir à partir du décompte finalisé. La saisie manuelle ne propose plus la régularisation. La validation vérifie le titulaire de la période, le type de document et les montants HT, TVA et TTC. Le contrôle des contrats reconnaît également les PDF déposés depuis la fiche du bail.

## Trésorerie des emprunts sur 13 semaines

Dans Emprunts, [simuler une réserve et un apport retardé](docs/couverture-emprunts.md) sur les seuls débits connus de la sélection. Hypothèses temporaires, sans mouvement ni modification du prévisionnel.

## Trésorerie groupe

Voir [Prévisionnel et rapprochement des flux](docs/tresorerie-groupe.md) pour les habilitations, les hypothèses, la migration et la recette fictive.

## Dataroom immobilière

[Offres, parcours, limites et migration](docs/dataroom-plus.md) · [Recette](docs/dataroom-recette.md) · [Transferts volumineux et exploitation](docs/dataroom-lot-13.md)

Le [guide du stockage et de l’antivirus](docs/dataroom-lot-13.md) décrit le provisionnement avant activation.

Voir [la préparation du service antivirus](ops/transfers/README.md). Les dépôts directs utilisent le point d’entrée signé de Supabase. L’activation des transferts nécessite une nouvelle compilation des menus.

La connexion du scanner au pooler utilise le certificat racine public Supabase.

La construction Linux vérifie que le compte système ClamAV peut charger le scanner.

Le fil d’Ariane couvre les pages Démonstration et Transferts. La purge horaire des transferts s’exécute à la minute 17.

Lors d’une fusion, les transferts de la société suivent l’immeuble ou le lot cible. Les noms de sections sont recherchés littéralement dans la revue vendeur.

## Dataroom, transferts et signatures

Les [six phases A à F](docs/dataroom-phases-a-f.md) couvrent la supervision, la collecte de fichiers, le suivi des acquéreurs, les contrôles immobiliers, le centre de signatures et le simulateur commercial. Le guide précise les limites de la recette locale et les opérations à effectuer avant publication.
La [relance conditionnelle d’un courrier](docs/mail-followup.md) fonctionne sur le serveur de production avec une boîte Gandi dédiée au contrôle.

Intégration sur `48ed14d7` — En data room, le visiteur saisit le mot de passe et son adresse avant de lire l’accord. Le serveur contrôle aussi l’invitation nominative éventuelle. La lecture ne consomme aucun quota de courriels. Le texte accepté est vérifié lors de la demande du code et de la signature (test `email-code/route.test.ts`).

## Retour bancaire après reconnexion

Si le navigateur a perdu la société active, le retour bancaire rétablit la société de la connexion autorisée après enregistrement réussi. La référence de synchronisation reste disponible. Un choix de société déjà présent est conservé.

Pour une recette locale dont l’exercice courant est déjà ouvert, définir `E2E_EXPECT_OPEN_YEAR=1`. Les autres jeux d’essai conservent la création d’exercice si nécessaire.

## Reprise de la signature et lecture du bail

Sur la base de production `3b73d8e3`, la data room suspend la modification des champs et du consentement pendant la demande et le renvoi du code. Les champs redeviennent disponibles après la réponse, y compris en cas d’échec. Le test `dataroom-share-client.test.tsx` couvre la réponse différée et la reprise.

La lecture d’un PDF de bail et la signature utilisent la même empreinte du chemin de stockage. En cas de remplacement à un autre chemin, un lien versionné obsolète renvoie HTTP 409. Rechargez la fiche et vérifiez le nouveau PDF. Les anciens liens sans version continuent de viser le fichier courant. Voir `src/app/api/storage/view/route.test.ts`. Cette empreinte ne distingue pas deux contenus écrits au même chemin.

## Mise à jour du PDF et délai de confirmation

Après un dépôt explicite sur la fiche du bail, le serveur renvoie la référence versionnée du fichier enregistré. La consultation et la signature partagent cette référence dès confirmation, avant même le rafraîchissement de la fiche. En cas d’échec, vérifiez le document courant avant de relancer le dépôt. Voir `lease-detail-tabs.test.tsx` et `upload-security-routes.test.ts`.

En data room, après 30 secondes sans confirmation de la consultation de l’accord, de l’envoi ou du renvoi du code, les champs sont de nouveau disponibles. Une réponse tardive est ignorée. La demande peut avoir atteint le serveur, donc seul le visiteur déclenche une nouvelle tentative. Voir `dataroom-share-client.test.tsx`.

## PDF du bail après plusieurs dépôts

Après un dépôt confirmé, la fiche garde la même référence pour « Voir » et la signature. Si un rafraîchissement annonce un autre PDF, `getCurrentLeasePdf` relit le bail non supprimé de la société avec le droit de lecture des baux. En l’absence de fichier direct, la même sélection GED que sur la fiche s’applique. Seule la référence interne ou une absence de fichier est retournée.

Une réponse antérieure à un nouveau dépôt est ignorée. Si la relecture échoue, la fiche signale l’erreur et conserve la dernière référence confirmée. Rechargez la fiche avant de signer. Voir `lease-detail-tabs.test.tsx` et `src/actions/lease.test.ts`.

### Connexion depuis Mon Drive
Le lien /documents/drive ouvre le domaine configuré pour le fournisseur. La connexion et le second facteur reprennent cette destination fixe. Vérifier la société active avant de confirmer le mot de passe MyGestia, autoriser le compte chez le fournisseur puis choisir le dossier dans MyGestia. La connexion seule ne déclenche aucune copie.
Sur app.mygestia.immo, contrôler que la redirection de Mon Drive vers la connexion et le second facteur reste sur ce domaine, même si Auth.js indique www.

## Isolation de l’API v1

La [procédure RLS](docs/rls-api-v1.md) décrit le rôle limité à six tables, les tests et les prérequis de migration. La couverture du reste de l’application demeure partielle.

La livraison s’arrête si la connexion applicative ne peut pas prendre le rôle PostgreSQL de l’API. Après restauration, exécuter `node scripts/check-api-rls.mjs` avec la configuration du serveur. L’autorisation du compte serveur distinct et les tests de concurrence sont décrits dans [la procédure](docs/rls-api-v1.md).

Le [guide des parcours A à F](docs/dataroom-phases-a-f.md#repères-pour-le-gestionnaire) décrit les contrôles avant dépôt, les filtres de suivi et les listes à copier. Ces améliorations ne nécessitent aucune migration ni activation commerciale supplémentaire.

### Google Drive — copie individuelle d’une facture envoyée
Dans Documents → Mon Drive en comparaison seule, le responsable de la connexion confirme une seule référence et choisit Pilote (essai) ou GED (export). Les personnes ayant accès au dossier peuvent lire les coordonnées de règlement. Les autorisations administrateur, banque, facturation et documents, le périmètre société et les droits Google sont contrôlés. Aucun changement de classement bancaire ni activation automatique.
Seul le PDF original de facturation, unique, non annulé, sans version de remplacement et conforme à toutes ses preuves d’envoi est admissible. Une facture protégée doit aussi comporter sa référence, une mention commerciale et la rubrique de règlement. RIB, SEPA, relevés, archives internes et PDF ambigus restent exclus. Une facture protégée reste hors du traitement automatique.
La copie est relue depuis Google et comparée par SHA-256. En cas d’interruption, contrôler le dossier puis relancer avec la même référence et la même destination. Un fichier identique y est réutilisé sans accroître le compteur. Une erreur de relecture ne prouve pas l’absence du fichier. Ne jamais retirer bankRestricted pour permettre un export.

Le [suivi des transferts](docs/dataroom-lot-13.md#recherche-échéances-et-accès) permet de retrouver un dépôt par dossier, titre ou destinataire et de surveiller les échéances sous 48 heures.

La [démonstration et le simulateur](docs/dataroom-solutions.md) indiquent quand les commandes sont prêtes à recevoir le premier clic.

Les invités peuvent [déposer des dossiers](docs/dataroom-lot-13.md#dépôt-de-dossiers-par-un-invité) avec leurs sous-dossiers, compléter la sélection et suivre la progression de l’ensemble.

Avant un dépôt, les invités peuvent retirer en une fois les fichiers bloqués et choisir quelle version conserver en cas de doublon.

Si la confirmation d’une collecte se perd, l’invité peut vérifier le dépôt avant de renvoyer le fichier.

Dans les navigateurs compatibles, un destinataire peut [suspendre et reprendre l’enregistrement d’un dossier](docs/dataroom-lot-13.md#reprendre-un-téléchargement-par-dossier) dans le même onglet.

## Dataroom, Transfert et offres professionnelles

- [Pilotage commercial et portail acquéreur](docs/dataroom-commercial.md) pour les lots 14 à 19.
- [Contrôles avant vente et indexations locatives](docs/dataroom-diligence.md) et [assistant documentaire avec citations](docs/dataroom-assistant.md) pour les lots 20 à 24. Les calculs internes utilisent les données des baux et excluent du chiffrage les révisions en attente ou à effet futur. L’agent invité se limite aux PDF partagés admissibles.
- [Transferts, collecte et recette de capacité](docs/dataroom-lot-13.md) pour les lots 25 à 30. Les essais locaux ne déclenchent aucune augmentation des plafonds.
- [Démonstration, simulateur et devis professionnels](docs/dataroom-solutions.md) pour les lots 40 à 44.

### Lots 45 à 54 · Décisions de vente

Les lots 45 à 49 ajoutent une [simulation des loyers indexés](docs/dataroom-diligence.md) sur les seuls baux chiffrables. Les lots 50 à 54 enrichissent le [comparateur des offres](docs/dataroom-commercial.md) avec le prix cible, le tri, la sélection, les points à compléter et l’export CSV interne. Ces outils fonctionnent dans le navigateur sans modifier les baux ni les offres.

### Lots 55 à 69 · Préparer la négociation et contrôler les pièces

- [55 à 57 · Acquéreurs, évolution des offres et calendrier](docs/dataroom-commercial.md)
- [58 à 60 · Reprise des transferts et suivi des copies GED](docs/dataroom-lot-13.md)
- [61 à 63 · Citations, lecteur protégé et sélection avant analyse](docs/dataroom-assistant.md)
- [64 à 66 · Revenu net, prix d’acquisition et seuil de réalisation](docs/dataroom-diligence.md)
- [67 et 68 · Recherche et intégrité des preuves](docs/dataroom-signature.md)
- [69 · Simulation du coût des enveloppes sur deux ans](docs/dataroom-solutions.md)

Le suivi des négociations conserve la compatibilité avec Node 20 pour les tests du comparateur.

### Courrier postal
Pour activer les envois individuels MySendingBox, le prépaiement Stripe avec TVA manuelle selon le payeur et les preuves dans Documents, suivre le [guide de configuration et de reprise](docs/courrier-postal.md).

Lors d’une fusion de locataires, les courriers postaux suivent le dossier conservé avec leurs preuves et leurs adresses d’origine.

Administra attend le chargement du menu, identifie les commandes par leur texte, leur nom accessible ou leur titre et évite de refermer un volet déjà ouvert. Les appels au format « Ch 3T 2025.pdf » sont également reconnus.

Sur l’accueil Administra, MyGestia fait défiler la page jusqu’à Documents et ouvre la carte Appels de Fonds. Si la section reste vide, il recharge une seule fois l’accueil sans renvoyer le formulaire.
La collecte Administra utilise le fuseau de Paris. Les mises à jour WSS sont limitées à l’hôte exact du portail Administra sur le port standard. Les erreurs de rendu et de chargement sont classées sans journaliser les adresses ni le contenu.

### TVA des abonnements
Les souscriptions utilisent les mêmes taux Stripe exclusifs que les courriers (POSTAL_VAT_FR et POSTAL_VAT_RE en production, POSTAL_TEST_VAT_FR et POSTAL_TEST_VAT_RE en test). La déclaration du payeur et la vérification du SIRET via l’API Recherche d’entreprises précèdent Checkout. Les particuliers sans SIRET déclarent leur territoire. Un changement de situation exige un contrôle du contrat Stripe avant renouvellement.
Le test Administra vérifie aussi l’ouverture des années de publication et la présence des commandes de téléchargement, sans importer de fichier.
Les boutons d’année Administra sont associés au panneau qui les contient, même si seul leur libellé accessible indique l’année.
Si la police des icônes manque, MyGestia ajoute un libellé temporaire à la commande de téléchargement vide dans la ligne visible, puis utilise le clic normal du navigateur.
La collecte vérifie l’état déplié de chaque année Administra avant de lire les lignes.
Après un rafraîchissement Administra, la collecte vérifie le nombre de lignes, le titre original, la date de publication et la position de la pièce avant de continuer.

### Première connexion aux simulations

- Après validation du second facteur, la page de destination se charge entièrement pour initialiser la société active dès la première connexion.

### Abonnement et changement de société

Le formulaire dépend de la société active. Le changement de société réinitialise les champs fiscaux et ferme la confirmation locale de changement de formule. Il n’annule aucune opération déjà lancée. Une simple mise à jour de l’écran pour la même société conserve la saisie, hors rechargement complet. Les règles de TVA et de souscription restent inchangées.

[Factures fournisseurs · lire les compteurs et les pièces reçues](docs/reception-boite-dediee.md) · Boîte dédiée uniquement.

[Recette de réception isolée](docs/reception-hors-ligne.md) · lecteur sur réponses fictives uniquement, aucune relève planifiée.

[Réception commune et attribution humaine](docs/reception-attribution.md) · version locale désactivée par défaut, SQL isolé hors migrations automatiques, sans dette ni règlement.

[Réception commune · pièces jointes répétées](docs/reception-attribution.md) · un original et une trace par position, sans interrompre les messages suivants.

[Réception commune · rapprochement et classement justifié](docs/reception-attribution.md) · aucun changement comptable.

- À traiter · La liste personnelle suit les changements de nombre observés par la cloche. Terminer la saisie et utiliser « Actualiser la liste » en cas de remplacement à nombre égal. Voir l’aide Tableau de bord. Aucun changement de droits, de fréquence ni de stockage.

- Simulations temporaires uniquement · Emprunts compare les soldes sur 13 semaines et 12 mois. Tickets distingue devis, factures, avoirs et indemnités reçues. Import en masse propose des exemples de reprise et de portail. Automatisation propose trois questions guidées sur exemples fictifs. Aucun envoi ni changement de dossier, de prêt ou de règlement. Voir les aides Emprunts, Démarrage, Automatisation et les questions fréquentes.

## Échéances du portail locataire

Sur l’accueil, [Mes échéances](docs/portail-echeances.md) distingue jours passés, jour de Paris et prochaine date. La sélection détaillée ne change ni le total ni la simulation temporaire. Conserver le périmètre de session et la règle de reste dû du portail. Seuls numéro, nature, jour et centimes sont transmis au calendrier.

### Banque et charges · 30 décembre 2026

[Reprise des imports et contrôle des brouillons](docs/banque-p0.md). L’aperçu compare les lignes au compte. Deux débits identiques sans référence exigent une confirmation par paire, plafonnée à deux sous verrou. Toute ambiguïté non résolue suspend le relevé entier. Revalider les droits, la pièce et le journal en transaction avant rapprochement. Tests ciblés dans `src/test/bank-p0-postgres.test.ts`.

La lecture CSV du relevé bancaire dans le navigateur utilise Papa Parse et conserve les montants, dates et références en texte jusqu’au contrôle des colonnes. Vérifier les guillemets et le séparateur si la lecture est refusée. Le lecteur serveur par défaut et la lecture XLSX sont inchangés.

[Protection durable des dépôts](docs/depot-durable.md) · migration 20261230124200_deposit_reservation et script scripts/20261230_deposit_reservation.sql. Revue obligatoire des anciennes factures et réponses incertaines.
