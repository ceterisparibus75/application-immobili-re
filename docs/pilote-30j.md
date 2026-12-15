# Guide du pilote — 30 jours, cycle complet

**Objectif** : valider mygestia en conditions réelles sur un cycle locatif complet avant ouverture commerciale publique.

## Profil pilote recherché

Pilote de **janvier 2027** (décisions du propriétaire du 15/12/2026) : **3 à 5 pilotes au total**, en deux groupes (détail : « Recrutement et campagne » ci-dessous).

- **Groupe prioritaire — grands patrimoines multi-sociétés** (offre Enterprise) : plusieurs sociétés (SCI, SARL, SAS, holdings, entités dédiées), consolidation au niveau du propriétaire.
- **Second groupe — SCI de 3 à 20 lots** (offre Pro gratuite pendant le pilote, décision du 15/12/2026 ; libre choix de l'offre ensuite).
- Idéalement un mix bail commercial + bail habitation pour couvrir les deux régimes
- Si possible **1 démembrement** déjà en place (test L1-L4)
- Au moins **1 compte bancaire** connecté (Qonto, Powens ou GoCardless) — les deux groupes (offres Enterprise et Pro, qui comprennent connexion bancaire, rapprochement automatique et relances)
- Engagement à utiliser mygestia **comme outil principal** sur 30j (pas en parallèle d'un autre)

## Critères de go (à valider sur le pilote)

- [ ] **Aucun bug bloquant** rapporté sur les fonctions critiques
- [ ] **100 % des loyers** émis et envoyés via mygestia (pas de double-saisie ailleurs)
- [ ] **Rapprochement bancaire** automatique > 80 % de taux de match
- [ ] **Génération PDF** OK pour : facture, quittance, relevé de gestion, 2044
- [ ] **0 perte de données** sur les 30 jours
- [ ] **Sentry** : pas d'erreur critique non triagée
- [ ] **Temps de réponse** < 2s sur le dashboard, < 5s sur la génération PDF

## Critères de no-go

- [ ] Bug bloquant non corrigé en < 48h sur un flux critique
- [ ] Perte de données utilisateur
- [ ] Faille sécurité découverte
- [ ] Indisponibilité prod > 1h cumulée sur 30j

## Cycle attendu sur 30 jours

### J0 → J7 — Setup

| Jour | Action | Validation |
|---|---|---|
| J0 | Création société + profil propriétaire + RIB + société.email/SIRET | Profil complet, prêt à émettre facture |
| J1-J3 | Import patrimoine : immeubles, lots, démembrements éventuels | `getLotOwnerships` retourne données cohérentes par lot |
| J3-J5 | Import baux actifs + locataires + dépôts de garantie | `getActiveLeaseWhere(today)` retourne les baux importés |
| J5-J7 | Connexion bancaire (Qonto/Powens) + import 3 derniers mois | `BankTransaction` peuplé, suggestions auto-rapprochement OK |

### J7 → J20 — Cycle locatif courant

| Jour | Action | Validation |
|---|---|---|
| J7 | Génération brouillons facture du mois | `generateInvoiceDrafts` produit 1 brouillon par bail actif |
| J8 | Validation et envoi des factures (email) | `sentAt` rempli, `EmailDeliveryProof.status = DELIVERED` côté Resend |
| J10-J15 | Encaissement des paiements (virements arrivent sur la banque) | Rapprochement auto déclenché, suggestion >80% pour les loyers réguliers |
| J12-J17 | **Cas Meuth** : tester la ventilation 1 virement → N factures sur 1 cas réel | `reconcileTransactionWithAllocations` crée N paiements + maj statut factures |
| J15-J20 | Génération quittances pour les factures soldées | PDF OK, audit log présent |
| J18-J20 | Génération relevé de gestion mensuel | PDF complet : revenus encaissés, charges, solde, démembrement si applicable |

### J20 → J30 — Cas particuliers + sortie

| Jour | Action | Validation |
|---|---|---|
| J20 | Test relance niveau 1 sur factures impayées | `sendReminderEmail` exécuté, audit `RELANCE_N1` créé |
| J22 | Test création avenant bail (loyer ou durée) | `LeaseAmendment` + `Document` liés, PDF généré |
| J24 | Test démembrement : ajouter une part US/NP sur 1 lot existant | `LotOwnership` créé, `LotFiscalSummaryCard` affiche la ventilation correcte |
| J25 | Test rapport "Rentabilité par lot" + "Situation locative" + "Suivi mensuel" | PDFs cohérents, totaux exacts vs banque |
| J27 | Génération 2044 (déclaration revenus fonciers) | `buildLotFiscalSummary` produit les bonnes lignes 211 (recettes) et déductibles |
| J28-J30 | Audit final : Sentry, comptes Stripe (si checkout testé), logs DB | 0 erreur HIGH, données cohérentes |

## KPIs à tracer (à reporter chaque semaine)

| KPI | Cible | Mesure |
|---|---|---|
| Bugs P0 ouverts | 0 | Sentry + reports user |
| Bugs P1 ouverts | < 3 | Sentry + reports user |
| Temps moyen de chargement dashboard | < 2 s | Vercel Analytics |
| Taux rapprochement bancaire auto | > 80 % | `bankReconciliation.create` / `bankTransaction.count` |
| Factures émises via mygestia | 100 % | `invoice.count(invoiceType: APPEL_LOYER, monthly)` |
| Erreurs Sentry HIGH non triagées | 0 | Sentry dashboard |
| Disponibilité prod (uptime) | > 99,5 % | Vercel + monitoring externe |

## Reporting hebdomadaire

Tous les vendredis, exporter :

1. **Liste des bugs** rencontrés (P0/P1/P2) avec statut
2. **Liste des features manquantes** identifiées
3. **Capture des temps de réponse** (dashboard, génération PDF)
4. **Taux de match bancaire** de la semaine
5. **Captures écran** des écrans de référence (factures, relevés, 2044)

## Décision go/no-go — J30

- ✅ **Go** : tous critères de go validés, < 3 P1 ouverts, 0 P0
- 🟡 **Go conditionnel** : 1-2 P1 ouverts mais workaround acceptable + plan de fix < 7j
- ❌ **No-go** : 1 critère no-go déclenché → prolonger pilote +30j après corrections

## Recrutement et campagne

Décisions du propriétaire du 15/12/2026 pour le pilote de janvier 2027 (deux mini-sites de décisions le même jour).

### Deux groupes

| Groupe | Cible | Offre testée | Page d'arrivée | Objet du courriel reçu |
|---|---|---|---|---|
| **Prioritaire** | Grands patrimoines multi-sociétés | Enterprise (199 € HT/mois) | `https://www.mygestia.immo/pilote` | « Candidature pilote — Entreprise (offre Enterprise) · <nom> » |
| Second | SCI de 3 à 20 lots | Pro (79 € HT/mois) | `https://www.mygestia.immo/pilote/sci` | « Candidature pilote — SCI (offre Pro) · <nom> » |

3 à 5 pilotes au total, France entière, **gratuits pendant le pilote**. Groupe SCI : **offre Pro gratuite pendant le pilote**, puis **libre choix de l'offre** (Starter, Pro…) à l'issue ; l'offre gratuite de chaque groupe est lue dans `OFFRE_PILOTE` (`src/lib/pilote.ts`, nom, prix et limites tirés de `plans`). Argument principal des annonces : **le gain de temps**.

### Pages d'arrivée

- Une page par groupe, dans le gabarit `<SiteVitrine>` : composant `src/components/landing/pilote-page.tsx`, textes dans `PILOTE_CONTENU` (`src/lib/pilote.ts`), routes `src/app/pilote/page.tsx` et `src/app/pilote/sci/page.tsx`.
- Chaque page reprend le message de son annonce : pilote gratuit, gain de temps, ce que le pilote obtient, ce qu'on lui demande, déroulé des 30 jours (limité aux fonctions de l'offre du groupe ; groupe SCI en Pro : connexion bancaire, rapprochement automatique et relances compris).
- Pages de campagne : **noindex**, absentes du sitemap et de `llms.txt`, publiques en chemin exact dans `src/lib/public-routes.ts` (`/pilote`, `/pilote/sci` ; aucun préfixe).

### Formulaire de candidature

- Champs : nom, courriel, téléphone (facultatif), nombre de sociétés, nombre de lots, outil actuel (tableur, autre logiciel, rien), message libre (facultatif), consentement explicite au traitement de la candidature (lien vers la politique de confidentialité).
- Validation zod `candidaturePiloteSchema` (`src/lib/pilote.ts`) ; action serveur `envoyerCandidaturePilote` (`src/app/pilote/actions.ts`).
- Même circuit que le formulaire de contact (`src/lib/formulaire-public.ts`) : champ piège, limite de 5 envois par 5 minutes et par adresse IP (compteur `pilote:<ip>`), envoi par Resend au **même destinataire que le contact** (`EMAIL_CONTACT`, sinon `EMAIL_FROM`, sinon `contact@mygestia.immo`), réponse directe au candidat (`replyTo`), courriel HTML + texte avec un champ par ligne.
- Confirmation à l'écran après envoi (« Candidature bien reçue ») ; message d'erreur clair en cas d'échec (validation, limite d'envoi, refus de Resend), valeurs saisies conservées.

