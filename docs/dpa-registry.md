# Registre des DPA / Accords de sous-traitance

**Revue documentaire du 21 décembre 2026** · Pilote DPO, appui DSI. Vérifier avant activation, à chaque changement et au moins annuellement.

Qualifier le rôle de MyGestia par flux. Pour les données que les clients lui confient en sous-traitance, contrôler l'autorisation, les garanties et les obligations en chaîne. Voir [article 28 du RGPD](https://www.cnil.fr/fr/reglement-europeen-protection-donnees/chapitre4). Les mentions historiques ci-dessous restent à corroborer par les preuves contractuelles et techniques.

## Contrôle à reproduire en production

Exécuter `node scripts/revue-prestataires.mjs` dans le contexte cible sans exporter ses secrets. Le script ne lit que la présence de paramètres connus. Vérifier également les configurations par société, les fonctions activées et les flux réels. Une variable absente ne démontre pas l'inactivité.

Relevé de développement du 20/12/2026 — indices pour Supabase, Resend, Sentry, Upstash, Anthropic, Google AI, Braintrust, Zendesk, PISTE et la PA B2B. Aucun statut de production déduit.

Pour chaque ligne, conserver dans le dossier privé du DPO la date, le responsable, le rôle, les clients concernés, les catégories de données, la région et les transferts, la durée de conservation, la référence de l'accord applicable, la preuve de configuration, la concordance avec /dpa et la décision signée (actif validé, inactif vérifié ou en attente avec échéance). Suspendre les nouvelles activations non documentées.

## Écarts à arbitrer sous sept jours

- **Resend** — /dpa indique les États-Unis, le registre mentionne l’UE. Distinguer stockage, traitement et transferts. Obtenir les réglages et contrats applicables avant de corriger les deux supports.
- **Vercel** — contrôler séparément fonctions, journaux, cache et support. Le choix de Dublin pour les fonctions ne suffit pas à valider tous les flux.
- **Anthropic** — aucune occurrence littérale de `user_id` dans les 18 fichiers applicatifs instanciant le client à la révision 2e0b6c5a. Contrôler aussi les requêtes construites dynamiquement et le contenu des documents sur des données fictives. Vérifier la rétention contractuelle.
- **Couverture publique** — rapprocher les sept entrées de /dpa de la liste complète, notamment assistance, banque, signature, facturation et IA optionnelle. Qualifier les rôles avant publication.

## Légende

| Statut | Description |
|---|---|
| ✅ Signé | DPA bilatéral signé et archivé |
| 🟡 En cours | Demande envoyée / négociation en cours |
| 🟠 DPA standard accepté | Acceptation des CGU du fournisseur (qui incluent un DPA standard) — pas de signature bilatérale séparée. Acceptable si le DPA standard couvre nos besoins. |
| ❌ Manquant | À traiter avant commercialisation |

## Sous-traitants ultérieurs

