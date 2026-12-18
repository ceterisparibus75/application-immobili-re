-- ============================================================================
-- Comptabilité : clôture et FEC (audit externe du 16/12/2026, A294 à A298).
-- MIGRATION-GATED : la partie 1 doit être appliquée AVANT le déploiement du
-- code (Prisma lit toutes les colonnes de "JournalEntryLine"). La migration
-- Prisma prisma/migrations/20261216130000_comptabilite_fec_ligne_figee fait la
-- même chose au build Vercel (`prisma migrate deploy`) ; ce script sert à
-- l'appliquer à la main avant, et à contrôler les données.
--
-- Partie 1 — structure (idempotente, additive) : colonne "fecFrozenRow" et
--            index unique partiel du numéro FEC par exercice
-- Partie 2 — aperçu en LECTURE SEULE (à passer et à lire avant toute reprise)
-- Partie 3 — reprise des données : AUCUNE écriture SQL. Les exercices déjà
--            clos sont repris par l'application (bouton « Reprendre la
--            clôture », page Comptabilité › Exercices et clôture), qui calcule
--            les lignes FEC avec le même code que l'export. Le SQL ne réécrit
--            jamais une écriture validée ou numérotée.
-- ============================================================================

-- ─── Partie 1 — structure ───────────────────────────────────────────────────
-- Ligne FEC figée à la clôture (A297). Nullable, sans défaut : ajout
-- instantané, aucune réécriture de la table.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'JournalEntryLine'
      AND column_name = 'fecFrozenRow'
  ) THEN
    ALTER TABLE "JournalEntryLine" ADD COLUMN "fecFrozenRow" TEXT;
  END IF;
END $$;

-- Unicité du numéro FEC dans un exercice (relecture du chantier, point 9) :
-- index unique PARTIEL, les écritures non numérotées (NULL) n'y figurent pas.
-- Production au 16/12/2026 : 0 doublon. Construction non CONCURRENTLY, dans
-- un bloc DO (CREATE INDEX CONCURRENTLY y est interdit) : écritures de la
-- table bloquées le temps de la construction, quelques secondes. Prisma
-- n'enveloppe pas la migration dans une transaction : l'atomicité vient du
-- bloc DO lui-même (une instruction, donc une transaction implicite : le
-- contrôle des doublons et la création réussissent ou échouent ensemble),
-- l'idempotence des tests IF NOT EXISTS (un rejeu après échec reprend là où
-- la migration s'est arrêtée ; migration listée dans FAILED_CANDIDATES de
-- scripts/prisma-migrate-safe.sh). Un doublon existant fait échouer la
-- création avec un message explicite (rien n'est modifié).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'JournalEntry_fiscalYearId_fecEcritureNum_key'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM "JournalEntry"
      WHERE "fecEcritureNum" IS NOT NULL
      GROUP BY "fiscalYearId", "fecEcritureNum"
      HAVING COUNT(*) > 1
    ) THEN
      RAISE EXCEPTION 'Numéros FEC en double dans un exercice : corrigez-les (requête 2.3 de scripts/20261216_comptabilite_fec.sql) avant de créer l''index unique.';
    END IF;
    CREATE UNIQUE INDEX "JournalEntry_fiscalYearId_fecEcritureNum_key"
      ON "JournalEntry" ("fiscalYearId", "fecEcritureNum")
      WHERE "fecEcritureNum" IS NOT NULL;
  END IF;
END $$;

RESET lock_timeout;

-- ─── Partie 2 — aperçu en lecture seule ─────────────────────────────────────
-- Centimes calculés EXACTEMENT comme l'application (Math.round(montant × 100)) :
-- floor(montant * 100 + 0.5) en double précision. round(numeric) n'est pas
-- équivalent : la conversion double → numeric arrondit déjà (1,005 × 100 vaut
-- 100,49999999999999 en double, 100 pour Math.round, mais 100,5 → 101 en
-- numeric). Identique pour des montants positifs ; un montant négatif est de
-- toute façon signalé (montant_negatif). Aucune instruction ci-dessous n'écrit.
-- Ensemble des écritures d'un exercice : celles rattachées à l'exercice
-- ("fiscalYearId"), comme la clôture, la numérotation et le FEC de
-- l'application (relecture A3) ; la requête 2.6 liste les écritures datées
-- hors de leur exercice.

