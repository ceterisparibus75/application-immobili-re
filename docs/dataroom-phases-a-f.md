# MyGestia · phases A à F

| Phase | Parcours à vérifier | Limite ou condition |
| --- | --- | --- |
| [A · Supervision](dataroom-supervision.md) | Depuis la dataroom, consulter l’état du scanner, la purge et les contrôles des preuves. | Le contrôle des archives ZIP locales reste manuel. |
| [B · Transferts](dataroom-lot-13.md) | Inviter un déposant par e-mail, vérifier le code et attendre l’analyse avant import dans la GED. | Pilote à 2 Go par envoi. Import GED jusqu’à 50 Mio par fichier. |
| [C · Acquéreurs](dataroom-commercial.md) | Comparer les offres, vérifier les relances et retrouver les invitations déjà vérifiées. | Le score reflète l’activité observée. Chaque accès conserve ses propres droits. |
| [D · Contrôles immobiliers](dataroom-diligence.md) | Examiner les pièces manquantes, les écarts et les propositions de classement. | Validation humaine du classement. L’assistant invité exige l’activation par société et par dataroom. |
| [E · Signatures](centre-signatures.md) | Filtrer les demandes par mois et statut, comparer les vues avec et sans accès aux baux. | Budgets indicatifs. Seul DocuSign dispose d’un adaptateur de liaison, sans envoi depuis le compte lié. |
| [F · Site](dataroom-solutions.md) | Essayer la démonstration et le simulateur sur `/pricing/solutions`, puis contrôler la demande de devis. | Aucune souscription autonome ni facturation par le simulateur. |

## Ordre de livraison

1. Vérifier la sauvegarde et appliquer dans l’ordre les migrations `20261227010000_dataroom_health`, `20261227020000_transfer_collection` et `20261227050000_signature_workspace`. Les scripts SQL correspondants sont une alternative. Régénérer le client Prisma.
2. Livrer le serveur et le [scanner dédié](../ops/transfers/README.md) depuis la même révision. Contrôler les signaux du scanner et de la tâche horaire, puis vérifier la sonde et la réception des alertes GitHub.
3. En préproduction, tester la collecte avec une boîte de recette, le refus avant analyse, le dépôt autorisé, l’import GED, la révocation et l’expiration. Vérifier les droits entre sociétés. Tester les citations avec le fournisseur IA activé sur un dossier fictif.
4. Vérifier séparément le retour OAuth en Sandbox. Conserver les circuits de signature existants. Valider les conditions commerciales avant tout nouvel usage payant, changement de plafond ou publication de tarifs.

Les essais locaux avec données fictives couvrent les composants, les requêtes PostgreSQL et les parcours d’affichage. Les appels externes simulés ne valident ni la délivrabilité des courriels ni les droits contractuels du compte DocuSign.

## Repères pour le gestionnaire

- **Supervision** — Actualiser les contrôles relit les derniers signaux sans relancer la maintenance. Pour une preuve invalide, le raccourci ouvre les accords à vérifier du mois courant. Choisir le mois de création pour les demandes antérieures.
- **Collecte** — Le calcul avant dépôt tient compte des places déjà réservées et des fichiers confirmés. Un dépôt interrompu de même chemin et taille reprend sa réservation. Le serveur vérifie aussi le format, la version et les droits. Retirer un fichier de la sélection locale ne supprime aucun dépôt existant.
- **Suivi des acquéreurs** — La recherche par adresse ou groupe se combine avec le filtre d’activité et le tri. Les indicateurs restent ceux de toutes les invitations actives chargées. Le changement de filtre ferme la saisie de relance et ne déclenche aucun envoi.
- **Contrôle immobilier** — Copier la liste des pièces à demander reprend les rubriques et les intitulés obligatoires sans candidat valide. Une pièce échue entraîne une demande de version à jour. Relire le contenu du presse-papiers avant transmission.
- **Signatures** — Le filtre de circuit distingue les documents DocuSign, les accords DocuSign et les accords par code. Le journal conserve les deux filtres en changeant de page. Les compteurs du mois restent limités aux dossiers accessibles.
- **Site** — Une estimation peut être copiée ou réinitialisée. Les coûts unitaires saisis restent locaux et apparaissent dans la copie. Si un coût manque pour un volume demandé, la copie le signale. La demande de devis ne transmet pas ces tarifs hypothétiques.
