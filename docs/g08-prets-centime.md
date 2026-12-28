# Prêts · Pointer une composante de 0,01 €

## Contrôle métier sur une échéance fictive

Dans **Banque → Rapprochement → Prêts**, vérifier le prêt, la période, le montant du débit et les composantes déjà pointées. Exemple de 100 € de capital, 0,01 € d’intérêts et aucune assurance. Le total de l’échéance reste 100,01 € pendant le pointage. Choisir le cas correspondant au relevé, sans cumuler les scénarios.

| Débit fictif | Résultat attendu |
|---|---|
| 100,01 € en une fois | Capital et intérêts associés au même débit. Échéance entièrement pointée. |
| 100 € d’abord | Capital pointé. Dans Emprunts, le tableau reste partiel. Il reste 0,01 € d’intérêts à rapprocher même si le capital restant dû est nul. |
| 0,01 € après ces 100 € | Le centime termine le pointage. Le capital déjà rapproché conserve son lien. |
| 0,01 € en premier | Seuls les intérêts sont pointés. Il reste 100 €. Ni les mêmes intérêts ni le total ne peuvent être proposés à nouveau sur cette ligne. |
| 0,02 € seuls | Aucune correspondance sur cette échéance. |

Une échéance fixe le montant attendu. La date de règlement indique un pointage. Seule la référence d’opération permet de vérifier le lien bancaire. Le bouton de règlement manuel ne fournit pas cette référence. Si plusieurs composantes ont le même montant, vérifier le détail du relevé avant toute décision. La priorité de sélection existante est conservée.

## Portée de la proposition

La sélection et les suggestions incluent désormais chaque composante à partir de 0,01 €. Les montants nuls restent exclus. L’affichage, le calcul du statut et le pointage manuel utilisent le même seuil pour les montants au centime. La validation du rapprochement vérifie aussi que les dates de pointage et le statut de la ligne n’ont pas changé depuis la lecture. Si une autre session modifie le débit ou l’échéance, ou crée simultanément un compte nécessaire, le rapprochement annulé affiche ce message.

> Une autre opération a modifié les données de ce rapprochement. Actualisez la page et vérifiez le débit et l’échéance avant de réessayer.

Après actualisation, si les intérêts sont déjà pointés, ne les rapprochez pas à nouveau. Si un autre débit reste libre, vérifiez sa référence avant toute affectation.

Aucun changement des dates, de la génération des échéances, de la formule des soldes, des comptes utilisés ou des règles de facturation. Une composante de capital de 0,01 € non réglée reste désormais à pointer. Aucun recalcul enregistré, aucune réouverture automatique des anciennes lignes déjà soldées. L’auxiliaire de ventilation G08 reste distinct.

## Recette et retour

Base locale f37523d07ec3cc0e177a72d22849a9130919b4cb. Suite ciblée sur sept fichiers, avec rendu jsdom, requêtes Prisma simulées et vérification des montants préparés en mémoire. Les tests contrôlent notamment le filtre de sélection, la suggestion, les composantes du total, les deux ordres de pointage, le refus du rejeu et le statut partiel. Les contrôles de types et ESLint ciblés passent. Aucun accès bancaire, paiement ou enregistrement. Le protocole complémentaire PostgreSQL du dossier pilote vérifie deux sessions sur données fictives. Navigation authentifiée et reprise des anciennes lignes hors périmètre. Les montants non normalisés à plus de deux décimales sont hors recette.

Rejouer les tests depuis une copie isolée disposant des dépendances et du client Prisma local, avec les fichiers verifier.sh et qual.config.ts du dossier de preuves à la racine et la commande de test.sh. Pour revenir au point de départ, sélectionner une copie distincte de f37523d0. Aucune migration à effectuer. Le pilote reste seul chargé de l’intégration.
