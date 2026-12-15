# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Nom du projet :** `mygestia` — application SaaS de gestion locative multi-tenant.

## Suivi de l’audit du 15 décembre 2026

Les correctifs sont sur la branche locale `codex/correctifs-avoirs`. Avant une intégration, vérifier la présence des commits ou de leurs équivalents dans la branche cible. Cette note ne confirme ni leur déploiement ni une reprise des données historiques.

- `2bcaec68` — Déduire les avoirs émis, même lettrés, du reste dû. Contrôler ce montant sur la fiche, dans les relances, les liens Stripe, les prélèvements SEPA et la ventilation bancaire. Préserver les décomptes de charges finalisés lors d’un recalcul.
- `cba32826` — Enregistrer une seule fois le montant confirmé par GoCardless, contre-passer les rejets et distinguer les quittances par société, locataire, bail et période. Rétablir le 29 février en année bissextile pour les échéances personnalisées.
- **Cas de référence** — Pour 1 000 € facturés, 300 € versés et 200 € d’avoir émis, le solde locataire est de 500 €. Une compensation intégrale par avoir ne justifie aucun envoi automatique du statut d’encaissement intégral à SUPER PDP.
- **Avant la mise en production** — Tester en environnement de démonstration les confirmations partielles, les doublons, les rejets et les anciennes sessions Stripe. Contrôler séparément les règlements mixtes et les reversements nets des mandataires. Vérifier les paiements historiques GoCardless et les 32 écritures de quittances signalées le 14 décembre en lecture seule avant de décider d’une reprise. Vérifier que les scripts SQL de numérotation et de suivi des encaissements ont bien été appliqués.

**Contrôle des soldes** — Après ventilation d’un virement de 1 500 € entre deux factures de 1 000 € et 500 €, les deux documents doivent afficher un solde nul si le compte ne comporte aucune autre opération. Le calcul déduplique les virements avant d’isoler la facture courante. Sur la branche d’audit, la fiche, le PDF téléchargé, la pièce jointe et le PDF Factur-X partagent le solde de la société pour ce locataire, tous baux confondus. La quittance ne demande aucun paiement.

Les 1 405 tests ciblés sur 75 fichiers ont réussi au commit `cba32826` avec des services externes simulés. Le script de reprise des quittances a été testé sur des données fictives dans PostgreSQL en mémoire. Rejouer les tests sur la version intégrée.

## Cohérence des encaissements (audit paiements du 17/12/2026)

Correctifs A01 à A11 et A20 de l'audit Codex (branche `chantier/paiements-concurrence`). Tests de scénario : `src/actions/paiements-coherence.test.ts`, `src/lib/tenant-bank-share.test.ts`, webhook Stripe Connect et rapports `etat-impayes` / `balance-agee`.

