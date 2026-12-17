-- Contrôle des révisions triennales dont la date de demande vient d'un simple courriel
-- (audit A535, relecture R13, décision « Contrôler puis corriger » du 16/12/2026).
--
-- Avant le correctif A535, le premier courriel « Notifier » fixait `notifiedAt` et
-- `notificationProofId` même en révision triennale, alors que la demande se forme par acte
-- extrajudiciaire ou par lettre recommandée avec demande d'avis de réception (art. R. 145-20
-- du Code de commerce). Ces dates sont à vérifier une par une : la correction (date de la
-- lettre recommandée ou de l'acte, saisie par « Marquer notifiée », ou date effacée) est
-- faite à la main, après examen du dossier.
--
-- Révisions corrigées : depuis la relecture R14, « Marquer notifiée » remet
-- `notificationProofId` à vide ; une révision corrigée à la main sort donc de la section 1.
-- La section 3 repère les dates de demande venues d'un courriel dont la preuve n'a pas pu être
-- rattachée (journal d'audit SEND_EMAIL à moins de 5 minutes de `notifiedAt`, sans saisie
-- manuelle « mark_notified » postérieure).
--
-- LECTURE SEULE : uniquement des SELECT, aucune écriture, aucun verrou durable.
-- Exécutable à tout moment dans Supabase › SQL Editor ; exécuter chaque section séparément.

-- ─── 1. Révisions triennales dont la date de demande est celle d'un courriel ───────────
-- Triennale = régime du bail aujourd'hui OU régime inscrit dans la preuve à l'envoi.
SELECT
  rr.id                                  AS revision_id,
  l."societyId"                          AS societe_id,
  rr."leaseId"                           AS bail_id,
  rr.status                              AS statut_revision,
  rr."notifiedAt"                        AS date_demande_enregistree,
  rr."effectiveDate"                     AS date_effet,
  p.id                                   AS preuve_id,
  p."sentAt"                             AS courriel_envoye_le,
  p.status                               AS statut_courriel,
  l."indexationRegime"                   AS regime_bail_actuel,
  p.evidence ->> 'regime'                AS regime_a_l_envoi,
  p.evidence ->> 'isDemand'              AS valeur_de_demande_inscrite
FROM "RentRevision" rr
JOIN "Lease" l ON l.id = rr."leaseId"
JOIN "EmailDeliveryProof" p ON p.id = rr."notificationProofId"
WHERE rr."notifiedAt" IS NOT NULL
  AND p."entityType" = 'RentRevision'
  AND p.evidence ->> 'type' = 'REVISION_NOTIFICATION'
  AND (l."indexationRegime" = 'REVISION_TRIENNALE' OR p.evidence ->> 'regime' = 'REVISION_TRIENNALE')
ORDER BY l."societyId", rr."notifiedAt";

-- ─── 2. Synthèse par statut de révision ────────────────────────────────────────────────
SELECT rr.status AS statut_revision, count(*) AS revisions_a_verifier
FROM "RentRevision" rr
JOIN "Lease" l ON l.id = rr."leaseId"
JOIN "EmailDeliveryProof" p ON p.id = rr."notificationProofId"
WHERE rr."notifiedAt" IS NOT NULL
  AND p."entityType" = 'RentRevision'
  AND p.evidence ->> 'type' = 'REVISION_NOTIFICATION'
  AND (l."indexationRegime" = 'REVISION_TRIENNALE' OR p.evidence ->> 'regime' = 'REVISION_TRIENNALE')
GROUP BY rr.status
ORDER BY rr.status;

-- ─── 3. Date de demande venue d'un courriel SANS preuve rattachée ─────────────────────
SELECT
  rr.id                  AS revision_id,
  l."societyId"          AS societe_id,
  rr."leaseId"           AS bail_id,
  rr.status              AS statut_revision,
  rr."notifiedAt"        AS date_demande_enregistree,
  a."createdAt"          AS courriel_journalise_le,
  a.details ->> 'regime' AS regime_a_l_envoi
FROM "RentRevision" rr
JOIN "Lease" l ON l.id = rr."leaseId"
JOIN "AuditLog" a
  ON a."entity" = 'RentRevision'
 AND a."entityId" = rr.id
 AND a."societyId" = l."societyId"
 AND a.action = 'SEND_EMAIL'
 AND a.details ->> 'type' = 'REVISION_NOTIFICATION'
 AND abs(extract(epoch FROM (a."createdAt" - rr."notifiedAt"))) < 300
WHERE rr."notifiedAt" IS NOT NULL
  AND rr."notificationProofId" IS NULL
  AND (l."indexationRegime" = 'REVISION_TRIENNALE' OR a.details ->> 'regime' = 'REVISION_TRIENNALE')
  AND NOT EXISTS (
    SELECT 1 FROM "AuditLog" m
    WHERE m."entity" = 'RentRevision'
      AND m."entityId" = rr.id
      AND m."societyId" = l."societyId"
      AND m.details ->> 'action' = 'mark_notified'
      AND m."createdAt" > a."createdAt"
  )
ORDER BY l."societyId", rr."notifiedAt";
