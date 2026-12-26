# Isolation PostgreSQL de l’API v1

Ce lot local part de la livraison ac93f5f4. Il doit être évalué séparément avant toute publication. La production ne reçoit aucune politique par le seul déploiement des six correctifs.

## Périmètre et limites

Une fois la clé vérifiée et les droits établis, les lectures métier de l’API v1 utilisent une transaction Prisma avec le rôle sans connexion mygestia_api_tenant. La valeur de app.current_society_id vient de la société authentifiée. Les prédicats Prisma existants sont conservés. Le rôle et le paramètre expirent à la fin de la transaction, y compris après annulation. Aucun repli sur le client propriétaire en cas d’erreur.

| Table | Périmètre |
| --- | --- |
| Building, Tenant, Lease, Invoice | Lecture des colonnes utiles à l’API et aux filtres de la société |
| Lot | Lecture via la société de l’immeuble |
| Webhook | Lecture sans secret, insertion et suppression dans la société. Les fonctions de création et de suppression sont communes avec les paramètres de l’application. |

La validation réseau des URL précède la transaction. L’audit suit son succès. La révocation des clés, les contrôles d’offre et l’audit conservent leurs accès techniques. La modification d’état des webhooks, les traitements planifiés, la GED, les autres actions et les parcours publics restent hors de ce premier périmètre. Une requête utilisant le client propriétaire peut encore échapper aux politiques. Le contexte est fourni par le serveur et ne constitue pas un justificatif indépendant de l’identité. Le rôle restreint ne doit jamais être attribué à anon ou authenticated.

## Préparation et contrôle

1. Vérifier PostgreSQL 16 ou plus récent, la capacité de création du rôle et les propriétaires. Examiner tout rôle ou politique homonyme avant reprise. Un rôle PostgreSQL est partagé par les bases du cluster. Ne pas exécuter l’ancien script global d’avril.
2. Sur une copie isolée, appliquer scripts/20261226_api_tenant_rls.sql avant le code. Le fichier de migration Prisma 20261226230000_api_tenant_rls est identique. Vérifier les droits effectifs du rôle de connexion de l’application sur le pool réellement utilisé. Si le rôle des migrations diffère, organiser une autorisation SET sans héritage pour le seul serveur applicatif après revue. Ne pas accorder de privilège de contournement.
3. Vérifier sous le rôle local que row_security_active est vrai sur les six tables, que les douze politiques existent et que les colonnes sensibles sont inaccessibles. Tester le retour à zéro ligne sans contexte puis les deux sociétés sur une connexion réutilisée. Contrôler aussi les pages de paramètres, les quotas, le temps d’attente du pool et les erreurs de l’API.
4. Retour arrière applicatif possible en restaurant le code antérieur. Conserver les protections existantes. Ne retirer les permissions du rôle dédié qu’après arrêt des clients qui en dépendent. Ne jamais désactiver globalement la RLS.
5. Pour étendre la couverture, traiter séparément les accès authentifiés, les partages à jeton, les tables sans société directe et les tâches inter-sociétés. Tester chaque parcours avec un rôle non propriétaire avant d’étendre les droits ou de restreindre le client historique.

## Vérifications locales

La suite PGlite reconstruit le schéma par migrations. Le test tenant-db-postgres rejoue le script, contrôle les projections de l’API, les lots, les lectures sans contexte, les écritures de webhooks et la restitution de la connexion. Un essai PostgreSQL 17 local a appliqué le script deux fois dans une transaction annulée et vérifié les six tables actives et les douze politiques. Aucun essai sur le pool de production.

Voir [politiques PostgreSQL](https://www.postgresql.org/docs/17/ddl-rowsecurity.html), [SET ROLE](https://www.postgresql.org/docs/17/sql-set-role.html) et [RLS Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security).
