# Dataroom MyGestia

## Offres

| Abonnement MyGestia | Dataroom incluse | Fonctions distinctives |
|---|---|---|
| Starter | Pro | Dossiers, groupes, invitations, échanges, rapports |
| Pro | Business | Signature par code, option DocuSign, lecture protégée, droits avancés et pilotage |
| Enterprise | Enterprise | Personnalisation, audit assisté, dossier investisseur et propositions |

Les prix et identifiants Stripe restent inchangés. Le plan de la société détermine les droits. Les règles de confidentialité déjà publiées continuent à s’appliquer après un changement d’offre. Vérifier les écrans d’accueil, de tarifs et d’aide ensemble à chaque évolution de la grille. La signature des baux reste distincte.

## Parcours et périmètre

1. [Signatures](dataroom-signature.md). Préparer un modèle, choisir les groupes et contresignataires. Vérifier la réception des preuves avant toute ouverture. Le raccordement utilise le compte DocuSign de la plateforme.
2. [Lecture protégée](dataroom-vision.md). Contrôler le rendu des masques sur chaque page. Les captures d’écran demeurent possibles. Les originaux restent dans la GED.
3. [Publication et droits](dataroom-vision.md). Vérifier groupe, étape, invitation, version et droit effectif avant diffusion.
4. [Organisation](dataroom-vision.md). Import de dossiers et sélection de pièces issues des connexions GED. Une seule version publiée par pièce. Pas de connecteur SharePoint autonome.
5. Pilotage. Créer une action sur une pièce, renseigner un responsable et une échéance, puis marquer la tâche terminée. Les notes personnelles et favoris sont associés à l’invitation. Ne jamais partager une invitation entre plusieurs personnes. Le rapport porte sur les 500 dernières invitations. Le temps actif est une estimation sur la pièce sélectionnée, avec activation du suivi et accord du visiteur. Il ne prouve pas une lecture.
6. [Préparation immobilière](dataroom-invest.md). Actualiser les indicateurs à l’ouverture ou à la demande. Les suggestions de pièces nécessitent une validation avant publication.
7. [Audit vendeur](dataroom-invest.md) sur inventaire. Côté invité, activer explicitement les questions assistées. L’invité choisit jusqu’à quatre PDF de 5 Mo chacun, téléchargeables sans masque ni filigrane. Le texte extrait peut contenir des données personnelles. Contrôler les sources avant activation et vérifier les réponses. Pas de recherche vectorielle sur tout le fonds.
8. [Investisseur](dataroom-invest.md). Relire la synthèse, produire le PDF, choisir les destinataires et publier. Les hypothèses de simulation sont personnelles.
9. [Offres et financement](dataroom-invest.md). Comparer les indications reçues. Aucun engagement signé ni contrôle externe des garanties.
10. Clôture. Réservée aux gestionnaires en écriture. L’archive propriétaire contient les originaux internes, dont les pièces masquées hors documents bancaires, les justificatifs, les échanges, les journaux et un inventaire des versions. Ne jamais l’envoyer à un tiers. Pour un acquéreur ou un notaire, sélectionner une invitation active déjà ouverte. Les règles de signature et de diffusion s’appliquent. Les pièces protégées par masque, lecture seule ou filigrane sont exclues. Le notaire ne reçoit que la sélection autorisée. Le ZIP est produit localement avec bordereau, date UTC et empreintes SHA-256, sans horodatage tiers. Limites de 500 pièces, 80 Mo et 10 000 lignes par journal. Une copie exportée ne peut plus être révoquée.
11. Présentation. Régler la couverture, l’introduction, le contact et la langue initiale. Ces informations peuvent être visibles avant authentification. Le français et l’anglais couvrent l’accueil et une partie de l’interface. Les actes conservent leur texte original. Aucun domaine personnalisé.
12. [Démo et recette](dataroom-recette.md). Séparer simulation locale, recette avec prestataires et production.

## Mise en service

Appliquer la migration additive 20261226210000_dataroom_plus après les migrations d’invitations et de signature. Les cinq nouvelles tables ont la protection par ligne activée. Régénérer Prisma, tester la lecture des anciennes salles et les accès par niveau avant de publier le site. Valider DocuSign en sandbox, y compris les refus et les retours du fournisseur. En cas de retour arrière, suspendre les partages sous règles avancées avant tout retour à une version ignorant ces règles. Conserver les preuves.

[L’envoi de gros fichiers](dataroom-lot-13.md) est disponible sous condition d’activation du stockage et de l’antivirus.

## Évolutions A à F

Consulter le [guide de livraison et de recette](dataroom-phases-a-f.md) pour les écrans, les conditions d’activation et les limites de chaque phase.