| Sous-traitant | Catégorie | Localisation | URL DPA officiel | Statut | Action |
|---|---|---|---|---|---|
| **Supabase** | Hébergement PostgreSQL + Storage | UE (Irlande, eu-west-1) | https://supabase.com/legal/dpa | 🟠 DPA standard | Vérifier que le DPA standard couvre Pro plan + Storage |
| **Vercel** | Hébergement Next.js + CDN | Fonctions en UE (Dublin, `dub1`, depuis le 15/12/2026) ; CDN mondial pour les fichiers statiques | https://vercel.com/legal/dpa | 🟠 DPA standard | Vérifier couverture et résidence par flux. |
| **Stripe** | Paiements + Billing | UE + US (transferts CCT) | https://stripe.com/legal/dpa | 🟠 DPA standard | Auto-accepté lors de l'activation du compte Stripe |
| **Resend** | Envoi d'emails transactionnels | UE (stockage des événements) | https://resend.com/legal/dpa | ❌ À demander | Contacter support@resend.com pour DPA bilatéral signé |
| **Sentry** | Monitoring d'erreurs | UE (stockage des événements) | https://sentry.io/legal/dpa/ | 🟠 DPA standard | Vérifier les traitements annexes et la rétention |
| **Anthropic** | IA (Claude API) | US uniquement | https://www.anthropic.com/legal/commercial-terms | 🟠 DPA standard | API Terms inclut DPA. Vérifier l'opt-out training est actif (par défaut OUI pour API commerciale). Activer "Zero Data Retention" si éligible (Enterprise tier). |
| **GoCardless** (optionnel) | SEPA + Open Banking | UE | https://gocardless.com/legal/dpa/ | ❌ À signer si activé | Uniquement si le client active GoCardless |
| **Powens** (optionnel) | Open Banking | UE | https://www.powens.com/legal/ | ❌ À signer si activé | Uniquement si le client active Powens |
| **Qonto** (optionnel) | Connexion bancaire directe (src/lib/qonto.ts) | À vérifier | À obtenir | À qualifier | Contrôler la relation contractuelle et les flux |
| **Upstash** | Cache et limitation de débit | Londres, Royaume-Uni (AWS eu-west-2, région principale) | À obtenir | À vérifier | Vérifier la rétention et les traitements annexes |
| **Zendesk** | Assistance, widget | À vérifier | À obtenir | À qualifier | Vérifier activation, données et information publique |
| **Braintrust** | Paramètres déclarés dans src/lib/env.ts | À vérifier | À obtenir si actif | À qualifier | Confirmer usage réel avant qualification |
| **DocuSign** (ENTERPRISE) | Signature électronique | US (transferts CCT) | https://www.docusign.com/trust/agreements | ❌ À signer | Uniquement plan ENTERPRISE — DPA bilatéral nécessaire |
| **OpenAI** (optionnel fallback) | IA fallback | US | https://openai.com/policies/data-processing-addendum | ❌ À signer si activé | Uniquement si `OPENAI_API_KEY` configuré |
| **Google AI** (optionnel fallback) | IA fallback (Gemini) | US | https://cloud.google.com/terms/data-processing-addendum | ❌ À signer si activé | Uniquement si `GOOGLE_AI_API_KEY` configuré |
| **Mistral AI** (optionnel) | IA fallback | UE | https://mistral.ai/terms/ | ❌ À signer si activé | Uniquement si `MISTRAL_API_KEY` configuré |
| **INSEE** | Indices IRL/ILC/ILAT/ICC | UE (API publique) | https://api.insee.fr/catalogue/ | 🟠 N/A | API publique sans données personnelles |
| **PISTE / Chorus Pro** | Facturation B2G | UE (État français) | https://piste.gouv.fr/ | 🟠 N/A | Service public de l'État — pas de DPA bilatéral nécessaire |
| **PA B2B (SUPER PDP)** | Facturation B2B 2026 | UE | À définir | ❌ En cours | Contrat partenaire à signer avant production réelle |

## Actions prioritaires avant commercialisation publique

### Critique (P0) — bloquant go-live

- [ ] **Resend** : demander DPA bilatéral signé (le standard suffit si vraiment urgent, mais préférer signé)
- [ ] **Vercel** : vérifier les options disponibles et documenter les régions effectives par flux
- [x] **Supabase** : projet `ziehiuvtskzategrhqgs` en région UE `eu-west-1` (Irlande) — vérifié le 15/12/2026
- [ ] **Anthropic** : vérifier que `metadata.user_id` n'est pas envoyé (RGPD minimisation). Activer ZDR si éligible.

### Haut (P1) — à faire dans le mois post-launch

- [x] **Sentry** – région UE confirmée le 21/12/2026 dans Data Storage Region et organisation rapprochée du DSN de production.
- [x] **Upstash Redis** – région principale Londres confirmée le 21/12/2026 dans Manage Regions et hôte rapproché de la production. Aucune autre région de lecture affichée lors du contrôle.
- [ ] **Stripe** : confirmer compte Stripe en mode test/live propre, DPA standard accepté
- [ ] Archiver les DPA dans `dpa-archive/` (dossier privé) avec date de signature

### Conditionnel — à signer uniquement si activé pour un client

- [ ] **DocuSign** (plan ENTERPRISE)
- [ ] **GoCardless / Powens** (si Open Banking activé)
- [ ] **OpenAI / Google AI / Mistral** (si fallback IA activé)
- [ ] **PA B2B (SUPER PDP)** — contrat partenaire SC (Solution Compatible) à signer avant que l'e-invoicing puisse passer en prod réelle

## Process de mise à jour

1. À chaque ajout d'un nouveau sous-traitant : compléter ce registre + la page publique `/dpa`
2. Respecter les conditions d’autorisation et le préavis contractuel de 30 jours prévu au §7 du DPA public pour toute modification de la liste. Documenter les éventuelles objections.
3. Réviser ce fichier tous les 12 mois ou à chaque renouvellement de contrat sous-traitant

## Lien public

La version client-facing (pour information des Responsables de traitement
qui sont nos clients) est publiée sur **https://app.mygestia.immo/dpa** —
[src/app/dpa/page.tsx](../src/app/dpa/page.tsx).

## Flux de données vers l'IA — revue de sécurité du 20/12/2026

Constat 7 de la revue : des données confidentielles partent vers Anthropic (et OpenAI pour l'évaluation, s'il est activé). Inventaire vérifié dans le code :

