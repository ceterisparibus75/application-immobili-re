-- CONTRÔLE EN LECTURE SEULE — comptes rendus d'agence confirmés avant le
-- règlement « encaissé par l'agence » (migration 20261217010000_reglement_agence).
--
-- Aucune écriture : SELECT seulement, à lancer dans Supabase › SQL Editor
-- APRÈS scripts/20261217_reglement_agence.sql (la colonne doit exister).
--
-- Avant ce changement, la confirmation d'un compte rendu ne créait que le
-- règlement du virement net : la part retenue par l'agence (honoraires, ou
-- tout le TTC si le net était nul ou négatif) restait due sur le compte du
-- locataire. Les comptes rendus déjà confirmés gardent cet écart : cette
-- requête liste leurs factures.
--
-- Factures retenues : facture en gestion de tiers du bail du compte rendu,
-- période comprise dans celle du compte rendu, payée par le compte rendu
-- (règlement de référence « CRG … », ou statut PAYE sans aucun règlement pour
-- un virement nul ou négatif), sans règlement agence, et dont les règlements
-- n'atteignent pas le TTC.
--
-- Colonnes d'aide à la décision :
--   ecart              TTC − règlements : montant du règlement agence manquant ;
--   avoirs_emis        avoirs émis rattachés (une reprise ferait double emploi) ;
--   autres_reglements  règlements autres que le virement du compte rendu
--                      (correction manuelle déjà faite ?) ;
--   reprises_locataire reprises de solde du locataire (même question).
-- Reprise automatique NON écrite : elle n'est sûre que pour une ligne sans
-- avoir, sans autre règlement ni reprise du locataire, et elle change le solde
-- des relevés et quittances déjà émis. À décider ligne à ligne.

SELECT
  mr."id"                         AS compte_rendu,
  mr."leaseId"                    AS bail,
  mr."periodStart"::date          AS debut_compte_rendu,
  mr."periodEnd"::date            AS fin_compte_rendu,
  mr."netTransfer"                AS virement_net,
  i."id"                          AS facture,
  i."invoiceNumber"               AS numero,
  i."tenantId"                    AS locataire,
  i."totalTTC"                    AS ttc,
  COALESCE(p.regle, 0)            AS regle,
  ROUND((i."totalTTC" - COALESCE(p.regle, 0))::numeric, 2) AS ecart,
  COALESCE(cn.avoirs, 0)          AS avoirs_emis,
  COALESCE(p.autres, 0)           AS autres_reglements,
  COALESCE(adj.reprises, 0)       AS reprises_locataire
FROM "ManagementReport" mr
JOIN "Invoice" i
  ON i."leaseId" = mr."leaseId"
 AND i."societyId" = mr."societyId"
 AND i."isThirdPartyManaged" = true
 AND i."invoiceType" <> 'AVOIR'
 AND i."periodStart"::date >= mr."periodStart"::date
 AND i."periodEnd"::date   <= mr."periodEnd"::date
LEFT JOIN LATERAL (
  SELECT
    SUM(pay."amount")                                                        AS regle,
    COUNT(*) FILTER (WHERE COALESCE(pay."reference", '') NOT LIKE 'CRG %')   AS autres,
    COUNT(*) FILTER (WHERE pay."reference" LIKE 'CRG %')                     AS crg,
    COUNT(*) FILTER (WHERE pay."collectedByAgency")                          AS agence
  FROM "Payment" pay
  WHERE pay."invoiceId" = i."id"
) p ON true
LEFT JOIN LATERAL (
  SELECT COUNT(*) AS avoirs
  FROM "Invoice" av
  WHERE av."creditNoteForId" = i."id"
    AND av."status" NOT IN ('BROUILLON', 'ANNULEE')
) cn ON true
LEFT JOIN LATERAL (
  SELECT COUNT(*) AS reprises
  FROM "TenantBalanceAdjustment" tba
  WHERE tba."tenantId" = i."tenantId"
) adj ON true
WHERE mr."isReconciled" = true
  AND COALESCE(p.agence, 0) = 0
  AND (COALESCE(p.crg, 0) > 0 OR (COALESCE(p.regle, 0) = 0 AND i."status" = 'PAYE'))
  AND i."totalTTC" - COALESCE(p.regle, 0) > 0.009
ORDER BY mr."periodStart", mr."id", i."periodStart";
