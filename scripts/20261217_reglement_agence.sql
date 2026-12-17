-- Règlement technique « encaissé par l'agence » (comptes rendus de gestion).
--
-- À EXÉCUTER AVANT LE DÉPLOIEMENT du code qui l'utilise (Supabase › SQL Editor),
-- ou laissé à la migration Prisma 20261217010000_reglement_agence (équivalente),
-- appliquée par `prisma migrate deploy` au build.
--
-- Ajoute "Payment"."collectedByAgency" (booléen, faux par défaut). Une
-- confirmation de compte rendu crée, en plus du règlement du virement net, un
-- règlement marqué « encaissé par l'agence » pour la part retenue par l'agence
-- (honoraires, ou tout le montant si le virement net est nul ou négatif) : le
-- compte du locataire est soldé ; ce règlement est exclu du rapprochement
-- bancaire et des écritures de banque.
--
-- Idempotent (test du catalogue), sans CONCURRENTLY, lock_timeout de 5 s.
-- Ajout instantané : valeur par défaut constante, aucune réécriture de la table.
-- Aucune donnée existante n'est modifiée ; contrôle des comptes rendus déjà
-- confirmés : scripts/20261217_controle_reglement_agence.sql (lecture seule).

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

-- Vérification :
-- SELECT column_name, data_type, is_nullable, column_default
-- FROM information_schema.columns
-- WHERE table_name = 'Payment' AND column_name = 'collectedByAgency';