-- 2.1 (A294 / A295) Écritures non conformes une à une : déséquilibrées au
-- centime, sans lignes, montant négatif, ligne débit + crédit ou sans montant.
-- Dans un exercice OUVERT : elles bloquent désormais la validation (brouillon)
-- et la clôture ; à corriger par le comptable. Dans un exercice CLOS : elles
-- bloquent déjà l'export FEC ; régularisation à décider avec l'expert-comptable
-- (jamais de réécriture d'une écriture clôturée).
WITH lignes AS (
  SELECT
    e."id" AS entry_id,
    e."societyId",
    e."fiscalYearId",
    e."piece",
    e."entryDate",
    e."status",
    e."fecEcritureNum",
    floor(l."debit" * 100 + 0.5) AS debit_c,
    floor(l."credit" * 100 + 0.5) AS credit_c
  FROM "JournalEntry" e
  LEFT JOIN "JournalEntryLine" l ON l."journalEntryId" = e."id"
)
SELECT
  s."name" AS societe,
  fy."year" AS exercice,
  fy."isClosed" AS exercice_clos,
  x.entry_id,
  x."piece",
  x."entryDate"::date AS date_ecriture,
  x."status",
  x."fecEcritureNum",
  COALESCE(SUM(x.debit_c), 0) / 100.0 AS total_debit,
  COALESCE(SUM(x.credit_c), 0) / 100.0 AS total_credit,
  (COALESCE(SUM(x.debit_c), 0) - COALESCE(SUM(x.credit_c), 0)) / 100.0 AS ecart,
  COUNT(x.debit_c) = 0 AS sans_lignes,
  bool_or(x.debit_c < 0 OR x.credit_c < 0) AS montant_negatif,
  bool_or(x.debit_c <> 0 AND x.credit_c <> 0) AS ligne_debit_et_credit,
  bool_or(x.debit_c = 0 AND x.credit_c = 0) AS ligne_sans_montant
FROM lignes x
JOIN "Society" s ON s."id" = x."societyId"
LEFT JOIN "FiscalYear" fy ON fy."id" = x."fiscalYearId"
GROUP BY s."name", fy."year", fy."isClosed", x.entry_id, x."piece", x."entryDate", x."status", x."fecEcritureNum"
HAVING COUNT(x.debit_c) = 0
    OR COALESCE(SUM(x.debit_c), 0) <> COALESCE(SUM(x.credit_c), 0)
    OR bool_or(x.debit_c < 0 OR x.credit_c < 0)
    OR bool_or(x.debit_c <> 0 AND x.credit_c <> 0)
    OR bool_or(x.debit_c = 0 AND x.credit_c = 0)
ORDER BY s."name", fy."year", x."entryDate";

-- 2.2 (A296 / A297) Exercices clos à reprendre, mêmes compteurs que l'état de
-- finalisation de l'application (loadCloseFinalizationStatus) : écritures non
-- verrouillées, écritures sans numéro FEC (validées ou non), écritures non
-- validées (la reprise est refusée tant qu'il en reste), lignes d'écritures
-- numérotées non figées. Chaque exercice listé affiche « Clôture à reprendre ».
SELECT
  s."name" AS societe,
  fy."year" AS exercice,
  fy."closedAt",
  (SELECT COUNT(*) FROM "JournalEntry" e
    WHERE e."fiscalYearId" = fy."id" AND e."status" <> 'CLOTUREE') AS ecritures_non_verrouillees,
  (SELECT COUNT(*) FROM "JournalEntry" e
    WHERE e."fiscalYearId" = fy."id" AND e."fecEcritureNum" IS NULL) AS ecritures_sans_numero,
  (SELECT COUNT(*) FROM "JournalEntry" e
    WHERE e."fiscalYearId" = fy."id" AND (NOT e."isValidated" OR e."status" = 'BROUILLON')) AS ecritures_non_validees,
  (SELECT COUNT(*) FROM "JournalEntryLine" l
    JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
    WHERE e."fiscalYearId" = fy."id" AND e."fecEcritureNum" IS NOT NULL
      AND l."fecFrozenRow" IS NULL) AS lignes_non_figees
FROM "FiscalYear" fy
JOIN "Society" s ON s."id" = fy."societyId"
WHERE fy."isClosed"
ORDER BY s."name", fy."year";

-- 2.3 Numéros FEC en double dans un même exercice (bloquent l'export).
SELECT e."societyId", e."fiscalYearId", e."fecEcritureNum", COUNT(*) AS nb
FROM "JournalEntry" e
WHERE e."fecEcritureNum" IS NOT NULL
GROUP BY e."societyId", e."fiscalYearId", e."fecEcritureNum"
HAVING COUNT(*) > 1
ORDER BY nb DESC;

-- 2.4 (A298) Codes auxiliaires de propriétaires en collision dans une société
-- (mêmes 8 premiers caractères d'identifiant). L'application leur donne
-- désormais l'identifiant entier ; les exercices déjà figés gardent le code de
-- la clôture.
WITH aux AS (
  SELECT DISTINCT e."societyId", l."auxiliaryProprietaireId" AS proprietaire_id
  FROM "JournalEntryLine" l
  JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
  WHERE l."auxiliaryProprietaireId" IS NOT NULL
)
SELECT
  a."societyId",
  'AUX-' || upper(left(a.proprietaire_id, 8)) AS code_court,
  COUNT(*) AS nb_proprietaires,
  string_agg(a.proprietaire_id || ' (' || p."label" || ')', ', ') AS proprietaires
FROM aux a
JOIN "Proprietaire" p ON p."id" = a.proprietaire_id
GROUP BY a."societyId", upper(left(a.proprietaire_id, 8))
HAVING COUNT(*) > 1;

-- 2.5 Usage du compte auxiliaire propriétaire (si 0 : A298 sans objet en production).
SELECT COUNT(*) AS lignes_avec_auxiliaire_proprietaire
FROM "JournalEntryLine"
WHERE "auxiliaryProprietaireId" IS NOT NULL;

-- 2.6 (A3) Écritures hors exercice : rattachées à un exercice mais datées en
-- dehors (jour comptable de Paris, bornes incluses). Point bloquant de clôture.
SELECT
  s."name" AS societe,
  fy."year" AS exercice,
  e."id",
  e."piece",
  (e."entryDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date AS jour_comptable,
  e."status"
FROM "JournalEntry" e
JOIN "FiscalYear" fy ON fy."id" = e."fiscalYearId"
JOIN "Society" s ON s."id" = e."societyId"
WHERE (e."entryDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date
      NOT BETWEEN (fy."startDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date
              AND (fy."endDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date
ORDER BY s."name", fy."year", e."entryDate";

-- ─── Partie 3 — reprise ─────────────────────────────────────────────────────
-- Aucune instruction : la reprise se fait exercice par exercice dans
-- l'application (« Reprendre la clôture »), après lecture de la partie 2.
-- Elle refuse un exercice contenant une écriture non validée (citée), puis
-- verrouille les écritures, attribue les numéros FEC manquants à la suite du
-- plus grand numéro existant (à-nouveaux puis ordre chronologique de
-- validation ; jamais de renumérotation) et fige les lignes non figées, dans
-- une transaction sous le verrou exclusif de l'exercice.
-- Contrôle après reprise : relancer 2.2 (toutes les colonnes à 0).
