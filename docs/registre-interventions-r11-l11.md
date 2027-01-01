# Administration → Supervision · Registre des interventions

## Nouveauté de la copie locale

Le registre affiche les 50 dernières déclarations de la société active, de la plus récente à la plus ancienne. Le titre du registre donne son nom. Seuls les comptes actifs ayant le rôle Super administrateur dans cette société active peuvent consulter et ajouter une déclaration. Les autres indicateurs de supervision conservent leur portée globale.

## Consigner une intervention

1. Vérifier la société dans le titre. Choisir **Ajouter une intervention**. Sélectionner l’intervenant et l’environnement. Indiquer une référence interne, les tests et résultats, les points ouverts et, si utile, le commit. Ne jamais saisir de secret ou de donnée client.
2. Choisir **Enregistrer**. Vérifier la confirmation et la présence de la ligne. Les champs sont déclaratifs. Le compte connecté est enregistré par le serveur. Une déclaration ne vaut pas preuve de publication.
3. En cas de doublon signalé, choisir **Garder la déclaration existante**. Réserver **Ajouter une intervention distincte** à une autre intervention dont tous les champs sont identiques. Deux saisies au titre identique avec des résultats différents sont conservées séparément.
4. Si la réponse manque, garder la saisie et consulter le registre dans un nouvel onglet avant de recommencer. Une saisie non enregistrée est perdue au rechargement. Un changement de société peut masquer le formulaire et le brouillon. Recharger avant de poursuivre.

La comparaison s’applique au même compte, dans la même société, sur les mêmes valeurs validées et sur tout l’historique de cette version. Une déclaration identique peut donc être antérieure aux 50 lignes visibles. Si elle ne figure plus dans la liste, vérifiez la référence dans vos justificatifs avant de confirmer une autre intervention. En cas de doute, gardez la déclaration existante. Deux comptes différents restent distincts. Aucune reprise automatique des anciennes déclarations globales. Pas de courriel, de relance ou de modification d’habilitation.

## Vérifier après une interruption

Après reconnexion, ouvrez **Administration → Supervision** et vérifiez la société. Deux demandes identiques envoyées simultanément depuis deux onglets du même compte donnent une seule déclaration. Deux résultats différents restent séparés. Si une autre société a été sélectionnée dans un onglet, actualisez la page et revérifiez le titre avant toute saisie.

## Repli réservé au pilote

Le socle de cet assemblage est `01e790b9`. Pour revenir en arrière, annuler uniquement le commit R11/L11 sur une copie de travail et vérifier le résultat. Préserver les autres lots, notamment les prêts, la navigation, les documents et la reconnaissance de texte, ainsi que tout changement intervenu depuis. En cas de conflit, suspendre le repli et le faire relire. Ne pas supprimer les entrées AppSetting de préfixe ops-log:v2:. Elles restent en base et le code antérieur ne les affiche pas. Aucune migration à inverser.
