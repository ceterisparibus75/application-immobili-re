# Runbook PRA — MyGestia

**Version :** 1.1 — 20 décembre 2026

**Responsable :** Maxime Langet  
**RTO cible :** < 4 heures  
**RPO cible :** < 24 heures (base et fichiers, à mesurer)

---

## 1. Objectifs

| Indicateur | Cible | Justification |
|------------|-------|---------------|
| RTO (Recovery Time Objective) | < 4h | Tolérance maximale de coupure de service |
| RPO (Recovery Point Objective) | < 24h | Dernier point cohérent entre base et fichiers |
| Fréquence cible | Base quotidienne ou plus fréquente, fichiers toutes les 12 h | Vérifier les réglages effectifs et les alertes |
| Rétention sauvegardes | 7 jours (Pro) / 30 jours (Enterprise) | Selon plan Supabase actif |

---

## 2. Contacts d'urgence

| Rôle | Contact | Délai de réponse |
|------|---------|-----------------|
| Responsable technique | contact@example.invalid | < 1h |
| Support Supabase | https://supabase.com/dashboard/support | SLA selon plan |
| Support Vercel | https://vercel.com/help | SLA selon plan |
| Support Stripe | https://support.stripe.com | 24h-48h |

---

## 3. Scénarios d'incident

### 3.1 Indisponibilité applicative (Vercel)

**Détection :** monitoring Sentry, alertes Vercel, signalement utilisateur.

**Procédure :**

1. Vérifier le statut Vercel : https://www.vercel-status.com
2. Accéder au tableau de bord Vercel → **Deployments**
3. Si le dernier déploiement est défaillant → **Promote** le dernier déploiement stable
4. Si le problème est dans le code : corriger + `git push` → déploiement automatique
5. Si l'indisponibilité dure > 30 min : activer la page de maintenance (configurer une redirection via Vercel)

**Rollback rapide :**
```
Vercel Dashboard → Deployments → [deployment stable] → Promote to Production
```

---

### 3.2 Corruption ou perte de données (Supabase)

**Détection :** erreurs applicatives liées à des données manquantes ou corrompues.

**Procédure :**

1. **Identifier la plage horaire** de la corruption (logs Sentry, audit_log en base)
2. Aller sur **Console Supabase → Database → Backups**
3. Sélectionner le point de restauration (avant la corruption)
4. **Restaurer vers un projet Supabase de staging** pour vérification
5. Comparer les données critiques (locataires, baux, factures) avec la production
6. Restaurer les fichiers selon la section 4. Bloquer la bascule en cas de pièce manquante, de droit incorrect ou de point incohérent.
7. Si la restauration est validée : planifier la bascule (créneaux de faible activité)
8. Reconfigurer le stockage, les clés du projet, `DATABASE_URL` et `DIRECT_URL` dans Vercel si changement de projet

> ⚠️ **Ne jamais restaurer directement en production sans validation staging.**

**Commandes de vérification post-restauration :**
```bash
# Vérifier le nombre d'enregistrements critiques
psql $DATABASE_URL -c "SELECT COUNT(*) FROM \"Tenant\" WHERE \"deletedAt\" IS NULL;"
psql $DATABASE_URL -c "SELECT COUNT(*) FROM \"Lease\" WHERE status = 'EN_COURS';"
psql $DATABASE_URL -c "SELECT COUNT(*) FROM \"Invoice\" WHERE status NOT IN ('DRAFT', 'CANCELED');"
```

---

### 3.3 Migration de schéma échouée

**Détection :** erreur lors de `npm run db:migrate` ou déploiement échoué.

**Procédure :**

1. **Ne pas modifier la base en production sans sauvegarde préalable**
2. Vérifier l'état des migrations :
   ```bash
   npx prisma migrate status
   ```
3. Si la migration a partiellement échoué, identifier les instructions SQL exécutées dans les logs
4. Corriger manuellement via Prisma Studio ou psql si nécessaire
5. Marquer la migration comme résolue si besoin :
   ```bash
   npx prisma migrate resolve --applied <migration_name>
   # ou
   npx prisma migrate resolve --rolled-back <migration_name>
   ```
6. Re-tester sur staging avant toute nouvelle tentative en production

