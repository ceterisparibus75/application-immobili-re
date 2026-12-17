-- Contrôle des planifications de rapports encore actives sur une société supprimée
-- (suppression logique « Society.isActive = false ») — audit A564, relecture du 17/12/2026.
--
-- LECTURE SEULE : uniquement des SELECT, aucune écriture, aucun verrou durable.
-- À exécuter dans Supabase › SQL Editor ; le SQL Editor n'affiche que le résultat de la
-- dernière requête : exécuter chaque section séparément.
--
-- Depuis le correctif A564, `deleteSociety` désactive les planifications de la société et
-- la tâche send-reports écarte toute société inactive : ces lignes ne partent plus. Elles
-- restent néanmoins « actives » en base si la société a été supprimée AVANT le correctif.
-- Si la section 1 renvoie plus de 0, exécuter
-- scripts/20261216_desactivation_planifications_societes_inactives.sql (idempotent).

-- ─── 1. Nombre de planifications concernées — attendu : 0 ────────────────────
SELECT count(*) AS planifications_actives_societes_inactives
FROM "ReportSchedule" rs
JOIN "Society" s ON s.id = rs."societyId"
WHERE rs."isActive" = true
  AND s."isActive" = false;

-- ─── 2. Détail (sans les adresses des destinataires) ─────────────────────────
SELECT rs.id               AS planification,
       rs.name             AS nom,
       rs.frequency        AS frequence,
       rs."nextRunAt"      AS prochaine_echeance,
       rs."lastSentAt"     AS dernier_envoi,
       cardinality(rs.recipients) AS nb_destinataires,
       s.id                AS societe,
       s.name              AS societe_nom,
       s."updatedAt"       AS societe_modifiee_le
FROM "ReportSchedule" rs
JOIN "Society" s ON s.id = rs."societyId"
WHERE rs."isActive" = true
  AND s."isActive" = false
ORDER BY s.name, rs.name;
