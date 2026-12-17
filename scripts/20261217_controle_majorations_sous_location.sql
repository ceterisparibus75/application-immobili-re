-- Contrôle des majorations de retard (art. 22) déjà versées sur une sous-location
-- (relectures adverses R17, R18 et R20 ; règles « Motif, ou calcul exact »,
-- « Date de mise en ligne », « Lecture littérale »).
--
-- LECTURE SEULE : aucune écriture. À exécuter dans le SQL Editor de Supabase
-- (production) après le déploiement, pour vérification. Aucune migration associée
-- (la table "AppSetting" vient de scripts/20261216_bailleur_personne_physique.sql).
--
-- La sous-location n'a plus de majoration de 10 % pour restitution tardive du dépôt
-- (art. 8 de la loi du 6 juillet 1989 : « Les autres dispositions de la présente loi
-- ne sont pas applicables au contrat de sous-location »). Règle appliquée par
-- l'application (src/lib/lease-exit.ts, computeDepositSettlement) :
--   - seules les restitutions DATÉES (date de restitution saisie, "createdAt" =
--     minuit UTC du jour saisi) au plus tard le jour, à Paris, de la mise en ligne
--     peuvent porter une majoration « déjà versée » ; au-delà, aucune majoration
--     n'est jamais reconnue. Mise en ligne : "AppSetting", clé
--     'sublease_late_penalty_cutover', posée une seule fois par l'application à sa
--     première exécution en production ; absente, borne « aujourd'hui ». Limite :
--     une restitution saisie après la mise en ligne mais antidatée passe aussi ;
--   - motif d'abord : montant « dont majoration de retard … € » du motif de la
--     DERNIÈRE restitution qui en porte un (jamais de somme des motifs), plafonné au
--     total restitué (pas au trop-versé : si la restitution ne dépassait pas le
--     dépôt, ce montant redevient à restituer) ;
--   - sans motif : calcul de l'art. 22 à la date de la dernière restitution, retenu
--     seulement s'il égale au centime le trop-versé sur le dépôt (dépôt − retenues) ;
--     sinon rien n'est acquis et le trop-versé reste dû par le locataire.
-- Les requêtes ci-dessous listent les cas à vérifier ; le calcul de l'art. 22 se
-- refait à la main à partir du loyer mensuel et de l'échéance de l'événement de sortie (3).
-- Les dates sont stockées en UTC (timestamp sans fuseau).

-- 0. Jour de mise en ligne retenu (Paris).
SELECT
  (SELECT "value" FROM "AppSetting" WHERE "key" = 'sublease_late_penalty_cutover') AS mise_en_ligne,
  COALESCE(
    ((SELECT "value" FROM "AppSetting" WHERE "key" = 'sublease_late_penalty_cutover')::timestamptz AT TIME ZONE 'Europe/Paris')::date,
    (now() AT TIME ZONE 'Europe/Paris')::date
  ) AS jour_borne;

-- 1. Restitutions de sous-location datées au plus tard le jour de mise en ligne dont
--    le motif mentionne une majoration de retard (seul le motif de la dernière compte,
--    par bail).
WITH borne AS (
  SELECT COALESCE(
    ((SELECT "value" FROM "AppSetting" WHERE "key" = 'sublease_late_penalty_cutover')::timestamptz AT TIME ZONE 'Europe/Paris')::date,
    (now() AT TIME ZONE 'Europe/Paris')::date
  ) AS jour
)
SELECT
  s.name                 AS societe,
  l.id                   AS bail,
  l."leaseNumber",
  l."isFurnished",
  m.id                   AS mouvement,
  m.type,
  m.amount               AS montant_restitue,
  m.reason               AS motif,
  m."createdAt"          AS date_restitution
