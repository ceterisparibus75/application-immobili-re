-- ============================================================================
-- NON EXÉCUTÉ — Rattrapage des montants de factures non arrondis au centime
-- (audit A287, 18/12/2026). Lire scripts/20261218_arrondi_centimes.LISEZMOI.md.
--
-- Contexte : jusqu'au correctif A287, le prorata de loyer était enregistré brut
-- (774,1935… € HT, TVA 154,838 €, TTC 929,028 €) alors que le locataire paie
-- 929,03 €. Relevé en production (lecture seule, 16/12/2026) : 185 factures non
-- brouillon portent des totaux "Invoice" (totalHT / totalVAT / totalTTC) non
-- arrondis au centime. Le code corrigé arrondit toute nouvelle pièce
-- (src/lib/invoice-rounding.ts) et fonctionne AVANT comme APRÈS ce script :
-- celui-ci est FACULTATIF (non « migration-gated »), à passer après décision.
--
-- Règle appliquée (identique au code) :
--   * ligne : HT arrondi au centime ; TVA = HT arrondi × taux, arrondie ;
--     TTC = HT + TVA ; prix unitaire = HT arrondi si la quantité vaut 1 (et que
--     le prix unitaire valait déjà le HT de la ligne), sinon inchangé ;
--     si la TVA recalculée s'écarte de plus d'un centime de la TVA enregistrée
--     (ligne saisie avec une TVA qui ne suit pas le taux), la TVA enregistrée
--     est seulement arrondie ;
--   * pièce : totaux = somme des lignes arrondies (pièce sans ligne : chaque
--     total arrondi, TTC = HT + TVA) ;
--   * honoraires de gestion et net attendu (gestion de tiers) : arrondis.
--   Arrondi PostgreSQL round(numeric, 2) : au plus proche, moitié loin de zéro,
--   comme le code.
--
-- Ce que le script MODIFIE : "Invoice" (totaux, honoraires, net attendu) et
-- "InvoiceLine" (totaux, prix unitaire), tous types de pièce confondus
-- (appels de loyer, factures, avoirs, quittances, dépôts).
--
-- Ce qu'il NE TOUCHE PAS :
--   * "Payment" : un règlement est une somme réellement versée (929,03 €) ;
--     les règlements à fraction de centime sont seulement listés (section A5) ;
--   * "JournalEntry" / "JournalEntryLine" : les écritures déjà passées restent
--     telles quelles (elles ont été arrondies à leur création) ; la section A4
--     liste celles où un écart d'au moins un centime apparaîtrait avec les
--     nouveaux totaux, à régulariser à la main par le comptable ;
--   * les statuts des factures (PAYE, PARTIELLEMENT_PAYE…) : aucun recalcul ;
--     le contrôle C3 liste les incohérences éventuelles ;
--   * le XML Factur-X et les PDF déjà émis ("einvoiceXmlUrl", "fileUrl") : ils
--     ne sont ni régénérés ni effacés. Le XML porte déjà des lignes arrondies
--     et les PDF affichent des montants au centime : seules les pièces dont le
--     montant arrondi ne change pas sont modifiées (voir « écartées »).
--
-- Pièces ÉCARTÉES (aucune modification, listées en A2) : pièce non brouillon
-- dont la somme des lignes arrondies diffère d'au moins un centime de l'arrondi
-- de son ancien total (HT, TVA ou TTC). Pour elles, la pièce émise (PDF, XML,
-- règlements, écriture) affiche l'ancien total arrondi : la réécrire créerait
-- un écart d'un centime avec un document déjà remis. Décision au cas par cas.
-- Les brouillons, jamais émis, sont toujours traités.
--
-- Sauvegarde : "_backup_20261218_arrondi_invoice" et
-- "_backup_20261218_arrondi_invoiceline" (première valeur sauvegardée gardée,
-- RLS activée sans politique : invisibles par l'API).
-- Retour arrière :
--   UPDATE "Invoice" i SET "totalHT" = b."totalHT", "totalVAT" = b."totalVAT", "totalTTC" = b."totalTTC",
--     "managementFeeHT" = b."managementFeeHT", "managementFeeVAT" = b."managementFeeVAT",
--     "managementFeeTTC" = b."managementFeeTTC", "expectedNetAmount" = b."expectedNetAmount"
--   FROM "_backup_20261218_arrondi_invoice" b WHERE b.id = i.id;
--   UPDATE "InvoiceLine" l SET "unitPrice" = b."unitPrice", "totalHT" = b."totalHT",
--     "totalVAT" = b."totalVAT", "totalTTC" = b."totalTTC"
--   FROM "_backup_20261218_arrondi_invoiceline" b WHERE b.id = l.id;
--
-- Idempotent : une deuxième exécution ne trouve plus rien à arrondir (hors
-- pièces écartées, qui restent listées). Sans DDL sur les tables métier, sans
-- CONCURRENTLY. Le SQL Editor de Supabase n'affiche que le résultat de la
-- dernière requête : exécuter chaque section séparément pour lire les aperçus.
-- ============================================================================

-- ─── 0. Vues de calcul (temporaires, propres à la session) ───────────────────

CREATE OR REPLACE TEMP VIEW arrondi_lignes AS
SELECT l.id,
       l."invoiceId",
       l.quantity,
       l."unitPrice",
       l."vatRate",
       l."totalHT",
       l."totalVAT",
       l."totalTTC",
       h.ht AS ht_nouveau,
       t.tva AS tva_nouveau,
       h.ht + t.tva AS ttc_nouveau,
       CASE
         WHEN l.quantity = 1 AND abs(l."unitPrice"::numeric - l."totalHT"::numeric) < 0.01 THEN h.ht
         ELSE l."unitPrice"::numeric
       END AS pu_nouveau
FROM "InvoiceLine" l
CROSS JOIN LATERAL (SELECT round(l."totalHT"::numeric, 2) AS ht) h
CROSS JOIN LATERAL (
  SELECT CASE
           WHEN abs(round(h.ht * l."vatRate"::numeric / 100, 2) - l."totalVAT"::numeric) <= 0.011
             THEN round(h.ht * l."vatRate"::numeric / 100, 2)
           ELSE round(l."totalVAT"::numeric, 2)
         END AS tva
) t;

CREATE OR REPLACE TEMP VIEW arrondi_factures AS
WITH sommes AS (
  SELECT "invoiceId",
         sum(ht_nouveau) AS ht,
         sum(tva_nouveau) AS tva,
         bool_or(ht_nouveau <> "totalHT"::numeric OR tva_nouveau <> "totalVAT"::numeric
                 OR ttc_nouveau <> "totalTTC"::numeric OR pu_nouveau <> "unitPrice"::numeric) AS lignes_a_arrondir
  FROM arrondi_lignes
  GROUP BY "invoiceId"
), calcul AS (
  SELECT i.id,
         i."societyId",
         i."invoiceNumber",
         i."invoiceType"::text AS type_piece,
         i.status::text AS statut,
         i."einvoiceGeneratedAt",
         i."einvoicePaymentReportedAt",
         i."totalHT",
         i."totalVAT",
         i."totalTTC",
         COALESCE(s.ht, round(i."totalHT"::numeric, 2)) AS ht_nouveau,
         COALESCE(s.tva, round(i."totalVAT"::numeric, 2)) AS tva_nouveau,
         COALESCE(s.ht + s.tva, round(i."totalHT"::numeric, 2) + round(i."totalVAT"::numeric, 2)) AS ttc_nouveau,
         COALESCE(s.lignes_a_arrondir, false) AS lignes_a_arrondir,
         (i."managementFeeHT"::numeric <> round(i."managementFeeHT"::numeric, 2)
          OR i."managementFeeVAT"::numeric <> round(i."managementFeeVAT"::numeric, 2)
          OR i."managementFeeTTC"::numeric <> round(i."managementFeeTTC"::numeric, 2)
          OR i."expectedNetAmount"::numeric <> round(i."expectedNetAmount"::numeric, 2)) IS TRUE AS honoraires_a_arrondir
  FROM "Invoice" i
  LEFT JOIN sommes s ON s."invoiceId" = i.id
)
SELECT c.*,
       (c.lignes_a_arrondir OR c.honoraires_a_arrondir
        OR c.ht_nouveau <> c."totalHT"::numeric
        OR c.tva_nouveau <> c."totalVAT"::numeric
        OR c.ttc_nouveau <> c."totalTTC"::numeric) AS a_arrondir,
       (c.ht_nouveau = round(c."totalHT"::numeric, 2)
        AND c.tva_nouveau = round(c."totalVAT"::numeric, 2)
        AND c.ttc_nouveau = round(c."totalTTC"::numeric, 2)) AS montant_arrondi_inchange
FROM calcul c;

-- Pièces traitées : à arrondir, et soit brouillon, soit montant arrondi inchangé.
CREATE OR REPLACE TEMP VIEW arrondi_traitees AS
SELECT * FROM arrondi_factures
WHERE a_arrondir AND (statut = 'BROUILLON' OR montant_arrondi_inchange);

-- ─── A. APERÇU (lecture seule) ───────────────────────────────────────────────

-- A1. Volume par statut et type : à traiter / écartées.
SELECT statut, type_piece,
       count(*) FILTER (WHERE statut = 'BROUILLON' OR montant_arrondi_inchange) AS a_traiter,
       count(*) FILTER (WHERE statut <> 'BROUILLON' AND NOT montant_arrondi_inchange) AS ecartees,
       count(*) FILTER (WHERE "einvoiceGeneratedAt" IS NOT NULL) AS dont_factur_x_genere
FROM arrondi_factures
WHERE a_arrondir
GROUP BY statut, type_piece
ORDER BY statut, type_piece;

-- A2. Pièces ÉCARTÉES (non modifiées) : l'arrondi changerait un total d'un centime ou plus.
SELECT s.name AS societe, f."invoiceNumber", f.type_piece, f.statut,
       f."totalHT", f.ht_nouveau, f."totalVAT", f.tva_nouveau, f."totalTTC", f.ttc_nouveau,
       f."einvoiceGeneratedAt" IS NOT NULL AS factur_x_genere
FROM arrondi_factures f
JOIN "Society" s ON s.id = f."societyId"
WHERE f.a_arrondir AND f.statut <> 'BROUILLON' AND NOT f.montant_arrondi_inchange
ORDER BY s.name, f."invoiceNumber";

-- A3. Pièces traitées : ancien et nouveau TTC, règlements (929,028 → 929,03 ; payé 929,03).
SELECT s.name AS societe, t."invoiceNumber", t.type_piece, t.statut,
       t."totalTTC" AS ttc_ancien, t.ttc_nouveau,
       COALESCE((SELECT sum(p.amount) FROM "Payment" p WHERE p."invoiceId" = t.id), 0) AS regle,
       t."einvoiceGeneratedAt" IS NOT NULL AS factur_x_genere,
       t."einvoicePaymentReportedAt" IS NOT NULL AS encaissement_transmis
FROM arrondi_traitees t
JOIN "Society" s ON s.id = t."societyId"
ORDER BY s.name, t."invoiceNumber" NULLS LAST;

-- A4. Écritures de vente DÉJÀ PASSÉES (non modifiées) où un écart d'au moins un
-- centime apparaîtrait avec les nouveaux totaux : compte 411 (TTC) ou 4457 (TVA).
-- Toutes les pièces à arrondir sont listées, traitées ou écartées.
WITH ecritures AS (
  SELECT f.id, f."societyId", f."invoiceNumber", f.statut, f.ttc_nouveau, f.tva_nouveau,
         f.statut = 'BROUILLON' OR f.montant_arrondi_inchange AS traitee,
         je.id AS ecriture_id, je.status::text AS statut_ecriture,
         COALESCE(sum(jl.debit - jl.credit) FILTER (WHERE a.code LIKE '411%'), 0)::numeric AS solde_411,
         COALESCE(sum(jl.credit - jl.debit) FILTER (WHERE a.code LIKE '4457%'), 0)::numeric AS solde_tva
  FROM arrondi_factures f
  JOIN "JournalEntry" je ON je."societyId" = f."societyId" AND je.reference = 'invoice:' || f.id || ':validation'
  JOIN "JournalEntryLine" jl ON jl."journalEntryId" = je.id
  JOIN "AccountingAccount" a ON a.id = jl."accountId"
  WHERE f.a_arrondir
  GROUP BY f.id, f."societyId", f."invoiceNumber", f.statut, f.ttc_nouveau, f.tva_nouveau,
           f.montant_arrondi_inchange, je.id, je.status
)
SELECT s.name AS societe, e."invoiceNumber", e.statut, e.traitee, e.statut_ecriture,
       e.solde_411, e.ttc_nouveau, round(e.solde_411 - e.ttc_nouveau, 2) AS ecart_ttc,
       e.solde_tva, e.tva_nouveau, round(e.solde_tva - e.tva_nouveau, 2) AS ecart_tva
FROM ecritures e
JOIN "Society" s ON s.id = e."societyId"
WHERE abs(e.solde_411 - e.ttc_nouveau) >= 0.005 OR abs(e.solde_tva - e.tva_nouveau) >= 0.005
ORDER BY s.name, e."invoiceNumber";

-- A5. Règlements à fraction de centime (jamais modifiés, pour information).
SELECT s.name AS societe, i."invoiceNumber", p.id AS paiement, p.amount, p."paidAt"
FROM "Payment" p
JOIN "Invoice" i ON i.id = p."invoiceId"
JOIN "Society" s ON s.id = i."societyId"
WHERE p.amount::numeric <> round(p.amount::numeric, 2)
ORDER BY s.name, p."paidAt";

-- ─── B. ARRONDI (écriture) ───────────────────────────────────────────────────

BEGIN;

-- Cibles figées avant toute écriture (les vues se recalculent à chaque lecture).
CREATE TEMP TABLE arrondi_cibles ON COMMIT DROP AS
SELECT id, ht_nouveau, tva_nouveau, ttc_nouveau FROM arrondi_traitees;

-- B1. Sauvegarde (la première valeur sauvegardée est conservée).
CREATE TABLE IF NOT EXISTS "_backup_20261218_arrondi_invoice" (
  id                  text PRIMARY KEY,
  "societyId"         text NOT NULL,
  "invoiceNumber"     text,
  status              text NOT NULL,
  "totalHT"           double precision NOT NULL,
  "totalVAT"          double precision NOT NULL,
  "totalTTC"          double precision NOT NULL,
  "managementFeeHT"   double precision,
  "managementFeeVAT"  double precision,
  "managementFeeTTC"  double precision,
  "expectedNetAmount" double precision,
  "savedAt"           timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE "_backup_20261218_arrondi_invoice" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "_backup_20261218_arrondi_invoiceline" (
  id          text PRIMARY KEY,
  "invoiceId" text NOT NULL,
  "unitPrice" double precision NOT NULL,
  "totalHT"   double precision NOT NULL,
  "totalVAT"  double precision NOT NULL,
  "totalTTC"  double precision NOT NULL,
  "savedAt"   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE "_backup_20261218_arrondi_invoiceline" ENABLE ROW LEVEL SECURITY;

INSERT INTO "_backup_20261218_arrondi_invoice"
  (id, "societyId", "invoiceNumber", status, "totalHT", "totalVAT", "totalTTC",
   "managementFeeHT", "managementFeeVAT", "managementFeeTTC", "expectedNetAmount")
SELECT i.id, i."societyId", i."invoiceNumber", i.status::text, i."totalHT", i."totalVAT", i."totalTTC",
       i."managementFeeHT", i."managementFeeVAT", i."managementFeeTTC", i."expectedNetAmount"
FROM "Invoice" i
JOIN arrondi_cibles c ON c.id = i.id
ON CONFLICT (id) DO NOTHING;

INSERT INTO "_backup_20261218_arrondi_invoiceline" (id, "invoiceId", "unitPrice", "totalHT", "totalVAT", "totalTTC")
SELECT l.id, l."invoiceId", l."unitPrice", l."totalHT", l."totalVAT", l."totalTTC"
FROM "InvoiceLine" l
JOIN arrondi_cibles c ON c.id = l."invoiceId"
ON CONFLICT (id) DO NOTHING;

-- B2. Lignes des pièces traitées.
UPDATE "InvoiceLine" l
SET "totalHT"   = a.ht_nouveau::double precision,
    "totalVAT"  = a.tva_nouveau::double precision,
    "totalTTC"  = a.ttc_nouveau::double precision,
    "unitPrice" = a.pu_nouveau::double precision
FROM arrondi_lignes a
JOIN arrondi_cibles c ON c.id = a."invoiceId"
WHERE a.id = l.id
  AND (a.ht_nouveau <> l."totalHT"::numeric OR a.tva_nouveau <> l."totalVAT"::numeric
       OR a.ttc_nouveau <> l."totalTTC"::numeric OR a.pu_nouveau <> l."unitPrice"::numeric);

-- B3. Totaux des pièces traitées (somme des lignes arrondies), honoraires et net attendu arrondis.
UPDATE "Invoice" i
SET "totalHT"           = c.ht_nouveau::double precision,
    "totalVAT"          = c.tva_nouveau::double precision,
    "totalTTC"          = c.ttc_nouveau::double precision,
    "managementFeeHT"   = round(i."managementFeeHT"::numeric, 2)::double precision,
    "managementFeeVAT"  = round(i."managementFeeVAT"::numeric, 2)::double precision,
    "managementFeeTTC"  = round(i."managementFeeTTC"::numeric, 2)::double precision,
    "expectedNetAmount" = round(i."expectedNetAmount"::numeric, 2)::double precision,
    "updatedAt"         = now()
FROM arrondi_cibles c
WHERE c.id = i.id;

-- B4. Garde-fou : aucune pièce traitée ne doit garder une fraction de centime.
DO $$
DECLARE
  restantes integer;
BEGIN
  SELECT count(*) INTO restantes
  FROM "Invoice" i
  JOIN arrondi_cibles c ON c.id = i.id
  WHERE i."totalHT"::numeric <> round(i."totalHT"::numeric, 2)
     OR i."totalVAT"::numeric <> round(i."totalVAT"::numeric, 2)
     OR i."totalTTC"::numeric <> round(i."totalTTC"::numeric, 2);
  IF restantes > 0 THEN
    RAISE EXCEPTION 'Arrondi interrompu : % pièce(s) traitée(s) gardent une fraction de centime', restantes;
  END IF;
END $$;

COMMIT;

-- ─── C. CONTRÔLES APRÈS (lecture seule) ──────────────────────────────────────

-- C1. Pièces restant à arrondir : attendu = uniquement les pièces écartées (A2).
SELECT statut, count(*) AS restantes
FROM arrondi_factures
WHERE a_arrondir
GROUP BY statut
ORDER BY statut;

-- C2. Pièces traitées dont le total ne vaut pas la somme des lignes (attendu : aucune).
SELECT i."invoiceNumber", i."totalHT", sum(l."totalHT") AS somme_ht, i."totalTTC", sum(l."totalTTC") AS somme_ttc
FROM "Invoice" i
JOIN "_backup_20261218_arrondi_invoice" b ON b.id = i.id
JOIN "InvoiceLine" l ON l."invoiceId" = i.id
GROUP BY i.id, i."invoiceNumber", i."totalHT", i."totalTTC"
HAVING abs(i."totalHT"::numeric - sum(l."totalHT")::numeric) >= 0.005
    OR abs(i."totalTTC"::numeric - sum(l."totalTTC")::numeric) >= 0.005;

-- C3. Reste dû changé par l'arrondi (statuts non modifiés) : pièces dont la
-- situation « soldée / non soldée » (règlements + avoirs émis, tolérance 0,01 €)
-- n'est plus la même avec le nouveau TTC qu'avec l'ancien. Attendu : aucune
-- ligne ; sinon, revoir le statut de la pièce à la main.
WITH pieces AS (
  SELECT i."invoiceNumber", i.status::text AS statut, b."totalTTC" AS ttc_ancien, i."totalTTC" AS ttc_nouveau,
         COALESCE((SELECT sum(p.amount) FROM "Payment" p WHERE p."invoiceId" = i.id), 0)
         - COALESCE((SELECT sum(av."totalTTC") FROM "Invoice" av
                      WHERE av."creditNoteForId" = i.id AND av."invoiceType" = 'AVOIR'
                        AND av.status NOT IN ('BROUILLON', 'ANNULEE') AND av."totalTTC" < 0), 0) AS couvert
  FROM "Invoice" i
  JOIN "_backup_20261218_arrondi_invoice" b ON b.id = i.id
  WHERE i."invoiceType" NOT IN ('AVOIR', 'QUITTANCE') AND i.status <> 'BROUILLON'
)
SELECT "invoiceNumber", statut, ttc_ancien, ttc_nouveau, couvert,
       round((ttc_nouveau - couvert)::numeric, 2) AS reste_du_nouveau
FROM pieces
WHERE (ttc_ancien - couvert > 0.01) <> (ttc_nouveau - couvert > 0.01)
ORDER BY "invoiceNumber";
