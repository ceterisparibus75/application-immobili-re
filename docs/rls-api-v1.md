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

## Deux identités PostgreSQL

Sur une cible existante, appliquer le script SQL du premier lot avant la publication. Sur une base vierge, les migrations Prisma fournissent ces mêmes objets. Vérifier également l’activation de la RLS sur les autres tables publiques selon le plan de reprise. Le script global d’avril est historique et ne fait pas partie de cette procédure.

La migration utilise `DIRECT_URL` en priorité. Exécuter `SELECT current_user, current_database()` via chaque connexion et confirmer qu’elles ciblent bien le même projet et la même base. Le compte du serveur est celui observé via `DATABASE_URL`. Ne pas déduire son nom du préfixe de connexion d’un pooler. Si ce compte doit être autorisé séparément, faire valider le destinataire puis exécuter avec un administrateur habilité la commande ci-dessous en remplaçant le nom d’exemple. Ne jamais viser un rôle client partagé.

```sql
GRANT mygestia_api_tenant TO "compte_serveur_valide" WITH INHERIT FALSE, SET TRUE;
```

Le build exécute `node scripts/check-api-rls.mjs` après les migrations sauf en mode de test `SKIP_PRISMA_MIGRATE=1`. Rejouer ce contrôle après toute restauration ou modification de compte. Il utilise uniquement `DATABASE_URL`, dans une transaction en lecture seule. Il contrôle la prise de rôle, l’activation effective de la RLS, la présence des politiques attendues, certains droits dont l’absence de lecture du secret des webhooks et le résultat vide sans société. Les tests de parcours complètent ce contrôle structurel. Aucune attribution automatique au compte applicatif. Une erreur bloque la publication sans annuler les migrations déjà appliquées. Après correction des autorisations, relancer le contrôle puis la livraison. Pour retirer une autorisation nouvellement attribuée, attendre la fin des clients concernés avant de révoquer cette seule appartenance.

## Concurrence et validation

La création depuis l’API et depuis les paramètres emprunte la même transaction. Le verrou consultatif PostgreSQL est limité à la transaction et à une clé dérivée de la société. Le comptage s’effectue ensuite dans une requête distincte en READ COMMITTED afin de voir la dernière insertion validée. À neuf webhooks, deux créations simultanées donnent un succès et un refus de quota. L’attente ne doit pas bloquer les autres sociétés. Les suppressions libèrent une place après validation.

Le job CI de migration crée une copie éphémère locale vide `mygestia_rls_ci`. Il vérifie le refus du compte de service avant le GRANT, puis son fonctionnement après autorisation. Il lance le fichier `src/lib/public-api/tenant-db-postgres.test.ts` avec `RLS_POOL_TEST=1`, `RLS_OWNER_URL` pour les données fictives et `RLS_APP_URL` pour le pool. Ne jamais fournir de comptes réels. Par défaut le même fichier utilise PGlite. Les tests activent les clés étrangères, alimentent les six tables pour deux sociétés et exercent les sept lectures métier, le détail absent, les filtres, les totaux et les opérations partagées de webhook. L’authentification est simulée dans ce fichier et testée séparément. Le test PostgreSQL vérifie que deux connexions attendent effectivement le verrou pendant que l’autre société termine sa création.

## Vérifications locales

La suite PGlite reconstruit le schéma par migrations. Le test tenant-db-postgres rejoue le script, contrôle les projections de l’API, les lots, les lectures sans contexte, les écritures de webhooks et la restitution de la connexion. Un essai PostgreSQL 17 local a appliqué le script deux fois dans une transaction annulée et vérifié les six tables actives et les douze politiques. Aucun essai sur le pool de production.

Voir [politiques PostgreSQL](https://www.postgresql.org/docs/17/ddl-rowsecurity.html), [SET ROLE](https://www.postgresql.org/docs/17/sql-set-role.html) et [RLS Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security).

## Recette du deuxième lot

Sur PostgreSQL 17 local, le contrôle passe avec le compte de migration, échoue pour le compte serveur distinct sans droit SET et réussit après attribution. Les six scénarios ont réussi sur les deux moteurs, avec deux connexions effectivement en attente sur PostgreSQL. La reconstruction du schéma complet a comparé 4 429 objets et relevé uniquement le renommage d’index prévu. Le contrôle complémentaire du rôle a réussi.

La mesure utilise 10 002 immeubles et autant de lots, répartis également entre deux sociétés. Chaque lecture Prisma alterne la société et demande 20 immeubles après les 20 premiers, avec comptage des lots et total des immeubles. Les deux pools sont limités à cinq connexions. Après 20 lectures de chauffe par mode, deux séries de 100 lectures par mode sont exécutées dans l’ordre propriétaire, RLS, RLS, propriétaire. Le témoin utilise les filtres applicatifs et le client propriétaire hors transaction. Le second mode inclut la transaction et le changement de rôle. Les intervalles indiquent les deux résultats mesurés après la fin des autres tests.

| Lectures simultanées | Mode | Médiane (ms) | 95e centile (ms) | Lectures/s |
|---|---|---:|---:|---:|
| 1 | Propriétaire | 7,1–7,4 | 8,4–8,7 | 134–142 |
| 1 | RLS | 10,0–10,1 | 11,3–11,4 | 99 |
| 10 | Propriétaire | 13,9–14,2 | 16,7–26,4 | 630–668 |
| 10 | RLS | 20,5–20,8 | 24,1–26,9 | 457–463 |

À dix lectures simultanées, le 95e centile du délai avant la première requête métier atteint 16,1–17,5 ms, attente du pool et initialisation du contexte comprises. Aucun échec sur les 800 lectures chronométrées. Le débit baisse d’environ 29 % à cette concurrence. Ces mesures locales incluent le coût de la transaction et des politiques. Elles ne prédisent ni la latence HTTP ni les délais du pool Supabase. Vérifier ces deux points sur un environnement représentatif avant publication.
