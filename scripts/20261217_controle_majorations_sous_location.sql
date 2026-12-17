-- Contrôle des majorations de retard (art. 22) déjà versées sur une sous-location
-- (relectures adverses R17 et R18 ; règle « Motif, ou calcul exact »).
--
-- LECTURE SEULE : aucune écriture. À exécuter dans le SQL Editor de Supabase
-- (production) après le déploiement, pour vérification. Aucune migration associée.
--
-- La sous-location n'a plus de majoration de 10 % pour restitution tardive du dépôt
-- (art. 8 de la loi du 6 juillet 1989 : « Les autres dispositions de la présente loi
-- ne sont pas applicables au contrat de sous-location »). Règle appliquée par
-- l'application (src/lib/lease-exit.ts, computeDepositSettlement) :
--   - seules les restitutions enregistrées AVANT le 18/12/2026 00:00 UTC
--     (SUBLEASE_LATE_PENALTY_CUTOVER) peuvent porter une majoration « déjà versée » ;
--     au-delà, aucune majoration n'est jamais reconnue ;
--   - motif d'abord : montant « dont majoration de retard … € » du motif de la
--     DERNIÈRE restitution qui en porte un (jamais de somme des motifs) ;
--   - sans motif : calcul de l'art. 22 à la date de la dernière restitution, retenu
--     seulement s'il égale au centime le trop-versé sur le dépôt (dépôt − retenues) ;
--     sinon rien n'est acquis et le trop-versé reste dû par le locataire.
-- Les requêtes ci-dessous listent les cas à vérifier ; le calcul de l'art. 22 se
-- refait à la main à partir du loyer mensuel et de l'échéance de l'événement de sortie (3).
-- Les dates sont stockées en UTC (timestamp sans fuseau).

-- 1. Restitutions de sous-location antérieures à la bascule dont le motif mentionne
--    une majoration de retard (seul le motif de la dernière compte, par bail).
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
WHERE l."leaseType" = 'SOUS_LOCATION'
  AND l."deletedAt" IS NULL
  AND m.type IN ('RESTITUTION_PARTIELLE', 'RESTITUTION_TOTALE')
  AND m."createdAt" < TIMESTAMP '2026-12-18 00:00:00'
  AND m.reason ILIKE '%majoration de retard%'
ORDER BY s.name, l."leaseNumber", m."createdAt";

-- 2. Sous-locations dont les restitutions antérieures à la bascule dépassent le dépôt
--    (encaissé, ou montant du bail à défaut d'encaissement) moins les retenues :
--    trop-versé à examiner un à un. Sans motif, il n'est acquis que s'il égale au
--    centime le calcul de l'art. 22 ; sinon il reste dû par le locataire.
SELECT
  s.name                 AS societe,
  l.id                   AS bail,
  l."leaseNumber",
  l."currentRentHT"      AS loyer_ht_periode,
  l."paymentFrequency"   AS periodicite,
  d.encaisse,
  d.retenues,
  d.restitue_avant_bascule,
  d.restitue_avant_bascule
    - (CASE WHEN d.encaisse > 0 THEN d.encaisse ELSE l."depositAmount" END - d.retenues) AS trop_verse,
  d.derniere_restitution_avant_bascule
FROM "Lease" l
JOIN "Society" s ON s.id = l."societyId"
JOIN (
  SELECT
    m."leaseId",
    SUM(CASE WHEN m.type = 'ENCAISSEMENT' THEN m.amount ELSE 0 END) AS encaisse,
    SUM(CASE WHEN m.type = 'RETENUE' THEN m.amount ELSE 0 END)      AS retenues,
    SUM(CASE WHEN m.type IN ('RESTITUTION_PARTIELLE', 'RESTITUTION_TOTALE')
              AND m."createdAt" < TIMESTAMP '2026-12-18 00:00:00' THEN m.amount ELSE 0 END) AS restitue_avant_bascule,
    MAX(CASE WHEN m.type IN ('RESTITUTION_PARTIELLE', 'RESTITUTION_TOTALE')
              AND m."createdAt" < TIMESTAMP '2026-12-18 00:00:00' THEN m."createdAt" END)   AS derniere_restitution_avant_bascule
  FROM "DepositMovement" m
  GROUP BY m."leaseId"
) d ON d."leaseId" = l.id
WHERE l."leaseType" = 'SOUS_LOCATION'
  AND l."deletedAt" IS NULL
  AND d.restitue_avant_bascule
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
