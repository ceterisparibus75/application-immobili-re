-- Contrôle des majorations de retard (art. 22) déjà versées sur une sous-location
-- (relecture adverse R17 et décision du 17/12/2026, « Acquise si déjà versée »).
--
-- LECTURE SEULE : aucune écriture. À exécuter dans le SQL Editor de Supabase
-- (production) après le déploiement, pour vérification. Aucune migration associée.
--
-- Depuis le 17/12/2026, la sous-location n'a plus de majoration de 10 % pour
-- restitution tardive du dépôt (art. 8 de la loi du 6 juillet 1989 : « Les autres
-- dispositions de la présente loi ne sont pas applicables au contrat de
-- sous-location »). Une majoration versée avant ce changement reste acquise :
-- l'application la reconnaît (motif « dont majoration de retard … € » de la
-- restitution, ou calcul de l'ancienne règle à la date de la dernière restitution,
-- jamais plus que le trop-versé) et l'affiche « Majoration de retard déjà versée »,
-- sans reste dû par le locataire. Cette requête liste ces dépôts pour vérification.

-- 1. Restitutions de sous-location dont le motif mentionne une majoration de retard.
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
  AND m.reason ILIKE '%majoration de retard%'
ORDER BY s.name, l."leaseNumber", m."createdAt";

-- 2. Sous-locations dont les restitutions dépassent le dépôt encaissé moins les
--    retenues (trop-versé possible, motif absent ou modifié) : à examiner une à une.
SELECT
  s.name                 AS societe,
  l.id                   AS bail,
  l."leaseNumber",
  SUM(CASE WHEN m.type = 'ENCAISSEMENT' THEN m.amount ELSE 0 END)                              AS encaisse,
  SUM(CASE WHEN m.type = 'RETENUE' THEN m.amount ELSE 0 END)                                   AS retenues,
  SUM(CASE WHEN m.type IN ('RESTITUTION_PARTIELLE', 'RESTITUTION_TOTALE') THEN m.amount ELSE 0 END) AS restitue,
  MAX(CASE WHEN m.type IN ('RESTITUTION_PARTIELLE', 'RESTITUTION_TOTALE') THEN m."createdAt" END)   AS derniere_restitution
FROM "Lease" l
JOIN "Society" s ON s.id = l."societyId"
JOIN "DepositMovement" m ON m."leaseId" = l.id
WHERE l."leaseType" = 'SOUS_LOCATION'
  AND l."deletedAt" IS NULL
GROUP BY s.name, l.id, l."leaseNumber"
HAVING SUM(CASE WHEN m.type IN ('RESTITUTION_PARTIELLE', 'RESTITUTION_TOTALE') THEN m.amount ELSE 0 END)
     > SUM(CASE WHEN m.type = 'ENCAISSEMENT' THEN m.amount ELSE 0 END)
       - SUM(CASE WHEN m.type = 'RETENUE' THEN m.amount ELSE 0 END) + 0.005
ORDER BY s.name, l."leaseNumber";
