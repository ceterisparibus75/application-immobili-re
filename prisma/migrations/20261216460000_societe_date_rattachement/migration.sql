-- Date de rattachement d'une société à son propriétaire (décision « Toujours en
-- dernier » du 16/12/2026, modèle « un abonnement par propriétaire »).
-- Équivalent idempotent de scripts/20261216_rattachement_societe.sql.
-- Colonne nullable sans valeur par défaut : ajout instantané (catalogue
-- seulement), aucune réécriture de la table. Les sociétés existantes ne sont PAS
-- remplies : NULL signifie « date de création » dans l'ordre de couverture
-- (société de facturation, puis COALESCE("ownerAttachedAt", "createdAt")).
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
