# Dépôt de factures · éviter un second envoi

La numérotation crée la réservation dans la transaction de validation, y compris pour un avoir et pour le compte rendu de gestion. SUPER PDP et Chorus Pro utilisent la même réservation. La première tentative bloque les suivantes avant la transmission. Un accusé exploitable ferme le dossier. La purge annuelle des traces continue.

Si un envoi est incertain, notez la société et le numéro, vérifiez l’historique de la plateforme et rapprochez la référence du flux. N’utilisez pas l’autre canal pour réessayer. Un refus HTTP ou une facture ancienne sans réservation ne donne aucune autorisation de renvoi. Demandez une revue. Aucune réouverture automatique ou manuelle depuis l’interface.

## Conditions d’exploitation

Version isolée, migration 20261230124200_deposit_reservation. Arrêter les deux circuits pendant tout changement de version et exclure les anciens exécutants. Les transactions de validation doivent pouvoir écrire dans DepositReservation avec le rôle serveur. Aucun accès client direct. Contrôler les droits de ce rôle dans l’environnement cible avant ouverture. Aucun rattrapage automatique de l’historique. Prévoir une décision distincte pour les anciens dossiers et les refus authentifiés.

Sauvegarder et restaurer la table avec les factures, rapprocher les états et les flux survenus depuis la copie avec les plateformes puis contrôler les deux sens avant réouverture. Si le rapprochement est incomplet, laisser les dépôts suspendus. Une sauvegarde ancienne ne connaît pas les envois ultérieurs. En repli, conserver la table et toutes les réservations. Ne jamais remettre en service un ancien émetteur qui ignore ces états. La protection ne couvre pas une saisie hors application.
