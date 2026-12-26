# Supervision des datarooms et des transferts

La page `/dataroom/supervision` exige une session complète, le rôle Administrateur de société ou supérieur et le droit d’écriture dans Documents. Elle distingue l’état des services communs des chiffres et du journal de la société active. Les volumes, adresses et identifiants restent absents de la réponse de la sonde extérieure.

## Activation

1. Appliquer la migration `20261227010000_dataroom_health` après celle des transferts. Le script `scripts/20261227_dataroom_health.sql` est identique et idempotent. Régénérer le client Prisma. La table de supervision est sous RLS.
2. Reconstruire et redéployer le [scanner dédié](../ops/transfers/README.md) et le serveur web depuis la même révision. La supervision persistante concerne le processus Fly. Le script ponctuel de scan ne produit pas ces signaux.
3. Vérifier la tâche Vercel `/api/cron/transfers-purge` à la minute 17, avec le secret cron déjà configuré. Elle effectue la purge en premier, puis le contrôle des preuves. Ne pas interrompre cette tâche lors de la désactivation des dépôts.
4. Vérifier le secret `MYGESTIA_PROBE_TOKEN` de 32 caractères minimum, identique sur GitHub Actions et le serveur web. Utiliser le même secret que pour les sondes bancaires. Le workflow `dataroom-monitor.yml` interroge `/api/dataroom-health` aux minutes 04, 19, 34 et 49. Activer les notifications d’échec GitHub Actions pour les exploitants. Les exécutions planifiées de GitHub peuvent être retardées.
5. Les contrôles restent en échec tant que les premiers signaux ne sont pas parvenus. Après le premier passage horaire, lancer le workflow manuellement. Sans authentification, la sonde renvoie 401. Avec le jeton technique elle renvoie 204 lorsque tout est normal, ou 503 en cas d’incident. Aucun corps de réponse et aucune mise en cache.

## Incidents

- Scanner actif avec transferts ouverts, écriture toutes les cinq minutes après analyse. Alerte après 45 minutes de silence, ou dès le constat d’un disque insuffisant, d’une panne du scanner, d’un échec de mise à jour ou de trois reprises consécutives sans analyse concluante. Vérifier les journaux `transfer-worker` et les définitions. Ne jamais valider manuellement un fichier en attente. Un échec de mise à jour n’interrompt les analyses que si la base de signatures échoue au contrôle de fraîcheur.
- Purge et coffre, alerte après 90 minutes de silence ou en cas d’échec. Après rétablissement, le dernier incident reste signalé pendant 45 minutes afin que la sonde puisse le constater. Chaque service garde sa dernière mesure et son dernier défaut, sans historique détaillé de ses incidents.
- La page montre les pièces en attente ou refusées sur les brouillons actifs et les transferts expirés non purgés. Les 50 dernières demandes nominatives sur les pièces et préparations de ZIP sont réunies dans le journal. Dix demandes de téléchargement sur une invitation en dix minutes déclenchent un signalement à l’écran, limité aux 20 invitations les plus actives. Vérifier le contexte avant de révoquer. Ces événements ne prouvent pas la réception intégrale des documents.

## Accès et clôture

Les sessions liées à la signature simple ou à une cérémonie DocuSign durent 30 minutes. Une fois la session expirée, renouveler la vérification d’adresse et, si demandé, la signature. Un accès classique avec vérification d’adresse conserve sa durée de 24 heures. Le code initial reste valable dix minutes.

Chaque heure, PostgreSQL vérifie jusqu’à 20 enveloppes de dataroom terminées, en priorité celles jamais contrôlées, puis celles dont le dernier contrôle remonte à sept jours ou plus. Les trois PDF sont comparés à leurs empreintes SHA-256 sans sortir de la base. Une preuve invalide ne permet plus d’ouvrir les pièces, de préparer une copie externe ou de télécharger un transfert lié. Prévenir le responsable, préserver les originaux et comparer au coffre DocuSign avant toute restauration. Un premier contrôle en retard de plus d’un jour ou un contrôle vieux de plus de huit jours déclenchent aussi l’alerte.

Le navigateur produit les ZIP de clôture et enregistre leur empreinte déclarée dans le journal d’audit de la société. Dans Clôture, choisir une copie locale pour comparer son empreinte avec les entrées de cette dataroom. Le navigateur ne téléverse pas le fichier. Les copies antérieures à l’activation ou dont l’entrée a été purgée ne sont pas vérifiables par ce moyen. La comparaison établit une identité de fichier avec l’empreinte déclarée, sans certification de son contenu. Les ZIP conservés uniquement sur un poste nécessitent une vérification manuelle. Seules les preuves DocuSign enregistrées dans le coffre bénéficient du contrôle périodique automatique.
