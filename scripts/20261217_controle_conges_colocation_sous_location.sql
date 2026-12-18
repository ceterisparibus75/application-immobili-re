-- Contrôle des congés déjà enregistrés sur une colocation meublée ou une
-- sous-location (relecture adverse R15 et décision du 17/12/2026).
--
-- LECTURE SEULE : aucune écriture, aucun verrou au-delà d'une lecture ordinaire.
-- À exécuter dans le SQL Editor de Supabase (production), après le déploiement,
-- pour vérification à la main. Aucune migration associée.
--
-- Avant ce correctif, le congé (« Congé donné par … », LegalEvent de type CONGE)
-- d'une colocation ou d'une sous-location était calculé selon la règle du logement
-- vide (art. 15 I de la loi du 6 juillet 1989 : bailleur 6 mois, locataire 3 mois,
-- 1 mois réduit). Désormais :
-- - colocation meublée (case « Logement meublé » cochée) : art. 25-8 — bailleur
--   3 mois, locataire 1 mois, pas de préavis réduit ;
-- - sous-location (meublée ou vide) : délais prévus au contrat de sous-location
--   (art. 8 : « Les autres dispositions de la présente loi ne sont pas applicables
--   au contrat de sous-location »), aucune date de sortie calculée.
-- Les congés existants n'ont PAS été modifiés : leur date de sortie prévue
-- ("dueDate") et leur description restent ceux de l'ancien calcul. Cette requête
-- les liste pour vérification ; la correction éventuelle se fait sur la fiche du
-- bail (sortie du locataire), jamais par une mise à jour en masse.

SELECT
  s.name                         AS societe,
  l.id                           AS bail,
  l."leaseNumber",
  l."leaseType",
  l."isFurnished",
  CASE
    WHEN l."leaseType" = 'SOUS_LOCATION' THEN 'Sous-location : délais du contrat (art. 8)'
    ELSE 'Colocation meublée : art. 25-8 (bailleur 3 mois, locataire 1 mois)'
  END                            AS regle_actuelle,
  e.id                           AS conge,
  e.title                        AS titre,
  e."eventDate"                  AS reception_du_conge,
  e."dueDate"                    AS sortie_prevue_ancien_calcul,
  e.status                       AS statut_du_conge,
  l.status                       AS statut_du_bail,
  l."exitDate"                   AS sortie_enregistree,
  e.description
FROM "LegalEvent" e
JOIN "Lease" l ON l.id = e."leaseId"
JOIN "Society" s ON s.id = l."societyId"
WHERE e.type = 'CONGE'
  AND l."deletedAt" IS NULL
  AND (
    (l."leaseType" = 'COLOCATION' AND l."isFurnished" = true)
    OR l."leaseType" = 'SOUS_LOCATION'
  )
ORDER BY s.name, l."leaseNumber", e."eventDate";