**Build Vercel bloqué par une migration (16/12/2026)** : le build lance `prisma migrate deploy` contre la production (`scripts/prisma-migrate-safe.sh`). Une migration en échec y est enregistrée « failed » dans `_prisma_migrations` et **tous** les builds suivants s'arrêtent (P3009) ; la version en ligne reste la précédente. Prisma 7.10 n'exécute pas une migration dans une transaction unique : une migration en échec a pu appliquer une partie de ses ordres (pas de « tout ou rien »). Les migrations étant idempotentes (règle du 16/12/2026), lire l'erreur du build, corriger la cause (verrou dépassé — `lock_timeout` de 5 s —, doublons, lignes orphelines), puis `npx prisma migrate resolve --rolled-back <migration_name>` et redéployer : la migration est rejouée en entier sans effet sur ce qui existe déjà. Les migrations listées dans `FAILED_CANDIDATES` de `scripts/prisma-migrate-safe.sh` sont remises en « rolled back » automatiquement au build suivant. N'utiliser `--applied` que si l'on a vérifié que tous les ordres de la migration sont en place.

**Reconstruction sur base vierge** (nouveau projet Supabase, environnement de test) : `npx prisma migrate deploy` suffit pour la structure décrite par `prisma/schema.prisma` (contrôlé en CI, job « Migrations sur base vierge ») ; quelques index et contraintes créés par scripts SQL restent à rejouer à la main — liste dans `CLAUDE.md`, « Installation sur base vierge », ainsi que l’activation de la RLS sur toutes les tables publiques. Ne pas exécuter le script global d’avril. Les politiques métier de l’API v1 proviennent de la migration `20261226230000_api_tenant_rls`. Avant réouverture, vérifier les comptes de migration et de service, puis exécuter `node scripts/check-api-rls.mjs` sur la connexion applicative restaurée selon la [procédure RLS](rls-api-v1.md). En cas de refus, conserver le trafic sur la version précédente et corriger le rôle avant de reprendre.

---

### 3.4 Compromission de secrets (clé Supabase, AUTH_SECRET, etc.)

**Procédure immédiate :**

1. **Révoquer la clé compromise** dans la console du service concerné
2. Générer un nouveau secret
3. Mettre à jour dans **Vercel → Settings → Environment Variables**
4. Déclencher un nouveau déploiement (le déploiement récupère les nouvelles variables)
5. Si `AUTH_SECRET` est compromis : toutes les sessions actives seront invalidées → prévenir les utilisateurs
6. Si `SUPABASE_SERVICE_ROLE_KEY` est compromis : auditer les accès Storage et les journaux Supabase

**Clés à révoquer selon le scénario :**

| Secret compromis | Action |
|------------------|--------|
| `SUPABASE_SERVICE_ROLE_KEY` | Régénérer dans Supabase → Settings → API |
| `AUTH_SECRET` | Régénérer (`openssl rand -base64 32`) → invalide toutes les sessions |
| `STRIPE_SECRET_KEY` | Révoquer dans Stripe Dashboard → Developers → API keys |
| `ENCRYPTION_KEY` | ⚠️ Critique — les IBAN/BIC existants ne seront plus déchiffrables. Contacter le support avant action. |

---

### 3.5 Job cron bloqué ou en erreur

**Détection :** logs Vercel, absence de notifications attendues (révisions, relances).

**Déclenchement manuel d'un job :**
```bash
curl -X GET https://app.mygestia.immo/api/cron/<nom-du-job> \
  -H "Authorization: Bearer $CRON_SECRET"
```

**Jobs et leurs effets :**

| Job | Route | Impact si manqué |
|-----|-------|-----------------|
| Révisions de loyer | `/api/cron/rent-revisions` | Révisions non générées (1er du mois) |
| Relances factures | `/api/cron/invoice-reminder` | Relances non envoyées (lundi) |
| Génération brouillons | `/api/cron/generate-drafts` | Brouillons non créés (quotidien 7h) |
| Sync bancaire | `/api/cron/sync-bank` | Transactions bancaires non mises à jour |
| Sync abonnements | `/api/cron/sync-subscriptions` | Statuts Stripe non synchronisés |
| Purge RGPD | `/api/cron/data-retention-cleanup` | Données expirées non supprimées (dimanche 3h) |

---

### 3.6 Brèche de données personnelles (RGPD)

