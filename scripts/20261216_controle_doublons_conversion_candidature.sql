-- Contrôle en LECTURE SEULE (audit A368, 16/12/2026) — aucune écriture.
-- À exécuter dans le SQL Editor si l'on veut savoir si des conversions de
-- candidatures simultanées ont déjà créé des locataires en double.
--
-- Liste les groupes de locataires NON archivés d'une même société partageant
-- le même courriel normalisé (espaces retirés, minuscules) dont AU MOINS UN a
-- été créé par la conversion d'une candidature (Candidate.convertedTenantId).
-- Les autres doublons de courriel (saisis à la main, voulus : un groupe de 7
-- dans une société le 16/12/2026) ne sont pas listés.
-- Aucune reprise automatique : chaque groupe s'examine au cas par cas.

BEGIN TRANSACTION READ ONLY;

WITH locataires AS (
  SELECT t.id, t."societyId", lower(btrim(t.email)) AS courriel, t."createdAt",
         EXISTS (SELECT 1 FROM "Candidate" c WHERE c."convertedTenantId" = t.id) AS issu_candidature
  FROM "Tenant" t
  WHERE t."deletedAt" IS NULL AND btrim(coalesce(t.email, '')) <> ''
)
SELECT l."societyId",
       l.courriel,
       count(*) AS locataires,
       count(*) FILTER (WHERE l.issu_candidature) AS issus_de_candidatures,
       array_agg(l.id ORDER BY l."createdAt") AS identifiants,
       max(l."createdAt") - min(l."createdAt") AS ecart_creation,
       (SELECT count(*) FROM "Contact" k
         WHERE k."societyId" = l."societyId" AND k."tenantId" = ANY (array_agg(l.id))) AS contacts_rattaches
FROM locataires l
GROUP BY l."societyId", l.courriel
HAVING count(*) > 1 AND bool_or(l.issu_candidature)
ORDER BY ecart_creation, l."societyId", l.courriel;

ROLLBACK;