| Fonction | Déclenchement | Données transmises |
|---|---|---|
| Lecture des documents déposés (`document-ai.ts`) | **Automatique, toutes offres** | Contenu du document (peut contenir noms, adresses, IBAN) |
| Relevés bancaires PDF (`pdf-bank-parser.ts`) | Import par l'utilisateur | Relevé complet : opérations, libellés, IBAN |
| Factures fournisseurs (`supplier-invoice-ai.ts`) | Dépôt / courriel entrant | Facture complète, IBAN du fournisseur compris |
| Comptes rendus d'agence, baux PDF, import IA | Action de l'utilisateur | Contenu du document |
| Assistant (`ai-chat-context.ts`) | Action de l'utilisateur | Noms des locataires, montants dus, immeubles (ni IBAN, ni courriel, ni téléphone) |
| Prédiction des impayés (`ai-prediction.ts`) | Action de l'utilisateur | Historique de paiement **pseudonymisé** depuis le 20/12/2026 (ni nom, ni lot) |
| Évaluation patrimoniale (`valuation/ai-service.ts`) | Action de l'utilisateur ; « Réévaluer tous les biens » (super-administrateur) passe aussi par `consumeAiQuota` depuis le 20/12/2026 | Immeuble, lots, baux (loyers, dates ; raison sociale d'un locataire personne morale, jamais le nom d'une personne physique — `getTenantLabelForAi`), charges, travaux, emprunts, marché ; OpenAI en complément si `OPENAI_API_KEY` |

Textes publics corrigés le 20/12/2026 (`/politique-confidentialite` §7, `/dpa` §7 et §13) : ils annonçaient des fonctions « réservées au plan Enterprise », alors que la lecture des documents est automatique pour toutes les offres ; le réglage de désactivation promis existe depuis le 20/12/2026 (Paramètres › Intelligence artificielle, `Society.aiEnabled`) ; Gemini y était cité alors qu'aucun code ne l'appelle ; OpenAI ajouté à la liste des sous-traitants ultérieurs.

À faire hors code (responsable : titulaire du compte) :
- [ ] Accepter le DPA d'Anthropic (Commercial Terms) au nom de MTG HOLDING et en conserver la preuve ; demander la Zero Data Retention si éligible.
- [ ] Signer le DPA d'OpenAI si `OPENAI_API_KEY` est configuré en production, sinon retirer la clé.
- [ ] Prévenir les clients de l'ajout d'OpenAI à la liste des sous-traitants (engagement de 30 jours du `/dpa` §7).
- [ ] Vérifier l'existence de l'analyse d'impact (AIPD) annoncée au `/dpa` §13, ou retirer la phrase.
- [x] Réglage par société pour désactiver toute l'IA (décision du 20/12/2026, `Society.aiEnabled`, contrôlé dans `consumeAiQuota`).

### Dataroom

Les invitations et événements rattachés au dossier conservent l’adresse, le groupe, les échéances, les dates de consultation, de révocation et d’acceptation, ainsi que les demandes par pièce. Les questions peuvent inclure des notes internes. Les dépôts restent dans la GED après retrait de la salle. L’assistant documentaire utilise le fournisseur IA de la GED pour une pièce ou pour un inventaire comprenant les résumés et tags internes. Voir [le périmètre des traitements](dataroom.md).

Quand la signature est exigée, MyGestia conserve également le nom déclaré, l’adresse vérifiée, le texte exact, les références du dossier et de l’invitation, la date UTC et le sceau serveur. Le code de signature ne figure pas dans la preuve. La suppression de la société entraîne celle des preuves.

### Suivi ponctuel de courrier
La boîte Gandi existante est consultée par IMAP TLS en lecture seule. Les adresses, objets, dates, références et indicateurs automatiques des messages récents sont comparés en mémoire sur le serveur sans importer les corps ou pièces jointes. Le plan et le mot de passe dédié sont dans Vault. Le journal conserve la décision et la preuve de livraison suit le circuit Resend habituel. Vérifier la clôture du plan et la révocation de cet accès dédié.

## Journal et recherche locale · 26 décembre 2026

Le journal d’audit sert à retracer les opérations de gestion. Le champ `details` et les exports CSV peuvent contenir en clair des identifiants, noms et adresses de courriel. Réserver la consultation du journal de la société et son export aux administrateurs habilités. La conservation applicative prévue est d’un an. Les copies exportées échappent à la purge automatique. Restreindre leur accès et les supprimer à la fin du besoin.

La recherche globale garde sur le poste un historique qui peut identifier les locataires. La déconnexion explicite efface cette trace locale. Sur un poste partagé, se déconnecter avant de fermer le navigateur et, si nécessaire, effacer les données du site.

### Envois papier
MySendingBox reçoit les adresses, le PDF et les références du pli. Vérifier le DPA, la conservation et les sous-traitants avant activation. Stripe Checkout et Tax reçoivent le prix, le mode, la référence technique et les données de facturation du payeur. Voir [courrier postal](courrier-postal.md).