**Dès le signalement**, ouvrir une fiche confidentielle dans le registre des violations, prévenir le DPO et son suppléant, préserver les preuves, contenir l'incident et horodater la prise de connaissance en UTC. Ne pas attendre la fin de l'enquête pour déclencher les alertes.

| Rôle de MyGestia pour le traitement concerné | Décision |
|---|---|
| Sous-traitant pour une société cliente | Avertir chaque responsable de traitement concerné sans délai indu, au plus tard dans les 48 h prévues par le DPA public (§10), ou plus tôt si le contrat l'impose. Compléter au fil des découvertes. |
| Responsable du traitement | Documenter toute violation. Sauf risque improbable pour les droits et libertés, notifier l'autorité compétente sans délai indu, si possible sous 72 h après prise de connaissance. Motiver tout retard. |
| Responsable du traitement et risque élevé | En plus, informer clairement les personnes concernées sans délai indu, sous réserve des exceptions de l'article 34 à justifier avec le DPO. |

Appliquer les deux circuits si les rôles se cumulent sur des traitements distincts. Pour la France, utiliser le [téléservice CNIL](https://cnil.fr/fr/services-en-ligne/notifier-une-violation-de-donnees-personnelles). Voir les [articles 33 et 34](https://www.cnil.fr/fr/reglement-europeen-protection-donnees/chapitre4).

**Fiche à remplir hors Git** — Identifiant, responsable et suppléant, chronologie UTC, rôle et clients, nature des faits, catégories et nombres approximatifs de personnes et d'enregistrements, conséquences probables, mesures prises ou proposées, coordonnées du DPO, décision motivée pour chaque destinataire, échéances, accusés, compléments et clôture. Conserver même une décision de non-notification.

**Exercice trimestriel sans envoi** — Simuler une violation avec risque ordinaire pour un traitement propre (autorité, décision sur les personnes), puis une violation chez un client (alerte du client sans attendre 48 h). Vérifier que le suppléant peut prendre le relais.

## 4. Tests de restauration

Suivre la [procédure Storage](pra-storage.md). Les [sauvegardes PostgreSQL](https://supabase.com/docs/guides/platform/backups) ne contiennent pas les fichiers. Tester chaque trimestre et après modification du stockage.

1. Isoler la préproduction, interdire les sorties réelles (courriels, paiements, signatures, webhooks, tâches planifiées), restreindre les accès et employer des témoins fictifs. Vérifier la disponibilité des clés avant l'exercice.
2. Simuler l'incident et noter son heure UTC. Restaurer la dernière base et la dernière copie des fichiers compatibles. Contrôler les étapes de la section 3.3, les règles d'accès et les suppressions RGPD intervenues depuis la copie.
3. Rapprocher chaque référence en base de son objet, expliquer les objets orphelins et contrôler les versions. Vérifier une connexion, un solde, un bail signé et une facture **déjà existants** avec leurs empreintes témoins, puis générer un nouveau PDF. Vérifier qu'une seconde société fictive ne voit aucune pièce de la première.
4. Consigner le dernier point commun démontré et l'heure de validation métier. Exécuter `measure` (voir procédure). Sans point démontré, classer le résultat non vérifié. Au-delà des objectifs, avertir la direction et programmer un nouvel essai. Tester séparément une copie ancienne disponible pour vérifier la rétention.
5. Conserver le procès-verbal en accès restreint puis détruire les copies de travail selon la politique validée. Noter date, opérateur, versions des copies, trois horodatages, durées, pièces manquantes, divergences de droits, actions, responsable et échéance.

## 5. Checklist de démarrage après incident

- [ ] Vérifier que l'application répond sur l'URL de production
- [ ] Vérifier les logs Sentry pour nouvelles erreurs
- [ ] Confirmer que les crons sont actifs (Vercel → Cron Jobs)
- [ ] Vérifier que les webhooks Stripe, DocuSign, GoCardless reçoivent des événements (DocuSign Connect : option « Include Custom Fields » cochée, pour rattacher une enveloppe dont l'identifiant n'a pas été enregistré)
- [ ] Confirmer la cohérence base/fichiers, les droits et les mesures de reprise avant réouverture
- [ ] Tester la connexion d'un compte de contrôle
- [ ] Vérifier qu'une facture peut être générée et envoyée
- [ ] Confirmer l'absence d'alertes dans le tableau de bord abonnements
- [ ] Documenter l'incident (durée, cause, actions correctives, amélioration)
