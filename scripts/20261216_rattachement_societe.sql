-- ============================================================================
-- Abonnements : date de rattachement d'une société à son propriétaire
-- (décision « Toujours en dernier » du 16/12/2026).
-- MIGRATION-GATED : à appliquer AVANT le déploiement du code (Prisma lit toutes
-- les colonnes de "Society"). La migration Prisma
-- prisma/migrations/20261216460000_societe_date_rattachement fait la même chose
-- au build Vercel (`prisma migrate deploy`) ; ce script sert à l'appliquer à la
-- main avant.
--
-- Idempotent, additif. Colonne nullable sans défaut : ajout instantané, aucune
-- réécriture de la table. Aucune donnée n'est modifiée : NULL = « date de
-- création » dans l'ordre de couverture.
-- ============================================================================
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'Society'
      AND column_name = 'ownerAttachedAt'
  ) THEN
    ALTER TABLE "Society" ADD COLUMN "ownerAttachedAt" TIMESTAMP(3);
  END IF;
END $$;

RESET lock_timeout;

-- Contrôle (lecture seule) : la colonne existe.
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = current_schema() AND table_name = 'Society' AND column_name = 'ownerAttachedAt';
