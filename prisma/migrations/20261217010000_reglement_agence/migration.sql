-- Règlement technique « encaissé par l'agence » (comptes rendus de gestion).
-- Équivalent idempotent de scripts/20261217_reglement_agence.sql.
-- Colonne booléenne NOT NULL DEFAULT false : ajout instantané (valeur par
-- défaut non volatile, catalogue seulement, aucune réécriture de la table).
-- Aucune donnée existante n'est modifiée : les comptes rendus déjà confirmés
-- se contrôlent avec scripts/20261217_controle_reglement_agence.sql (lecture
-- seule). Rejouable après échec (migration listée dans FAILED_CANDIDATES de
-- scripts/prisma-migrate-safe.sh).
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'Payment'
      AND column_name = 'collectedByAgency'
  ) THEN
    ALTER TABLE "Payment" ADD COLUMN "collectedByAgency" BOOLEAN NOT NULL DEFAULT false;
  END IF;
END $$;

RESET lock_timeout;
