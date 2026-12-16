-- MIGRATION-GATED — Compte collectif des comptes auxiliaires (décision du
-- 16/12/2026, audit A390). Équivalent de la migration Prisma
-- 20261216200000_compte_collectif_auxiliaire (exécutée par le build Vercel ;
-- ce script sert à l'appliquer à la main si besoin). Idempotent.
-- Colonne nullable sans valeur par défaut : ajout instantané, aucune réécriture.
-- Aucune donnée n'est modifiée. Contrôle en lecture seule :
-- scripts/20261216_controle_auxiliaires_sans_collectif.sql
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'AccountingAccount'
      AND column_name = 'collectiveAccountCode'
  ) THEN
    ALTER TABLE "AccountingAccount" ADD COLUMN "collectiveAccountCode" TEXT;
  END IF;
END $$;

RESET lock_timeout;