### Mesure des annonces (UTM)

- Les annonces pointent vers la page de leur groupe avec `utm_source`, `utm_campaign` et `utm_term` (ex. `https://www.mygestia.immo/pilote?utm_source=google&utm_campaign=pilote-2027-entreprise&utm_term=fonciere`). `utm_medium` peut figurer dans l'adresse mais n'est pas repris dans le courriel.
- Ces trois paramètres sont lus par la page (`lireUtm`), transmis en champs cachés et repris dans le courriel de candidature (lignes « Source », « Campagne », « Terme ») : coût par candidature = dépense de la campagne ÷ candidatures reçues portant cette campagne.

### Budget Google Ads

- **300 € au total** : **150 € par groupe** pendant les **deux premières semaines** de campagne.
- Ensuite, le **reliquat** va au groupe dont le **coût par candidature est le plus bas** (dépense ÷ candidatures reçues portant la campagne du groupe, calcul par les UTM ci-dessus).

### LinkedIn

- **2 à 3 publications sur le profil personnel du dirigeant** en janvier 2027 ; **ni page entreprise ni annonces LinkedIn**.
- Liens : `https://www.mygestia.immo/pilote?utm_source=linkedin&utm_medium=social&utm_campaign=pilote-2027-entreprise` et `https://www.mygestia.immo/pilote/sci?utm_source=linkedin&utm_medium=social&utm_campaign=pilote-2027-sci`.

