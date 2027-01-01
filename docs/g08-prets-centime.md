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

## Correctif local · quand le même montant peut désigner plusieurs parts

Dans Banque → Rapprochement → Prêts, si les intérêts et l’assurance restant à pointer correspondent au même débit, consultez le justificatif du prêteur. Sélectionnez **Intérêts** ou **Assurance** dans « Part à rapprocher », puis cliquez sur « Rapprocher ». Aucun choix par défaut ni suggestion automatique. En cas de doute, laissez le débit en attente.

Exemple pour 100 € de capital, 0,01 € d’intérêts et 0,01 € d’assurance. Après le premier pointage, vérifiez le libellé de la part restante et utilisez un autre débit justifié. Les deux ordres sont possibles. Un choix périmé est refusé. Actualisez avant de reprendre. Si le capital concurrence aussi le choix, le pointage reste suspendu.

Un prélèvement groupé de 0,02 € peut correspondre aux deux frais. Le total de 100,02 € reste admissible si rien n’a été pointé. Si l’un des frais est déjà justifié et pointé, seul l’autre demeure disponible. Une égalité entre le capital et les deux frais cumulés impose aussi une revue.

Repli avant livraison par retrait du correctif local. En cas de retour à la version précédente, suspendre manuellement tout pointage ambigu. Aucun changement de base ou de droits.

## Livraison sans migration

La commande Vercel conserve le contrôle postal conditionnel. Elle compare les 90 migrations (89 historiques et L06) au journal en lecture seule, puis impose le contrôle habituel de séparation des sociétés sur six tables. Un écart, une absence de droit de lecture ou un échec arrête la livraison. Aucune réparation automatique. Les tentatives annulées n’entrent pas dans le décompte. Les accès de construction à la base sont remplacés par une cible locale inactive avant la génération des pages. Aucun changement de réglage du site en service.

Pour un retour arrière, rétablir la livraison déjà construite et vérifiée de 31e7b527, sans la reconstruire. Le chemin Vercel reste fermé aux migrations tant que cette configuration est présente. Avant toute future évolution de schéma, prévoir une procédure distincte et validée. La commande npm run build historique ne doit pas servir de repli sur une base réelle.
