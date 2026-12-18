-- Désactivation des planifications de rapports encore actives sur une société supprimée
-- (suppression logique « Society.isActive = false ») — audit A564, relecture du 17/12/2026.
--
-- À exécuter par l'utilisateur dans Supabase › SQL Editor, seulement si la section 1 de
-- scripts/20261216_controle_planifications_societes_inactives.sql renvoie plus de 0.
-- Idempotent : une seconde exécution ne modifie aucune ligne. Aucune suppression ; seul
-- « isActive » passe à false. Si la planification est un jour réactivée
-- (`updateReportSchedule`, décision du 17/12/2026 « Rattraper la période ») : une échéance
-- manquée de la période en cours est gardée et le rapport part au passage suivant ; les
-- périodes antérieures sont sautées (échéance ramenée au 1er de la période en cours).
-- Aucun changement de schéma.

SET lock_timeout = '5s';

BEGIN;

UPDATE "ReportSchedule" rs
SET "isActive" = false,
    "updatedAt" = now()
FROM "Society" s
WHERE s.id = rs."societyId"
  AND s."isActive" = false
  AND rs."isActive" = true;

COMMIT;

RESET lock_timeout;

-- Vérification — attendu : 0
SELECT count(*) AS planifications_actives_societes_inactives
FROM "ReportSchedule" rs
JOIN "Society" s ON s.id = rs."societyId"
WHERE rs."isActive" = true
  AND s."isActive" = false;
