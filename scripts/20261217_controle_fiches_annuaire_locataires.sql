-- Contrôle en LECTURE SEULE des fiches d'annuaire liées aux locataires
-- (audit A589-A590, revue R17 I3 et M4 — 17/12/2026). Aucune écriture :
-- rejouable à tout moment, avant ou après le déploiement.
--
-- Règle : une fiche liée (Contact.tenantId) reprend du locataire le type
-- « LOCATAIRE », le nom (raison sociale, ou « prénom nom »), le champ
-- « Société » (représentant légal d'une personne morale, vide pour une
-- personne physique), le courriel et les téléphones (contactDataFromTenant,
-- src/lib/tenant-contact-sync.ts). Les écarts relevés ici seront annoncés par
-- « Synchroniser les locataires » avant tout remplacement.

BEGIN TRANSACTION READ ONLY;

-- 1. Fiches créées à la conversion d'une candidature avec une société
--    (personne physique : le champ « Société » devrait être vide — I3).
SELECT c."societyId", c.id AS contact_id, c."tenantId", c.name, c.company
FROM "Contact" c
JOIN "Tenant" t ON t.id = c."tenantId"
WHERE t."entityType" = 'PERSONNE_PHYSIQUE'
  AND NULLIF(btrim(c.company), '') IS NOT NULL
ORDER BY c."societyId", c.name;

-- 2. Synthèse par société des écarts entre fiche liée et locataire actif.
SELECT
  c."societyId",
  count(*) FILTER (WHERE c."contactType" <> 'LOCATAIRE') AS type_different,
  count(*) FILTER (WHERE t."entityType" = 'PERSONNE_PHYSIQUE' AND NULLIF(btrim(c.company), '') IS NOT NULL) AS societe_sur_personne_physique,
  count(*) FILTER (WHERE t."entityType" = 'PERSONNE_MORALE'
                   AND NULLIF(btrim(c.company), '') IS DISTINCT FROM NULLIF(btrim(t."legalRepName"), '')) AS representant_different,
  count(*) FILTER (WHERE NULLIF(btrim(c.email), '') IS DISTINCT FROM NULLIF(btrim(t.email), '')) AS courriel_different,
  count(*) FILTER (WHERE NULLIF(btrim(c.phone), '') IS DISTINCT FROM NULLIF(btrim(t.phone), '')) AS telephone_different,
  count(*) FILTER (WHERE NULLIF(btrim(c.mobile), '') IS DISTINCT FROM NULLIF(btrim(t.mobile), '')) AS mobile_different
FROM "Contact" c
JOIN "Tenant" t ON t.id = c."tenantId"
WHERE t."deletedAt" IS NULL
GROUP BY c."societyId"
ORDER BY c."societyId";

-- 3. Fiches restées actives de locataires archivés ou fusionnés (A589) :
--    retirées de l'annuaire, après annonce, par la synchronisation suivante.
SELECT c."societyId", count(*) AS fiches_actives_de_locataires_archives
FROM "Contact" c
JOIN "Tenant" t ON t.id = c."tenantId"
WHERE c."isActive" AND t."deletedAt" IS NOT NULL
GROUP BY c."societyId"
ORDER BY c."societyId";

ROLLBACK;
