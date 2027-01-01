# Reprendre un relevé et contrôler un règlement

Après une coupure, actualiser la fiche du compte. Vérifier les dates, le solde et les débits déjà visibles avant de reprendre le fichier. Sur un compte à 1 000 €, un débit de 91 € laisse 909 €. Deux débits réels avec deux références bancaires distinctes laissent 818 €.

Une référence concordante est ignorée. Si la date, le montant signé ou le libellé divergent pour cette référence, le fichier entier est suspendu. Les doublons possibles apparaissent avant l’import. Contrôler chaque paire sur le relevé original. Ne jamais inventer une référence ou retirer une opération existante.

## Deux débits de 91 € sans référence

1. Dans l’aperçu, comparer le jour, le libellé complet et le montant. Vérifier que le relevé original porte bien deux débits distincts. Si le fichier est simplement envoyé deux fois après une coupure, ne rien confirmer.
2. Sans débit identique en banque, deux lignes du fichier ajoutent 182 € de dépenses. Avec un débit déjà présent, une ou deux lignes dans le fichier ajoutent seulement les 91 € manquants. Vérifier le total à importer.
3. Cocher la confirmation pour chaque paire vérifiée et importer. À partir de 1 000 €, le compte passe à 818 €. Une confirmation devient caduque si la comparaison change. Actualiser l’aperçu et revérifier.
4. Si deux débits sont déjà présents, le fichier entier est suspendu. Pour les autres opérations réellement nouvelles, fournir un extrait limité aux lignes manquantes après contrôle. Un troisième débit, une date voisine, un crédit ou une référence contradictoire exigent une vérification manuelle et restent bloqués en cas d’ambiguïté.

Depuis la charge, contrôler le document, la société, le tiers, la banque et le total. Pour reprendre un brouillon unique, vérifier les comptes actifs 401 et 512, le jour, le sens et le montant, la pièce ou la référence commune et l’exercice ouvert. Un autre brouillon plausible, une pièce manquante ou des droits insuffisants imposent une vérification dans le journal. Actualiser et relancer la recherche si les données changent.

Le rapprochement demande au minimum le rôle comptable et la lecture et l’écriture dans Charges, Banque et Comptabilité. Il ne déclenche aucun virement. Le contrôle porte sur les métadonnées des justificatifs. Il ne valide ni le contenu des fichiers ni les anciens rapprochements.

La lecture CSV du relevé bancaire dans le navigateur utilise Papa Parse et conserve les montants, dates et références en texte jusqu’au contrôle des colonnes. Vérifier les guillemets et le séparateur si la lecture est refusée. Le lecteur serveur par défaut et la lecture XLSX sont inchangés.
