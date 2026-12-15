-- Compteurs de numérotation des factures (décision du 14/12/2026).
--
-- Numérotation continue, sans trou ni doublon, même en émission simultanée :
-- une ligne de compteur par société, série (FACTURE, AVOIR, QUITTANCE) et
-- année, incrémentée par INSERT … ON CONFLICT DO UPDATE … RETURNING dans la
-- transaction d'émission (src/lib/invoice-numbering.ts).
--
-- À exécuter dans Supabase › SQL Editor AVANT de déployer le code qui
-- l'utilise. Idempotent : réexécutable sans effet de bord (la table n'est
-- créée qu'une fois, l'amorçage ne fait jamais reculer un compteur).
--
-- ---------------------------------------------------------------------------
-- 0. Contrôle préalable (lecture seule) — doublons de numéros par société.
--    L'index unique "Invoice_societyId_invoiceNumber_key" existe depuis la
--    migration de référence (baseline du 26/04/2026) : cette requête doit
--    renvoyer 0 ligne. Si elle en renvoie, ne pas aller plus loin et traiter
--    les doublons d'abord (l'index serait absent de la base).
--
-- SELECT "societyId", "invoiceNumber", count(*) AS nb
-- FROM "Invoice"
-- WHERE "invoiceNumber" IS NOT NULL
-- GROUP BY "societyId", "invoiceNumber"
-- HAVING count(*) > 1
-- ORDER BY nb DESC;
--
-- Présence de l'index unique (doit renvoyer 1 ligne) :
-- SELECT indexname FROM pg_indexes
-- WHERE tablename = 'Invoice' AND indexname = 'Invoice_societyId_invoiceNumber_key';
-- ---------------------------------------------------------------------------

BEGIN;

-- 1. Table des compteurs
CREATE TABLE IF NOT EXISTS "InvoiceNumberSequence" (
  "id"        TEXT         NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "societyId" TEXT         NOT NULL,
  "series"    TEXT         NOT NULL,
  "year"      INTEGER      NOT NULL,
  "lastValue" INTEGER      NOT NULL DEFAULT 0,
  CONSTRAINT "InvoiceNumberSequence_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceNumberSequence_societyId_series_year_key"
  ON "InvoiceNumberSequence" ("societyId", "series", "year");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'InvoiceNumberSequence_societyId_fkey'
  ) THEN
    ALTER TABLE "InvoiceNumberSequence"
      ADD CONSTRAINT "InvoiceNumberSequence_societyId_fkey"
      FOREIGN KEY ("societyId") REFERENCES "Society"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS activée sans politique, comme les autres tables publiques : l'API
-- Supabase (anon / authenticated) n'y a aucun accès ; seule l'application
-- (Prisma, rôle propriétaire) lit et écrit.
ALTER TABLE "InvoiceNumberSequence" ENABLE ROW LEVEL SECURITY;

-- 2. Amorçage : chaque compteur part du plus grand numéro déjà émis pour la
--    clé (société, série, année), et au moins de l'ancien compteur de
--    "Society" pour l'année qu'il porte. Numéros au format PRÉFIXE-AAAA-NNNN :
--    l'année et le rang sont lus en fin de numéro, quel que soit le préfixe
--    (un changement de préfixe en cours d'année ne relance pas la suite).
--    Les numéros d'un autre format (reprises, imports) sont ignorés ; l'index
--    unique reste le dernier rempart.
WITH emis AS (
  SELECT
    i."societyId",
    CASE i."invoiceType"::text
      WHEN 'AVOIR' THEN 'AVOIR'
      WHEN 'QUITTANCE' THEN 'QUITTANCE'
      ELSE 'FACTURE'
    END AS series,
    (regexp_match(i."invoiceNumber", '-([0-9]{4})-([0-9]{1,9})$'))[1]::int AS year,
    (regexp_match(i."invoiceNumber", '-([0-9]{4})-([0-9]{1,9})$'))[2]::int AS rang
  FROM "Invoice" i
  WHERE i."invoiceNumber" ~ '-[0-9]{4}-[0-9]{1,9}$'
),
anciens AS (
  SELECT id AS "societyId", 'FACTURE' AS series, "invoiceNumberYear" AS year, "nextInvoiceNumber" AS rang
  FROM "Society" WHERE "invoiceNumberYear" > 0 AND "nextInvoiceNumber" > 0
  UNION ALL
  SELECT id, 'AVOIR', "creditNoteNumberYear", "nextCreditNoteNumber"
  FROM "Society" WHERE "creditNoteNumberYear" > 0 AND "nextCreditNoteNumber" > 0
  UNION ALL
  SELECT id, 'QUITTANCE', "receiptNumberYear", "nextReceiptNumber"
  FROM "Society" WHERE "receiptNumberYear" > 0 AND "nextReceiptNumber" > 0
),
amorces AS (
  SELECT "societyId", series, year, max(rang) AS "lastValue"
  FROM (SELECT * FROM emis UNION ALL SELECT * FROM anciens) t
  GROUP BY "societyId", series, year
)
INSERT INTO "InvoiceNumberSequence" ("id", "societyId", "series", "year", "lastValue", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, a."societyId", a.series, a.year, a."lastValue", now(), now()
FROM amorces a
JOIN "Society" s ON s.id = a."societyId"
ON CONFLICT ("societyId", "series", "year") DO UPDATE
  SET "lastValue" = GREATEST("InvoiceNumberSequence"."lastValue", EXCLUDED."lastValue"),
      "updatedAt" = now();

COMMIT;

-- 3. Contrôles (lecture seule)
--
-- Compteurs amorcés :
-- SELECT s.name, q.series, q.year, q."lastValue"
-- FROM "InvoiceNumberSequence" q JOIN "Society" s ON s.id = q."societyId"
-- ORDER BY s.name, q.series, q.year;
--
-- RLS activée (doit renvoyer true) :
-- SELECT relrowsecurity FROM pg_class WHERE relname = 'InvoiceNumberSequence';
