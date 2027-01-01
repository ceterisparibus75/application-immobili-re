# Historique des affectations

## Nouveauté

Une nouvelle affectation peut désormais laisser un avis durable dans la cloche. Le nombre de tâches ouvertes et celui des notifications non lues restent indépendants. Les avis commencent à la mise en service de la fonctionnalité. Les anciennes affectations ne sont pas reconstituées.

## Consulter les avis

1. Vérifier la société active. Ouvrir la cloche, puis la liste des notifications et **Historique de mes affectations**. La page affiche 25 avis à la fois, aux heures de Paris. **Avis plus anciens** remonte dans le temps. **Tous les avis** revient au début.
2. Choisir **Non lus** pour restreindre la liste. **Marquer lu** et **Marquer non lu** modifient seulement l’avis. Ouvrir un avis dans la cloche le marque comme lu. Depuis l’historique, **Vérifier cette tâche** permet de consulter la tâche indépendamment de la lecture.
3. En cas de transfert, retrait ou réaffectation, l’ancien avis reste lisible et son lien est retiré. Une nouvelle attribution, même à la même personne, donne un nouvel avis. Traiter ou ignorer sa tâche classe l’avis comme lu. Rouvrir soi-même une tâche ne crée aucune affectation.
4. Si la tâche n’est plus disponible, actualiser la liste et vérifier la société. La file recalcule les droits et contrôle l’attribution avant d’afficher le dossier. Un avis antérieur ne confère aucun accès. En cas de doute après une interruption, actualiser avant de recommencer.
5. Pour ne plus recevoir ces avis, désactiver **Tâche assignée** dans les préférences de notifications de l’application. La file et les avis existants restent disponibles. La réactivation couvre les attributions futures. Aucun courriel.

La conservation exclut ces avis de la purge ordinaire des notifications lues et de la suppression individuelle. La suppression du compte ou de la société conserve ses effets habituels en cascade. Le contenu durable ne reprend ni les noms de clients, ni les montants, ni les titres des dossiers.

## Intégration et repli pour le pilote

Sur une copie isolée issue de 783579d5, appliquer le lot et régénérer le client Prisma. Vérifier les migrations antérieures, la disponibilité de l’index et le coût de création sur la table avant tout déploiement. La migration 20261229225300_work_item_assigned ajoute une valeur à NotificationType et un index. Terminer sa transaction avant toute utilisation du nouveau type. Ne pas faire cohabiter des lecteurs anciens ou une ancienne purge avec les nouveaux avis. Requalifier cloche, droits, liens, préférences, reprise, purge et pagination sur l’assemblage exact.

Avant émission du premier avis, le repli local consiste à abandonner la copie. Si des avis existent déjà, arrêter les nouvelles écritures L06 et conserver le client compatible, les protections contre la purge et la lecture de l’historique. Ne pas retirer la valeur d’énumération ni effacer les avis. Revoir séparément toute restauration. Aucune opération sur une base partagée dans cette remise.

## Préférences et changements de société

Depuis la cloche ou le centre, filtrer les avis et consulter le détail avant de changer leur état. Retirer les filtres avant une lecture globale. Dans les préférences, contrôler aussi le résumé des choix masqués. Si un autre onglet a enregistré une modification, relire la version enregistrée avant de confirmer ses choix. Les préférences sont personnelles. Après changement de société, vérifier le contexte avant de reprendre une tâche.

## Contrôle de livraison

Exiger le contrôle historique à 89 sur la source avant mise à niveau, puis les 90 empreintes et le catalogue conformes sur la cible. Une construction ne modifie jamais la base. Pour une reconstruction indépendante, exiger en plus le rapprochement complet des données et de leur provenance, la bascule à blanc et le retour vérifié avant toute décision distincte. Un journal incohérent reste bloquant.