FROM "DepositMovement" m
JOIN "Lease" l ON l.id = m."leaseId"
JOIN "Society" s ON s.id = l."societyId"
CROSS JOIN borne b
WHERE l."leaseType" = 'SOUS_LOCATION'
  AND l."deletedAt" IS NULL
  AND m.type IN ('RESTITUTION_PARTIELLE', 'RESTITUTION_TOTALE')
  AND m."createdAt"::date <= b.jour
  AND m.reason ILIKE '%majoration de retard%'
ORDER BY s.name, l."leaseNumber", m."createdAt";

-- 2. Sous-locations dont les restitutions datées au plus tard le jour de mise en ligne
--    dépassent le dépôt (encaissé, ou montant du bail à défaut d'encaissement) moins
--    les retenues : trop-versé à examiner un à un. Sans motif, il n'est acquis que
--    s'il égale au centime le calcul de l'art. 22 ; sinon il reste dû par le locataire.
WITH borne AS (
  SELECT COALESCE(
    ((SELECT "value" FROM "AppSetting" WHERE "key" = 'sublease_late_penalty_cutover')::timestamptz AT TIME ZONE 'Europe/Paris')::date,
    (now() AT TIME ZONE 'Europe/Paris')::date
  ) AS jour
)
SELECT
  s.name                 AS societe,
  l.id                   AS bail,
  l."leaseNumber",
  l."currentRentHT"      AS loyer_ht_periode,
  l."paymentFrequency"   AS periodicite,
  d.encaisse,
  d.retenues,
  d.restitue_avant_borne,
  d.restitue_avant_borne
    - (CASE WHEN d.encaisse > 0 THEN d.encaisse ELSE l."depositAmount" END - d.retenues) AS trop_verse,
  d.derniere_restitution_avant_borne
FROM "Lease" l
JOIN "Society" s ON s.id = l."societyId"
JOIN (
  SELECT
    m."leaseId",
    SUM(CASE WHEN m.type = 'ENCAISSEMENT' THEN m.amount ELSE 0 END) AS encaisse,
    SUM(CASE WHEN m.type = 'RETENUE' THEN m.amount ELSE 0 END)      AS retenues,
    SUM(CASE WHEN m.type IN ('RESTITUTION_PARTIELLE', 'RESTITUTION_TOTALE')
              AND m."createdAt"::date <= b.jour THEN m.amount ELSE 0 END) AS restitue_avant_borne,
    MAX(CASE WHEN m.type IN ('RESTITUTION_PARTIELLE', 'RESTITUTION_TOTALE')
              AND m."createdAt"::date <= b.jour THEN m."createdAt" END)   AS derniere_restitution_avant_borne
  FROM "DepositMovement" m
  CROSS JOIN borne b
  GROUP BY m."leaseId"
) d ON d."leaseId" = l.id
WHERE l."leaseType" = 'SOUS_LOCATION'
  AND l."deletedAt" IS NULL
  AND d.restitue_avant_borne
      > (CASE WHEN d.encaisse > 0 THEN d.encaisse ELSE l."depositAmount" END - d.retenues) + 0.005
ORDER BY s.name, l."leaseNumber";

-- 3. Sorties de sous-location enregistrées sous l'ancienne règle : la description
--    stockée cite encore l'art. 22 et une échéance de restitution. Elle n'est pas
--    réécrite ; l'application la corrige à l'affichage (fiche du bail, historique).
SELECT
  s.name                 AS societe,
  l.id                   AS bail,
  l."leaseNumber",
  e.id                   AS evenement,
  e."eventDate"          AS date_sortie,
  e."dueDate"            AS ancienne_echeance_restitution,
  e.description
FROM "LegalEvent" e
JOIN "Lease" l ON l.id = e."leaseId"
JOIN "Society" s ON s.id = l."societyId"
WHERE l."leaseType" = 'SOUS_LOCATION'
  AND l."deletedAt" IS NULL
  AND e.type = 'AUTRE'
  AND e.title = 'Sortie du locataire'
  AND e.description LIKE '%art. 22 de la loi du 6 juillet 1989%'
ORDER BY s.name, l."leaseNumber", e."eventDate";
