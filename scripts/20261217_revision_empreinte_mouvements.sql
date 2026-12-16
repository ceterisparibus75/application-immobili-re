-- Empreinte des mouvements d'un compte révisé (audit Codex du 16/12/2026, A161).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « Révision des comptes : une révision validée devient à revoir quand les
-- mouvements changent » : le code lit et écrit cette colonne (tableau de
-- révision, validation d'un compte, contrôle de clôture d'exercice) et
-- échouerait sans elle.
--
-- Additif et idempotent (IF NOT EXISTS) : peut être relancé sans effet.
-- Aucun index, aucune reprise de données : une révision validée sans empreinte
-- (antérieure au correctif) est présentée « à revalider » et bloque la clôture
-- tant qu'elle n'est pas revalidée. Production au 16/12/2026 : aucune révision
-- enregistrée (table "AccountReview" vide).

-- 1. Colonne
ALTER TABLE "AccountReview" ADD COLUMN IF NOT EXISTS "reviewedFingerprint" JSONB;

-- 2. Vérification : la colonne attendue, puis le nombre de révisions validées
--    sans empreinte (à revalider dans l'application).
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'AccountReview'
  AND column_name = 'reviewedFingerprint';

SELECT COUNT(*) AS revisions_validees_sans_empreinte
FROM "AccountReview"
WHERE status = 'REVIEWED'
  AND "reviewedFingerprint" IS NULL;