- **Verrous de ligne** (`src/lib/payment-locks.ts`) : toute opération qui consomme un reste dû ou le reste d'un virement s'exécute dans une `prisma.$transaction` qui verrouille la transaction bancaire PUIS les factures (triées), relit le reste sous verrou et lève `PaymentConflictError` (message affiché, tout est annulé). Utilisé par `triggerSepaPayment` (la facture passe en `PENDING_SUBMISSION` sous verrou AVANT l'appel GoCardless, état rétabli si GoCardless refuse — A01), `reconcileTransactionWithAllocations` (A03), `reconcileWithInvoice`, `reconcileWithBalanceAdjustment`, `manualReconcile`, `closeTransactionWithSurplusCredit`, `unreconcile` et `recordPayment`. Reste d'un virement = rapprochements + reprises rapprochées en valeur absolue (`bankTransactionConsumed`) : une reprise de 400 € rapprochée laisse 600 € à affecter (A05). Aucun script SQL.
- **Compte locataire = part du virement** (`src/lib/tenant-bank-share.ts`, A02) : `computeTenantBalances`, `computeInvoicePreviousBalance` et `getTenantAccountStatement` ne retiennent d'une transaction que ses rapprochements vers les factures du locataire, ses reprises débitrices soldées par le virement, et le surplus non affecté seulement s'il est le SEUL bénéficiaire. `bankFlows[].transactionAmount` = part du locataire, `fullTransactionAmount` = montant du virement (libellé « part d'un virement de … »).
- **Écriture et clôture indissociables** (A04, A07) : `recordPayment` crée paiement, écriture d'encaissement et statut dans une seule transaction (exercice clôturé : « L'exercice comptable du JJ/MM/AAAA est clôturé : le paiement n'a pas été enregistré. », aucun paiement créé) ; une ventilation complète et `closeTransactionWithSurplusCredit` créent l'écriture BQUE dans la même opération (contrepartie 411), sinon échouent. Les transactions déjà closes sans écriture se rattrapent par « Générer les écritures BQUE manquantes ».
- **Surplus désigné** (A08) : clôturer en désignant un locataire qui n'est pas l'unique bénéficiaire crée une reprise créditrice rattachée (`source: "BANK_RECONCILIATION"`, `reconciledBankTransactionId`, libellé « Trop-perçu sur virement du … »), supprimée si la transaction est rouverte.
- **Stripe Connect** (A06) : un paiement confirmé supérieur au reste dû est plafonné au reste dû ; l'excédent devient une reprise créditrice `source: "STRIPE_TROP_PERCU"` (référence = session, idempotente) et une notification « Trop-perçu sur un paiement en ligne » est envoyée aux gestionnaires. Jamais ignoré.
- **Annulation d'un rapprochement** (A09, A10) : seul un paiement portant le marqueur `RECONCILIATION_PAYMENT_NOTE` (`Payment.notes`, posé par « Rapprocher avec une facture » et la ventilation) et sans écriture propre est supprimé ; plus aucune déduction d'après l'écart de temps. Tout autre paiement est détaché. Le statut de la transaction est recalculé d'après ce qui reste affecté : non couverte, elle est rouverte (écriture BQUE brouillon supprimée, trop-perçus `BANK_RECONCILIATION` retirés). Script FACULTATIF `scripts/20261217_marquer_paiements_rapprochement.sql` : pose le marqueur sur les 165 paiements historiques créés par le rapprochement (critères structurels, sans écart de temps) ; le code n'en dépend pas.
- **Reprises dans les impayés** (A11) : `unpaidBalanceAdjustmentWhere` (`src/lib/invoice-unpaid.ts`) — reprises positives, échues et NON rapprochées — pour l'état des impayés (PDF et Excel) et la balance âgée.
- **Échéances d'emprunt** (A20) : `amountMatches` exige l'égalité au centime (fini la tolérance de 2 % qui créait débit 1 000 € / crédit 985 €) — pour le rapprochement comme pour les suggestions. Choix : refuser plutôt qu'absorber l'écart, faute de compte d'écart dans le plan comptable de l'application et pour ne pas modifier d'office intérêts ou assurance. Toute écriture du module de rapprochement passe par `assertBalancedJournalLines` (débit = crédit au centime, sinon `UnbalancedJournalEntryError` : « Écriture déséquilibrée : débit … € et crédit … €. Le rapprochement n'a pas été enregistré. »).
- **Constat production (lecture seule, 17/12/2026)** : aucune transaction dont les affectations dépassent le montant, aucun virement réparti entre plusieurs locataires, aucun paiement en double (y compris sessions Stripe et GoCardless), aucun mandat SEPA ; 20 transactions rapprochées sans écriture BQUE ; 11 transactions closes avec surplus implicite (132,68 € au total, un seul locataire chacune) ; 2 reprises rapprochées (6 055,67 €) comptées à tort dans les rapports d'impayés jusqu'à ce correctif ; 168 paiements que l'ancienne règle des deux minutes aurait supprimés à l'annulation (tous des virements).

## Environnement de développement

**Plateforme cible : macOS.** Dev exclusivement sur macOS (Darwin) — l'historique du repo a démarré sur Windows mais le développement actuel se fait sur Mac.

⚠️ **Ne pas lancer le dev server depuis un dossier Google Drive File Stream** (ex. `/Users/<user>/Mon Drive/…`). Next.js 16 + Turbopack crée des liens symboliques dans `.next/dev/node_modules/` qui peuvent échouer sur Google Drive. Cloner le repo sur disque local (ex. `~/dev/mygestia`) et y travailler.

### Line endings

Le repo conserve un mix CRLF/LF hérité. Un `.gitattributes` à la racine impose `eol=lf` pour les nouveaux fichiers. Pour normaliser progressivement, ne pas exécuter `git add --renormalize .` en masse — préférer la normalisation au fil des modifications.

### Outils requis

- Node.js 20+ (via `nvm`, `fnm` ou `brew install node@20`)
- `npm` (utiliser `--legacy-peer-deps` configuré dans `.npmrc`)
- Git, accès Supabase, Vercel CLI optionnel

## Documentation à jour — règle obligatoire (14/12/2026)

**Toute modification met à jour la documentation dans le même commit.** Un commit qui ajoute, change ou retire une fonctionnalité, une règle métier, une route, une variable d'environnement, un script SQL ou une précaution de sécurité modifie aussi chaque document concerné :
- ce fichier `CLAUDE.md` (section du module, règles de sécurité, pièges) ;
- `README.md` et les notes de `docs/` concernées (ex. `docs/runbook-pra.md`, `docs/dpa-registry.md`) ;
- les pages d'aide de l'application (`src/app/aide/…`) et les pages publiques quand le comportement visible change.

Aucun commit n'est poussé si la documentation n'a pas suivi ; un sous-agent rend ses notes de documentation, qui sont intégrées avant le déploiement. Les documents datés figés (audits, comptes rendus) ne se réécrivent pas.

## MCP Context7

Utiliser **systématiquement** le MCP context7 pour toute recherche de documentation de bibliothèques, frameworks ou APIs.

- Avant d'écrire du code utilisant une librairie externe, appeler `resolve-library-id` puis `query-docs` via context7
- Ne pas se fier uniquement aux connaissances internes pour la documentation : toujours vérifier via context7

## Commandes

```bash
# Installation (--legacy-peer-deps requis, configuré dans .npmrc)
npm ci                     # Install deps (CI)
npm install                # Install deps (dev)

# Développement
npm run dev                # Serveur dev (next dev)
npm run build              # Build production (inclut prisma generate)
npm run start              # Serveur production
npm run lint               # ESLint
npx tsc --noEmit           # Type-check sans build

# Tests unitaires (Vitest)
npm test                   # Lancer tous les tests
npm test -- src/actions/invoice.test.ts  # Lancer un seul fichier de test
npm run test:watch         # Mode watch
npm run test:coverage      # Avec rapport de couverture

# Tests E2E (Playwright)
npm run test:e2e           # Lancer les tests E2E (build + start automatiques)
npm run test:e2e:a11y      # Audit accessibilité Axe des pages publiques + shell protégé
npm run test:e2e:business  # Parcours staging destructif : immeuble → lot → locataire → bail → facture
npm run test:e2e:mobile    # Audit mobile Playwright : pages publiques, menu, routes protégées
npm run test:e2e:ui        # Mode UI Playwright
# Tests dans e2e/, uniquement Chromium, base URL http://localhost:3000
# ⚠️ Couverture E2E minimale : seulement auth.spec.ts + navigation.spec.ts — ne pas s'y fier pour la non-régression
# Business E2E : exige E2E_RUN_BUSINESS_FLOWS=1 + E2E_BASE_URL + E2E_EMAIL + E2E_PASSWORD.
# Le workflow GitHub "Business E2E" le lance chaque lundi 04:00 UTC sur staging et échoue si les secrets manquent.

# Base de données
npm run db:generate        # Régénérer le client Prisma après modif du schéma
npm run db:push            # Appliquer le schéma sans migration (dev)
npm run db:migrate         # Créer et appliquer une migration
npm run db:seed            # Seeder la base (tsx prisma/seed.ts)
npm run db:seed:staging    # Seeder une base demo/staging réaliste (alias explicite)
npm run db:studio          # Ouvrir Prisma Studio
```

**Node.js :** Version 20 (utilisée en CI).

**Prisma :** Le client est généré dans `src/generated/prisma/client` (pas le chemin par défaut). Toujours lancer `npm run db:generate` après modification du schéma.

## Architecture

### Stack

- **Next.js 16** (App Router, Server Components, Server Actions, Turbopack)
- **React 19** avec TypeScript strict
- **Tailwind CSS v4** (PostCSS)
- **Prisma 6** (PostgreSQL / Supabase)
- **NextAuth.js v5** (credentials + stratégie JWT 24h)
- **shadcn/ui** pour les composants UI (`src/components/ui/`)
- **Resend** pour les emails (`src/lib/email.ts`)
- **Zod** pour la validation (`src/validations/`)
- **AES-256-GCM** pour le chiffrement des données bancaires (`src/lib/encryption.ts`)
- **@react-pdf/renderer v4** pour la génération de PDF (`src/lib/invoice-pdf.tsx`)
- **Supabase Storage** pour le stockage des fichiers (logos, PDFs, documents)
- **Upstash Redis** pour le cache et le rate-limiting
- **Recharts** pour les graphiques du dashboard
- **Vitest** pour les tests unitaires

### Alias de chemin

`@/*` → `src/*`

### Variables d'environnement

Toutes les env vars sont **validées au démarrage** via `src/lib/env.ts` (Zod). Utiliser `env.NOM_VAR` depuis ce fichier plutôt que `process.env.NOM_VAR` directement dans le code.

```
# Obligatoires
DATABASE_URL, DIRECT_URL                           # Supabase PostgreSQL
AUTH_SECRET, AUTH_URL                              # NextAuth v5
ENCRYPTION_KEY                                     # 32 bytes base64 (IBAN/BIC)
RESEND_API_KEY, EMAIL_FROM                         # Emails
NEXT_PUBLIC_APP_NAME                               # Branding UI
INSEE_API_KEY, INSEE_API_SECRET                    # Optionnelles, inutilisées : API BDM INSEE publique (src/lib/insee-sync.ts)
CRON_SECRET                                        # Jobs planifiés

# IA (tous optionnels, dégradation gracieuse)
ANTHROPIC_API_KEY                                  # Claude (chatbot, analyse docs, import IA, évaluation)
OPENAI_API_KEY                                     # OpenAI (évaluation patrimoniale, fallback)
GOOGLE_AI_API_KEY                                  # Gemini (évaluation patrimoniale, fallback)
MISTRAL_API_KEY                                    # Mistral (optionnel)
BRAINTRUST_API_KEY, BRAINTRUST_PROJECT_ID          # Observabilité LLM (optionnel)

# Bancaire (tous optionnels)
GOCARDLESS_SECRET_ID, GOCARDLESS_SECRET_KEY        # Open Banking PSD2 + SEPA
POWENS_DOMAIN, POWENS_CLIENT_ID, POWENS_CLIENT_SECRET  # Powens / Budget Insight
QONTO_CLIENT_ID, QONTO_CLIENT_SECRET               # Qonto (3e provider bancaire)

# Paiements / Abonnements (optionnel)
STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
STRIPE_PRICE_STARTER_MONTHLY, STRIPE_PRICE_STARTER_YEARLY
STRIPE_PRICE_PRO_MONTHLY, STRIPE_PRICE_PRO_YEARLY
STRIPE_PRICE_ENTERPRISE_MONTHLY, STRIPE_PRICE_ENTERPRISE_YEARLY

# Signature électronique ENTERPRISE uniquement (optionnel)
DOCUSIGN_API_KEY, DOCUSIGN_ACCOUNT_ID, DOCUSIGN_USER_ID
DOCUSIGN_PRIVATE_KEY                               # RSA en base64
DOCUSIGN_BASE_URL, DOCUSIGN_AUTH_URL, DOCUSIGN_WEBHOOK_SECRET

# Facturation électronique B2B (tous optionnels — réforme sept. 2026)
PISTE_CLIENT_ID, PISTE_CLIENT_SECRET               # OAuth2 PISTE (B2G — Chorus Pro uniquement)
PISTE_ENV                                          # "sandbox" | "production" (défaut sandbox)
CHORUS_PRO_ENV                                     # "sandbox" | "production" (défaut sandbox)
CHORUS_PRO_TECH_ACCOUNT                            # Compte technique Chorus Pro (ex. TECH_1_xxx@cpro.fr)
CHORUS_PRO_TECH_PASSWORD                           # Mot de passe compte technique
CHORUS_PRO_TECH_USER_ID                            # ID numérique interne Chorus Pro
PA_API_BASE_URL                                    # URL de base de la Plateforme Agréée B2B
PA_API_KEY                                         # Clé API PA (Bearer token)
PA_AUTH_TOKEN_URL                                  # URL token OAuth2 PA (si la PA utilise OAuth2)
PA_AUTH_CLIENT_ID, PA_AUTH_CLIENT_SECRET           # Credentials OAuth2 PA
PA_MANDATAIRE_SIRET                                # ★ SIRET MTG Holding — active le Mode B (SC mandataire)

# Infrastructure (tous optionnels)
UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN  # Cache + rate-limiting
NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  # Stockage fichiers
NEXT_PUBLIC_SENTRY_DSN, SENTRY_ORG, SENTRY_PROJECT  # Monitoring Sentry
NEXT_PUBLIC_ZENDESK_KEY                           # Widget support Zendesk
```

## Structure et flux de requêtes

### Route Groups

- `src/app/(auth)/` — pages publiques (login, forgot-password) ; la carte du formulaire suit le thème (`bg-card`, jamais de blanc fixe : en mode sombre le texte devenait illisible, corrigé le 15/12/2026) ; un échec réseau de connexion affiche « Rechargez la page puis réessayez ». Le service worker (`public/sw.js`, cache `mygestia-v3`) n'intercepte que les lectures `GET` de même origine, jamais `/api/auth/*` ni le tunnel Sentry `/monitoring` (public dans `public-routes.ts`) : il relayait le POST de connexion et le faisait échouer
- `src/app/(app)/` — pages protégées, nécessitent session active + société sélectionnée

### Middleware (`src/middleware.ts` → `src/proxy.ts`)

La logique middleware est dans `src/proxy.ts` (exportée depuis `middleware.ts`) :

1. Authentification via NextAuth wrapper
2. Redirige vers `/login` si non authentifié (sauf routes publiques de `src/lib/public-routes.ts` : `/`, `/locaux`, `/contact`, les pages SEO `/logiciel-…` de `SEO_LANDING_SLUGS`, `/mentions-legales`, `/politique-confidentialite`, `/manifest.json`, `/llms.txt`, `/llms-full.txt`, `/a-propos` (chemins exacts), `/api/public`, `/api/auth`, `/dataroom/share/<jeton>`, `/api/webhooks`…)
3. **2FA** : si l'utilisateur a 2FA activé, redirige vers `/login/two-factor` tant que non vérifié
4. **Rate limiting** via Upstash Redis (si configuré) — fallback mémoire si Redis absent :
   - Login : 3 req/10s ; 2FA : 5 req/60s ; Portal : 5 req/5min ; inscription 10 req/min — par IP (`selectPreAuthRateLimit`, avant les routes publiques)
   - **API (politique du 15/12/2026, `selectApiRateLimit` / `rateLimitUserId` / `preAuthRateLimitKey` dans `src/lib/rate-limit-routes.ts`, testées)** : utilisateur connecté (session complète lue dans le jeton déjà décodé par le proxy, aucune requête en base) → **60 req/10s par utilisateur** (`getUserApiRatelimit`, préfixe Upstash `rl:api-user`, clé `user:<id>`) ; sans session ou session à moitié ouverte → 10 req/10s par IP (`rl:api`). La limite par IP comptait ensemble tout un cabinet derrière la même adresse et chaque onglet ouvert. IA : `/api/ai/*` et analyses `/api/documents|supplier-invoices/<id>/analyze` → 5 req/min, par utilisateur s'il est connecté, sinon par IP ; une analyse appelée avec le secret `x-cron-secret` (relance horaire `/api/cron/ai-retry` qui en enchaîne 20, analyse lancée après un dépôt) n'est pas limitée (elle butait sur 5/min). Non limités par le proxy : `/api/storage/*`, `/api/documents/register` ; routes publiques sorties avant (webhooks — limite propre `enforceWebhookRateLimit` par fournisseur et IP —, `/api/cron/*` authentifiées par secret, `/api/public/*` — limite propre par IP —, portail locataire). Compteurs : Upstash Redis si configuré (production), sinon mémoire de l'instance.
   - Côté navigateur, les actions groupées qui enchaînent un appel par élément (envoi groupé des factures, archive ZIP des PDF) passent par `fetchWithRateLimitRetry` (`src/lib/fetch-rate-limit-retry.ts`, testé) : sur 429 du limiteur (en-tête `Retry-After`), attente bornée à 15 s puis nouvel essai (4 au plus) ; un 429 sans `Retry-After` (plafond quotidien de courriels) n'est pas réessayé.
5. **En-têtes de sécurité** (`next.config.ts`) : CSP avec nonce, HSTS, Permissions-Policy. `X-Frame-Options: SAMEORIGIN` sur tout sauf `/api/storage/view` et `/api/invoices/[id]/pdf` (iframe PDF autorisé)
6. Injecte `x-society-id` et `x-nonce` dans les headers pour les Server Components
7. Routes portail (`/portal`, `/api/portal`) utilisent une auth JWT séparée (`src/lib/portal-auth.ts`)

### Site public et référencement (14/12/2026)

Site vitrine servi sur `https://www.mygestia.immo` (`PUBLIC_SITE_URL`, `src/lib/seo.ts`) ; `mygestia.immo`, `mygestia.com`, `mygestia.fr` (et leurs `www`) redirigent en 308 vers lui (domaines Vercel du projet).

- **Métadonnées** : toute page publique passe par `publicPageMetadata()` (`src/lib/seo.ts`) — titre, description, canonique `www`, Open Graph.
- **Pages de référencement** (requêtes « logiciel de gestion immobilière », « gestion locative », « SCI », « foncière », « patrimoine immobilier », « baux commerciaux ») : contenu dans `src/lib/seo-landings.ts` (`SEO_LANDINGS`, `SEO_LANDING_SLUGS`), gabarit unique `src/components/landing/seo-landing-page.tsx` (fil d'Ariane, FAQ, JSON-LD `BreadcrumbList`/`WebPage`/`FAQPage`, tarifs lus dans `plans` de `src/components/landing/data.ts`), une route `src/app/<slug>/page.tsx` par page.
- **Ajouter une page** : une entrée dans `SEO_LANDINGS` + son slug dans `SEO_LANDING_SLUGS` + la route `src/app/<slug>/page.tsx` ; le slug devient automatiquement public (`public-routes.ts`, correspondance exacte), entre dans `sitemap.ts` et dans les liens du pied de page et de la section Solutions.
- **Règle de contenu** : ces pages et les articles du blog (`src/app/blog/_data/articles.ts` + contenu dans `src/app/blog/[slug]/page.tsx`) ne décrivent QUE des fonctions réellement présentes dans l'application ; pas de page « administrateur de biens » tant que la gestion pour compte de tiers (comptabilité mandant, comptes rendus de gérance) n'existe pas. Les prix et limites cités dans les FAQ doivent suivre `plans` et `src/lib/plan-limits.ts`.
- **Liens internes** : la barre de navigation et le pied de page pointent vers `/#ancre` (et non `#ancre`) pour fonctionner hors de la page d'accueil.
- **Gabarit public unique (15/12/2026)** : toute page publique (accueil, `/pricing`, blog, contact, sécurité, locaux, à propos, mentions légales, CGU, CGV, DPA, confidentialité, pages `/logiciel-…`) est enveloppée par `<SiteVitrine>` (`src/components/landing/site-vitrine.tsx`) et affiche `Navbar` et `Footer` de `src/components/landing` — jamais d'en-tête ou de pied de page fait main (`src/components/landing/site-vitrine.test.ts` échoue si une page avec `<Navbar` n'utilise pas `<SiteVitrine`). Aucune page ne doit déborder à 390 px (`e2e/mobile-audit.spec.ts`).
- **Direction visuelle « Patrimoine haut de gamme » (15/12/2026, site vitrine seulement)** : bleu nuit `#0B1A2C`, accents cuivre, fond ivoire, titres H1/H2 en Playfair Display (chargée par `SiteVitrine`, donc absente de l'application connectée). Variables redéfinies sur `.site-vitrine` dans `src/app/globals.css` (section « Site vitrine », avec le tableau des contrastes) : `--color-brand-cyan` y vaut le cuivre texte `#8F4E25`, les dégradés de marque deviennent bleu nuit. Contrastes vérifiés par `site-vitrine.test.ts` : petit texte cuivre sur fond clair = `--vitrine-cuivre-texte` `#8F4E25` (6,39:1 sur blanc) uniquement ; cuivre vif `#B87333` (3,79:1 sur blanc) réservé aux grands titres, filets, bordures et icônes ; sur bleu nuit, `--vitrine-cuivre-clair` `#D29A6A` (7,15:1), `--vitrine-cuivre-pale` `#E5D3C2` (12,04:1), texte secondaire `--vitrine-sur-nuit` `#C3CCD8` (10,81:1) ; bouton principal sur fond sombre = classe `vitrine-bouton-cuivre` (texte bleu nuit). Le site vitrine reste toujours en clair (les variables priment sur `html.dark`) : **tout jeton redéfini par `.dark` doit l'être aussi, en valeur claire, dans `.site-vitrine`** (statuts, tons sémantiques, graphiques — oubli corrigé le 15/12/2026 : pastilles de la maquette en vert sur noir en mode sombre). **Photos d'architecture** : emplacements `accueil-hero`, `a-propos`, `appel-final` déclarés dans `PHOTOS_ARCHITECTURE` (`src/components/landing/photo-architecture.tsx`, dimensions en commentaire) ; aucune photo fournie à ce jour, un fond de remplacement CSS (`vitrine-photo-placeholder`) s'affiche ; une photo se dépose dans `public/images/vitrine/` puis se déclare (`src`, `alt` en français) ; le voile `vitrine-photo-voile` (≥ 85 % de bleu nuit) garde le texte posé dessus lisible. Tout texte reste en HTML (jamais de texte dans une image).
- **Page « À propos » (`/a-propos`, 15/12/2026)** : texte dans `src/lib/a-propos.ts` (source unique pour la page et `/llms-full.txt`), message du propriétaire : foncière familiale n'ayant pas trouvé les outils nécessaires et adaptés à la gestion de son patrimoine. Aucune date de création, aucun chiffre, aucun nom autre que ceux des mentions légales. JSON-LD `AboutPage` (`aboutPageJsonLd()`) + `BreadcrumbList` ; dans le sitemap, le pied de page (Ressources) et `llms.txt`.
- **Mentions légales (15/12/2026)** : éditeur MTG HOLDING, SAS au capital de 750 000 euros, RCS Saint-Denis 913 038 717, directeur de la publication Tra Giang Bui Duc — champs `legalForm`, `shareCapital`, `siren`, `rcsCity`, `publicationDirector` de `PUBLISHER` et `PUBLISHER_LEGAL_IDENTITY` (`src/lib/seo.ts`), lus par les mentions légales, la politique de confidentialité, le pied de page et `llms.txt`. CGU et CGV désignent l'Éditeur par renvoi aux mentions légales.
- **Tarifs : source unique** : prix mensuel, prix annuel, limites et fonctions viennent de `plans` (`src/components/landing/data.ts`), affichés par `PricingPlans` (`src/components/landing/pricing.tsx`), partagé par l'accueil et `/pricing`. Le nom d'offre s'écrit « Enterprise » (jamais en capitales dans un texte). **Offre Enterprise mise en avant (décision du 15/12/2026)** : `highlighted: true` sur Enterprise (badge « Recommandé · grands patrimoines », bouton plein), aucune remise ni chiffre ajouté ; sur l'accueil, section « Pour les grands patrimoines multi-sociétés » (`GrandsPatrimoines`, `src/components/landing/grands-patrimoines.tsx`, ancre `#grands-patrimoines`, avant les tarifs) dont chaque point correspond à une fonction vérifiée (sociétés illimitées, consolidation au niveau du propriétaire, comptabilité par société, abonnement couvrant les sociétés administrées, IA/signature/API, accompagnement), et ligne Enterprise sous les boutons du héros.
- **Programme pilote (15/12/2026, pilote de janvier 2027)** : pages d'arrivée des annonces `/pilote` (grands patrimoines, offre Enterprise) et `/pilote/sci` (SCI de 3 à 20 lots, offre **Pro** gratuite pendant le pilote puis libre choix de l'offre — décision du 15/12/2026 ; offre par groupe dans `OFFRE_PILOTE`, lue dans `plans`) — gabarit `PilotePage` (`src/components/landing/pilote-page.tsx`), textes dans `PILOTE_CONTENU` (`src/lib/pilote.ts`), formulaire `CandidaturePiloteForm` + action `envoyerCandidaturePilote` (`src/app/pilote/actions.ts`, validation `candidaturePiloteSchema`). Pages de campagne : **noindex** (`NOINDEX_METADATA`), **jamais** dans `sitemap.ts` ni `llms.txt` (tests `src/app/sitemap.test.ts`, `llms-txt.test.ts`), publiques en chemin exact dans `public-routes.ts`. Candidature envoyée au même destinataire que le contact par le circuit commun `src/lib/formulaire-public.ts` (champ piège, limite par IP `pilote:<ip>`, Resend, refus de Resend signalé — aussi utilisé par `/contact`), objet « Candidature pilote — Entreprise (offre Enterprise) » / « — SCI (offre Pro) », `utm_source`/`utm_campaign`/`utm_term` de l'adresse d'arrivée transmis dans le courriel. Textes : gratuit pendant le pilote, gain de temps, trois points d'étape de 30 min (J+7, J+15, J+30), témoignage public si satisfait avec accord écrit avant toute publication du nom, « – 30 % sur votre abonnement pendant 12 mois à l'issue du pilote » (`REMISE_APRES_PILOTE`, seul pourcentage autorisé dans les textes du pilote — test `pilote.test.ts` ; espace simple avant « % » comme le reste du site). Candidatures conservées 3 ans après le dernier contact (politique de confidentialité, section 9). Campagne : Google Ads 300 € (150 € par groupe sur deux semaines, puis reliquat au groupe au coût par candidature le plus bas), LinkedIn = 2 à 3 publications sur le profil du dirigeant (ni page entreprise ni annonces). Déroulé et campagne : `docs/pilote-30j.md` › « Recrutement et campagne ».
- **Libellés d'appel à l'action** : essai = « Démarrer l'essai gratuit » (« Essai gratuit » toléré dans la barre de navigation de bureau), démonstration = « Demander une démonstration ». Pas d'anglicismes (« journal d'audit », « tâches planifiées », « passage à une offre supérieure »…).
- **Mise en page** : un seul H1 par page, distinct d'un H2 d'une autre page (H1 de `/pricing` : « Tarifs de MyGestia : offres Starter, Pro et Enterprise » ; questions de `/pricing` dans `pricingFaqs` de `data.ts`, en H3 sous le H2 « Questions fréquentes »). Connexion et inscription portent leur propre H1 (visible sur mobile), le panneau décoratif de `(auth)/layout.tsx` n'en a pas ; textes blancs sur fond sombre en `white/70` minimum. Le gabarit « %s | MyGestia » ne traverse pas le layout `(auth)` : titre absolu pour l'inscription. Le bandeau de cookies reste compact sur mobile (texte court, boutons côte à côte). Le tableau comparatif « Pourquoi MyGestia ? » (`src/components/landing/comparison.tsx`) devient sous 640 px une liste de cartes (une par fonctionnalité, statut écrit en clair pour chaque colonne de `COLUMNS`) ; le tableau n'est affiché qu'à partir de `sm` (rendu de bureau inchangé). **Cookies (15/12/2026)** : le bandeau (`cookie-banner.tsx`) et la section 6 de `/politique-confidentialite` décrivent exactement ce qui est posé — nécessaires : `__Host-authjs.csrf-token`, `__Secure-authjs.callback-url`, `__Secure-authjs.session-token` (24 h), `portal-token` (24 h), `active-society-id` (12 mois), `stripe-connect-nonce` (10 min), stockage local `cookie-consent`, `cookie-visitor-id`, `theme`, brouillons ; après « Accepter » seulement : messagerie Zendesk (`ZendeskWidget`, cookie `AWSALBCORS` sur zopim.com 7 jours + stockage local `ZD-*`, `__zlcstore`) et Vercel Web Analytics / Speed Insights (`ConsentAnalytics`, sans cookie). Tout nouveau cookie ou outil chargé après consentement met à jour les deux textes dans le même commit. **Bandeau partout et retour sur le choix (15/12/2026)** : `ZendeskWidget` et `ConsentAnalytics` sont montés dans le gabarit racine (toutes les pages, après consentement), le bandeau est donc monté par `SiteVitrine` (toutes les pages du site vitrine, plus seulement l'accueil et les pages `/logiciel-…`) ; lien **« Gérer les cookies »** (`ManageCookiesButton`, `src/components/landing/manage-cookies-button.tsx`) dans le pied de page (colonne Légal) et la section 6 de la politique de confidentialité : il rouvre le bandeau (évènement `cookie-consent-open`, choix actuel affiché). Mécanisme commun `src/lib/cookie-consent.ts` (`COOKIE_CONSENT_KEY`, `readCookieConsent`, `saveCookieConsent`, `clearZendeskStorage`, `openCookieSettings`, testé) : un refus ou un retrait d'accord masque la messagerie ouverte (`zE('messenger', 'hide')`), efface le stockage local `ZD-*` et `__zlcstore`, arrête la mesure d'audience ; au chargement suivant le script Zendesk n'est plus chargé et son stockage résiduel est de nouveau effacé. Le cookie tiers `AWSALBCORS` (zopim.com) ne peut pas être effacé depuis notre domaine : la section 6 le dit (expiration 7 jours ou réglages du navigateur). La dernière carte de la grille de fonctions s'étire (`lastFeatureSpan`) pour que la dernière ligne soit pleine ; sous la maquette de l'accueil, une ligne d'atouts (`assets`, icône + libellé), pas de faux chiffres.
- **Données structurées (JSON-LD)** : générateurs dans `src/lib/seo.ts` — `organizationJsonLd()` (éditeur `PUBLISHER` = mentions légales : MTG HOLDING, `identifier` SIREN, marque MyGestia en `alternateName`/`brand`, 41 rue de Paris, 97400 Saint-Denis, La Réunion, `contact@mygestia.immo`, `sameAs` = chaîne YouTube officielle uniquement — pas de LinkedIn tant que la page n'existe pas, pas d'URL de la fiche Google Business faute d'adresse stable ; toute modification se reporte dans les deux), `planOffersJsonLd()` (offres HT, `valueAddedTaxIncluded: false`, `UnitPriceSpecification` mensuelle `P1M` et annuelle `P1Y`), `faqPageJsonLd()`, `breadcrumbJsonLd()`, `aboutPageJsonLd()`. Accueil : Organization + SoftwareApplication (offres) + FAQPage ; `/pricing` : SoftwareApplication + FAQPage (`pricingFaqs`) + BreadcrumbList ; articles : Article (auteur et éditeur = l'organisation, jamais d'auteur nommé inventé ; `dateModified` = champ `updated` de l'article, à renseigner à chaque révision du contenu, sinon la date de publication) + BreadcrumbList Accueil > Blog > article.
- **`/llms.txt` et `/llms-full.txt`** (format llmstxt.org) : routes `src/app/llms.txt/route.ts` et `src/app/llms-full.txt/route.ts` (statiques), contenu généré par `src/lib/llms-txt.ts` à partir de `plans`, `pricingFaqs`, `faqs`, `SEO_LANDINGS`, `A_PROPOS` et des articles : ajouter une page ou un article les met à jour sans autre action. La liste `FONCTIONS` n'y cite que des fonctions vérifiées dans le code ; aucune allégation non vérifiable ni chiffre de clients. Le titre de section « Optional » est un mot-clé du format, laissé en anglais. `robots.txt` (décision du 15/12/2026 : tout autoriser) : groupe `*` plus un groupe explicite `AI_CRAWLERS` (`src/lib/seo.ts` : OpenAI, Anthropic, Perplexity, Mistral `MistralAI-User/Index/Training`, Google-Extended, Applebot-Extended, CCBot, Meta), réponse et entraînement, mêmes interdictions sur les espaces privés ; `app.mygestia.immo` reste en `Disallow: /`. **Présence en ligne** : `SOCIAL_LINKS` (`src/components/landing/data.ts`) — LinkedIn du dirigeant (pas de page entreprise LinkedIn à ce jour), chaîne YouTube `@mygestia`, fiche Google Business « Mygestia.immo » (URL de recherche Maps en attendant le lien « Partager le profil ») — affichés dans le pied de page, repris dans `llms.txt` ; JSON-LD Organization : `sameAs` YouTube et `founder` (Person, LinkedIn).

### Multi-tenant & Multi-propriétaire

Toute l'application est multi-société. Chaque entité Prisma est scopée par `societyId`.

- **Côté client** : `SocietyProvider` (`src/providers/society-provider.tsx`) + hook `useSociety()` gère le cookie `active-society-id`. Hook `useAutoSave` (`src/hooks/use-auto-save.ts`) disponible pour la sauvegarde automatique dans les formulaires complexes.
- **Server Actions société explicite** : utiliser `requireSocietyActionContext(...)` / `getOptionalSocietyActionContext(...)` dans `src/lib/action-society.ts`
- **Server Actions société active** : utiliser `requireActiveSociety(...)` / helpers associés dans `src/lib/active-society.ts`
- **Server Actions auth simple** : utiliser `requireAuthenticatedActionContext()` dans `src/lib/action-auth.ts`
- **Routes API société active** : utiliser `requireActiveSocietyRouteContext(...)` dans `src/lib/api-society.ts`
- **Routes API auth simple** : utiliser `requireAuthenticatedRouteContext()` ou `getOptionalAuthenticatedRouteContext()` dans `src/lib/api-auth.ts`
- **Permissions bas niveau** : `requireSocietyAccess(userId, societyId, minRole?)` dans `src/lib/permissions.ts` reste la primitive de contrôle, à appeler directement uniquement pour les cas spéciaux. **Mémo de requête (15/12/2026)** : la lecture d'accès (société + propriétaire + adhésion) est mémorisée pour la requête serveur en cours (React `cache`, clé `userId:societyId`, jamais partagée entre requêtes) ; le rôle minimum est réévalué à chaque appel, un refus n'est jamais mémorisé (une adhésion créée plus tôt dans la même requête est vue). Une page qui appelle dix actions ne relit donc plus dix fois les mêmes lignes.
- **Auto-scoping Prisma** : `createTenantPrisma(societyId)` dans `src/lib/prisma-tenant.ts` existe, mais ne doit pas être considéré comme la protection principale ni branché naïvement partout
- **Propriétaires** : Un utilisateur peut avoir plusieurs entités `Proprietaire` (SCI, SARL, personne physique), chacune regroupant des sociétés. Actions CRUD dans `src/actions/proprietaire.ts`. Migration automatique des sociétés existantes via `migrateOwnerToProprietaire()`.
- **Dashboard multi-propriétaire** : `src/actions/owner.ts` est distinct de `proprietaire.ts` — il expose `OwnerSocietySummary` (agrégats financiers cross-société : lots, revenus, LTV, dette…) pour la vue consolidée du tableau de bord. Ne pas confondre les deux.

**Exceptions runtime assumées** : `src/app/api/storage/view/route.ts` et `src/app/api/storage/signed-upload/route.ts` valident un `societyId` transmis par le chemin ou le payload. Ne pas les refactorer automatiquement vers le pattern "société active" sans revue de sécurité.

### Authentification avancée

- **Verrouillage de compte** : 5 tentatives échouées → compte verrouillé 15 min (`src/lib/auth.ts`). Reset au login réussi.
- **2FA TOTP** (`src/lib/two-factor.ts`) : OTPAuth SHA1, 6 chiffres, 30s. Secret chiffré AES-256. QR code pour apps authenticator. Codes de récupération format `XXXXX-XXXXX` (chiffrés).
- **Timeout d'inactivité** (`src/providers/idle-timeout-provider.tsx`) : déconnexion auto après 10 min d'inactivité, avertissement 1 min avant. Redirige vers `/login?reason=idle`.

### Portail locataire

Routes `/portal` et `/api/portal` utilisent une authentification JWT indépendante de NextAuth (`src/lib/portal-auth.ts`) :
- Tokens JWT 24h stockés en cookie httpOnly `portal-token`
- Rate limiting séparé (5 req/5min par email)
- **« Télécharger tout » des quittances (A28, 17/12/2026)** — `GET /api/portal/quittances/archive[?annee=AAAA]` : plus de plafond silencieux (l'ancien `take: 60`). Au-delà de `QUITTANCE_ARCHIVE_LIMIT` (240, `src/lib/portal-quittances-archive.ts`), l'archive contient les plus récentes et l'annonce ; une quittance non récupérée dans le Storage est listée dans `LISEZMOI.txt` ; si aucune ne l'est, réponse 502 avec un message en français. En-têtes `X-Quittances-Total` / `-Incluses` / `-Manquantes` / `-Hors-Archive`, lus par `QuittancesArchiveButton` (`src/app/portal/documents/_components/`) qui télécharge par `fetch` et affiche l'avertissement ou l'erreur, avec un choix d'année. Téléchargements Storage par lots de 8, noms de fichiers dédoublonnés.

### Abonnements & Essai gratuit

Chaque société dispose d'un abonnement (`Subscription`) géré par `src/lib/plan-limits.ts` :

- **Essai implicite** : 14 jours, créé automatiquement à la création de société (sans Stripe, `stripeCustomerId` null)
- **Cycle de vie** : TRIALING → ACTIVE (via Stripe checkout) ou TRIALING → CANCELED (expiration)
- **Plans** : STARTER (20 lots, 1 société, 2 users) / PRO (50 lots, 3 sociétés, 5 users) / ENTERPRISE (illimité). Seul ENTERPRISE a : signature électronique, import IA, accès API.
- **Enforcement** : `checkSubscriptionActive()` vérifié avant toute mutation critique (lot, building, lease, tenant, invoice, user, society)
- **Limites par plan** : `checkLotLimit()`, `checkUserLimit()`, `checkSocietyLimit()` dans `src/lib/plan-limits.ts`
- **Bannière** : `SubscriptionBanner` (`src/components/layout/subscription-banner.tsx`) affiche les alertes (trial ≤5j, expiration, impayé, dépassement quota)
- **Cron** : `/api/cron/sync-subscriptions` (quotidien 6h30) expire les trials et resynchronise les statuts Stripe

#### Multi-société et quota de plan

`checkSubscriptionActive()` gère le cas où un utilisateur a souscrit UN abonnement couvrant plusieurs sociétés :

1. Si la société cible a un abonnement ACTIVE → OK
2. Sinon, `checkCoveredByOwnerSubscription(societyId)` cherche parmi les autres sociétés administrées par le même utilisateur la meilleure subscription ACTIVE (ENTERPRISE > PRO > STARTER)
3. Si trouvée et quota non dépassé (`maxSocieties`) → retourne `{ active: true, status: "ACTIVE" }`
4. Si quota dépassé → retourne `{ active: false, status: "OVER_LIMIT", message: "Plan X limité à N sociétés…" }` → bannière amber "Passer au plan supérieur"

Le statut `OVER_LIMIT` (non stocké en BDD, calculé dynamiquement) est géré par `/api/subscription/status` et `SubscriptionBanner`.

### RBAC

Hiérarchie : `SUPER_ADMIN (50) > ADMIN_SOCIETE (40) > GESTIONNAIRE (30) > COMPTABLE (20) > LECTURE (10)`

Fonctions dans `src/lib/permissions.ts` : `requireSocietyAccess()`, `requireSuperAdmin()`, `hasMinRole()`.

**Règles d'attribution des rôles (audit du 14/12/2026)** :
- `SUPER_ADMIN` est un rôle de plateforme stocké par rattachement (`UserSociety`) : un seul rattachement suffit pour `requireSuperAdmin()`. Seul un super-administrateur l'attribue, le modifie ou le retire (`assignUserToSociety`, `removeUserFromSociety`).
- Tout rôle reçu par une action serveur est validé côté serveur (liste fermée) : `inviteContactAsUser` n'accepte que `ADMIN_SOCIETE`, `GESTIONNAIRE`, `COMPTABLE`, `LECTURE`.
- Cloisonnement entre clients : hors super-administrateur, un administrateur ne voit et ne rattache que des utilisateurs déjà membres d'une société qu'il administre (`getUsersNotInSociety`, `assignUserToSociety`).
- Aucun mot de passe en clair dans le dépôt : le compte de démonstration du seed lit `SEED_ADMIN_PASSWORD` ; `admin@gestimmo.fr` est désactivé en production (14/12/2026).

**Règles de sécurité (revue complète du 14/12/2026)** — tout inscrit est `ADMIN_SOCIETE` de sa propre société : un contrôle de rôle seul ne protège donc rien entre clients.
- **Tout identifiant reçu** (immeuble, lot, bail, locataire, contact, catégorie, compte, copropriété, candidat…) est prouvé appartenir à la société contrôlée AVANT écriture, y compris les clés étrangères d'une mise à jour partielle : helpers `src/lib/society-ownership.ts` (`assert…InSociety`), ou `findFirst`/`updateMany`/`deleteMany` filtrés par `societyId` avec contrôle du nombre de lignes.
- **Chemins de stockage** : jamais fournis librement par le client. Fichiers temporaires → `src/lib/storage-paths.ts` (`isAllowedTemporaryPath`) ; fichiers de la société → `src/lib/society-storage-path.ts` / `society-storage.ts` (préfixe `<dossier>/<societyId>/`, `..` refusé). Tout `%` (après décodage), antislash, `?`, `#` est refusé : storage-js insère le chemin sans l'encoder et `%2e%2e` y redevient `..` (`isSafeStoragePath`, `normalizeRequestedStoragePath`). Le serveur ne télécharge jamais une URL fournie par le client (SSRF).
- **Pages `(app)`** : la société active se résout par `requirePageSocietyAccess()` (`src/lib/active-society.ts`), jamais par lecture brute du cookie `active-society-id` ; le test `pages-society-guard.test.ts` le vérifie.
- **2FA** : la session ne reprend jamais un indicateur envoyé par le navigateur ; seule une preuve HMAC (`AUTH_SECRET`) émise par `completeTwoFactorLogin` valide la 2FA (`src/lib/auth-jwt.ts`). Une session à moitié ouverte est traitée comme non authentifiée. Pages et routes lisent la session par `getFullSession()` (`src/lib/auth-session.ts`) ou les helpers `action-*`/`api-*`/`requirePageSocietyAccess`, jamais par `auth()` brut ; le proxy ne laisse passer que les routes de `src/lib/public-routes.ts` (pas de préfixe large : `/dataroom/<id>` est une page authentifiée, seul `/dataroom/share/<jeton>` est public).
- **Limitation des essais** : dans `src/proxy.ts`, avant les routes publiques (`src/lib/rate-limit-routes.ts`) ; plafonds par compte (5 essais / 15 min) sur les codes 2FA, d'inscription et du portail. Upstash Redis configuré en production.
- **Facturation** : exemption « groupe » = SIRET `PA_MANDATAIRE_SIRET` ET propriétaire détenu par un super-administrateur ; une société ne se rattache qu'à un propriétaire de l'appelant ; abonnement modifiable par `ADMIN_SOCIETE` seulement.
- **Stripe Connect** : nonce OAuth en cookie httpOnly vérifié au retour ; le webhook exige `event.account` = compte de la société de la facture et un montant ≤ reste dû.
- **Portail locataire** : locataire résolu par le `tenantId` de la session (`src/lib/portal-tenant.ts`), accès actif exigé, requêtes filtrées par `societyId` et `deletedAt`.
- **Fonctions internes sans contrôle d'accès** (crons, calculs) : jamais dans un fichier `"use server"` (elles deviendraient appelables) — modules `src/lib/…` (`quittance.ts`, `bank-sync.ts`, `einvoicing-sync.ts`, `portal-tickets.ts`, `tenant-balances.ts`…).
- **HTML des courriels** : toute valeur saisie est échappée (`escapeHtml`) ; exports CSV neutralisés contre les formules.
- **Page publique `/locaux`** : seuls les lots vacants des sociétés du groupe (exemptées), sans description interne ni loyer.
- Non traité : invalidation des sessions après changement de mot de passe (nécessite un champ en base) ; filigrane des data rooms côté serveur.
Erreurs custom : `ForbiddenError`, `NotFoundError`.

**Permissions granulaires par module** : `UserSociety.modulePermissions` (JSON) permet de surcharger les droits par rôle pour chaque module (read/write/delete). `hasModulePermission()` vérifie d'abord ces surcharges avant le rôle global. Le propriétaire de la société (`society.ownerId`) a toujours accès complet.

## Patterns de code

### Server Actions (`src/actions/`)

Toutes les mutations passent par des Server Actions. Pattern systématique :

```typescript
"use server";
import type { ActionResult } from "@/actions/society"; // { success: boolean; data?: T; error?: string }
import { requireSocietyActionContext } from "@/lib/action-society";

export async function createEntity(societyId: string, input: Input): Promise<ActionResult<{ id: string }>> {
  try {
    // 1. Contexte auth + société
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    // 2. Validation Zod
    const parsed = createEntitySchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map(e => e.message).join(", ") };

    // 3. Opération Prisma
    const result = await prisma.entity.create({ data: { societyId, ...parsed.data } });

    // 4. Audit log
    await createAuditLog({ societyId, userId: context.userId, action: "CREATE", entity: "Entity", entityId: result.id });

    // 5. Revalidation cache
    revalidatePath("/path");
    return { success: true, data: { id: result.id } };
  } catch (error) {
    console.error("[createEntity]", error);
    return { success: false, error: "Erreur lors de l'opération" };
  }
}
```

Le type `ActionResult<T>` est défini dans `src/actions/society.ts` et importé par toutes les autres actions.

### Validations Zod (`src/validations/`)

Chaque module a un fichier de validation avec le pattern :

```typescript
export const createEntitySchema = z.object({ /* ... */ });
export const updateEntitySchema = createEntitySchema.partial().extend({ id: z.string().cuid() });
export type CreateEntityInput = z.infer<typeof createEntitySchema>;
export type UpdateEntityInput = z.infer<typeof updateEntitySchema>;
```

### API Routes (`src/app/api/`)

Convention REST :
```
GET    /api/[module]       → liste (paginée)
POST   /api/[module]       → création
GET    /api/[module]/[id]  → détail
PUT    /api/[module]/[id]  → mise à jour
DELETE /api/[module]/[id]  → suppression (soft delete si possible)
```

**Pattern standard pour les routes API société-scopées** :
```typescript
const context = await requireActiveSocietyRouteContext({ minRole: "LECTURE" });
if (context instanceof NextResponse) return context;

// context.societyId
// context.userId
```

Pour les routes API simplement authentifiées, utiliser `requireAuthenticatedRouteContext()` ou `getOptionalAuthenticatedRouteContext()` depuis `src/lib/api-auth.ts`.

Réponse standard :
```typescript
// Succès
{ data: T, meta?: { total, page, pageSize } }
// Erreur
{ error: { code: string, message: string, details?: unknown } }
```

### Utilitaires (`src/lib/utils.ts`)

- `cn()` — merge classes Tailwind
- `formatCurrency(amount)` — `Intl.NumberFormat("fr-FR", { currency: "EUR" })`
- `formatDate(date)` — format `dd/MM/yyyy`
- `formatDateTime(date)` — format `dd/MM/yyyy HH:mm`

### Prisma singleton (`src/lib/prisma.ts`)

Client unique avec cache `globalThis` en dev. Logs `query`+`error`+`warn` en dev, `error` seul en prod.

### Emails (`src/lib/email.ts`)

Via Resend. Templates HTML intégrés : relance (3 niveaux), facture, quittance, bienvenue utilisateur, bienvenue locataire.

Les envois juridiquement sensibles utilisent une preuve d'envoi transversale :
- Modèle : `EmailDeliveryProof` + `EmailDeliveryEvent`.
- Service : `src/lib/email-delivery-proof.ts` crée la preuve avec snapshot HTML, empreinte SHA-256 du HTML, empreinte SHA-256 de la première pièce jointe PDF, stockage éventuel du chemin Storage, destinataire, sujet, `providerMessageId` Resend et contexte métier (`entityType`, `entityId`, `tenantId`, `leaseId`, `invoiceId`).
- Intégrité : `src/lib/email-delivery-proof-integrity.ts` extrait l'empreinte SHA-256 des payloads webhook Resend. Les payloads sont conservés avec `_mygestia.payloadSha256` et une canonicalisation `stable-json-v1`.
- Webhooks : les événements `email.delivered`, `email.bounced`, `email.complained`, `email.delivery_delayed` mettent à jour le statut et alimentent l'historique non destructif.
- UI : registre `/documents/preuves-envoi`, détail `/documents/preuves-envoi/[id]`, carte de preuves sur la fiche facture, synthèse par statut, filtres, historique lié et exports CSV/JSON/PDF (`/api/email-delivery-proofs/export`, `/api/email-delivery-proofs/[id]/json`, `/api/email-delivery-proofs/[id]/pdf`).

L'envoi d'une facture ou d'une quittance depuis l'interface passe par `POST /api/invoices/[id]/send-email` :
- envoi initial : génère le PDF, envoie l'email, dépose le PDF dans Documents si Storage est configuré, renseigne `sentAt`, `sentBy`, `resendEmailId` et passe `VALIDEE`/`EN_ATTENTE` à `ENVOYEE` ;
- renvoi manuel : disponible sur `/facturation/[id]` via `SendInvoiceButton` quand `invoice.sentAt` existe ; le libellé devient `Renvoyer au locataire`, `sentAt` reste la date du premier envoi, `resendEmailId` est mis à jour avec le dernier email Resend et l'audit log porte `event: RESEND_INVOICE_EMAIL`.

La file de masse n'inclut que les factures validées non envoyées (`!sentAt`). Une facture déjà envoyée ne revient pas dans `À traiter` ; elle se renvoie depuis son détail.

### Génération PDF (`src/lib/invoice-pdf.tsx`, `src/app/api/invoices/[id]/pdf/route.ts`)

Les factures PDF utilisent `@react-pdf/renderer`. Le composant `InvoicePdf` reçoit un objet `InvoicePdfData` complet. La route API `/api/invoices/[id]/pdf` :
1. Déchiffre l'IBAN/BIC (AES-256)
2. Récupère une URL signée Supabase pour le logo (300s)
3. Calcule le solde du compte locataire dans la société via `computeInvoicePreviousBalance`. La fiche, le PDF téléchargé, la pièce jointe et le PDF de Factur-X partagent ce calcul. Les virements sont dédupliqués avant de retirer la contribution de la facture affichée. Les avoirs émis figurent déjà dans le compte. La quittance ne présente aucune nouvelle somme à payer.
4. Génère le PDF avec `renderToBuffer()`
5. Uploade dans Supabase Storage (`invoices/{societyId}/{year}/{number}.pdf`)
6. Crée un audit log `GENERATE_PDF`
7. Répond avec `Content-Type: application/pdf` (inline, cache 300s)

**Mentions de la réforme sur le PDF (15/12/2026)** — `buildInvoiceLegalMentions` (`src/lib/invoice-legal-mentions.ts`), art. 242 nonies A de l'annexe II au CGI (rédaction du décret n° 2022-1033, factures émises à compter du 01/09/2026) : SIREN du client (`tenant.siren`, via `tenantSiren` de `einvoicing-data.ts`) s'il est connu ; « Catégorie de l'opération : prestations de services » (pas sur un dépôt de garantie) ; « Option pour le paiement de la taxe d'après les débits » seulement si `vatOnDebits` est vrai (aucun champ en base : jamais imprimée aujourd'hui) ; motif d'exonération des lignes à 0 % = `resolveVatExemption(...).text`, la **même fonction que le BT-120 du XML** (déplacée dans `src/lib/vat-exemption.ts`, réexportée par `einvoice-generator.ts`), préfixé « Lignes à 0 % : » sur une facture mixte, omis en franchise (mention 293 B déjà imprimée) ; sur un avoir « Avoir se rapportant à la facture n° X du JJ/MM/AAAA » (`creditNoteForDate`). **Aucune de ces mentions sur une quittance.** Les pénalités de retard restent régies par `late-payment-mentions.ts` (jamais sur un bail d'habitation). Les quatre constructions de données PDF (`pdf`, `send-email`, `facturx`, aperçu de `invoice-shared.ts`) renseignent ces champs.

**Statut « Encaissée » des factures émises (15/12/2026)** — `reportCollectedInvoices` (`src/lib/einvoicing-payment-report.ts`), appelé par la tâche horaire `sync-einvoices` : pour chaque facture émise transmise à la PA (`einvoiceXmlUrl` = identifiant SUPER PDP), au statut `PAYE`, hors avoir / quittance / dépôt de garantie, envoie `fr:212` (`PAYEE`) **sans détail** : SUPER PDP retient alors le total de la facture comme montant encaissé (référence OpenAPI, `POST /v1.beta/invoice_events`), d'où l'envoi seulement si la somme des paiements enregistrés couvre le TTC. Le statut PAYE seul ne suffit pas. Les soldes compensés par avoir et les règlements nets inférieurs au TTC restent hors de cet envoi automatique ; date = jour de l'envoi (tâche horaire). Succès → `einvoicePaymentReportedAt` ; refus 4xx → `einvoicePaymentReportError` (affiché sur la fiche facture, plus de nouvel essai : vider la colonne pour relancer) ; 5xx/réseau → retenté l'heure suivante. 200 factures par passage. Auparavant, aucun 212 n'était jamais envoyé pour une facture émise (le mapping n'était utilisé que pour les factures fournisseurs). `invoice_id` transmis en entier (`superPdpInvoiceId`). SQL : `scripts/20261215_encaissement_212_factures.sql`. **E-reporting B2C (15/12/2026)** : un locataire particulier (`isPrivateIndividual` : personne physique sans SIREN, `einvoicing-data.ts`) peut désormais être transmis à la PA (« Transmettre à la plateforme ») si la facture n'est pas entièrement exonérée : XML sans identifiant acheteur, note **BAR = B2C** seule (pas de pénalités PMD/PMT/AAB), pas d'acheminement, SUPER PDP extrait les données de transaction (doc. SUPER PDP n° 15) et le 212 ci-dessus fournit le paiement. Refus : loyer entièrement exonéré (art. 261 D) adressé à un particulier — hors du champ de l'e-reporting, art. 290 I du CGI (« lorsqu'elles ne sont pas exonérées en application des articles 261 à 261 E ») ; personne morale sans SIREN (donnée manquante, plus jamais traitée en B2C).

**Mentions de retard de paiement (15/12/2026)** — texte unique dans `src/lib/late-payment-mentions.ts` (`MENTION_ESCOMPTE`, `MENTION_PENALITES`, `MENTION_INDEMNITE`, `LATE_PAYMENT_MENTION`) repris à l'identique par le PDF, la fiche facture et les notes AAB/PMD/PMT du XML Factur-X (le PDF annonçait 3 fois le taux légal et le XML BCE + 10 points). Taux = BCE + 10 points sauf taux stipulé au bail (au moins 3 fois le taux d'intérêt légal), pénalités exigibles sans rappel dès le lendemain de l'échéance, indemnité de 40 € (D441-5 C. com.). **Aucun numéro d'article cité** : L441-10 et L441-9 C. com. sont abrogés au 01/01/2027 (ABROGE_DIFF sur Légifrance, texte de remplacement non encore consultable le 15/12/2026) et les anciennes références (« alinéa 12 », « 441-6 ») étaient fausses.

**Situation de compte et libellés du PDF (15/12/2026)** — `src/lib/invoice-pdf-format.ts` : `computeAccountSituation` = solde précédent + facture (avoir toujours en crédit, signe forcé) − règlements, même convention que `tenant-balances.ts`, **sans plafonnement à zéro** (l'ancien `Math.max(0, …)` affichait 0,00 € pour un avoir de −360 € sur un compte à zéro). Solde négatif → « Solde en votre faveur », montant imprimé SANS signe moins (`displayAmount`, décision du 15/12/2026 : le libellé dit déjà que la somme est due au locataire), sans date d’échéance ; avoir → « Nouveau solde » sans date ; facture débitrice → « Total à payer au <échéance> ». Sur un avoir : « Émis le » (« Émise le » pour une facture) et pas de ligne « Date d'échéance ». Chaque ligne porte quantité et prix unitaire HT (art. 242 nonies A, I-8° ann. II CGI ; à défaut quantité 1 au prix du total HT, `lineQuantityAndUnitPrice`) ; les totaux donnent, par taux, le total HT et la taxe correspondante (I-11°, `vatBreakdown`) — texte vérifié sur Légifrance le 15/12/2026. Taux de TVA au format français (`formatVatRate` : « 20 % », « 5,5 % », « 0 % »), montants via `formatEuro` (jamais « -0,00 € »).

### Factur-X / CII XML (`src/lib/einvoice-generator.ts`)

Génère des factures électroniques conformes EN 16931 (norme européenne) via **node-zugferd** (profil BASIC) :

- `generateFacturX(pdfBuffer, data)` — embeds le XML CII dans un PDF/A-3b (format Factur-X)
- `generateFacturXml(data)` — génère uniquement le XML CII (pour soumission PA B2B)

Champs obligatoires EN 16931 implémentés :
- **BT-34** (`electronicAddress`) : email vendeur avec scheme `"EM"`, ou SIRET avec scheme `"0009"` en fallback
- **BT-30** (`organization.registrationIdentifier`) : SIRET vendeur, scheme `"0009"` (France)

⚠️ `society.email` est requis pour BT-34. Le formulaire société affiche un avertissement amber si email ou SIRET est absent.

La route `/api/invoices/[id]/facturx` génère le PDF/A-3b (Factur-X) pour téléchargement.
La soumission PA B2B utilise `generateFacturXml()` directement (CII XML, format attendu par Peppol).

### Facturation électronique B2B — Architecture complète

Deux canaux de facturation électronique, indépendants :

#### ① Chorus Pro (B2G — Business to Government)

Pour les entités publiques (État, collectivités, hôpitaux…). Via PISTE OAuth2 + compte technique.

- Client : `src/lib/chorus-pro-client.ts` (`ChorusProClient`)
- Action : `submitInvoiceToChorusPro(societyId, invoiceId)` dans `src/actions/einvoicing.ts`
- Génère un PDF Factur-X puis dépose via `deposerFluxFacture()` (IN_DP_E1_FACTURX)
- Numéro de flux stocké dans `invoice.einvoiceXmlUrl` sous forme `cpro:NUMERO_FLUX`
- Config : `PISTE_CLIENT_ID`, `PISTE_CLIENT_SECRET`, `CHORUS_PRO_TECH_ACCOUNT`, `CHORUS_PRO_TECH_PASSWORD`

#### ② Plateforme Agréée B2B (réforme sept. 2026)

Pour les entreprises privées. Via contrat direct avec une plateforme agréée (PA, immatriculée par la DGFiP — ex. SUPER PDP).

- Client : `src/lib/pa-client.ts` (`PAClient`) — conforme norme AFNOR XP Z12-013, PA-agnostique
- Actions : `submitInvoice()`, `getEInvoiceStatus()`, `syncReceivedInvoices()`, `registerSocietyInPPF()` dans `src/actions/einvoicing.ts`
- Format soumis : **CII XML** (pas PDF) — `format: "CII"`, profil BASIC, norme EN 16931
- flowId stocké dans `invoice.einvoiceXmlUrl` (valeur brute, pas un chemin Storage)
- Entrée « Transmettre à la plateforme agréée » du menu « Plus » de `/facturation/[id]` (`InvoiceMoreActionsMenu`, action `submitInvoice`)
- Carte de statut PA (`PaStatusCard`) affichée après soumission avec refresh du statut

**Mode mandataire (Model B — Solution Compatible SC) :**

MyGestia est une **Solution Compatible (SC)** — elle détient UN contrat PA couvrant toutes ses sociétés clientes. **Aucune certification DGFiP n'existe pour une SC** (seules les PA sont immatriculées) : ne jamais écrire « SC certifiée DGFiP » dans l'interface ni le site.

- Activé par `PA_MANDATAIRE_SIRET` = SIRET MTG Holding enregistré auprès de la PA
- À chaque soumission, le client PA envoie :
  - `X-Mandataire-Siret` : SIRET MyGestia (identifiant du SC)
  - `X-Seller-Siret` + `X-Emitter-Siret` : SIRET de la société cliente (vendeur réel)
- `registerSocietyInPPF()` : en mode SC, marque la société comme déclarée sans vérification annuaire PPF individuelle (déclaration gérée par la PA sous le contrat MyGestia)
- UI : `PPFActivationCard` affiche un bandeau bleu "Mode Solution Compatible (SC)" et le bouton "Déclarer à la PA"

**Prérequis contractuel** : MyGestia doit signer un "Contrat Partenaire SC" avec la PA choisie. Sans ce contrat, la PA rejette les soumissions ("L'entreprise liée à la session ne correspond pas au vendeur").

**Authentification PA :**
1. OAuth2 : `PA_AUTH_TOKEN_URL` + `PA_AUTH_CLIENT_ID` + `PA_AUTH_CLIENT_SECRET` (priorité)
2. API Key : `PA_API_KEY` comme Bearer token (fallback)

**Condition d'activation du module PA B2B** : `isEInvoicingConfigured()` = `PA_API_BASE_URL` + au moins un credential (PISTE ou PA propre).

### Stockage fichiers (Supabase Storage)

Les fichiers sont stockés dans Supabase Storage. Les routes `src/app/api/storage/signed-upload/route.ts` et `src/app/api/storage/view/route.ts` gèrent respectivement l'upload signé et la consultation sécurisée des fichiers.

La GED regroupe les catégories par thèmes via `src/lib/document-categories.ts` : Patrimoine, Location, Juridique société, Financier, Assurance, Administratif. Le module Documents gère aussi les tags, la recherche plein texte, les dates d'expiration, le versioning, les actions de masse et la prévisualisation avec navigation par thèmes.

### Fonctionnalités IA

- **Analyse de documents** (`src/lib/document-ai.ts`) : extrait résumé, tags et catégorie via Claude Opus 4.5. 9 catégories : bail, avenant, quittance, facture, diagnostic, assurance, titre_propriete, contrat, etat_des_lieux. Nécessite `ANTHROPIC_API_KEY`.
- **Évaluation patrimoniale** (`src/lib/valuation/ai-service.ts`) : estimation de loyers et de valeur vénale. Utilise Claude (principal), OpenAI et Gemini. Inclut analyse SWOT, comparables, score de confiance, données DVF (Demandes de Valeurs Foncières). Nécessite `ANTHROPIC_API_KEY`.
  - **Réévaluation de tous les biens sans perte de données (audit A51, 17/12/2026)** : le bouton « Réévaluer tous les biens (IA) » (super-administrateur, `rerunAllValuations` de `src/actions/valuation.ts`) ne supprime plus rien — il supprimait toutes les évaluations des sociétés et vidait les valeurs de marché avant de relancer les IA ; les cascades du schéma emportaient alors analyses IA, rapports d'experts, comparables et rapports consolidés, et une panne des IA laissait la valeur vide. Désormais chaque immeuble reçoit une **nouvelle** évaluation, les précédentes restent dans l'historique ; la valeur de marché n'est remplacée qu'après le succès de la nouvelle évaluation (sinon conservée, évaluation créée laissée en brouillon). Bilan rendu et affiché : « 3 biens réévalués, 2 en échec : Nom : raison… » (`created`, `failed`, `errors`, `message` ; aucun succès → `success: false`). Comparables DVF d'une évaluation (`runAiAnalysis`, `searchComparables`) : les anciens ne sont remplacés qu'après une recherche qui rend des résultats (le service DVF rend `[]` en cas de panne) ; les comparables saisis à la main ne sont jamais touchés. Cascades du schéma inchangées (aucun script SQL). Tests : `src/actions/valuation.test.ts` (« A51 »).
  - **Échec des IA et agrégation par campagne (audits A52-A53, 17/12/2026)** : `runAiAnalysis` — aucune analyse IA exploitable (Claude et OpenAI en échec, ou aucune valeur vénale) → l'évaluation repasse en **brouillon** (`DRAFT` : `ValuationStatus` n'a pas de statut d'échec, aucun ajout d'énumération), valeur de marché inchangée, `success: false` avec un message en français (« Aucune analyse IA n'a abouti (Claude et OpenAI indisponibles)… ») ; elle restait « En cours » avec un succès. Une seule IA sur deux → succès partiel signalé (`data.partial`, `data.warning`, affiché en avertissement). Les valeurs synthétiques (basse, retenue, haute, valeur locative, prix au m², taux) ne portent que sur les analyses de la **campagne en cours** (`aggregateCampaign`) : une relance ne mélange plus les anciennes analyses (300 000 € + 300 000 € anciennes, 400 000 € + 400 000 € nouvelles → 400 000 €, pas 350 000 €). `batchCreatePropertyValuations` compte une évaluation sans analyse en erreur, plus en réussite.
  - **Données transmises à l'IA (audits A54-A58, 17/12/2026, `collectBuildingData` de `src/lib/valuation/data-collector.ts`)** : emprunts — capital restant dû et mensualité **en vigueur à la date du jour** (`loanOutstandingAt`), plus la dernière échéance du tableau (souvent future, CRD 0) ; loyers — loyer **en vigueur** (`rentInForce` de `src/lib/rent-in-force.ts`, une révision validée à effet futur ne compte pas ; idem `collectLeaseData` de l'évaluation des loyers) ; travaux — `recentWorks` retient la date de réalisation, à défaut la date prévisionnelle déjà passée (deux dernières années), les travaux futurs non réalisés partent à part dans `plannedWorks` (« travaux prévus ») ; charges — part restant au propriétaire par la règle commune `ownerBornAmount` (`src/lib/charge-allocation.ts` : mixte = 100 − taux récupérable, 1 000 € à 80 % → 200 €). Tests : `src/lib/valuation/data-collector.test.ts`.
  - **Capital restant dû unique (audit A55, 17/12/2026)** : `src/lib/loan-outstanding.ts` — `amortizationLineInForce` (dernière échéance dont la date est passée ou du jour), `outstandingFromLineInForce` (CRD de cette ligne, à défaut capital emprunté), `loanOutstandingAt` (CRD + échéance courante, 0 une fois soldé). Utilisée par la liste `/emprunts` (ligne déjà sélectionnée par `getLoans`), la frise « Durée résiduelle » (`buildDebtProfile`, qui anticipait l'échéance de fin de mois : 10 000 € au lieu de 20 000 €) et le collecteur IA. La courbe « Extinction de la dette » garde volontairement l'encours **en fin de mois**, indiqué sous son titre et dans l'infobulle (« Encours fin déc. 26 ») ; aide `/aide/emprunts` à jour. Tests : `src/lib/loan-outstanding.test.ts`.
- **Assistant IA** (`src/lib/ai-chatbot.ts`) : chatbot contextuel avec scope société/immeuble/bail. Répond en langage naturel sur la situation locative, les impayés, l'activité récente. Nécessite `ANTHROPIC_API_KEY`.
- **Génération de courriers IA** (`src/lib/ai-letter-generator.ts`) : rédige des lettres immobilières (relance, résiliation, mise en demeure…) via Claude. Nécessite `ANTHROPIC_API_KEY`.
- **Prédiction comportement locataires** (`src/lib/ai-prediction.ts`) : analyse l'historique des 12 derniers mois pour établir un profil de paiement et anticiper les risques d'impayés. Nécessite `ANTHROPIC_API_KEY`.
- **Relevés de gestion IA** (`src/lib/management-report-ai.ts`) : analyse et résumé des relevés de gestion importés. Nécessite `ANTHROPIC_API_KEY`.
- **Nouveaux essais plafonnés (15/12/2026)** : tout appel IA des modules `src/lib/` (et l'envoi Resend) passe par `withRetry` (`src/lib/retryable.ts`) — 3 nouveaux essais par défaut, jamais plus de 5 (`MAX_RETRIES`) ; attente cumulée bornée à 30 s (`maxTotalDelayMs`, l'erreur est rendue tout de suite si l'attente suivante dépasse le budget) ; délai `base × 2^essai` + gigue, plafonné à 10 s ; `retry-after` / `retry-after-ms` respecté mais borné à ce plafond ; aucun nouvel essai sur une erreur définitive (400, 401, 403, 404, 413, 422, refus de contenu, `x-should-retry: false`) ; essais sur réseau, 408, 429, 5xx et 529 (surcharge Anthropic). Les clients Anthropic enveloppés par `withRetry` sont créés avec `maxRetries: 0` (sinon les essais du SDK se multipliaient : jusqu'à 12 appels). **Routes et actions alignées (15/12/2026)** : les appels Claude des routes `src/app/api/**` (`buildings/analyze-pdf`, `charges/analyze-pdf`, `comptabilite/import-plan`, `diagnostics/analyze`, `emprunts/parse-pdf`, `import/analyze`, `lease-amendments/analyze`, `statements/extract`) et des actions `analyzePdfAction` (`import-pdf.ts`) et `aiSuggestCategories` (`cashflow-mutations.ts`), ainsi que les appels OpenAI de l'évaluation patrimoniale (`src/lib/valuation/ai-service.ts`), passent aussi par `withRetry` avec un client `maxRetries: 0` ; plus aucun appel IA ne garde les essais par défaut des SDK. Dans une route ou une action, `withRetry(fn, routeRetryOptions(maxDuration))` : aucun nouvel essai lancé passé la moitié de la durée maximale de la fonction (`maxElapsedMs`), attente cumulée au plus le quart (30 s au plus) ; sans `maxDuration` déclaré, durée prise à 60 s (`UNDECLARED_ROUTE_DURATION_S`, repli documenté que plus aucun appel n'utilise). **Durées déclarées (15/12/2026)** : toute route IA déclare `export const maxDuration` (valeur littérale) et passe `routeRetryOptions(maxDuration)` — `comptabilite/import-plan` 120 s (Opus), `statements/extract` 60 s, `diagnostics/analyze` 60 s, `emprunts/parse-pdf` 300 s (flux jusqu'à 65 536 jetons). Une action serveur prend le `maxDuration` de la page ou du gabarit qui l'appelle (doc Next 16) : durées dans `src/lib/server-action-durations.ts` (`AI_SUGGEST_CATEGORIES_MAX_DURATION_S` = 60, gabarit `(app)/cashflow/layout.tsx` ajouté ; `ANALYZE_PDF_ACTION_MAX_DURATION_S` = 120, gabarits `(app)/import` et `(app)/baux/import` — action appelée par aucune page à ce jour), égalité avec le littéral du segment et présence de `maxDuration` dans chaque route qui appelle `routeRetryOptions` contrôlées par `server-action-durations.test.ts`. Flux (`messages.stream`, tableau d'amortissement de `emprunts/parse-pdf`) : `openStreamWithRetry` ne réessaie que l'ouverture (jusqu'à la réponse HTTP, `withResponse()`), jamais la lecture déjà commencée (`finalMessage()`). Prompts, modèles et sorties inchangés. Distinct de la tâche `/api/cron/ai-retry`, qui relance chaque heure l'analyse des documents en erreur.
- **Lectures IA de documents : 3 essais puis arrêt (décision du 15/12/2026, commit migration-gated)** : `Document.aiRetryCount` (défaut 0) et `aiLastErrorAt`. Lecture unique `runDocumentAiReading` (`src/lib/document-ai-reading.ts`), appelée par `POST /api/documents/<id>/analyze` (dépôt, tâche horaire, appel utilisateur) et par l'action `relaunchDocumentAiReading` (`src/actions/document.ts`) : tout échec (téléchargement, lecture, erreur imprévue de la route) → `aiStatus = "error"`, compteur +1, `aiLastErrorAt` daté ; succès → compteur 0 ; quota IA atteint ou stockage non configuré ne comptent pas. Règles pures dans `src/lib/document-ai-retry.ts` : la tâche `/api/cron/ai-retry` (`aiRetryCandidatesQuery`) ne reprend que les documents en erreur, non supprimés, PDF/image, compteur < 3 (`DOCUMENT_AI_MAX_ATTEMPTS`), les moins essayés d'abord, 20 par passage. Nouveau fichier = nouvelle version = nouvelle ligne `Document` (aucune route ne remplace le `storagePath` d'un document existant) : compteur à 0. Fiche document, onglet IA : en erreur, encadré `AiReadingError` (« Lecture en échec (n essai(s) sur 3) — nouvel essai automatique dans l'heure », puis « Lecture impossible après 3 essais — relancez après avoir vérifié le fichier ») et bouton **« Relancer la lecture »** (GESTIONNAIRE minimum, document de la société, seulement en erreur ; remet le compteur à 0, journal d'audit `UPDATE` / `RELAUNCH_AI_READING` avec l'utilisateur de la session et le compteur précédent, puis lecture immédiate — `maxDuration = 60` sur `/documents`) ; le badge d'état n'est plus cliquable en erreur. **Script `scripts/20261216_document_ai_retry_count.sql` à exécuter AVANT le déploiement** (colonnes `ADD COLUMN IF NOT EXISTS`, index partiel `(aiStatus, aiRetryCount) WHERE aiStatus = 'error'`, requêtes de vérification) : sans lui, la tâche, la route d'analyse et la page Documents échouent.

### Rapports (`src/lib/report-generator.ts`, `src/lib/reports/`)

10 types de rapports PDF : `balance-agee`, `cashflow`, `compte-rendu-gestion`, `etat-impayes`, `rentabilite-lot`, `recap-charges-locataire`, `situation-locative`, `suivi-mensuel`, `suivi-travaux`, `vacance-locative`.

- Génération PDF avec graphiques (`pdf-charts.ts`, `pdf-core.ts`)
- Rapports consolidés multi-sociétés (`reports/consolidated.ts`)
- `suivi-mensuel` détaille les loyers, charges, encaissements, impayés et provisions par locataire ; le résultat net et le taux de recouvrement excluent les dépôts de garantie.
- `cashflow` produit un rapport annuel de trésorerie par catégorie de flux.
- `etat-impayes` et `balance-agee` ne retiennent que les reprises de solde positives, échues et non rapprochées (`unpaidBalanceAdjustmentWhere`, 17/12/2026).
- `suivi-travaux` (classeur Excel) regroupe les interventions par **identifiant** d'immeuble, jamais par nom (17/12/2026, audit A61) ; deux immeubles homonymes sont distingués par la ville, puis par l'adresse si la ville est la même (`buildingDisplayLabels`).
- Module `/rapports` pour consultation ; `/rapports/planification` pour envoi planifié
- Cron `/api/cron/send-reports` pour envoi automatique

### Open Banking

Trois intégrations bancaires parallèles, toutes optionnelles :

| Service | Lib | Variables | Usage |
|---------|-----|-----------|-------|
| **GoCardless** | `src/lib/gocardless.ts` + `gocardless-sepa.ts` | `GOCARDLESS_SECRET_ID/KEY` | PSD2 Open Banking Europe + SEPA |
| **Powens** (ex-Budget Insight) | `src/lib/powens.ts` | `POWENS_DOMAIN/CLIENT_ID/SECRET` | API bancaire alternative |
| **Qonto** | `src/lib/qonto.ts` | `QONTO_CLIENT_ID/SECRET` | API Qonto (entreprises) |

### Import des relevés bancaires (audit du 17/12/2026)

- **Chaîne** : fichier CSV/XLSX (`src/lib/import-parser.ts`, qui rend aussi `lineNumbers` — numéro de ligne d'origine, en-tête = 1, lignes vides sautées) ou PDF lu par l'IA (`src/lib/pdf-bank-parser.ts`, numéro d'opération) → composant `banque/[id]/_components/import-statement.tsx` → action `importBankStatement` (`src/actions/bank.ts`). Logique pure dans `src/lib/bank-statement-import.ts` (`parseStatementDate`, `classifyStatementRows`, testée). Il n'existe pas d'analyseur OFX, QIF ou CAMT.
- **Dates strictes (A31)** : `parseStatementDate` n'accepte que `AAAA-MM-JJ` (heure éventuelle) et `JJ/MM/AAAA`, `JJ-MM-AAAA`, `JJ.MM.AAAA`, et recompose jour, mois et année : 31/02, 29/02 d'une année non bissextile, mois 13 sont refusés (avant, le 31/02/2026 était enregistré au 03/03/2026). Ligne rejetée avec « Ligne N : date « … » invalide… » (`rejected` du résultat, 100 premières), signalée dès l'aperçu.
- **Doublons (A29)** : écartée si la référence est déjà connue du compte (`externalId`, toutes dates — l'index unique `[bankAccountId, externalId]` refuserait sinon le lot) ou si même jour + même montant + même libellé normalisé **sans références différentes**. Deux opérations aux références différentes ne sont jamais des doublons (A1 le 01/02 et B2 le 02/02, « VIR LOYER », 750 € : les deux sont importées). À ±1 jour (mêmes montant et libellé) : **importée et signalée** « doublon possible » (`possibleDuplicates`, `possibleDuplicateCount`, affichés à la fin de l'import) — la tolérance de date ne rejette plus rien. Les références des lots de synchronisation (`sync-…`, `qonto-sync-…`) sont des identifiants de connecteur : non comparées à celles du fichier.
- **Solde (A30)** : insertion par lots de 200 (`createMany`), chaque lot dans une `prisma.$transaction` avec la mise à jour du solde — aucune opération écrite sans son solde. Compte manuel : `currentBalance` **recalculé** (`initialBalance + somme des opérations`, idempotent : la reprise d'un import interrompu donne le même solde qu'un import d'une traite). Compte relié (Powens, Qonto, `connectionId`) : solde de la banque, **incrémenté** du lot (on ne l'écrase pas : écart légitime possible avec la somme des opérations). Constat en production du 17/12/2026 (lecture seule) : 3 comptes reliés présentent un écart solde / (solde initial + opérations) — 10 402,36 €, 274,88 € et −109,23 € ; le premier porte 7 opérations importées par fichier dont 6 ont une opération synchronisée de même montant à ±3 jours (doublons probables à vérifier avec l'utilisateur, aucune reprise faite).

### Cashflow & Auto-tagging

- **Trésorerie prévisionnelle (`getCashflowDashboard`, `src/actions/cashflow-queries.ts`)** : mois projetés M+1 à M+N ; échéances d'emprunt et charges prévisionnelles lues jusqu'à une borne **exclusive** au 1er jour du mois qui suit la dernière période affichée (`forecastEndExclusive`, `lt`). L'ancienne borne (fin de M+N−1) oubliait la dernière période : 12 échéances de 500 € donnaient 5 500 € au lieu de 6 000 € (audit A33, 17/12/2026).
- **Catégorisation** (`src/actions/cashflow.ts`) : classe les transactions bancaires par catégorie (loyers, charges, travaux…). `aiSuggestCategories()` propose des catégories via IA, `categorizeTransactions()` les enregistre.
- **Auto-tag** (`TransactionAutoTag`) : quand une transaction est catégorisée manuellement, le libellé normalisé est mémorisé pour catégoriser automatiquement les futures transactions identiques. `applyAutoTag()` déclenche l'application. Normalisé via `src/lib/normalize-label.ts`. La table `TransactionAutoTag` peut ne pas exister sur une ancienne DB — le code est résilient (try/catch silencieux).
- **Virements internes** : les virements de compte à compte sont reconnus (`method: "virement"`) dans le rapprochement bancaire.
- **Rapprochements effectués (15/12/2026)** : actions par ligne dans le composant client `banque/[id]/rapprochement/_components/reconciled-item-actions.tsx` — « Générer l'écriture de banque » et « Annuler le rapprochement » (confirmation `useConfirm`, `useTransition`, bouton désactivé pendant l'envoi, toast et erreur serveur affichée, boutons `h-9`). Plus de formulaires serveur en ligne qui ignoraient le résultat de l'action.

### Comptabilité avancée

- **Types de journaux** (`src/lib/accounting-journals.ts`) : types canoniques (`AN`, `AC`, `VT`, `BQUE`, `OD`, `INV`) et codes legacy (`VENTES`, `BANQUE`, `OPERATIONS_DIVERSES`). Toujours utiliser `normalizeAccountingJournalType()` pour regrouper/comparer — les données BDD peuvent contenir l'un ou l'autre. `getAccountingJournalTypeAliases()` retourne le canonique + ses synonymes legacy (utile pour les filtres Prisma `in`).
- **Résumé des journaux** (`src/actions/accounting-journals.ts`) : `getJournalSummary(societyId, filters)` retourne `JournalSummaryRow[]` (nb écritures, totaux débit/crédit, équilibre, plage de dates) filtrable par `fiscalYearId` ou plage de dates. Rôle minimum : `COMPTABLE`.
- **Export FEC** (`src/lib/fec-export.ts`) : génère le Fichier des Écritures Comptables au format DGFiP (Article A.47 A-1). Séparateur tabulation, UTF-8, CRLF. Filtre via `fiscalYearId` (prioritaire) ou `year`. Les anomalies de sévérité `"error"` bloquent l'export (`GET /api/comptabilite/fec` retourne HTTP 422 avec la liste) ; `POST` valide sans télécharger.
- **Dates comptables et bornes d'exercice (audit Codex du 17/12/2026, A17 et A19)** : source unique `src/lib/accounting-dates.ts` (s'appuie sur `paris-date.ts`). Une date comptable est un jour du calendrier Europe/Paris, quel que soit le fuseau du serveur (UTC en production) et l'heure stockée : `formatAccountingDate` (JJ/MM/AAAA, grand livre écran/CSV/TXT/PDF), `formatFecDate` (AAAAMMJJ, FEC), `toAccountingDateKey` (AAAA-MM-JJ, états annuels CSV), `getAccountingDateParts` (colonnes année/mois/jour du TXT). Jamais `getFullYear()`/`getDate()` ni `toISOString().slice(0, 10)` sur une date comptable. Bornes : toujours en jours entiers, fin **exclusive** au lendemain 00:00 Paris — `fiscalYearDateRange(fy)` (`{ gte, lt }`), `calendarYearDateRange(année)`, `dateInputStart` / `dateInputEndExclusive` pour un filtre « AAAA-MM-JJ », `fiscalYearCoversDateWhere(date)` pour trouver l'exercice d'une écriture, `isDateInFiscalYear` en mémoire. Jamais `lte: fiscalYear.endDate` : la date de clôture est stockée à minuit et excluait une écriture du 31/12 à midi. Appliqué au FEC, au grand livre, à la balance, au résumé des journaux, aux états annuels, à la revue des comptes, aux anomalies, à la checklist de clôture (amortissements), aux à-nouveaux, au rattachement d'une écriture à son exercice (`accounting-period.ts`, `accounting-journal-entries.ts`, `POST /api/comptabilite/entries`), au reclassement des produits et au contrôle de chevauchement des exercices des écritures orphelines.
- **Numéros d'écriture FEC uniques (A18)** : le compteur provisoire (écritures sans `fecEcritureNum`) part après le plus grand numéro persisté de l'export et saute tout numéro déjà pris ; un numéro attribué à deux écritures (ex. export « toutes années » de plusieurs exercices numérotés) produit une anomalie `"error"` qui bloque le téléchargement : exporter un exercice à la fois.
- **Grand livre paginé (A15 et A16)** : `getGrandLivre` plafonne à `GRAND_LIVRE_MAX_PAGE_SIZE` (1 000, `src/lib/grand-livre-export.ts`) lignes par appel. Le solde d'ouverture d'une page = agrégat `groupBy` des mouvements filtrés qui précèdent sa première ligne dans l'ordre (date, id), par compte de la page : le solde cumulé est continu d'une page à l'autre. Les exports CSV, TXT et PDF passent par `fetchAllGrandLivreRows`, qui parcourt toutes les pages et lève `GrandLivreExportIncompleteError` (message à l'écran) si le nombre de lignes reçues diffère du total annoncé : jamais d'export tronqué en silence.
- **Règle unique « écriture équilibrée » (15/12/2026, audit A41)** — `src/lib/journal-balance.ts` (testé) : `assertBalancedEntry(lignes)` lève `JournalBalanceError` (message en français) si l'écriture a moins de deux lignes, un débit ou crédit négatif, `NaN` ou infini, tous ses montants nuls, ou des sommes débit / crédit différentes au centime (comparaison en centimes entiers). `balancedLines(lignes)` contrôle puis renvoie les lignes, à écrire dans `lines: { create: balancedLines(…) }`. Branché sur **toutes** les créations de `JournalEntry` (aucun helper central n'existe : saisie manuelle action + route API, à-nouveaux, amortissements, lettrage, reclassement, rapprochements bancaires dont emprunts, factures et règlements clients, factures fournisseurs, liquidation de TVA). Le rapprochement bancaire utilise la même règle (l'ancien `assertBalancedJournalLines` est retiré à la fusion du 16/12/2026). Seule exception assumée : l'import d'un **grand livre** ligne à ligne (`bulkImportJournalEntries` avec `allowUnbalancedEntries`, écritures en brouillon à réviser). Effet visible : un rapprochement d'échéance d'emprunt accepté dans la tolérance de 2 % de `amountMatches` mais non égal au centime est désormais refusé avec le message d'écart. Production au 15/12/2026 : 79 écritures déséquilibrées, toutes issues de l'import de grand livre du 03/05/2026 d'une seule société (75 AN, 4 AC, aucune liée à une facture fournisseur).
- **Factures fournisseurs (15/12/2026, audit A41-A43, A64-A65)** — écriture d'achat par `buildSupplierInvoicePurchaseLines` / `computeSupplierInvoiceAmounts` (`src/lib/supplier-invoice-accounting.ts`, testés) : HT manquant = TTC − TVA, TVA manquante = TTC − HT, HT + TVA ≠ TTC refusé ; société assujettie sans compte 44566 (44562 pour une immobilisation) = validation refusée ; société en franchise (`Society.vatRegime` = `FRANCHISE`) = TVA incluse dans la charge. Validation (`PENDING_REVIEW` → `VALIDATED`) et marquage payé (`VALIDATED` → `PAID`) par `updateMany` conditionnel + `count === 1` dans la transaction, avant la charge et les écritures : le perdant reçoit « Cette facture a déjà été validée » / « Cette facture a déjà été marquée comme payée ». Champs financiers (`SUPPLIER_INVOICE_LOCKED_FIELDS` : fournisseur, date, HT, TVA, TTC, taux, compte, catégorie, immeuble) modifiables seulement aux statuts `PENDING_REVIEW` / `REJECTED` (`src/lib/supplier-invoice-editing.ts`) : `updateSupplierInvoiceData` refuse sinon (mise à jour conditionnelle au statut quand un de ces champs change), le formulaire verrouille les champs et affiche le motif ; il n'existe **pas** d'annulation de validation (correction = avoir du fournisseur + écriture de régularisation). L'analyse IA (`/api/supplier-invoices/[id]/analyze`) n'enregistre son résultat que par `updateMany` conditionnel aux mêmes statuts : une facture validée pendant l'analyse renvoie 409 « La facture a été validée pendant l'analyse : résultats non appliqués » (`aiStatus` = `skipped`) ; le bouton « Valider » est désactivé pendant l'analyse ; une facture archivée n'est plus réanalysée.
- **Contrôle et liquidation de TVA (15/12/2026, audit A39-A40)** — `getVatControl` ne compte que les documents de TVA : quittances exclues (`VAT_DOCUMENT_INVOICE_WHERE`, `src/lib/vat-documents.ts`), avoirs en négatif (`signedCustomerInvoiceVat`). `liquidateVatPeriod` verrouille la société (`SELECT … FROM "Society" … FOR UPDATE`) puis refuse toute période qui chevauche une liquidation existante, bornes incluses, en citant la période en conflit (`findOverlappingVatLiquidation`, `src/lib/vat-liquidation-periods.ts`) ; la même période relancée reste idempotente. Production au 15/12/2026 : aucune liquidation de TVA enregistrée.
- **Quittance = reçu, aucune écriture comptable** (14/12/2026) : le produit est constaté à la validation de l'appel de loyer (411/706), l'encaissement par l'écriture de paiement. `createCustomerInvoiceJournalEntry` refuse le type `QUITTANCE` ; le rattrapage « Quittances » est supprimé. Les 32 écritures passées en double avant cette date se suppriment par `scripts/20261214_suppression_ecritures_quittances.sql`.
- **Quittance sans paiement propre (décision du 15/12/2026)** : `generateAndSendQuittance` (`src/lib/quittance.ts` — génération automatique au paiement `recordPayment`, au rapprochement bancaire, manuelle « Générer la quittance » et par lot `generateMissingQuittances`) crée la quittance directement au statut `PAYE` et **ne crée plus de `Payment`** (l'ancienne copie du paiement de l'appel de loyer doublait toute somme brute des paiements) ; `dueDate` garde la date de règlement constatée. Lien quittance → appel de loyer : aucun champ dédié, même société + même locataire + même bail (y compris nul) + même période (`periodStart`/`periodEnd`), type `APPEL_LOYER`, ni brouillon ni annulé (`rentCallForReceiptWhere`, `src/lib/receipt-payments.ts`). Règlements imprimés : `loadReceiptPayments` / `receiptPayments` (paiements de l'appel → à défaut ancien paiement propre → à défaut une ligne reconstituée `dueDate` + total), date du courriel = `receiptPaidAt`. Lecteurs adaptés : PDF et courriel de la quittance automatique (`quittance.ts`), route PDF `/api/invoices/[id]/pdf`, envoi `/api/invoices/[id]/send-email`, fiche facture (« Règlement constaté (appel de loyer) »), portail `Documents` (date de règlement = `dueDate`), soldes précédents de la fiche, de l'envoi et du Factur-X (quittances écartées), fiche locataire (total facturé, total payé et historique mensuel sans quittances), prédiction IA (créances seulement), contrôle de cohérence. Garde-fous : `recordPayment` et le prélèvement SEPA refusent une quittance. Données de démonstration : appel de loyer payé + quittance sans paiement. **Le code fonctionne avant et après la reprise** `scripts/20261216_quittances_sans_paiement.sql` (suppression des 139 paiements copiés relevés le 15/12/2026, seulement si l'appel de loyer est couvert, jamais un paiement rapproché ou cité par une écriture — `BankReconciliation` est la seule clé étrangère vers `Payment`, en cascade ; les quittances restées `VALIDEE`/`ENVOYEE` passent `PAYE`) : déploiement non bloqué, script exécutable à tout moment ensuite.
- **Région des fonctions (15/12/2026)** : `vercel.json` › `"regions": ["dub1"]` (Dublin), à côté de la base Supabase `eu-west-1` (Irlande). Avant, les fonctions tournaient en `iad1` (Washington) : chaque requête traversait l'Atlantique, les données personnelles étaient traitées aux États-Unis, et SUPER PDP bloque les adresses IP hors UE (filtrage géographique imposé aux plateformes agréées, art. 242 nonies B 5° ann. II CGI). Ne jamais remettre une région hors UE. Si un appel à SUPER PDP était encore refusé pour cause d'IP, SUPER PDP propose un proxy hors périmètre PA : remplacer `api.superpdp.tech` par `euproxy.superpdp.tech` dans `PA_API_BASE_URL`, `PA_AUTH_TOKEN_URL` et `PA_OAUTH_AUTHORIZE_URL` (variables Vercel, réglées par l'utilisateur).
- **Comptabilité (audit fonctionnel du 14/12/2026)** : un paiement rapproché n'a qu'une écriture (`resolvePaymentReconciliationJournalEntry`, `bank-reconciliation-shared.ts`) ; produits par nature (706100 loyers, 706200/706300/706400, 708100 refacturations) ; FEC `ValidDate` = `validatedAt`, `CompAuxNum` = `LOC<ID>` ; pas de renumérotation d'une facture émise ; avoir refusé sur facture BROUILLON/ANNULEE ; seule une facture BROUILLON s'annule, et les avoirs d'une facture annulée sortent des soldes.
- **Reclassement des produits par nature (décision du 14/12/2026)** : les factures comptabilisées avant la ventilation par nature ont tout crédité en 706100. Bouton « Reclasser les produits par nature » dans les outils de la page Comptabilité (ADMIN_SOCIETE+ et COMPTABLE, pas GESTIONNAIRE) : aperçu par `useConfirm()` (montants par compte cible, nombre de factures, écritures écartées), puis UNE écriture OD par société, datée du jour d'exécution, en BROUILLON (validation par l'expert-comptable), débit 706100 / crédit compte cible (sens inverse si les avoirs dominent), référence `reclassement-produits:2026-12-14:<societyId>` (une 2e exécution ne crée rien). Calcul pur `computeRevenueReclassification` (`src/lib/accounting-reclassification.ts`) : écritures `invoice:<id>:validation` (brouillon ou validées) ayant des lignes au compte 706100 exact ; nature recalculée par `classifyInvoiceLine` et compte cible par `findNatureAccountCode` (table `INVOICE_LINE_ACCOUNTS`, dépôts de garantie compris → 165000) ; lignes au compte saisi à la main jamais reclassées ; montant plafonné, par libellé, à ce que l'écriture porte réellement en 706100. **Seul l'exercice ouvert qui contient la date de l'OD est traité** (une OD datée du jour ne corrige que cet exercice) : écritures d'un exercice clôturé (`FiscalYear.isClosed` ou statut `CLOTUREE`) et d'un autre exercice écartées et comptées dans l'aperçu. Action : `src/actions/accounting-reclassification.ts` (`previewRevenueReclassification` / `createRevenueReclassification`).
- **Appels de loyer (14/12/2026)** : toutes les générations (unitaire, par lot, rafraîchissement de brouillon, cron `generate-drafts`, aperçu) passent par `buildRentCallLines` (`invoice-shared.ts`) ; loyer et provisions proratisés aux jours réellement occupés à l'entrée et à la sortie (`computeProratedPeriodRent`, `proratedProvisionHT`, `rent-period.ts`).
- **Facture de sortie = moteur habituel (A74 à A78, audit du 17/12/2026)** : `computeExitInvoice` (`src/lib/lease-exit-invoice.ts`) repère la période qui contient la sortie (`getBillingPeriodContaining`, seul reste de `lease-exit-prorata.ts`, avec `toUtcDay` / `daysInclusive`), puis appelle `computeProratedPeriodRent` et `buildRentCallLines` avec le bail borné à `exitDate` : date d'entrée dans la période, révisions et avenants (ventilation avant / après), franchise, paliers et provisions sont appliqués comme pour tout appel de loyer. Exemples de l'audit (bail mensuel de 3 100 € HT, sortie le 25/01) : entrée le 16/01 → 1 000 € ; révision au 16/01 vers 6 200 € → 1 500 € + 2 000 € ; franchise d'un demi-mois → 900 € (l'ancien calcul donnait 2 500 € dans les trois cas). La facture garde la période nominale (comme la génération habituelle), jamais `periodEnd = exitDate`. **Brouillons (A78)** : un brouillon de la période de sortie est mis à jour au prorata, un brouillon d'une période postérieure est supprimé ; seule une facture émise (statut autre que brouillon/annulée, non neutralisée par avoir, `findBlockingRentCall`) déclenche l'avertissement « émettez un avoir ». Sortie programmée : facture créée tout de suite seulement si la période de sortie a commencé, sinon `generate-drafts` la produira (le cron et la génération par lot sautent une période sans aucun jour occupé). Aperçu du formulaire : action `previewLeaseExit` (même calcul). Honoraires de gestion des baux en gestion tiers non portés sur la facture de sortie.
- **Loyer des avenants à la date de la période (A14, audit du 17/12/2026)** : `createLeaseAmendment` reporte toujours le nouveau loyer sur `Lease.currentRentHT` dès la saisie (comme une révision validée) ; la facturation reconstitue le loyer de la période par l'historique `rentHistory(rentRevisions, amendments)` (`rent-period.ts` : révisions validées + avenants dont `previousRentHT` et `newRentHT` sont renseignés, sélection `rentAmendmentsSelect`). Utilisé par `computeProratedPeriodRent`, le prorata en cours de période (`revisionProrataForPeriod` d'`invoice-shared.ts`, `buildRevisionProrataLines` qui lit aussi `LeaseAmendment`), la sortie (`lease-exit.ts`), le cron `generate-drafts`, `invoice-generation.ts` et le loyer en vigueur hors facturation (`rentInForce`, `loadFutureValidatedRevisions`, `rentAmendmentsInForceSelect` dans `analytics.ts`, `owner.ts`, `building.ts`). Exemple : avenant 1 000 € → 1 200 € au 01/01/2027 saisi en décembre → décembre 2026 facturé 1 000 €, janvier 1 200 € ; effet au 16/01 → lignes « avant avenant, 15/31 j. » (483,87 €) et « avenant au 16/01/2027, 16/31 j. » (619,35 €). Tout nouveau chargement de bail pour la facturation sélectionne `amendments: rentAmendmentsSelect` à côté de `rentRevisions: validatedRevisionsSelect`. Production au 15/12/2026 (lecture seule) : 2 avenants de loyer, aucun à effet futur.
- **Facturation — écrans (15/12/2026)** : éditeur de lignes **unique** `src/app/(app)/facturation/_components/invoice-lines-editor.tsx` (`InvoiceLinesEditor`, `parseInvoiceLines`, `computeInvoiceLineTotals`, `INVOICE_VAT_RATES`) pour la facture ponctuelle, la modification d'un brouillon et l'édition des lignes depuis la fiche : empilé sous `md`, colonnes alignées au-dessus, libellés reliés aux champs, corbeille « Supprimer la ligne », quantité et prix saisis en texte (virgule acceptée) et convertis à l'envoi — les lignes envoyées au serveur gardent la forme `{ label, quantity, unitPrice, vatRate }` en nombres. Toast « Facture créée ». Fiche facture : barre d'actions en `flex-wrap` réduite à « Aperçu », « PDF » (facture finalisée), les actions « à faire » de l'état (« Solder l'avoir », « Générer la quittance » manquante), le menu **« Plus »** et l'action principale du statut en variante pleine, à droite (« Valider » sur un brouillon, « Envoyer au locataire » sur une facture validée non envoyée, « Renvoyer au locataire » en contour sinon). Menu « Plus » (décision du propriétaire, 15/12/2026) : `facturation/[id]/_components/invoice-more-actions-menu.tsx` (`InvoiceMoreActionsMenu`, DropdownMenu Radix `modal={false}`, clavier et mobile) — Factur-X, transmission à la plateforme agréée, actualiser depuis le bail (brouillon d'appel de loyer), rattacher/changer l'immeuble (dialogue `LinkBuildingButton` en mode contrôlé, rendu hors du menu), lien de paiement Stripe (générer, puis ouvrir/copier), dupliquer en brouillon, émettre un avoir, supprimer le brouillon (confirmation `useConfirm`) ; chaque entrée garde la condition d'affichage de l'ancien bouton, calculée par la page serveur. Les anciens composants `duplicate-invoice-button`, `refresh-draft-button`, `delete-draft-button`, `submit-einvoice-button` et `generate-payment-link-button` sont retirés (logique reprise dans le menu).
- **Régularisation des charges (14/12/2026)** : `computeBuildingRegularization` / `runBuildingRegularization` (`charge-shared.ts`) ; TVA du bail appliquée au solde ; trop-perçu → AVOIR en BROUILLON ; taxe foncière jamais récupérée sur un bail d'habitation. Bouton « Facturer » / « Créer l'avoir » dès que le solde n'est pas nul.
- **Régularisation d'un bail sur plusieurs immeubles (A12, audit du 17/12/2026)** : une seule `ChargeRegularization` par bail et par exercice (`@@unique([leaseId, fiscalYear])`, schéma inchangé, aucun script SQL). `runBuildingRegularization` repère les autres immeubles des lots du bail (`lot.buildingId`, `leaseLots.lot.buildingId`), calcule le bail sur chacun (`computeBuildingRegularization`, provisions à 0 hors immeuble de lancement) puis `consolidateLeaseRegularization` additionne les charges et ne déduit les provisions appelées qu'une fois. Exemple : A = 1 000 €, B = 500 €, 600 € de provisions → solde 900 € (avant : A = +400 €, puis B = −100 € écrasait A). Même résultat lancé depuis A ou B. Détail : `details.buildings` (par immeuble : charges, tantièmes, catégories) et catégories suffixées « — <immeuble> » dans `details.categories` (décompte PDF) ; `shareRatio` = 0 dans ce cas. Une clé de répartition manquante sur un autre immeuble du bail bloque le calcul (message explicite).
- **Imputation des charges en jours civils Europe/Paris (A13, 17/12/2026)** : `dayStart` (`charge-shared.ts`) = `toParisDay` ; `inclusiveDays`, `overlapDays`, `chargeAmountForPeriod`, `dateOnlyIso` en dépendent. Une charge datée du 01/07 à 00:00 heure de Paris (30/06 22:00 UTC) n'est plus imputée au locataire sorti le 30/06 sur un serveur en UTC. Fin d'exercice de `generateAnnualChargeReport` = `new Date(année, 11, 31)` (jour civil ; « 23:59:59 » lu en UTC tombait le 01/01 à Paris) ; requête des charges élargie d'un jour de chaque côté, le calcul écarte ce qui sort de l'exercice. Proratas inchangés (sortie au 30/06/2026 = 181 j., entrée au 01/07/2026 = 184 j. : 3 650 € → 1 810 € + 1 840 €, test `charge-imputation-paris.test.ts` en `TZ=UTC`). Les écrans budget / tableau de bord des charges (`charge-budget.ts`, `charge-dashboard.ts`, `charge-tenant-detail.ts`) gardent leurs propres bornes locales.
- **Baux (14/12/2026)** : pénalités L.441-10 et indemnité de 40 € jamais imprimées sur un bail d'habitation (`late-payment-mentions.ts`, `leaseType` transmis au PDF et à l'aperçu) ; contrôles légaux à la saisie (`validations/lease-legal.ts`) ; reconduction / tacite prolongation des baux échus (`lease-term.ts`). **Formulaires de création (15/12/2026)** : le « Terme de facturation » (à échoir / échu) des baux rapide et complet est transmis au serveur (`billingTerm`, il était ignoré et forcé à « à échoir ») ; le bail complet affiche à l'étape 3 les contrôles légaux bloquants de `getLeaseLegalIssues` et bloque « Suivant » ; « Bail modifié » confirmé par un toast ; sortie du locataire = congé, prorata final, restitution du dépôt de garantie (`DepositMovement`) et solde de tout compte (`lease-exit.ts`). **État du dépôt recalculé à chaque mouvement (A27, 17/12/2026)** : ajout de retenue, restitution ou suppression d'un mouvement → `reconcileDepositState` dans la même transaction, sur la base de `computeDepositSettlement` (`src/lib/lease-exit.ts`, aussi utilisé par la synthèse) : le dépôt n'est soldé que si au moins une restitution a été versée et que le reste à restituer est nul (le type `RESTITUTION_TOTALE` ne fait plus foi) ; l'événement « Sortie du locataire » est résolu dans ce seul cas et rouvert (`EN_COURS`) dès que le reste redevient positif ; la dernière restitution est TOTALE seulement si elle solde le dépôt, les autres PARTIELLE ; `depositReturnAmount` = total restitué, `depositReturnedAt` = date de la restitution qui solde (null sinon) ; l'indicateur de retard (`depositOverdue`) = échéance dépassée et reste à restituer non nul. **Seule voie de résiliation** : `updateLease` refuse le passage au statut `RESILIE` (`LEASE_TERMINATION_VIA_EXIT_ERROR`), « Résilier le bail » (Vie du bail) ouvre la fenêtre de sortie (ancre `#resilier`, bloc `#sortie-du-locataire`) et la page de modification ne propose plus « Résilié ».
- **Alerte d'échéance des baux (15/12/2026)** : `getLeaseRenewalAlert` (`src/lib/lease-renewal-alert.ts`) prend le terme de la période en cours (`lease-term.ts`) et les délais de congé de `getNoticeRule` (vide : bailleur 6 mois / locataire 3 ; meublé 3 / 1 ; commercial et professionnel 6) ; rural 18 mois (L411-47 C. rur.), dérogatoire et baux sans préavis légal 6 mois par prudence, saisonnier exclu, commercial en tacite prolongation sans alerte. Notification `BAIL_EXPIRING` à terme − (délai le plus long + 1 mois) ; anti-doublon = notification du même bail créée depuis l'ouverture de la fenêtre (nouvelle alerte après reconduction). **Rappel** (`stage` = `RAPPEL`, `RENEWAL_REMINDER_DAYS` = 15) : seconde notification de J-15 à la date limite du congé du bailleur incluse, titre « Rappel : congé du bailleur à délivrer dans N jours » ; anti-doublon par étape (`dedupeFrom`) ; aucun rappel si le bailleur ne peut pas donner congé ou si la date est dépassée.
- **Factur-X (14/12/2026)** : SIREN vendeur (BT-30) et acheteur (BT-47) au schéma 0002, adresses électroniques 0225 + SIREN (contournement node-zugferd pour le SIREN acheteur dans `einvoice-generator.ts`) ; loyers à 0 % en catégorie E avec BT-120 + BT-121 selon le bail (261 D 1°, 1° bis, 2°, 4°), franchise → VATEX-FR-FRANCHISE, dépôt de garantie → O ; avoir = code 381, montants positifs, BT-25/26 de la facture d'origine. Transmission PA refusée (`einvoicing-data.ts`) : quittance, dépôt de garantie, locataire sans SIREN, facture entièrement exonérée (G2.32), avoir sans facture d'origine. Statuts : 204 prise en charge, 210 refusée, 211 paiement transmis, 212 encaissée (vendeur seulement). E-reporting des encaissements non implémenté.
- **Quotas et sécurité (14/12/2026)** : tout nouvel appel IA consomme `consumeAiQuota` / `aiQuotaResponse` (`src/lib/ai-quota.ts`, mensuel par société) ; tout courriel déclenché par un utilisateur consomme `consumeEmailQuota` (`src/lib/email-quota.ts`, quotidien ; pas les crons). Effacement RGPD : uniquement `anonymizeTenant` (`src/lib/rgpd-anonymize.ts`, préfixe `anonymized_`) — toute nouvelle table de données personnelles du locataire doit y être ajoutée. CSP : `src/lib/csp.ts` (nonce pour l'espace authentifié, politique sans nonce pour les pages publiques et le portail). Liens magiques : stocker `hashPortalMagicToken(token)`, jamais le jeton ; sessions du portail signées par `getPortalSigningKey()`. Virement fournisseur : `assertSupplierIbanCleared` avant tout paiement (SEPA, Qonto). TOTP : `verifyTOTPStep` + `claimTotpStep` (un code ne sert qu'une fois).
- **Types résidentiels (14/12/2026)** : `BuildingType` HABITATION/MAISON, `LotType` MAISON/STUDIO (`scripts/20261214_types_habitation.sql`, passé en production le 14/12/2026).
- **Tableau défilant + `sr-only` (14/12/2026)** : un conteneur `overflow-x-auto` qui contient des éléments `sr-only` (position absolue) doit être `relative`, sinon ils sortent du conteneur et élargissent la page sur mobile (test E2E `mobile-audit` en échec sur l'accueil, tableau comparatif).
- **Noms des offres (14/12/2026)** : uniquement Starter, Pro et Enterprise, dans l'application comme sur le site ; les anciens noms Essentiel / Professionnel / Institutionnel ne s'emploient plus.
- **Interface (14/12/2026)** : jamais `window.confirm()` — `useConfirm()` de `@/components/ui/confirm-dialog` (fournisseur dans `(app)/layout.tsx`) ; les 10 derniers `confirm()` natifs (rapprochement, comptes bancaires, Stripe, expéditeur unifié, abonnement, fusions, trop-perçus, écritures orphelines) remplacés le 15/12/2026 — le dernier `prompt()` (suppression définitive d'un compte bancaire) remplacé le 15/12/2026 par `useConfirm({ requireText })` : saisie de confirmation dans la boîte de l'application, bouton de validation désactivé tant que la saisie ne correspond pas (espaces de début et de fin ignorés, casse respectée), curseur placé dans le champ, Entrée valide ; plus aucun `confirm()` / `prompt()` / `alert()` natif dans l'application connectée, le portail et `src/components` (garde-fou `src/lib/ui-guardrails.test.ts`) ; tableaux larges dans une carte `overflow-hidden` : conteneur `overflow-x-auto` (ex. « Endettement » du tableau de bord) ; suppression logique (locataire, bail, document) = « archivé », jamais « irréversible ». Messages Zod en français : `src/lib/zod-fr.ts` (chargé par `prisma.ts` et les deux fichiers d'instrumentation). Réglages : pages uniques `/parametres`, `/rgpd`, `/administration/fusions`, `/administration/audit` ; les anciennes adresses `/compte/*` redirigent. Guide de démarrage : plus d'écran de bienvenue ; clés `onboarding-wizard-{seen,step}-<societyId>` (localStorage) et `-paused-` (sessionStorage).
- **Lettrage** (`src/actions/lettering.ts`) : rapprochement des écritures comptables. `letterEntries()` / `unletterEntries()` posent/lèvent un code de lettrage. `getNextLetteringCode()` génère le prochain code disponible en séquence AA–ZZ. `getLetteringSuggestions()` retourne des `LetteringSuggestion[]` (groupes de lignes à équilibre nul ou quasi-nul) pour le lettrage assisté.
- **Export RGPD** (`src/lib/rgpd-export.ts`) : export de toutes les données personnelles d'un locataire au format JSON/CSV.

### Signature électronique (ENTERPRISE)

DocuSign (`src/lib/docusign.ts`) — JWT Grant server-to-server. Utilisé pour la signature des baux et avenants. Nécessite les 7 variables `DOCUSIGN_*`.

## Modules métier

- **Prélèvements GoCardless** — Le webhook contrôle le montant en centimes EUR et le mandat du locataire sur le compte de la société. Verrouillage de la facture avant imputation. Les références GC: et GC-REV: identifient le paiement et son éventuelle annulation. Les écritures de banque et le statut sont enregistrés dans la même transaction. Une période comptable fermée impose une vérification avant nouvelle livraison. Les dossiers historiques déjà traités sans règlement doivent être rapprochés séparément. Ne pas rejouer en masse les événements historiques.
- **Calendrier personnalisé** — Le jour contractuel est réappliqué à chaque échéance, même si la première a été ramenée au 28 février.

- **Règlements et avoirs** — Déduire tous les avoirs émis, y compris les avoirs lettrés. Au lettrage, exclure l’avoir courant de la requête avant d’imputer son montant une fois. Le lien Stripe est contrôlé à la demande sur le compte connecté. Une ancienne URL déjà diffusée peut rester active jusqu’à cette vérification ou son expiration. La ventilation bancaire contrôle chaque solde avant création des paiements.
- **Régularisation des charges** — Le recalcul ignore les décomptes finalisés avec avertissement. Les compteurs et le solde du traitement portent sur les seuls décomptes recalculés. Un bail sur plusieurs immeubles a une seule régularisation consolidée (charges de tous ses immeubles, provisions déduites une fois). Charges imputées en jours civils Europe/Paris.

Tous les modules sont implémentés dans `src/app/(app)/` avec leur action (`src/actions/`) et validation (`src/validations/`) correspondantes :

| Module | Route | Actions |
|--------|-------|---------|
| Patrimoine (Immeubles, Lots) | `/patrimoine` | `building.ts`, `lot.ts` |
| Diagnostics, Maintenances | `/patrimoine/immeubles/[id]/...` | `diagnostic.ts`, `maintenance.ts` (lot facultatif « Tout l'immeuble » par défaut, contrôlé dans l'immeuble ; repris par la synthèse fiscale du lot) |
| Baux | `/baux` | `lease.ts`, `lease-amendment.ts`, `lease-template.ts` |
| Détail bail (onglets) | `/baux/[id]/` | sous-pages : `inspections/`, `gestion-tiers/`, `releves-gestion/`, `modifier/` (état des lieux : modèles de pièces dans `src/lib/inspection-room-template.ts` ; saisie commencée = « Ajouter les pièces manquantes du modèle » ou « Remplacer par le modèle » après `useConfirm` ; la fiche d'un état des lieux affiche le locataire et le lot **du jour de sa réalisation** — `getInspectionById` renvoie `tenantAtDate` / `lotAtDate` reconstitués depuis `LeaseTenantHistory` et les avenants `AVENANT_LOT` (`otherChanges.previousPrimaryLot` / `newPrimaryLot`) par `src/lib/inspection-lease-state.ts`, lecture locale à unifier avec `src/lib/lease-state-at.ts` ; repli sur le bail actuel sans historique, audit A125) |
| Modèles de bail | `/baux/modeles` | `lease-template.ts` |
| Révisions de loyer (écran unique : Suivi, Historique, Indices INSEE) | `/baux/revisions` (`?onglet=`) | `rent-revision.ts`, `revision-prorata.ts`, `src/lib/revisions-tabs.ts` |
| Locataires | `/locataires` | `tenant.ts` |
| Charges + Catégories | `/charges` | `charge.ts`, `chargeProvision.ts` |
| Facturation + Paiements | `/facturation` | `invoice.ts` (barrel → `invoice-shared.ts`, `invoice-queries.ts`, `invoice-generation.ts`, `invoice-lifecycle.ts`), `payment.ts` |
| Facturation électronique B2B | `/facturation/[id]` | `einvoicing.ts` (menu « Plus » › « Transmettre à la plateforme agréée ») |
| Banque + Rapprochement | `/banque` | `bank.ts`, `bank-connection.ts`, `bank-reconciliation.ts` |
| Cash-flow | `/cashflow` | `cashflow.ts`, `src/lib/cashflow-categories.ts`, projection des loyers `src/lib/lease-periodicity.ts` |
| Comptabilité + Lettrage + FEC | `/comptabilite` | `accounting.ts`, `accounting-journals.ts`, `lettering.ts`, `fec-export.ts` (via API routes) |
| Emprunts + Amortissement | `/emprunts` | `loan.ts` (3 types : AMORTISSABLE, IN_FINE, BULLET) |
| Relances | `/relances` | `reminder.ts` |
| Contacts | `/contacts` | `contact.ts` |
| Courriers / Modèles de lettres | `/courriers` | `letter-template.ts`, `letter-template-email.ts` |
| Candidatures (pipeline locataires) | `/candidatures` | `candidate.ts` |
| Location saisonnière | `/saisonnier` | `seasonal.ts` |
| Copropriété | `/copropriete` | `copropriete.ts` |
| Tickets (portail + interne) | `/tickets` | `ticket.ts` |
| Workflows (automatisation) | `/workflows` | `workflow.ts` |
| Relevés de gestion tiers | `/baux/[id]/releves-gestion` | `management-report.ts`, vérification `third-party-statement-shared.ts` + `src/lib/management-fees.ts` |
| RGPD | `/rgpd` | `rgpd-export.ts`, via API routes |
| Documents + preuves d'envoi | `/documents`, `/documents/preuves-envoi` | `document.ts`, `email-delivery-proof.ts` |
| Dataroom | `/dataroom` | `dataroom.ts` |
| Signatures | — | `signature.ts` |
| SEPA | — | `sepa.ts` |
| Notifications | — | `notifications.ts` |
| Import données | `/import` | `import.ts`, `import-parser.ts` |
| Fusion entités | `/administration/fusions` | `merge.ts` |
| Administration | `/administration/...` | `user.ts`, `auth.ts` |
| Dashboard + Analytiques | `/dashboard` | `analytics.ts` |
| Propriétaires | `/proprietaire` | `proprietaire.ts` |
| Abonnements | `/compte/abonnement` | `subscription.ts` |
| Évaluations patrimoine | `/patrimoine/evaluations` | `valuation.ts`, `rent-valuation.ts` |
| Rapports | `/rapports`, `/rapports/planification` | `report-generator.ts`, `report-schedule.ts` |
| Assistant IA | `/assistant` | `ai-chatbot.ts` |
| Paramètres facturation | `/parametres/facturation` | `einvoicing.ts` (PPFActivationCard, ChorusProCard) |

- **Échéancier des emprunts (audit du 15/12/2026, A21 à A24)** — `src/actions/loan-shared.ts` :
  - échéances mensuelles par `addMonthsClamped` (dates civiles UTC, toujours depuis la date d'origine, bornées au dernier jour du mois : 31/01 → 28/02 → 31/03 → 30/04) ; aussi pour `endDate` ;
  - montants calculés en centimes entiers : total = capital + intérêts + assurance sur chaque ligne, la dernière échéance absorbe le reliquat de capital (somme du capital = capital emprunté, au centime) ;
  - régénération (`updateLoan`, `regenerateAmortizationTable`) : mise à jour de l'emprunt, suppression et recréation des échéances dans **une seule** `prisma.$transaction` ; jamais 0 échéance (garde `EmptyScheduleError`) ; paiement et rapprochement repris **uniquement** pour une échéance inchangée (même date civile, mêmes montants au centime, `planAmortizationRegeneration`) ; si une échéance payée ou rapprochée changerait ou disparaîtrait, la régénération est **refusée** avec le nombre d'échéances concernées (pas de détachement automatique du rapprochement : il n'existe pas d'action d'annulation du rapprochement d'une échéance de prêt, et l'écriture BQUE associée devrait être contre-passée).

**Cache des indicateurs (15/12/2026)** : `getAnalyticsData` / `getConsolidatedAnalyticsData` sont en `unstable_cache` (5 min, étiquette `societyAnalyticsTag(id)`). Toute action qui écrit une facture, un paiement, un rapprochement, un bail, un lot ou un immeuble appelle `revalidateSocietyAnalytics(societyId)` (`src/lib/revalidate-analytics.ts`, `revalidateTag(…, { expire: 0 })`) à côté de ses `revalidatePath` : sans cela le tableau de bord affichait des impayés déjà réglés en rapprochement.

**Performances — règles (mesures Vercel du 15/12/2026)** : le pool Prisma est borné à 5 connexions par instance (`src/lib/prisma.ts`) : une page qui lance 20 lectures en parallèle les fait attendre. Donc : lectures indépendantes en `Promise.all` (gabarit `(app)/layout.tsx`, fiche facture, tableau propriétaire), `select` ciblé plutôt qu'`include` d'une fiche entière (`requiresTwoFactor`), pas de `distinct` Prisma sur une table entière (appliqué en mémoire : `getInvoicesWithFailedDelivery` ne lit plus que les factures ayant une preuve en échec). Cloche de notifications : le flux SSE (`/api/notifications/stream`) interroge la base toutes les 30 s ; le relevé `/api/notifications` ne sert plus que de repli quand le flux est coupé et l'onglet visible, plus une relecture au retour sur l'onglet. **Liste partagée (15/12/2026)** : la cloche et la page `/notifications` lisent la même liste par `NotificationsProvider` / `useNotifications` (`src/providers/notifications-provider.tsx`, monté dans `(app)/layout.tsx`, testé) — une seule lecture de `/api/notifications` et un seul flux SSE pour toute l'application ; la page demande 100 éléments par `requestLimit` (relecture unique, la cloche n'affiche que les 20 premiers) et une notification marquée lue sur la page l'est aussi dans la cloche. Ne jamais relire `/api/notifications` ni ouvrir un second `EventSource` dans un composant : passer par `useNotifications`. L'ancien bloc `DashboardNotifications`, qui n'était plus affiché nulle part, est supprimé. Les tables de production sont petites (centaines de lignes) : le coût vient des allers-retours et des démarrages à froid, pas d'index manquants. Centre d'aide (`src/app/aide`, public, sans session) hors du gabarit `(app)` : ce gabarit lisait `headers()` avant de rendre l'aide sans habillage, ce qui rendait chaque page d'aide dynamique (une fonction exécutée par affichage) ; hors du groupe, les 19 pages sont statiques (servies par le CDN). Ne pas y ajouter de lecture de session ou de `headers()`. Statuts de remise des courriels de facture : la liste (`invoices-list.tsx`) fait un seul `POST /api/invoices/email-status` (`{ ids }`, 200 au plus, logique `src/lib/invoice-email-status.ts`, testée) au lieu d'un `GET /api/invoices/<id>/email-status` par facture — chacun refaisait session + contrôle d'accès + lecture, et au-delà de 10 appels en 10 s le limiteur API du proxy (par IP) renvoyait 429, aussi pour les autres appels de l'utilisateur. Une lecture groupée, statuts définitifs (`delivered`, `bounced`, `spam_complaint`) pris en base sans appeler Resend, 4 appels Resend simultanés au plus, mémorisation par `updateMany` regroupé par statut dans une transaction. La route unitaire reste et délègue au même module. Ajout de documents à une dataroom depuis la liste des documents : action `addDocumentToDataroom` (un document) et `addDocumentsToDataroom` (sélection : un seul appel, documents contrôlés par société, `createMany` sans doublon, un seul courriel au destinataire) — les dialogues appelaient `/api/datarooms/<id>/documents`, route inexistante (404 ignoré, rien n'était ajouté), une fois par document sélectionné. Tâche `rent-revisions` : le contrôle quotidien de chaque bail indexé (une écriture `lease.update` par bail, même sans échéance) est écrit par lot en un `updateMany` par motif — environ une écriture par lot de 200 baux au lieu de 200.

Notes UX récentes :
- `/facturation` est structuré en onglets `À traiter`, `Brouillons`, `Factures`, `Relances`, `Quittances`.
- `À traiter` est la file d'actions de masse : brouillons, factures validées non envoyées, retards, génération. La carte `À envoyer` est inactive quand aucune facture n'est envoyable.
- `Factures` est un registre de consultation des factures et avoirs ; `Quittances` est un registre séparé placé après `Relances`.
- **Baux paginés côté serveur (15/12/2026)** : `/baux` lit `getLeaseList` (`src/actions/lease-queries.ts`, filtre `src/lib/lists/lease-list.ts`) — recherche locataire, lot (principal ou secondaire), immeuble, ville, n° de bail ; filtres statut (libellés `lease-status.ts`), immeuble, type de bail (`LEASE_TYPE_LABELS`) ; tri statut+immeuble (défaut), début, fin, loyer, locataire. Indicateurs baux actifs et loyer mensuel HT en vigueur sur l'ensemble filtré (sélection minimale + révisions futures), export CSV filtré `exportLeaseList`. Groupes par immeuble dans l'ordre du tri.
- **Locataires alignés sur le mécanisme commun (15/12/2026)** : `/locataires` lit `getTenantsPaginated` avec le filtre `src/lib/lists/tenant-list.ts` (paramètres `q`, `statut`, `dossier`, `type`, `portail`, `tri` = nom/risque/connexion/creation ; anciennes adresses `search`, `pageSize`, `filter_*` acceptées). Le tri est fait en base (liste blanche — l'ancien `sortBy` libre passait un nom de colonne arbitraire à Prisma) ; les anciens tris « de présentation » (solde, loyer, date d'entrée, dossier, immeuble) ne triaient que la page affichée et ont été retirés ; le regroupement `groupBy` reste un réglage d'affichage de la page. `DataTable` accepte `hideToolbar` / `hidePagination` pour céder la place à `ListToolbar` / `ListPagination`.
- **Immeubles et lots paginés côté serveur (15/12/2026)** : `/patrimoine/immeubles` lit `getBuildingList` (`src/actions/building.ts`, filtre `src/lib/lists/building-list.ts` : recherche nom/adresse/ville/code postal, filtres type et ville, tri nom/ville/ajout) — l'ensemble filtré est chargé une fois (trié en base) car les indicateurs (occupation, revenus en vigueur, coût complet, valeur vénale, `computeBuildingsKpis`) ne sont pas agrégeables en SQL, puis découpé en pages. `/patrimoine/lots` lit `getLotList` (`src/actions/lot.ts`, filtre `src/lib/lists/lot-list.ts` : recherche n°/étage/immeuble/adresse/ville, filtres statut, type, immeuble, tri immeuble+n°/n°/surface/statut, décompte par statut en `groupBy`) ; le lot n'ayant pas de `societyId`, l'accès passe par `building: { is: { societyId } }`, toujours en tête du `where`. Libellés partagés `BUILDING_TYPE_LABELS`, `LOT_TYPE_LABELS`, `LOT_STATUS_LABELS`.
- **Registres paginés côté serveur (15/12/2026)** : `Factures` et `Quittances` lisent `getInvoiceList` (`src/actions/invoice-queries.ts`, filtre `src/lib/lists/invoice-list.ts`) — recherche par numéro, locataire **y compris parti** (aucun filtre d'activité sur le locataire), lot, immeuble, montant TTC/HT au centime ; filtres statut, type (factures), immeuble (direct ou via le lot du bail), échéance du/au avec raccourcis de période ; tri échéance/émission/numéro/montant ; export CSV de l'ensemble filtré (`exportInvoiceList`, 5 000 lignes au plus). Plus de plafond de 500 factures : indicateurs (`Total TTC facturé`, brouillons, à envoyer) en `aggregate`/`count` sur toute la société (`getFacturationOverview`) ; seules les files de travail `Brouillons` et `À envoyer` sont chargées entières (500 au plus, bandeau si dépassement).
- Le registre `Factures` permet d'émettre des **avoirs par lot** sur la sélection (`createCreditNotesBatch`, `src/actions/invoice-generation.ts`) : mêmes règles que l'avoir unitaire (annulation intégrale, lignes inversées, un seul avoir par facture, jamais sur un avoir), avoirs créés en `BROUILLON` à valider ensuite ; brouillons, factures annulées et factures déjà annulées par avoir sont écartés avec leur motif, sans arrêter le lot.
- **Numéro d'avoir attribué à la validation**, jamais au brouillon (séquence avoirs continue, sans trou ; séparée des factures, préfixe dérivé `…AV`).
- **Numérotation continue par table de compteurs (14/12/2026)** : `InvoiceNumberSequence` (une ligne par société × série `FACTURE` / `AVOIR` / `QUITTANCE` × année, `lastValue`), attribution par `INSERT … ON CONFLICT DO UPDATE … RETURNING` dans la transaction d'émission (`src/lib/invoice-numbering.ts`, appelée par `getNextInvoiceNumber` / `getNextCreditNoteNumber` / `getNextReceiptNumber` de `invoice-shared.ts`) : verrou de ligne jusqu'au commit, donc ni trou (une émission annulée rend son numéro) ni doublon en émission simultanée. **Jamais de max()+1**, jamais de numéro au brouillon. Format `PRÉFIXE-AAAA-NNNN` (préfixe société ou `FAC` ; avoirs `…AV` ; quittances `QIT`), remise à 1 au 1er janvier. Appels de loyer, régularisations, refacturations, dépôts de garantie et factures de compte rendu de gestion (`management-report.ts`, qui avait une copie non atomique) partagent la série `FACTURE`. Les anciennes colonnes de `Society` (`nextInvoiceNumber`, `nextCreditNoteNumber`, `nextReceiptNumber` et leurs années) ne sont plus incrémentées : lues seulement comme plancher (`GREATEST`) pour la fenêtre de déploiement ; un retour au code antérieur exigerait de les resynchroniser sur `InvoiceNumberSequence`. Table créée et amorcée (plus grand numéro émis par clé, ou ancien compteur s'il est plus grand) par `scripts/20261214_compteurs_numerotation_factures.sql`, **à exécuter avant le déploiement** ; l'index unique `Invoice(societyId, invoiceNumber)` existe depuis la baseline, le script fournit en tête la requête de contrôle des doublons.
- **Lettrage automatique à la validation d'un avoir** (`lettrerAvoirSurOrigine`, `src/actions/invoice-lifecycle.ts`, même règle que `settleAvoir`) : la facture d'origine passe `PAYE` (ou `PARTIELLEMENT_PAYE`) et sort des loyers à rapprocher ; l'avoir passe `PAYE` s'il est entièrement absorbé, sinon reste `VALIDEE` (surplus = crédit à rembourser ou imputer). Rien n'est lettré si l'origine est déjà payée ou annulée.
- **Règle unique « facture impayée / reste dû » (15/12/2026)** — `src/lib/invoice-unpaid.ts` (testée) : une facture est impayée si son type n'est ni `AVOIR` ni `QUITTANCE`, son statut est émis et non soldé (`UNPAID_INVOICE_STATUSES` : `VALIDEE`, `ENVOYEE`, `EN_ATTENTE`, `EN_RETARD`, `PARTIELLEMENT_PAYE`, `RELANCEE`, `LITIGIEUX` — jamais `BROUILLON`, `ANNULEE`, `PAYE` ni `IRRECOUVRABLE`) et son reste dû dépasse 0,01 € ; elle est échue si `dueDate < maintenant` (le statut `EN_RETARD` n'est qu'une étiquette de la tâche du lundi, jamais un critère). Reste dû = `invoiceOutstanding` (`src/lib/invoice-outstanding.ts`, seule implémentation ; `getOutstandingAmount` des rapports y délègue) : montant attendu (net du mandataire `expectedNetAmount` en gestion de tiers, base « bailleur » ; TTC en base « locataire » pour les relances) − paiements − **avoirs émis rattachés** (ni brouillon ni annulé, montant négatif, lettrés ou non : le lettrage ne crée pas de paiement), jamais négatif. **Décision du 15/12/2026 (avoirs lettrés)** : tous les avoirs émis restent déduits du reste dû, qu'ils soient lettrés (« Solder l'avoir », lettrage automatique à la validation) ou non — le lettrage ne fait que changer les statuts, il ne crée ni paiement ni écriture qui ferait double emploi. Outils : `unpaidInvoiceWhere({ societyId, overdueAt?, invoiceTypes?, excludeStatuses? })` (filtre société obligatoire), `INVOICE_REMAINING_DUE_SELECT` (paiements + avoirs émis à charger), `invoiceRemainingDue`, `isInvoiceUnpaid`, `isInvoiceOverdue`, `countUnpaidInvoices` (`src/lib/invoice-unpaid-queries.ts`). Écrans alignés : tableau de bord (`analytics.ts` : montant, tranches d'ancienneté et nombre d'impayés — le nombre est désormais déduit des factures chargées, plus de `count` séparé ; `owner.ts` consolidé ; « Impayés anciens » de `today-tasks.tsx`), compteurs de `/finances` et `/location`, carte « Impayés » et file des relances de `/facturation` (`getOverdueInvoices` de `facturation/page.tsx`, alignée le 15/12/2026 : elle ne lisait que `EN_RETARD`/`PARTIELLEMENT_PAYE`/`RELANCEE`, ignorait les avoirs et était plafonnée à 50 ; la file garde les dépôts de garantie et écarte `LITIGIEUX` comme la page Relances, la carte exclut les dépôts ; **bases affichées depuis le 15/12/2026** : la carte compte en base bailleur et porte la mention « Montant dû au bailleur, net des honoraires du mandataire pour les biens en gestion pour compte de tiers » quand au moins un impayé compté est en gestion de tiers avec `expectedNetAmount` (`unpaidIncludesThirdParty`, lu sur les factures déjà chargées, sans requête de plus) ; la file des relances (`facturation-tabs.tsx` : carte « Retards » d'À traiter, onglet Relances) compte en TTC locataire et l'affiche « Montants dus par les locataires, TTC » — chiffres inchangés), résumé quotidien (`daily-digest.ts`), rapports `etat-impayes`, `balance-agee` (et reste dû du `compte-rendu-gestion`), page Relances, envoi manuel (`sendManualReminder` refuse désormais un avoir, une quittance ou une facture soldée), tâche du lundi (une facture couverte par paiements + avoirs n'est plus relancée, montant relancé = reste dû) et rapprochement (`getPendingInvoices`, suggestions, ventilation ; le statut calculé après imputation déduit les avoirs). **Dépôts de garantie (décision du 15/12/2026)** : exclus des impayés partout — `unpaidInvoiceWhere` écarte `DEPOT_DE_GARANTIE` par défaut (`deposits: "exclude"`) : tableau de bord (montant, tranches, nombre), `owner.ts`, « Impayés anciens », compteurs `/finances` et `/location` (`countUnpaidInvoices`), résumé quotidien, rapports. Suivi à part : `analytics.ts` lit les dépôts échus dans la même requête (`deposits: "include"`) puis les sépare (`isSecurityDepositInvoice`) en `unpaidDepositCount` / `unpaidDepositAmount`, affichés par la ligne « Dépôts de garantie non versés » du bloc Facturation (`tracking-panel.tsx`, lien `/facturation?tab=factures&type=DEPOT_DE_GARANTIE`) et l'export PDF du tableau de bord ; clés de cache `…-v4`. Un dépôt reste une créance : **relançable** (page Relances `deposits: "include"`, une ligne par facture avec son type ; envoi manuel `isInvoiceUnpaid` ; tâche du lundi, dont le filtre propre n'écarte que quittances et avoirs — comportement inchangé) et **rapprochable** (`bank-reconciliation-queries.ts`, `deposits: "include"`) ; le contrôle de cohérence « non soldées déjà couvertes » l'inclut aussi. `invoiceRemainingDue` / `isInvoiceUnpaid` calculent toujours le reste dû d'un dépôt : l'exclusion se décide au filtre de l'écran. **Choix explicites conservés** : les rapports d'impayés ne comptent que les types de revenus (`REPORT_REVENUE_INVOICE_TYPES`, sans dépôt de garantie) ; la page Relances écarte `LITIGIEUX` (on ne relance pas une facture en litige). Le contrôle « factures impayées échues depuis plus de 90 jours » du diagnostic (`health-check.ts`, `/administration/diagnostic`) suit la règle unique depuis le 15/12/2026 : `unpaidInvoiceWhere({ societyId, overdueAt: maintenant − 90 j })` (échéance, plus `sentAt` ni liste de statuts propre), reste dû côté locataire vérifié après chargement (une facture couverte par paiements + avoirs émis n'est plus signalée), aperçu = reste dû, plus de plafond de 20 sur le nombre affiché. `dashboard.ts` (`getDashboardStats` / `getBuildingPerformance` / `getDashboardAlerts`) et `alerts-panel.tsx`, sans appelant hors tests, sont supprimés.
- **Règle unique « périodicité du loyer » (17/12/2026)** — `src/lib/lease-periodicity.ts` (testée) : `Lease.currentRentHT` est exprimé **par échéance** (`paymentFrequency`), les provisions `ChargeProvision.monthlyAmount` toujours par mois. Outils : `monthsPerPeriod` (1/3/6/12, inconnu → mensuel), `periodsPerYear`, `annualAmount`, `monthlyEquivalent`, `periodsInMonths`, `amountForMonths`, `isRentDueInMonth` (mois d'échéance de la facturation : trimestres et semestres civils, mois `billingAnchorMonth` ou janvier en annuel ; le terme ne change pas le mois). `monthsPerPeriod` d'`invoice-shared.ts` et `periodsPerYear` d'`indexation-tracking.ts` y délèguent. Écrans alignés : **trésorerie prévisionnelle** (`getCashflowDashboard`, `cashflow-queries.ts` : le loyer TTC est placé dans les mois d'échéance réels, comme les échéances d'emprunt — un bail trimestriel de 3 000 € donne 3 000 € en janvier, avril, juillet et octobre, 12 000 € par an ; il comptait 3 000 € chaque mois), **« Loyers mensuels HT » du tableau de bord** (`analytics.ts`, `monthlyEquivalent` ; quatre baux de 1 000 €/mois en mensuel, trimestriel, semestriel et annuel donnaient 22 000 € au lieu de 4 000 €), loyer mensuel HT consolidé de `/proprietaire` (`owner.ts` › `getOwnerAnalytics`), colonne « Loyer HT / mois » de `/locataires` (somme des baux ramenés au mois), loyer mensuel transmis à la prédiction de risque (`ai-prediction.ts`), `annualizeRent` (`analytics-helpers.ts`) ; total « HT/mois » de la liste des baux (`lease-queries.ts`, déjà juste, y délègue). Restent des tables de multiplicateurs locales, correctes mais dupliquées, à reprendre : `building.ts`, `owner.ts` (rendement par société), `rent-valuation.ts`, `valuation/data-collector.ts`, `api/valuations/[id]/pdf`, `proprietaire/page.tsx`, `charge-provisions.tsx`, `rentabilite-lot.ts`.
- **Règle unique « honoraires de gestion déléguée » (17/12/2026)** — `src/lib/management-fees.ts` (testée), alignée sur la facturation : `computeManagementFee` (déplacé d'`invoice-shared.ts`, qui le réexporte) calcule les honoraires d'un appel de loyer — forfait HT par appel (donc par échéance), ou pourcentage du loyer HT, du loyer + provisions HT ou, par défaut, du **total TTC de l'appel où chaque provision garde son propre taux de TVA** ; TVA des honoraires (`managementFeeVatRate`, 20 % par défaut) sur les seuls honoraires. `computeExpectedManagementAmounts(bail, mois)` reconstitue l'appel de loyer d'une échéance puis le multiplie par le nombre d'échéances de la période ; c'est le seul moteur de la **vérification des décomptes de gestion déléguée** (`computeExpectedAmounts` / `verifyStatementLines` de `third-party-statement-shared.ts`). Cas de référence : bail trimestriel de 3 000 € HT, 5 % HT, TVA 20 % → 3 000 € de loyer et 180 € d'honoraires TTC sur le trimestre (le contrôle attendait 9 000 € et 540 €) ; loyer 1 000 €, provisions 200 € sans TVA, 5 % du total TTC → 72,00 € (le contrôle appliquait la TVA des honoraires aux provisions : 74,40 €). Les provisions attendues sont désormais TTC (chacune à son taux), comme le loyer attendu. **Contrôles du décompte** (`verifyStatementLines`, messages en français affichés sous le libellé dans `/baux/[id]/releves-gestion/[statementId]`) : *exhaustivité* (un bail dont un loyer est attendu sans aucune ligne d'encaissement de loyer → constat ANOMALIE sans ligne rattachée, le décompte n'est plus conforme), *doublon* (même bail, même nature, même libellé et même montant sur la période unique du décompte → ANOMALIE), *cumul* (plusieurs lignes d'une même nature — ex. un loyer par mois sur un décompte trimestriel — sont additionnées et leur total comparé au montant attendu). Les résultats portent `lineId` et sont enregistrés **par identifiant de ligne**, jamais par position (en multi-baux, l'ordre des résultats suit les baux et les diagnostics étaient inversés).
- **Rappels d'indexation : documents émis seulement (17/12/2026)** — `computeIndexationArrears` (`src/lib/indexation-arrears.ts`) et son chargeur (`indexation-arrears-loader.ts`) ne retiennent que les appels de loyer et les avoirs émis : `isInvoiceEmitted` / `INVOICE_NOT_EMITTED_STATUSES` (`BROUILLON`, `ANNULEE`) de `src/lib/invoice-outstanding.ts`, mêmes statuts que ceux écartés des avoirs par la règle unique des impayés (`CREDIT_NOTE_NOT_EMITTED_STATUSES` en est l'alias). Un brouillon de 1 000 € faisait apparaître un rappel de 150 €.
- **Règle unique « périmètre revenu » (17/12/2026)** — `src/lib/invoice-revenue-scope.ts` (testée), pendant de la règle des impayés : quelles factures comptent comme **revenus facturés**. Comptent : les factures de revenu (`REVENUE_INVOICE_TYPES` : `APPEL_LOYER`, `REGULARISATION_CHARGES`, `REFACTURATION` ; `REPORT_REVENUE_INVOICE_TYPES` des rapports y renvoie) **émises** (ni `BROUILLON` ni `ANNULEE` ; `IRRECOUVRABLE` reste facturée, la perte se constate ailleurs), **moins les avoirs émis** (type `AVOIR`, ni brouillon ni annulé, montant négatif, libres ou rattachés à une facture de revenu émise — jamais un avoir rattaché à une facture annulée, à une quittance ou à un dépôt). Jamais une **quittance** (reçu de l'appel de loyer qu'elle constate, cf. `receipt-payments.ts` : la compter doublait l'appel) ni un **dépôt de garantie** (somme à restituer). **Période** : `periodStart`, à défaut `issueDate`, entre une borne inférieure ET une borne supérieure incluses ; un avoir reprend la période de sa facture d'origine. Montant : `totalTTC` (négatif pour un avoir). Outils : `invoiceRevenueWhere({ societyId, period? })` (filtre Prisma, société obligatoire), `INVOICE_REVENUE_SELECT`, `invoiceRevenueAmount` / `sumInvoiceRevenue` (revérifient le périmètre et la période sur chaque ligne), `invoiceRevenueDate`. Pas de requête SQL brute : le tableau de bord lit les factures par Prisma. **Écrans alignés (audit du 17/12/2026, A44–A50)** : tableau de bord `analytics.ts` — une seule lecture des 12 derniers mois jusqu'à la fin du mois courant alimente le graphique, les revenus du mois et du mois précédent (plus de brouillons, d'annulées ni de périodes futures), le **rendement brut** et le **Top 5 locataires** de l'export PDF (désormais facturation des 12 derniers mois, quittances exclues, intitulé « Top 5 locataires (facturation des 12 derniers mois) ») ; revenus du mois de la consolidation propriétaire (`owner.ts`) ; colonne quittancement de la ventilation par bénéficiaire d'un lot (`lot-revenue-breakdown.ts`, exercice borné des deux côtés ; le reste à percevoir y suit la règle des impayés `invoiceRemainingDue`, avoirs émis déduits) ; rapport « Rentabilité par lot » (revenus nets des avoirs). **Rentabilité par lot — date de référence** : occupation, loyer en vigueur et cohérence du statut s'évaluent à la fin de l'exercice, ou aujourd'hui pour l'exercice en cours (`isLeaseOccupyingAt`, `src/lib/reports/lease-scope.ts` : bail non supprimé, commencé, sans sortie `exitDate` antérieure ; résilié = occupe jusqu'à `exitDate`, à défaut `endDate`), date affichée dans les en-têtes (« Occupation au … », « Statut du lot au … ») et dans une mention sous le total ; un statut `OCCUPE`/`VACANT` contredit par les baux à la date d'édition est suffixé « (à vérifier : …) ». Hors périmètre pour l'instant : honoraires de gestion (`managementFeesAgg`), loyers contractuels (autre chantier).
- **Portail locataire — montant dû (17/12/2026, A99)** — la carte « Montant dû » du tableau de bord du portail (`src/app/portal/dashboard/page.tsx`) suit la règle unique des impayés via `src/lib/portal-amount-due.ts` (testé) : `portalUnpaidInvoiceWhere` (`unpaidInvoiceWhere`, locataires de la session, dépôts de garantie inclus car dus par le locataire, `LITIGIEUX` écarté comme avant) et `portalAmountDue` (`invoiceRemainingDue` base « locataire » : TTC − paiements − avoirs émis ; nombre de factures et prochaine échéance calculés sur les seules factures réellement dues). Il déduisait les paiements mais pas les avoirs (1 000 € − 300 € payés − 200 € d'avoir affichait 700 € au lieu de 500 €). Vérifié sans changement : les pages Paiements, Documents et la frise (`/api/portal/timeline`, `/api/portal/documents`) n'affichent que le montant des documents, jamais un reste dû ; le portail ne propose pas de paiement en ligne ; le lien Stripe (`tenant-payment.ts`) facture déjà `invoiceRemainingDue(…, { basis: "locataire" })`, net des avoirs.
- **Garde-fous des avoirs (15/12/2026)** — `src/lib/credit-note-guards.ts` (testé). **Signe** : un avoir a toujours un montant TTC strictement négatif (`creditNoteSignError`) ; refus clair à la création (`createInvoice` de type `AVOIR` — c'est ainsi qu'avait été créé MTGFINVAV-2026-0001, +13,04 €, sans origine ni note —, modification d'un brouillon d'avoir `updateDraftInvoice` / `updateDraftLines`, avoir de régularisation des charges où `balance` = charges réelles − provisions est négatif par construction), à la validation (`validateInvoice`, `validateBatchInvoices`) et pour un avoir sur une facture de total nul ou négatif (`createCreditNote` / `createCreditNotesBatch` : l'avoir inverse les montants et serait positif). **Surplus** : un avoir qui dépasse le reste dû de sa facture d'origine (même base que le lettrage : TTC − paiements − autres avoirs émis ; facture `PAYE` = reste dû nul) n'est validé qu'avec `validateInvoice(…, { confirmerSurplusAvoir: true })` : sans confirmation, l'action rend `surplusAvoir` (reste dû, avoir, surplus, message) et le bouton « Valider » de la fiche demande confirmation (`useConfirm`) ; la validation groupée écarte ces avoirs avec leur motif (`data.ecartes`, affiché par le bandeau des brouillons). Le surplus reste un crédit du locataire (cf. `lettrerAvoirSurOrigine`). `createCreditNote` rend aussi `avertissement` à la création, affiché par la page « Émettre un avoir ».
- **Un seul appel de loyer par bail et par période (15/12/2026)** — `src/lib/rent-call-guard.ts` (testé) : un appel compte s'il n'est ni annulé ni neutralisé par ses avoirs émis (`isNeutralizedByCreditNotes` : avoirs ≥ TTC − 0,01 €). Génération unitaire (`generateInvoiceFromLease`) : refus clair (`rentCallDuplicateMessage`). Génération par lot (`generateBatchInvoices`) et tâche quotidienne (`/api/cron/generate-drafts`) : saut silencieux compté `alreadyIssued` (« déjà émis », affiché par `/facturation/generer`) ; le lot compare désormais par inclusion dans le cycle (l'ancienne clé exacte manquait la 1ʳᵉ échéance proratisée dont le début est ramené à l'entrée) et n'est plus bloqué par un appel annulé ou neutralisé. Validation (`validateInvoice` refus, `validateBatchInvoices` écart motivé, y compris deux brouillons du même lot) : même bail et même période exacte qu'un appel émis non neutralisé — couvre les brouillons dupliqués (`duplicateInvoiceAsDraft`) ou saisis à la main (`createInvoice`), qui restent possibles en brouillon. Cas légitimes conservés : avoir total puis réémission, régularisation et refacturation (autres types).
- **Contrôle de cohérence de la facturation (15/12/2026)** — page `/administration/coherence-facturation` (carte « Cohérence de la facturation » de `/administration`), action `getBillingConsistencyReport` (`src/actions/billing-consistency.ts`), filtres et détection purs dans `src/lib/billing-consistency.ts` (testés : chaque filtre exige une société). **Lecture seule**, recalculée à chaque chargement, pour chaque société où l'utilisateur est `ADMIN_SOCIETE` ou `SUPER_ADMIN` (rôle revérifié par `requireSocietyActionContext`, une société à la fois, jamais de requête inter-sociétés). Contrôles : avoirs émis non soldés dont la facture d'origine reste due (cas des 7 avoirs validés avant le lettrage automatique — à régler par « Solder l'avoir ») ; avoirs de montant positif ; factures `PAYE` dont paiements + avoirs émis ne couvrent pas le montant attendu ; factures non soldées que paiements + avoirs couvrent déjà ; quittances dont l'appel de loyer de la même période (locataire + période) n'existe pas ou n'est pas payé (`QUITTANCE_APPEL_NON_PAYE` ; le contrôle « sans paiement propre » a disparu le 15/12/2026, une quittance n'en porte plus). Appels de loyer en double (`APPEL_LOYER_DOUBLE`, 15/12/2026) : même société, même bail, même `periodStart`/`periodEnd`, type `APPEL_LOYER`, ni brouillon ni annulé, au moins deux appels **non neutralisés** par leurs avoirs émis (un appel entièrement crédité par avoir puis réémis est le cas légitime, ex. MTGOI-2026-0009/0010 remplacés par 0017/0018) ; regroupement `groupBy` côté base puis chargement des seuls groupes ; chaque ligne liste toutes les factures du groupe (numéro, statut, montant, payé, avoirs, « Neutralisé par avoir ») avec leur propre « Ouvrir la fiche ». 200 lignes au plus par contrôle et par société (total compté) ; chaque ligne a un bouton « Ouvrir la fiche » qui bascule sur la société concernée (`SocietySwitchLink`). Aucune correction automatique de masse.
- **Diagnostic de la facturation (15/12/2026)** — page `/administration/diagnostic-facturation` (appel de loyer créé, validé, envoyé, preuve de remise et relances, par bail actif et par mois ; fonction distincte de la cohérence, donc conservée). Données lues par l'action `getBillingDiagnostic` (`src/actions/billing-diagnostic.ts`) avec la même règle d'accès que la cohérence : sociétés où l'utilisateur est `ADMIN_SOCIETE` ou `SUPER_ADMIN`, rôle revérifié par `requireSocietyActionContext(id, "ADMIN_SOCIETE")`, une société à la fois ; un filtre `societyId` hors de ces sociétés ne renvoie rien, un mois mal formé retombe sur le mois courant. Avant, la page lisait directement toute société « accessible » (simple membre `LECTURE` compris).
- La fiche locataire expose un bloc `Documents` qui pointe vers `/documents?tenantId=...` et `/documents/nouveau?tenantId=...`.
- Le registre `Documents > Preuves d'envoi` centralise les preuves Resend des factures, quittances, décomptes de charges et courriers. Il fournit filtres, synthèse par statut, exports CSV/JSON/PDF et historique webhook conservé.

## Cron Jobs (Vercel)

Protégés par `CRON_SECRET`. Le projet Vercel est en Pro : les jobs métier sont déclarés individuellement dans `vercel.json` pour isoler les logs, les timeouts et les échecs par tâche. `/api/cron/daily-maintenance` reste disponible comme route de rattrapage manuel, mais n'est pas planifiée.

| Job | Schedule | Description |
|-----|----------|-------------|
| `/api/cron/ai-retry` | Toutes les heures | Relance analyse IA des documents en erreur (compteur < 3, les moins essayés d'abord, 20 par passage) |
| `/api/cron/generate-drafts` | Quotidien 7h | Génération auto brouillons factures |
| `/api/cron/insurance-reminder` | Lundi 9h | Rappels assurances. **A68 (17/12/2026)** : envoi par `deliverEmail` ; `insuranceReminderSentAt` et le compteur `sent` seulement après un envoi accepté, sinon `failed` + `reportError` et nouvel essai au passage suivant (plus d'attente de 14 ou 30 jours après un refus) |
| `/api/cron/invoice-reminder` | Lundi 8h | Relances factures impayées (jamais les quittances ni les avoirs : un avoir « En retard » ou « Relancé » est remis « Envoyé », 15/12/2026 ; une facture déjà couverte par ses paiements et avoirs émis n'est pas relancée, montant relancé = reste dû, règle unique `invoice-unpaid.ts`). **Envoi réel (A25/A26, 17/12/2026)** : chaque relance part par `sendReminderEmail` (même modèle et mêmes copies cachées que la relance manuelle, preuve d'envoi `EmailDeliveryProof` `entityType = "Reminder"`, hors plafond quotidien de courriels) ; la relance est créée non envoyée et ne passe `isSent`/`sentAt`/`emailStatus = "sent"` — et la facture `RELANCEE` — qu'après le succès de Resend. Envoi par la brique commune `deliverEmail` (`src/lib/email-delivery.ts` : résultat `{ ok, id?, error? }`, jamais d'exception, échec signalé par `reportError` de `src/lib/non-blocking-log.ts` → Sentry). Échec → `emailStatus = "failed"`, facture inchangée. Locataire sans adresse (`billingEmail` puis `email`) → relance `emailStatus = "no_email"` non envoyée, créée une seule fois par facture et par niveau, `reportError`. Seules les relances **envoyées** font progresser le scénario (une 1re relance échouée est retentée, jamais de saut au niveau 2). Étapes « courrier » seul ou à valider : pas d'envoi automatique. Réponse : `remindersCreated` (envoyées), `remindersFailed`, `remindersWithoutEmail` |
| `/api/cron/lease-alerts` | Quotidien 9h30 | Alertes d'échéance des baux (terme après reconduction, un mois avant la date limite du congé, puis rappel 15 jours avant la date limite du congé du bailleur — `lease-renewal-alert.ts`) et diagnostics à 30 jours |
| `/api/cron/rent-revisions` | Quotidien 7h15 UTC | Détection des révisions de loyer (idempotent : une révision en attente par bail ; contrôles `lastRevisionCheckAt`/`lastRevisionCheckError` écrits en fin de lot de 200 par `updateMany` groupé par motif, repris bail par bail si l'écriture groupée échoue ; notifications des gestionnaires en un `createMany` par proposition — `src/lib/rent-revision-detection.ts`) |
| `/api/cron/run-workflows` | Quotidien 2h | Exécution des workflows planifiés |
| `/api/cron/send-reports` | Quotidien 8h | Envoi rapports planifiés. **A70-A72 (17/12/2026)** : envoi par `deliverEmail` ; `lastSentAt`/`nextRunAt` n'avancent que si au moins un destinataire a reçu le rapport (sinon, et si la génération échoue, la planification reste due et est retentée au passage suivant) ; échecs partiels journalisés ; réponse `sent`, `errors`, `emailsSent`, `emailsFailed`. `generateConsolidatedReport` renvoie `includedTypes` / `failedTypes` : le courriel ne liste que les sections générées et signale chaque section en échec ; aucune section → aucun envoi, compté en échec. `computeNextRunAt` part du 1er du mois avec `addMonthsClamped` (`src/lib/date-months.ts`) : une planification du 31/01 donne le 01/02 (mensuel) et le 01/04 (trimestriel) |
| `/api/cron/sync-bank` | Quotidien 6h | Synchronisation transactions bancaires |
| `/api/cron/sync-einvoices` | Toutes les heures | Sync factures électroniques reçues (PA B2B) |
| `/api/cron/sync-indices` | Quotidien 6h45 UTC | MAJ indices INSEE (constate la date de parution `releasedAt`, `?full=1` = historique complet) |
| `/api/cron/sync-subscriptions` | Quotidien 6h30 | Expiration trials + sync statuts Stripe |
| `/api/cron/data-retention-cleanup` | Dimanche 3h | Purge RGPD (audit logs >1 an, locataires archivés >5 ans, etc.) |
| `/api/cron/document-alerts` | Lundi 8h | Alertes documents expirant à 30 jours. **A69 (17/12/2026)** : envoi par `deliverEmail`, un courriel refusé est compté dans `failed` (journalisé), jamais dans `sent` |

## Monitoring (Sentry)

Configuré dans `sentry.*.config.ts` et `instrumentation.ts`. Actif uniquement en production (10% traces).

## Git Hooks

**Husky + lint-staged** : à chaque commit, ESLint `--fix` est lancé sur les fichiers `.ts`/`.tsx` stagés. `.npmrc` a `legacy-peer-deps=true` pour la compatibilité des dépendances.

## Tests (Vitest)

Configuration dans `vitest.config.ts`. Setup file : `src/test/setup.ts`. Couverture sur `src/lib/**`, `src/actions/**`, `src/validations/**`.

### Infrastructure de test

Le setup global (`src/test/setup.ts`) mock automatiquement :
- `@/lib/auth` → `auth()` retourne `null` (non authentifié par défaut)
- `@/lib/prisma` → `prismaMock` (deep mock via `vitest-mock-extended`)
- `@/lib/prisma-tenant` → `createTenantPrisma()` retourne `prismaMock`
- `@/lib/plan-limits` → toutes les vérifications passent par défaut

**Helpers** (`src/test/helpers.ts`) :
- `mockAuthSession(role?, societyId?)` — simule un utilisateur authentifié avec rôle et membership
- `mockUnauthenticated()` — reset l'auth à `null`

**Factories** (`src/test/factories.ts`) :
- `buildUser(overrides?)`, `buildSociety(overrides?)`, `buildMembership(role?, overrides?)`
- `buildTenantPhysique(overrides?)`, `buildInvoice(overrides?)`

**Mock Prisma** (`src/test/mocks/prisma.ts`) :
- `prismaMock` — deep mock de `PrismaClient`, reset avant chaque test via `beforeEach`

### Patterns de test

**⚠️ Hoisting `vi.mock()`** : Vitest hisse les appels `vi.mock()` en tête de fichier à la compilation. Les placer **avant** les imports qui utilisent ces modules, sinon le mock n'est pas appliqué.

Mocks quasi-universels à ajouter dans chaque fichier de test d'action :

```typescript
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

// Puis les imports
import { maFonction } from "./mon-action";
```

`mockAuthSession()` mock aussi `subscription.findUnique` avec un abonnement PRO ACTIVE, ce qui permet à `checkSubscriptionActive()` de passer sans configuration supplémentaire.

Pour mocker une dépendance avec des classes ou des modules complexes (ex. ExcelJS), utiliser `vi.hoisted()` :

```typescript
const myMocks = vi.hoisted(() => ({
  writeBuffer: vi.fn().mockResolvedValue(new Uint8Array()),
}));
vi.mock("exceljs", () => ({ default: { Workbook: vi.fn(() => myMocks) } }));
```

### Couverture de branches V8

V8 trace les branches par opérateur :
- `A ?? B` → arm0 = A non-null, arm1 = A null (utilise B)
- `A ? B : C` → arm0 = A truthy, arm1 = A falsy
- `A && B` → arm0 = court-circuit (A falsy), arm1 = évalue B

**Tester le fallback `?? valeur` d'un objet `env` mocké** : le mock retourne un objet plain muable. Muter temporairement dans `beforeEach`/`afterEach` :

```typescript
import { env } from "@/lib/env";

beforeEach(() => { (env as Record<string, unknown>).AUTH_URL = undefined; });
afterEach(() => { (env as Record<string, unknown>).AUTH_URL = "https://app.test"; });
```

**Branches mortes fréquentes** — ne pas chercher à les couvrir, elles sont structurellement inaccessibles :
- `soc.siret ?? null` après un guard `if (!soc?.siret) return` (siret garanti non-null)
- `?? null` sur un champ Prisma `non-null` dans le schéma
- `?? "PENDING_REVIEW"` dans une fonction privée dont tous les appelants passent des statuts connus
- `storagePath.endsWith(".xml") ? "xml" : "pdf"` quand la logique amont ne met jamais `storagePath` à une valeur `.xml`
- `ext ?? ""` quand `ext = file.name.split(".").pop()?.toLowerCase()` — `pop()` sur un tableau non-vide retourne toujours une string

## CI (GitHub Actions)

Pipeline `.github/workflows/ci.yml` sur push/PR vers `main` :

1. **Lint & Type Check** : `npm run lint` + `npx tsc --noEmit`
2. **Unit Tests** : `npm run test:coverage` (upload artifact `coverage-report`)
3. **E2E Tests** : `npx playwright test` (upload artifact `playwright-report`)
4. **Build** : `npm run build` (après quality + tests)

## Tailwind CSS v4

Pas de fichier `tailwind.config` : la configuration est dans `src/app/globals.css` via `@theme` (couleurs OKLch, polices Inter/JetBrains Mono, animations custom). Server Actions body limit : 20 MB (`next.config.ts`).

## Règles impératives

### Données

```typescript
// ✅ TOUJOURS : scoper par societyId (jamais sans)
const lots = await prisma.lot.findMany({ where: { societyId } })

// ✅ TOUJOURS : valider avec Zod avant d'écrire en BDD
// ✅ TOUJOURS : appeler createAuditLog() sur toute mutation
//    userId = un vrai User.id ou rien (AuditLog_userId_fkey) : jamais "system", jamais un id de locataire
//    du portail. Un traitement automatique reçoit l'utilisateur à l'origine (ex. generateAndSendQuittance(…, actorUserId)).
//    L'échec d'audit ne bloque pas l'action (createAuditLog l'attrape et le journalise « [AUDIT] Failed… » avec l'écriture visée).
// ✅ TOUJOURS : montants en euros (Float), affichage avec formatCurrency()
// ✅ TOUJOURS : soft delete pour locataires, baux, documents
// ✅ TOUJOURS : accéder aux env vars via env.NOM_VAR (src/lib/env.ts), pas process.env

// ✅ TOUJOURS : contrôle d'équilibre unique avant toute création d'écriture comptable —
//    assertBalancedEntry(lignes) ou lines: { create: balancedLines(lignes) } (src/lib/journal-balance.ts)
// ✅ TOUJOURS : transition de statut qui déclenche un effet (écriture, charge, paiement) =
//    updateMany({ where: { id, status: attendu } }) + contrôle count === 1, ou SELECT … FOR UPDATE,
//    DANS la prisma.$transaction et AVANT l'effet ; le perdant ne crée rien

// ❌ JAMAIS : IBAN/BIC en clair — utiliser encryptBankData()
// ❌ JAMAIS : requête Prisma sans societyId (sauf SUPER_ADMIN explicite)
// ❌ JAMAIS : societyId depuis le body/params — toujours depuis la session ou le cookie
```

- **Mises à jour partielles (17/12/2026, audit A59)** : dans une action `update*` à schéma `.partial()`, un champ absent (`undefined`) ne modifie rien ; seul un `null` explicite (ou une chaîne vide de formulaire) vide le champ. Dates : `partialDate()` (`src/lib/partial-update.ts`), jamais `data.x ? new Date(data.x) : null`. Appliqué à `updateMaintenance` (dates prévue / de réalisation), `updateDiagnostic` (`expiresAt`), `updateBuilding` (les clés `undefined` sont ignorées : le formulaire `/patrimoine/immeubles/[id]/modifier` envoie `null` pour un champ vidé) et `updateContact` (`email`). Un formulaire qui veut vider un champ envoie `null`, pas `undefined`.

### TypeScript

- Strict mode — zéro `any` implicite
- `as Type` uniquement avec commentaire justificatif
- Types explicites sur tous les paramètres de fonction

### UI

- Composants shadcn/ui en priorité (`src/components/ui/`)
- Chaque module a un `loading.tsx` pour les états de chargement (Skeleton)
- `error.tsx` et `not-found.tsx` à la racine de `/(app)/` gèrent les erreurs globales
- Breadcrumb auto-généré par `src/components/layout/breadcrumb.tsx` (parse le pathname) : **seule source du fil d'Ariane** (pas de fil fait main dans une page). `BREADCRUMB_LABELS` couvre tous les segments statiques de `src/app/(app)` (le test `breadcrumb.test.tsx` échoue si un nouveau dossier n'a pas de libellé) ; repli = traits d'union → espaces. Les noms des identifiants (immeuble, lot, bail, avis de valeur, relevé syndic…) sont résolus par `/api/breadcrumb` : y ajouter le cas du segment parent pour toute nouvelle fiche.
- **Libellés et couleurs de statut (15/12/2026)** : `src/lib/labels/lease-status.ts` (`LEASE_STATUS_LABELS`, `LEASE_STATUS_TONES`, `BILLING_TERM_LABEL` « Terme de facturation », `BILLING_TERM_OPTIONS`), `src/lib/labels/invoice-status.ts` (`INVOICE_STATUS_LABELS`, `INVOICE_STATUS_TONES`, « Partiellement payée » partout) et `src/lib/labels/statement-status.ts` (relevés de gestion) — jamais de table de statuts recopiée dans une page. Le **ton** (couleur sémantique, `StatusTone` de `src/lib/labels/status-tone.ts`) se déclare dans la même table que le libellé : payé = `success`, partiel = `warning`, retard / litige / contentieux = `danger`, envoyé / en cours de traitement = `info`, brouillon / annulé / résilié = `neutral`. Affichage : `StatusBadge`, `LeaseStatusBadge`, `InvoiceStatusBadge`, `StatementStatusBadge` (`src/components/ui/status-badge.tsx`) ou `STATUS_TONE_BADGE_CLASSES` pour un élément qui n'est pas un badge ; `*_STATUS_VARIANTS` restent des alias des tons. Test : `src/lib/labels/status-tone.test.ts`. **Tables de module rattachées (15/12/2026)** : `signature-status.ts` (demandes DocuSign : envoyée/ouverte = `info`, signée = `success`, refusée = `danger`, annulée = `neutral`), `loan-status.ts` (emprunts : en cours = `info`, terminé = `neutral`, remboursé par anticipation = `success` — liste, fiche, espace propriétaire), `dataroom-status.ts` (dataroom brouillon/archivée = `neutral`, active = `success` ; questions ouverte = `warning`, répondue = `success`, clôturée = `neutral`), `candidate-status.ts` (étapes en cours = `info`, dossier reçu = `warning`, validé/accepté = `success`, refusé = `danger`, désisté = `neutral` ; en-têtes du tableau en étapes par `STATUS_TONE_PANEL_CLASSES`), `ticket-status.ts` (ouvert/en attente = `warning`, en cours = `info`, résolu = `success`, fermé = `neutral` ; priorités haute = `warning`, urgente = `danger` — application et portail, `validations/ticket.ts` réexporte les libellés), `lot-status.ts` (occupé = `success`, en travaux = `warning`, réservé = `info`, vacant = `neutral` ; libellés de `lib/lists/lot-list.ts`). Badges : `SignatureStatusBadge`, `LoanStatusBadge`, `DataroomStatusBadge`, `CandidateStatusBadge`, `TicketStatusBadge`, `TicketPriorityBadge` (tolèrent une chaîne : statut inconnu affiché tel quel en `neutral`, via `statusDisplay`) ; `StatementStatusBadge` remplace les tables recopiées des relevés de gestion d'un bail et des relevés tiers. **Rattachées le 15/12/2026 (toutes celles qui restaient listées)** : `supplier-invoice-status.ts` (factures fournisseurs : à valider = `warning`, validée/payée = `success`, rejetée = `danger`, archivée = `neutral` ; paiement : à exécuter = `warning`, soumis = `info`, confirmé = `success`, échec = `danger` ; options du filtre `SUPPLIER_INVOICE_STATUS_OPTIONS`), `email-delivery-proof-status.ts` (preuves d'envoi : envoyé = `info`, livré = `success`, retardé = `warning`, rejeté/plainte/échec = `danger` — registre, fiche, carte de la facture et compteurs `buildEmailDeliveryProofStatusSummary`), `gdpr-request-status.ts` (demandes RGPD : en attente = `warning`, en cours = `info`, traité = `success`, refusé = `danger` ; types `GDPR_REQUEST_TYPE_LABELS`), `seasonal-booking-status.ts` (réservations : en attente = `warning`, confirmée = `success`, séjour en cours = `info`, séjour terminé/annulée = `neutral`, non présenté = `danger` — « Check-in / Check-out / No-show » remplacés), `subscription-status.ts` (abonnement et supervision : essai gratuit = `info`, actif = `success`, paiement en retard/impayé = `danger`, résilié/incomplet = `neutral`), `accounting-status.ts` (écritures brouillon/clôturée = `neutral`, validée = `success`, libellés au lieu du code brut ; révision des comptes à justifier = `warning`, en cours = `info`, justifié/revu = `success`, anomalie = `danger` ; immobilisations en cours = `info`, amortie/sortie/archivée = `neutral`), `revision-calendar-status.ts` (calendrier des révisions, réexporté par `indexation-labels.ts` : en attente de validation = `warning`, indice connu = `info`, indice attendu/aucune variation = `neutral`, bloquée = `danger`), `einvoice-pa-status.ts` (statut PA, clés `FlowStatus` de `pa-client.ts` : déposée/en traitement/transmise/mise à disposition/en cours de paiement = `info`, validée/reçue/payée = `success`, rejetée/refusée = `danger`, abandonnée = `neutral`), `portal-payment-status.ts` (factures vues par le locataire — historique des paiements et onglet Documents du portail : en attente/validée/partiellement payé = `warning`, payé = `success`, en retard/en litige = `danger`, annulée/irrécouvrable = `neutral`). Le compte locataire affiche les factures par `InvoiceStatusBadge` (table des factures, « Partiellement payée » au lieu de « Partiel »), qui accepte désormais une chaîne. Badges : `SupplierInvoiceStatusBadge`, `EmailDeliveryProofStatusBadge`, `GdprRequestStatusBadge`, `SeasonalBookingStatusBadge`, `SubscriptionStatusBadge`, `EntryStatusBadge`, `AccountReviewStatusBadge`, `FixedAssetStatusBadge`, `RevisionCalendarStatusBadge`, `EInvoicePaStatusBadge`, `PortalPaymentStatusBadge`. **Rattachées le 15/12/2026 (suite)** : `valuation-status.ts` (avis de valeur d'un immeuble et évaluations de loyer d'un bail : brouillon/archivée = `neutral`, en cours = `info` — était orange sur l'immeuble, gris sur le loyer —, terminée = `success`), `indexation-arrears-status.ts` (carte « Rappels d'indexation non facturés » : conforme = `success`, sous-facturé = `warning`, sur-facturé = `danger`, hors indexation/non calculable = `neutral`, en classes de texte `STATUS_TONE_TEXT_CLASSES`), `legal-event-status.ts` (événements juridiques de l'historique du bail : ouvert = `warning`, en cours = `info`, résolu = `success`, classé = `neutral` — badges auparavant sans couleur), `sender-domain-status.ts` (adresse expéditrice personnalisée : non configuré = `neutral`, en attente DNS = `warning`, vérification en cours = `info`, vérifié = `success`, échec/erreur temporaire = `danger` ; descriptions `SENDER_STATUS_DESCRIPTIONS` ; enregistrements DNS `SENDER_DNS_RECORD_STATUS_*` — « Vérifié » au lieu de « OK », plus de code Resend anglais affiché), `stripe-connect-status.ts` (non disponible/non connecté = `neutral`, configuration à finaliser = `warning`, actif = `success`, désactivé = `danger` ; descriptions `STRIPE_CONNECT_STATUS_DESCRIPTIONS`). Échecs de remise des factures (`failed-delivery-section.tsx`) : `EmailDeliveryProofStatusBadge` (table des preuves d'envoi). Diagnostic de facturation (`/administration/diagnostic-facturation`) : `InvoiceStatusBadge` pour la facture et libellés/tons des preuves d'envoi (plus de code `BOUNCED`/`DELIVERED` brut). Badges : `ValuationStatusBadge`, `LegalEventStatusBadge`, `SenderStatusBadge`, `SenderDnsRecordStatusBadge`, `StripeConnectStatusBadge` (prop `icon` facultative, avant le libellé). Encore en tables locales, à rattacher au fil des modifications : échéancier du bail du portail, assemblées générales de copropriété, exécutions de workflows.
- **Listes paginées côté serveur (15/12/2026, décision « recherche, filtres et pagination côté serveur partout »)** : mécanisme commun `src/lib/list-query.ts` — paramètres d'URL `q` (recherche ; plusieurs mots = chaque mot doit correspondre), `page`, `taille` (10/25/50/100), `tri` (liste blanche propre à la liste), `ordre` (`asc`/`desc`) + filtres nommés (`statut`, `type`, `immeuble`, `du`, `au`…), lus par `parseListQuery` (schémas zod ; valeur invalide = ignorée, jamais d'erreur ni de tri sur une colonne arbitraire ; anciens noms acceptés via `aliases`). Chaque liste a son module pur `src/lib/lists/<liste>-list.ts` (`parse…Query`, `build…Where`, `build…OrderBy`) : **le filtre société est posé en tête du `where` et les critères de l'utilisateur sont rangés sous `AND`** (testé) ; l'identifiant départage les égalités de tri (pagination stable). Requête : `fetchListPage` (count + page en parallèle, page bornée à la dernière). Indicateurs = **ensemble filtré** (`aggregate`/`count`), jamais la seule page. UI : `ListToolbar` + `ListSearch` (pause de frappe 400 ms) / `ListSelectFilter` / `ListDateFilter` / `ListPeriodPresets` / `ListSortSelect` (`src/components/lists/list-toolbar.tsx` ; chaque changement = `router.push`, autres paramètres conservés, page remise à 1) et `ListPagination` (`src/components/lists/list-pagination.tsx` ; vrais liens, `aria-current`, choix de la taille) : adresses partageables, bouton retour fonctionnel. Jamais de filtrage côté client sur une liste plafonnée (`take: 500`). Index facultatifs (tri par défaut, trigrammes pour la recherche « contient ») : `scripts/20261215_index_listes_paginees.sql`, dont le code ne dépend pas (à passer dans Supabase › SQL Editor d'un seul bloc ; sans `CONCURRENTLY`, refusé dans la transaction de l'éditeur).
- **Boutons (15/12/2026)** : bouton-icône sans texte = `aria-label` obligatoire ; lien présenté en bouton = `<Button asChild><Link …>…</Link></Button>`, jamais `<Link><Button>…</Button></Link>` ni `<a><Button>` (traité partout le 15/12/2026 : baux, facturation, locataires, patrimoine et tableau de bord, puis les 143 restants de l'application connectée, du portail et de `src/components` ; `<Link><Button>` / `<a><Button>` interdits par `src/lib/ui-guardrails.test.ts`). Avec `asChild`, `disabled` n'a aucun effet sur un lien : rendre un `<Button disabled>` sans lien dans l'état désactivé (ex. export FEC, connexion SUPER PDP) ; `key` d'une liste sur le `<Button>`, pas sur le `<Link>` intérieur ; pas de `type="button"` sur un `Button asChild`.
- **Couleurs de l'application connectée (15/12/2026, décision « passe globale en une fois »)** : jetons sémantiques définis dans `src/app/globals.css` (`@theme` pour le clair, `.dark` pour le sombre) — tons `success` (payé, à jour, validé), `warning` (attention, partiel, à surveiller), `danger` (erreur, impayé, retard ; `destructive` reste celui des boutons shadcn), `info` (information, en cours), `neutral` (brouillon, annulé, inactif), `highlight` (IA, catégories particulières, violet). Pour chaque ton T : `text-T` / `bg-T` (texte, icône, aplat), `text-T-foreground` (texte sur aplat `bg-T` — jamais `text-white`, l'aplat devient clair en sombre), `bg-T-soft` (fond doux), `border-T-border` (bordure douce, décorative). Graphiques : `var(--color-chart-1…7)` (recharts accepte `fill="var(--color-chart-1)"`). Contrastes AA calculés en commentaire dans `globals.css` et vérifiés par `src/lib/theme-tokens.test.ts` (clair et sombre) : chaque ton sur carte, fond, atténué et son fond doux, et `T-foreground` sur `T` ; depuis le 15/12/2026 aussi les jetons de texte généraux (`foreground`, `muted-foreground`, `primary`, `brand-deep`/`brand-blue`/`brand-cyan`, `*-foreground`) sur carte, fond, popover, atténué, secondaire, accent et **chaque fond doux** `T-soft`, et le texte des aplats (`primary-foreground` sur `primary`…) — échec sous 4,5:1. Ajustements qui en découlent : `muted-foreground` clair `#5E6B7F` (au lieu de `#64748B`, 4,15:1 sur `danger-soft`) ; `primary` sombre `#60A5FA` avec `primary-foreground` sombre `#0B1120` (le blanc sur `#3B82F6` ne donnait que 3,68:1 et le bleu en texte 3,98:1 sur `muted`) — sur `bg-primary`, toujours `text-primary-foreground`, jamais `text-white` (règle du garde-fou). Badges : variantes `success`, `warning`, `danger`/`destructive`, `info`, `neutral`, `highlight` de `Badge`. Les anciennes variables `--color-status-*` ne servent plus qu'au site vitrine. Correspondance appliquée lors de la passe globale (et à suivre pour tout nouveau code) : vert/émeraude/sarcelle → `success`, ambre/jaune/orange → `warning`, rouge/rose → `danger`, bleu/ciel/cyan/indigo → `info`, violet/pourpre/fuchsia/rose vif → `highlight`, gris/ardoise → `muted`, `muted-foreground`, `foreground`, `border` ou `neutral` ; teinte 50-200 → `-soft`, 300 → `-border`, 400 et plus → ton plein ; une variante `dark:` redondante est retirée (le jeton s'adapte seul). Cartes : `bg-card`, jamais `bg-white` (sauf aperçu de document ou de logo sur papier blanc). Recharts : `var(--color-muted-foreground)`, `var(--color-border)` (les noms sans `--color-` n'existent pas). Dégradés de marque `bg-brand-gradient` / `bg-brand-gradient-soft` (barre et bandeau du portail locataire, boutons « Nouveau… ») : texte blanc, donc teintes foncées fixes en mode sombre (règle `.dark .bg-brand-gradient…` de `globals.css`, les jetons `--color-brand-*` s'éclaircissant en sombre) ; textes `--color-brand-deep` / `--color-brand-blue` sur carte : lisibles dans les deux thèmes. Texte courant jamais en `text-muted-foreground/60` (contraste < 4,5:1) — l'opacité réduite reste réservée aux icônes décoratives ; texte blanc sur dégradé de marque au moins `text-white/80`.
- **Logo en mode sombre (15/12/2026)** : sur un fond qui suit le thème (connexion/inscription en mobile, double authentification, menu latéral, en-tête du centre d'aide), le logo passe par `LogoMyGestia` (`src/components/layout/logo-mygestia.tsx` : `/logo-mygestia.svg` en clair, `/logo-mygestia-sombre.svg` en sombre — « Gestia » blanc cassé, immeubles éclaircis). Jamais `<img src="/logo-mygestia.svg">` seul sur un tel fond (le « Gestia » bleu marine y disparaît) ; le site vitrine, toujours en clair, garde le logo d'origine ; le panneau de marque toujours sombre de `(auth)/layout.tsx` garde `brightness-0 invert`. Sous `lg` (panneau de marque masqué), le lien « Accès espace locataire » est repris sous la carte de connexion.
- **Centre d'aide (15/12/2026)** : accueil et guides (`HelpPageLayout`) portent l'en-tête `HelpHeader` (`src/app/aide/_components/help-header.tsx` : logo, « Site MyGestia » vers `PUBLIC_SITE_URL`, « Ouvrir l'application » vers `/dashboard`) — pages statiques : aucune lecture de session, de cookie ni de `headers()`. Vocabulaire : « déposer » (jamais « uploader »), « étapes de démarrage », « salle de données » dans le texte courant (« Dataroom » seulement pour nommer le module ou le menu), « indicateurs clés » (pas « KPI »), « journal d'activité » (pas « logs »).
- **Taille de texte minimale (15/12/2026)** : 12 px (`text-xs`) partout dans l'application connectée et le portail locataire — jamais `text-[9px]`, `text-[10px]`, `text-[11px]` ni `fontSize` < 12 dans les graphiques recharts. Un badge dense passe à `h-5` (et non `h-4`) pour contenir la ligne de 16 px de `text-xs`.
- **Cartes d'indicateurs (15/12/2026)** : composant commun `StatCard` (`src/components/ui/stat-card.tsx` : `label`, `value` déjà formatée, `icon`, `tone` de la pastille — `primary` ou ton sémantique —, `valueTone` quand la valeur porte un sens, `detail`, `href`) — jamais de carte d'indicateur refaite à la main dans une page. Migrées : emprunts, relances, RGPD, saisonnier, comptabilité (lettrage, export FEC, états annuels, journaux, TVA), budget des charges, fiche société, fiche immeuble, supervision. Le tableau de bord garde son `KpiCards` (bordure d'accent, tendance, liens) — accents en classes de jetons depuis le 15/12/2026 (`iconAccent` / `borderAccent` : `brand-cyan`, `brand-blue`, `success`, `warning`, `danger` → `border-l-*`, `bg-*-soft text-*`), plus aucun `style={{ color: "var(--color-…)" }}`. Ailleurs, une couleur de jeton passe par une classe (`text-danger`, `bg-success-soft`, `border-danger/30`, dégradé `bg-linear-90/srgb from-chart-1 to-chart-2`), jamais par un style inline : les dernières occurrences (suivi et actions du tableau de bord, frise du bail, relances et colonnes du kanban, cartes d'immeubles, emprunts, échéances, division du risque, historique de paiement du locataire) sont converties depuis le 15/12/2026 et le garde-fou l'impose ; une couleur choisie selon une valeur passe par une table de classes (`{ success: "text-success", … }[ton]`). Le style inline ne garde que la géométrie (`width`, `left`, `transform`).
- **Fichiers « use server » (15/12/2026)** : ils n'exportent que des fonctions `async` — jamais `maxDuration`, constante, type valeur ni fonction synchrone (Next.js refuse alors de construire : build Vercel en échec le 15/12/2026 sur `api/statements/extract/route.ts`, que tsc, eslint et vitest laissaient passer). Une route API (`route.ts`) ne porte pas `"use server"`. Garde-fou : `src/lib/use-server-exports.test.ts`.
- **Garde-fou visuel (15/12/2026)** : `src/lib/ui-guardrails.test.ts` échoue si une boîte native du navigateur (`window.confirm`, `prompt(`, `alert(`, ou `confirm(` dans un fichier sans `useConfirm`), un `parseInt(e.target.value)` / `parseFloat(e.target.value)`, un `<Link …><Button` / `<a …><Button`, une couleur Tailwind brute (`text-green-600`, `bg-sky-50`, `border-amber-200`…, toute variante `dark:`/`hover:` comprise), une variable `--color-status-*`, une couleur hexadécimale en classe (`text-[#…]`) ou un texte < 12 px (`text-[9px]` à `text-[11px]`, `fontSize` < 12) ou une couleur hexadécimale en style inline (`style={{ background: "…#…" }}`) ou dans une valeur arbitraire (`bg-[linear-gradient(…#…)]`) ou une couleur de jeton en style inline (`style={{ color: "var(--color-…)" }}`, sur une ou plusieurs lignes, ou table `{ color: "var(--color-…)" }` destinée à un style ; restent permis les props de graphiques `fill="var(--color-chart-1)"` / `stroke` / `tick={{ fill }}` et les couleurs réellement dynamiques — palette des catégories de trésorerie, couleur de série renvoyée par recharts, accent choisi par l'utilisateur —, qui ne s'écrivent pas en `var(--color-…)` littéral) réapparaît dans `src/app/(app)`, `src/app/(auth)` (connexion, inscription, mot de passe, double authentification), `src/app/portal` ou `src/components` (hors `src/components/landing`, fichiers de test exclus). Exceptions documentées dans la liste `EXCEPTIONS` du test (raison obligatoire, retirée dès qu'elle ne sert plus) : bloc de code toujours sombre de `/api-docs` (`bg-[#0B1120]`), légende du marqueur Leaflet de `comparables-map.tsx` (`bg-[#E07B39]`), repli `window.confirm(` de `useConfirm` hors de son fournisseur (`confirm-dialog.tsx`), panneau de marque des pages de connexion `(auth)/layout.tsx`, toujours sombre (dégradé `#0C2340 → #1B4F8A → #1a6fa8` en style inline et coches `text-cyan-400` ; les jetons `--color-brand-*` s'éclaircissent en sombre). Pages de connexion (15/12/2026) : fond `from-info-soft to-background`, carte `bg-card`, encadrés en jetons (`bg-warning-soft`, `text-success`…), lisibles en clair et en sombre. Hors garde-fou par nature : couleurs passées en style à des services tiers (thème Zendesk, couleur d'accent de marque d'une dataroom choisie par l'utilisateur), aperçus de document ou de logo sur papier blanc (`bg-white`), PDF et courriels générés côté serveur (`src/lib`).
- Toasts pour feedback succès/erreur
- **Saisie numérique des formulaires (15/12/2026)** : le champ garde la chaîne tapée (`type="text"` + `inputMode="decimal"` ou `"numeric"`), champ vide possible, virgule décimale acceptée ; contrôle et conversion **à l'envoi seulement** avec `checkNumberField(s)` / `numberOr` / `numberOrNull` (`src/lib/number-input.ts`) ; message dans le bloc d'erreur du formulaire (`useScrollToError`, `role="alert"`) ou sous le champ — bornes affichées au format français par `formatNumberBound` (« au moins 0,01 », séparateur de milliers à partir de 10 000, « 1800 » pour une année ; repris par les bornes numériques de `zod-fr.ts`) —, `aria-invalid` (+ `aria-describedby`) sur le champ fautif ; mêmes valeurs envoyées au serveur qu'avant (replis compris : `parseFloat(x) || 0` → `numberOr(x, 0)`). Si une action serveur convertit elle-même une chaîne de `FormData` (`parseFloat`, `z.coerce.number()`), la valeur est contrôlée puis normalisée côté client (`normalizeNumberInput`) avant l'envoi. Un formulaire contrôlé à l'envoi passe de `action={fn}` à `onSubmit` (sinon React vide les champs même quand le contrôle échoue). Appliqué le 15/12/2026 aux baux (création, modification, paliers, sortie, avenants, provisions, décomptes, modèles, plancher/plafond d'indexation — contrôle partagé `checkIndexationClauseInput` de `src/lib/indexation-clause-input.ts` sur bail complet et « Modifier le bail » : saisie illisible ou hors ±50 % et plancher > plafond bloquent l'envoi, champ vide permis ; bail rapide depuis le 15/12/2026 : bloc replié « Plancher et plafond (facultatif) », `IndexationBoundsDisclosure` de `src/components/revisions/indexation-bounds-disclosure.tsx` — mêmes champs `IndexationSpecialClauseFields` que le bail complet (hausse uniquement comprise), affiché dès qu'un indice est choisi (taux fixe compris, comme le bail complet), fermé à l'arrivée, rouvert avec focus sur le champ fautif quand le contrôle refuse l'envoi, mêmes champs de `CreateLeaseInput` envoyés), à la facturation (paiement, SEPA), à la banque (opération, ventilation, facture fournisseur, nouveau compte), aux emprunts, au saisonnier, à la copropriété, aux relevés de gestion et relevés tiers, aux immeubles, lots et maintenances, aux charges (charge, catégories, bibliothèque, clés de répartition, comptes rendus), à la comptabilité (écritures, immobilisations, clôture), à l'import guidé par PDF, au capital social (sociétés, propriétaire, locataires), aux candidatures, à l'assistant et aux comparables DVF. Jamais `parseInt(e.target.value)` / `parseFloat(e.target.value)` dans un gestionnaire (garde-fou `src/lib/ui-guardrails.test.ts`).
- **Erreurs de formulaire (15/12/2026)** : le bloc d'erreur reçoit `useScrollToError(error)` (`src/hooks/use-scroll-to-error.ts`, défilement + focus, `role="alert"`, `tabIndex={-1}`) ; chaque `<Label>` est relié à son champ (`htmlFor`/`id`) ; le champ fautif porte `aria-invalid` (bordure rouge par `Input` / `NativeSelect`). Couleurs du bloc d'erreur : `bg-danger-soft border border-danger-border text-danger` (contraste AA en clair et en sombre, `theme-tokens.test.ts`), jamais `text-destructive` sur `bg-destructive/8` ou `/10` (≈ 3,8:1 en sombre ; appliqué aux pages `(auth)` et à la connexion du portail locataire le 15/12/2026).
- **Brouillon automatique des formulaires (décision du propriétaire, 15/12/2026)** : logique pure `src/lib/form-draft.ts` (clé `mygestia-draft:v1:<utilisateur>:<société>:<formulaire>`, expiration 30 jours purgée à chaque ouverture, champs sensibles retirés avant écriture par `stripSensitive` / `isSensitiveKey` — mots iban, bic, swift, rib, password, secret, token, card, carte, cvv…), hook `useFormDraft` + `useUnsavedChangesGuard` (`src/hooks/use-auto-save.ts`) et bandeau `DraftBanner` (« Reprendre le brouillon » / « Ignorer », `src/components/ui/draft-banner.tsx`). Écriture 800 ms après la dernière frappe (et à `pagehide`), rien n'est écrit tant qu'un brouillon trouvé n'est ni repris ni ignoré, `markSaved()` à l'enregistrement réussi (purge + levée de la garde). Garde de sortie : avertissement natif du navigateur à la fermeture/au rechargement, `useConfirm` sur un clic de lien interne (écoute en capture sur `document`). Tous les brouillons sont effacés à la déconnexion volontaire (menu du profil, pas à la déconnexion pour inactivité). Branché sur `/baux/nouveau/complet` (formulaire « bail-complet », étape comprise) et `/facturation/nouvelle` (« facture-ponctuelle » ; la présélection automatique d'un bail unique ne compte pas comme saisie). Tout nouveau formulaire long réutilise ce hook, jamais un `localStorage` maison.
- **Onglets de formulaire (décision du propriétaire, 15/12/2026)** : un long formulaire à enregistrement unique se découpe avec `FormTabList` / `FormTabPanel` (`src/components/ui/form-tabs.tsx` : rôles ARIA tablist/tab/tabpanel, flèches/Origine/Fin, panneaux toujours montés et masqués par `hidden` pour garder les champs non contrôlés dans le `FormData`, pastille rouge + texte lecteur d'écran sur l'onglet en erreur), jamais avec `Tabs` (qui démonte les panneaux inactifs). Premier usage : `/baux/[id]/modifier` — onglets Général, Durée et dates, Loyer, Indexation, Clauses, Gestion tiers ; rattachement champ → onglet dans `src/lib/lease-edit-tabs.ts` (`LEASE_EDIT_FIELD_TAB`, `tabsWithErrors`, `tabToOpen`, `sortErrorsByTab` ; le test vérifie que chaque `id` de la page y figure) ; formulaire en `noValidate` (la validation native ne sait pas ouvrir un onglet masqué), toutes les erreurs relevées à l'envoi, pastille sur chaque onglet fautif, premier onglet fautif ouvert ; un seul bouton « Enregistrer les modifications ».
- **Écran unique « Révisions » (décision du propriétaire, 15/12/2026)** : « Indices et révisions » (`/indices`) et « Révisions » (`/baux/revisions`) fusionnés dans `/baux/revisions`, onglets en adresse `?onglet=` (`src/lib/revisions-tabs.ts` : `REVISIONS_TABS`, `resolveRevisionsTab`, `revisionsHref`) — **Suivi des révisions** (défaut : tableau de suivi `IndexationTracker` avec filtres `?filtre=`, calendrier, analyse des écarts), **Historique** (`?onglet=historique&statut=…` ; un ancien lien `?statut=` ouvre cet onglet), **Indices INSEE** (`?onglet=indices` : valeurs, évolutions, prochaines parutions, historiques). Composants dans `baux/revisions/_components/`. Redirections **permanentes** de `/indices` (`LEGACY_REVISIONS_REDIRECTS`, branchées dans `next.config.ts`) : avec `filtre=` → suivi (filtre transmis), sinon → onglet Indices. Menu : une seule entrée « Révisions » (l'entrée « Indices INSEE » est retirée) ; liens du tableau de bord, de la fiche bail, du courriel quotidien et `revalidatePath` mis à jour.
- **Tableau de bord sur mobile (décision du propriétaire, 15/12/2026)** : dans `src/app/(app)/dashboard/page.tsx`, le bloc « Actions du jour » + « Échéances » précède les graphiques dans le code (ordre de lecture et de clavier du mobile) ; sur ordinateur, la grille `lg:grid-cols-3 lg:grid-rows-[auto_1fr]` replace les graphiques à gauche sur deux rangées (`lg:col-span-2 lg:row-span-2 lg:row-start-1`), actions/échéances en haut à droite (`lg:col-start-3 lg:row-start-1`) et le panneau de suivi dessous (`lg:row-start-2`) : disposition d'ordinateur inchangée.
- Responsive mobile-first obligatoire

### Navigation (top-nav uniquement)

L'application utilise **exclusivement la barre de navigation horizontale** (`top-nav.tsx`) — il n'y a pas de sidebar latérale gauche.

**Architecture de navigation :**
```
AppLayout (src/app/(app)/layout.tsx)
├── TopNav           → navigation horizontale principale (desktop)
├── Header           → barre supérieure (logo, recherche, profil, burger menu mobile)
│   └── MobileSidebar → tiroir latéral (mobile/tablette uniquement, déclenché par le burger menu)
├── SubscriptionBanner
├── Breadcrumb
└── Main content (pleine largeur, pas de marge gauche pour sidebar)
```

**Menu en 6 rubriques (décision du 14/12/2026)** — source unique `src/components/layout/navigation-config.ts` (`NAV_RUBRIQUES`, `getNavRubriques`, `findActiveNav`), lue par la barre horizontale et le tiroir mobile :
1. **Tableau de bord** — lien direct `/dashboard`.
2. **Patrimoine** — vue d'ensemble, immeubles, lots, propriétaires, sociétés, copropriété, saisonnier, évaluations IA.
3. **Locatif** — vue d'ensemble `/location`, mise en location, locataires, baux, import bail PDF, modèles de bail, révisions, indices INSEE, candidatures, tickets locataires, contacts.
4. **Finances** — vue d'ensemble `/finances`, facturation, relances, banque, factures fournisseurs, charges, emprunts.
5. **Comptabilité et rapports** — comptabilité, prévisionnel, cash-flow, rapports, décompte de gestion tiers (affiché seulement si un bail est sous gestion tiers : `requires: "thirdPartyManagement"`, calculé dans `(app)/layout.tsx`).
6. **Documents et réglages** — sous-titres Documents (documents, dataroom, courriers, preuves d'envoi, import données), Automatisation (assistant IA, workflows, API), Réglages (paramètres, facturation électronique, RGPD), Compte (profil, utilisateurs, abonnement), Administration (vue d'ensemble, supervision, journal d'audit, fusions), Aide.

**Composants actifs :**
- `src/components/layout/top-nav.tsx` — Barre horizontale (desktop) : Tableau de bord + 5 menus déroulants (un par rubrique, sous-titres en `DropdownMenuLabel`). La rubrique de la page courante porte `aria-current="true"`, l'entrée courante `aria-current="page"`. Contient `ProprietaireSwitcher` et `SocietySwitcher`.
- `src/components/layout/mobile-sidebar.tsx` — Tiroir mobile : mêmes rubriques, repliables (`aria-expanded`/`aria-controls`), celle de la page courante ouverte d'office ; les choix d'ouverture ne valent que pour la page affichée.
- `src/components/layout/header.tsx` — Logo, recherche globale, notifications, menu du profil (raccourcis vers compte, réglages et administration, aussi présents dans la rubrique 6), bouton burger mobile.

**Composant obsolète :**
- `src/components/layout/sidebar.tsx` — ⚠️ **NE PAS UTILISER**. Fichier conservé mais non importé dans aucun layout. Ne pas l'importer ni le rendre.

**Règles :**
- ❌ **JAMAIS** importer ou rendre `Sidebar` dans un layout
- ✅ **Toute nouvelle page se range dans une des 6 rubriques** : ajouter l'entrée dans `NAV_RUBRIQUES` (et son préfixe dans `roots` si elle a des sous-pages hors entrée) — jamais de 7ᵉ rubrique ni de lien codé en dur dans `top-nav.tsx` / `mobile-sidebar.tsx`. Une condition d'affichage passe par `requires` + `getNavRubriques`.
- ✅ Mettre à jour en même temps `navigation-config.test.ts` (liste des entrées), le guide de démarrage (`menuPath` dans `onboarding-wizard.tsx`) et les pages d'aide qui citent l'emplacement (forme « Rubrique › Entrée »).
- ✅ Le contenu principal occupe 100% de la largeur (pas de `lg:ml-[260px]` ni offset sidebar)

### Règles métier

- Un lot ne peut avoir qu'un seul bail actif à la fois
- Un bail résilié ne peut pas être réactivé (créer un nouveau bail)
- Un bail ne se résilie que par la sortie du locataire (`recordLeaseExit`) : jamais par un changement de statut (`updateLease` le refuse)
- Sortie datée dans le futur = sortie **programmée** (A77, 17/12/2026) : le bail reste « En cours » avec `exitDate`, le lot reste occupé, la génération continue (dernière période proratisée jusqu'à la sortie, périodes postérieures non facturées) ; la tâche `/api/cron/lease-alerts` résilie le jour de la sortie (`finalizeDueScheduledExits`, `src/lib/lease-exit-finalize.ts`), seulement pour les baux portant l'événement « Sortie du locataire »
- Les dates de bail utilisent le fuseau horaire `Europe/Paris`
- Les indices IRL sont mis à jour trimestriellement (source INSEE)
- Les avenants de bail sont dans `lease-amendment.ts` (séparé de `lease.ts`)
- Les paliers de loyer (`RentStep`) sont dans `lease.ts` : `createRentSteps()`, `updateRentStep()`, `deleteRentStep()`
- La gestion des tiers (sous-baux, mandats) est dans la sous-page `/baux/[id]/gestion-tiers`
- La société doit avoir un **SIRET** et un **email** pour émettre des factures électroniques (BT-30 + BT-34 EN 16931)

## Durées de conservation RGPD

```typescript
const RETENTION = {
  LOCATAIRE_ACTIF: null,          // Conservation illimitée
  LOCATAIRE_ARCHIVE: 5 * YEAR,    // 5 ans après fin de bail
  DOCUMENT_IDENTITE: 3 * YEAR,    // 3 ans après fin de relation
  DONNEE_BANCAIRE: 10 * YEAR,     // Obligation légale comptable
  AUDIT_LOG: 1 * YEAR,
  CONSENTEMENT: 3 * YEAR,         // 3 ans après révocation
}
```
