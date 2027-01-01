# Facturation · Lire et contrôler le nouveau Factur-X

Candidat local uniquement, sur la copie de 52e078b3. Les commandes de revue restent celles du [guide des mentions](facturx-mentions-revue.md). Ne pas transmettre les exemples et ne pas réémettre les anciennes pièces.

## Depuis la fiche de facture

1. Vérifier la société, le destinataire, les lignes, les dates, les montants, la TVA et le justificatif applicable. Confirmer les cas ambigus au niveau de la pièce avec le droit d’écriture existant. Ne pas traiter un numéro d’identification comme une preuve du régime.
2. Choisir le téléchargement Factur-X. Sur le fichier hybride, lire le net de la facture à son émission. Le compte locataire ordinaire reste le point de consultation du solde courant et des versements ultérieurs. Le téléchargement ne commande aucun envoi.
3. En cas d’écart, retrouver les données sources et faire examiner le dossier. Le programme ne rectifie pas les montants et ne complète pas une identité absente. La commande de soumission distincte utilise le XML CII avec les quantités, prix unitaires et paiements rattachés. Elle n’a pas été essayée sur un service réel.

## Exemples fictifs

- Deux unités à 500 € et 200 € de provisions donnent 1 200 € HT, 240 € de TVA et 1 440 € TTC. Les 40,01 € déjà versés donnent 1 399,99 € sur cette facture. Les 100 € de solde antérieur et les 50 € reçus ultérieurement restent en dehors de ce calcul.
- Trois unités à 33,333 € donnent 100 € HT après arrondi. Le prix imprimé conserve sa troisième décimale. Le contrôle suspend les valeurs au-delà des précisions prises en charge (six décimales pour prix et quantité, deux pour le taux).
- L’avoir de 1 200 € TTC cite la facture initiale. Il est présenté en déduction sur le PDF de cet exemple. Le XML le représente par le code 381 et des montants positifs, sans nouvelle demande de règlement.

## Limites de cette copie

La comparaison des versements se fait à l’instant enregistré pour l’émission. Vérifier les opérations du même jour quand seule la date est connue. Les avances dépassant le total, les écarts entre TVA par taux et cumul des lignes, les avances nettes sur avoir et les identifiants fiscaux requis manquants sont à examiner. Hors catégorie O, la copie requiert le numéro de TVA du vendeur, y compris pour les exonérations E, faute de champ fiscal alternatif qualifié. Ne jamais inventer un identifiant. Le modèle d’adresse acheteur est limité au cas français. Aucun élargissement aux opérations internationales. Les règles françaises complètes et le PDF/A final restent à vérifier.

Les documents anciens gardent leur format et restent inclus dans la surveillance documentaire. Pour revenir en arrière en recette, reprendre la copie de départ 52e078b3. Aucune migration. Conserver les preuves séparées des deux versions.
