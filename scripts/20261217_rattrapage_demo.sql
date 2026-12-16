-- Rattrapage des anciennes données de démonstration (audit A264, 17/12/2026).
--
-- NE PAS EXÉCUTER SANS DÉCISION DU PROPRIÉTAIRE. Production seulement
-- (ziehiuvtskzategrhqgs) ; à passer APRÈS scripts/20261217_societe_demo.sql
-- (l'option A utilise la colonne "isDemo").
--
-- Constat en lecture seule du 17/12/2026 : une seule société de production
-- contient des données de l'ancien bouton « Explorer une démo » (repérables par
-- le nom d'immeuble « Résidence Les Orchidées (démo) », les lots « … (démo) »,
-- le locataire demo-locataire@mygestia.example, les numéros DEMO-… et le lot
-- d'import "demo-onboarding") :
--   société cmn0i838h0001u1twh40z9zsg « SCI Démo Patrimoine » — société de
--   démonstration du jeu d'essai (SIRET 12345678901234), sans propriétaire
--   (ownerId NULL), sans aucun membre, abonnement STARTER résilié ;
--   démo chargée le 17/04/2026 (version d'alors : immeuble, 2 lots, locataire,
--   bail cmo2r05j3000464m2rcyxlwb6 de 850 € HT avec TVA 20 %, sans facture ni
--   banque) ; depuis, la tâche generate-drafts y a créé 8 appels de loyer
--   BROUILLON de 1 020 € TTC (mai à décembre 2026, 8 lignes), jamais envoyés,
--   sans paiement — preuve du risque signalé par l'audit.
--   Aucune autre société : 0 facture DEMO-…, 0 compte « Compte loyers - démo »,
--   0 mouvement "demo-onboarding" ailleurs. 6 sociétés au total en production.
--
-- Deux options, au choix ; chacune est idempotente et vérifie la cible.
--   A. Marquer la société comme société de démonstration : elle sort des
--      tâches planifiées (plus de brouillons), des courriels et des
--      statistiques. Réversible, rien n'est effacé.
--   B. Supprimer l'ancienne démonstration et les 8 brouillons qu'elle a
--      engendrés (la société reste, vide de ces données).
-- (Option C, supprimer toute la société : SQL seulement — sans propriétaire,
-- le bouton « Supprimer la démo » ne la vise pas ; non préparée ici.)

-- 0. Contrôle préalable (lecture seule) : doit rendre 1 immeuble, 2 lots,
--    1 locataire, 1 bail, 8 factures BROUILLON, 0 paiement, 0 membre.
SELECT
  (SELECT COUNT(*) FROM "Building" WHERE "societyId" = 'cmn0i838h0001u1twh40z9zsg' AND name = 'Résidence Les Orchidées (démo)') AS immeubles_demo,
  (SELECT COUNT(*) FROM "Lot" l JOIN "Building" b ON b.id = l."buildingId" WHERE b."societyId" = 'cmn0i838h0001u1twh40z9zsg' AND l.description LIKE '%(démo)') AS lots_demo,
  (SELECT COUNT(*) FROM "Tenant" WHERE "societyId" = 'cmn0i838h0001u1twh40z9zsg' AND email = 'demo-locataire@mygestia.example') AS locataires_demo,
  (SELECT COUNT(*) FROM "Lease" WHERE id = 'cmo2r05j3000464m2rcyxlwb6' AND "societyId" = 'cmn0i838h0001u1twh40z9zsg') AS baux_demo,
  (SELECT COUNT(*) FROM "Invoice" WHERE "leaseId" = 'cmo2r05j3000464m2rcyxlwb6' AND status = 'BROUILLON') AS brouillons,
  (SELECT COUNT(*) FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId" WHERE i."leaseId" = 'cmo2r05j3000464m2rcyxlwb6') AS paiements,
  (SELECT COUNT(*) FROM "UserSociety" WHERE "societyId" = 'cmn0i838h0001u1twh40z9zsg') AS membres;

-- ─── Option A : marquer la société comme démonstration ─────────────────────
-- UPDATE "Society"
-- SET "isDemo" = true
-- WHERE id = 'cmn0i838h0001u1twh40z9zsg'
--   AND "ownerId" IS NULL
--   AND NOT EXISTS (SELECT 1 FROM "UserSociety" WHERE "societyId" = 'cmn0i838h0001u1twh40z9zsg');

-- ─── Option B : supprimer l'ancienne démonstration ─────────────────────────
-- Ordre imposé par les clés RESTRICT (Invoice → Tenant, Lease → Lot/Tenant,
-- LeaseTenantHistory → Tenant, Lot → Building). Les lignes de facture suivent
-- par cascade. Ne supprime que des factures BROUILLON sans paiement du bail
-- de démonstration ; s'il en existe une autre, la suppression du locataire
-- échoue et la transaction est annulée.
-- BEGIN;
-- DELETE FROM "Invoice"
--   WHERE "leaseId" = 'cmo2r05j3000464m2rcyxlwb6'
--     AND "societyId" = 'cmn0i838h0001u1twh40z9zsg'
--     AND status = 'BROUILLON'
--     AND NOT EXISTS (SELECT 1 FROM "Payment" p WHERE p."invoiceId" = "Invoice".id);
-- DELETE FROM "LeaseTenantHistory" WHERE "leaseId" = 'cmo2r05j3000464m2rcyxlwb6';
-- DELETE FROM "Lease" WHERE id = 'cmo2r05j3000464m2rcyxlwb6' AND "societyId" = 'cmn0i838h0001u1twh40z9zsg';
-- DELETE FROM "Lot" WHERE "buildingId" IN (
--   SELECT id FROM "Building" WHERE "societyId" = 'cmn0i838h0001u1twh40z9zsg' AND name = 'Résidence Les Orchidées (démo)'
-- ) AND description LIKE '%(démo)';
-- DELETE FROM "Building" WHERE "societyId" = 'cmn0i838h0001u1twh40z9zsg' AND name = 'Résidence Les Orchidées (démo)';
-- DELETE FROM "Tenant" WHERE "societyId" = 'cmn0i838h0001u1twh40z9zsg' AND email = 'demo-locataire@mygestia.example';
-- COMMIT;

-- Vérification après l'option choisie : relancer le contrôle 0 (option B :
-- tout à 0 sauf membres) et, pour l'option A :
-- SELECT id, name, "isDemo" FROM "Society" WHERE id = 'cmn0i838h0001u1twh40z9zsg';
