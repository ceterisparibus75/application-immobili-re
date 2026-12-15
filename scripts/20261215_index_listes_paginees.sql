-- Index facultatifs des listes paginées côté serveur (15/12/2026).
--
-- Les listes Factures / Quittances, Baux, Locataires, Immeubles et Lots
-- filtrent, trient et paginent en base (src/lib/list-query.ts). Le code ne
-- dépend PAS de ces index : il fonctionne sans, ils accélèrent seulement les
-- grosses sociétés. Idempotent (IF NOT EXISTS), additif, sans verrou long :
-- CONCURRENTLY ne peut pas tourner dans une transaction — dans Supabase ›
-- SQL Editor, exécuter les instructions une par une (ou sans BEGIN/COMMIT).
--
-- ---------------------------------------------------------------------------
-- 1. Tri par défaut et pagination stable (B-tree).
-- ---------------------------------------------------------------------------

-- Registre des factures : société, puis échéance décroissante (tri par défaut), id en départage.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Invoice_societyId_dueDate_id_idx"
  ON "Invoice" ("societyId", "dueDate" DESC, "id" DESC);

-- Registre des factures trié par montant.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Invoice_societyId_totalTTC_idx"
  ON "Invoice" ("societyId", "totalTTC");

-- Baux par société, non supprimés, statut puis début (tri par défaut).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Lease_societyId_deletedAt_status_startDate_idx"
  ON "Lease" ("societyId", "deletedAt", "status", "startDate" DESC);

-- Lots : filtre statut par immeuble.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Lot_buildingId_status_idx"
  ON "Lot" ("buildingId", "status");

-- ---------------------------------------------------------------------------
-- 2. Recherche « contient » insensible à la casse (ILIKE '%…%') : trigrammes.
--    Sans ces index, la recherche parcourt les lignes de la société (déjà
--    restreintes par l'index societyId) : suffisant jusqu'à quelques dizaines
--    de milliers de factures.
-- ---------------------------------------------------------------------------

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Invoice_invoiceNumber_trgm_idx"
  ON "Invoice" USING gin ("invoiceNumber" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Tenant_lastName_trgm_idx"
  ON "Tenant" USING gin ("lastName" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Tenant_companyName_trgm_idx"
  ON "Tenant" USING gin ("companyName" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Tenant_displayName_trgm_idx"
  ON "Tenant" USING gin ("displayName" gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Building_name_trgm_idx"
  ON "Building" USING gin ("name" gin_trgm_ops);

-- Contrôle (lecture seule) : index présents.
-- SELECT indexname FROM pg_indexes
--  WHERE indexname LIKE '%\_trgm\_idx' OR indexname IN (
--    'Invoice_societyId_dueDate_id_idx', 'Invoice_societyId_totalTTC_idx',
--    'Lease_societyId_deletedAt_status_startDate_idx', 'Lot_buildingId_status_idx');