### Engagement demandé au pilote

- Utiliser MyGestia comme outil principal pendant les 30 jours.
- **Trois points d'étape de 30 minutes : J+7, J+15 et J+30** (ils alimentent le reporting hebdomadaire et la décision go/no-go).
- **Un témoignage public s'il est satisfait** ; aucun nom publié sans **accord écrit préalable**.

### Après le pilote

- **– 30 % sur l'abonnement pendant 12 mois à l'issue du pilote** (décision du 15/12/2026, remplace « tarif préférentiel garanti ») : texte unique `REMISE_APRES_PILOTE` / `REMISE_APRES_PILOTE_COURTE` (`src/lib/pilote.ts`) ; c'est le seul pourcentage autorisé dans les textes du pilote (`src/lib/pilote.test.ts` refuse tout autre). Groupe SCI : la remise s'applique à l'offre choisie librement (Starter, Pro…).
- Mise en œuvre de la gratuité et de la remise : aucun écran d'administration ne fixe l'offre d'une société ; le paiement Stripe accepte les codes promotionnels (`allow_promotion_codes`, `src/lib/stripe.ts`). Créer dans Stripe un coupon de – 100 % pour la durée du pilote (offre Pro ou Enterprise) puis un coupon de – 30 % « répété 12 mois », et remettre au pilote le code promotionnel correspondant.
- **Coupons créés le 15/12/2026** (compte Stripe « MTG HOLDING », mode production, métadonnée `campagne: pilote-2027`, limités aux produits MyGestia Pro et Enterprise — jamais Starter) :
  - `PILOTE2027` → coupon `ETXIrCyK` « Pilote 2027 – 1 mois offert » : – 100 %, 1 mois (la première facture mensuelle, soit les 30 jours du pilote) ;
  - `PILOTE2027-30` → coupon `Uj3H3ujR` « Pilote 2027 – 30 % pendant 12 mois » : – 30 %, 12 mois, à saisir à la fin du pilote.
  - Ni date d'expiration ni plafond d'utilisations à la création : codes utilisables par tout client qui les connaît. Ne les remettre qu'aux pilotes retenus ; fixer un plafond (5) ou rattacher un code à chaque client dans Stripe si un code circule.

### Conservation des candidatures

- **3 ans à compter du dernier contact** (règle CNIL pour les prospects), puis suppression ; finalité « Candidatures au programme pilote » décrite dans la politique de confidentialité (`src/app/politique-confidentialite/page.tsx`, section 9).

