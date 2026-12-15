// Numérotation des factures, avoirs et quittances (décision du 14/12/2026).
//
// Une ligne de compteur par société, série et année (table
// "InvoiceNumberSequence", créée par scripts/20261214_compteurs_numerotation_factures.sql).
// L'attribution se fait en une seule instruction SQL :
//   INSERT … ON CONFLICT ("societyId", "series", "year") DO UPDATE
//     SET "lastValue" = … + 1 RETURNING "lastValue"
// appelée DANS la transaction qui émet la facture. La ligne du compteur reste
// verrouillée jusqu'à la fin de cette transaction : deux émissions simultanées
// sont sérialisées (numéros distincts et consécutifs) et une émission annulée
// rend son numéro (pas de trou). Jamais de max()+1.
//
// Le numéro est attribué à l'émission (validation d'un brouillon, quittance,
// facture d'un compte rendu de gestion), jamais au brouillon.
//
// Fenêtre de déploiement : tant que l'ancien code tourne encore, il incrémente
// les anciens compteurs de "Society" (nextInvoiceNumber…). Le nouveau compteur
// prend donc toujours le plus grand des deux (GREATEST) ; une fois l'ancien
// code retiré, ces colonnes ne bougent plus et ne servent que de plancher.

import { Prisma } from "@/generated/prisma/client";
import type { InvoiceType } from "@/generated/prisma/client";

/** Séries de numérotation indépendantes au sein d'une société. */
export type NumberingSeries = "FACTURE" | "AVOIR" | "QUITTANCE";

/** Série d'un type de facture : avoirs et quittances ont leur propre suite ;
 *  appels de loyer, régularisations, refacturations, dépôts de garantie et
 *  factures de compte rendu de gestion partagent la suite « FACTURE ». */
export function numberingSeriesFor(invoiceType: InvoiceType): NumberingSeries {
  if (invoiceType === "AVOIR") return "AVOIR";
  if (invoiceType === "QUITTANCE") return "QUITTANCE";
  return "FACTURE";
}

/** Ancien compteur de "Society" de la série, ramené à 0 s'il porte sur une autre année. */
function legacyCounterSql(series: NumberingSeries, year: number): Prisma.Sql {
  switch (series) {
    case "AVOIR":
      return Prisma.sql`CASE WHEN s."creditNoteNumberYear" = ${year}::int THEN s."nextCreditNoteNumber" ELSE 0 END`;
    case "QUITTANCE":
      return Prisma.sql`CASE WHEN s."receiptNumberYear" = ${year}::int THEN s."nextReceiptNumber" ELSE 0 END`;
    case "FACTURE":
      return Prisma.sql`CASE WHEN s."invoiceNumberYear" = ${year}::int THEN s."nextInvoiceNumber" ELSE 0 END`;
  }
}

/** Requête d'attribution (exportée pour les tests). Paramétrée, sans concaténation. */
export function buildAllocationQuery(societyId: string, series: NumberingSeries, year: number): Prisma.Sql {
  return Prisma.sql`
    WITH alloc AS (
      INSERT INTO "InvoiceNumberSequence" ("id", "societyId", "series", "year", "lastValue", "createdAt", "updatedAt")
      SELECT gen_random_uuid()::text, s.id, ${series}::text, ${year}::int, ${legacyCounterSql(series, year)} + 1, now(), now()
      FROM "Society" s
      WHERE s.id = ${societyId}
      ON CONFLICT ("societyId", "series", "year") DO UPDATE
        SET "lastValue" = GREATEST("InvoiceNumberSequence"."lastValue" + 1, EXCLUDED."lastValue"),
            "updatedAt" = now()
      RETURNING "lastValue", "societyId"
    )
    SELECT alloc."lastValue" AS "lastValue", s."invoicePrefix" AS "invoicePrefix"
    FROM alloc
    JOIN "Society" s ON s.id = alloc."societyId"
  `;
}

/**
 * Attribue le prochain numéro d'une série. À appeler uniquement dans la
 * transaction qui émet la facture (le verrou du compteur dure jusqu'au commit).
 */
export async function allocateInvoiceSequenceValue(
  tx: Prisma.TransactionClient,
  societyId: string,
  series: NumberingSeries,
  year: number
): Promise<{ value: number; invoicePrefix: string | null }> {
  const rows = await tx.$queryRaw<Array<{ lastValue: number; invoicePrefix: string | null }>>(
    buildAllocationQuery(societyId, series, year)
  );
  if (!rows || rows.length === 0) throw new Error("Société introuvable pour la numérotation");
  return { value: Number(rows[0].lastValue), invoicePrefix: rows[0].invoicePrefix };
}

/** Préfixe d'avoir : les deux derniers caractères du préfixe remplacés par « AV » (MTGOI → MTGAV, FAC → FAV). */
export function creditNotePrefix(invoicePrefix: string | null): string {
  // « ?? » et non « || » : comportement historique conservé (format inchangé).
  const prefix = invoicePrefix?.toUpperCase() ?? "FAC";
  return prefix.length >= 2 ? prefix.slice(0, -2) + "AV" : prefix + "AV";
}

/** Format affiché : PRÉFIXE-AAAA-NNNN (préfixe société, dérivé « …AV » pour les avoirs, « QIT » pour les quittances). */
export function formatInvoiceNumber(
  series: NumberingSeries,
  invoicePrefix: string | null,
  year: number,
  value: number
): string {
  const prefix =
    series === "QUITTANCE" ? "QIT" : series === "AVOIR" ? creditNotePrefix(invoicePrefix) : invoicePrefix?.toUpperCase() || "FAC";
  return `${prefix}-${year}-${String(value).padStart(4, "0")}`;
}

/** Attribue et formate le prochain numéro de la série pour l'année civile en cours. */
export async function allocateInvoiceNumber(
  tx: Prisma.TransactionClient,
  societyId: string,
  series: NumberingSeries
): Promise<string> {
  const year = new Date().getFullYear();
  const { value, invoicePrefix } = await allocateInvoiceSequenceValue(tx, societyId, series, year);
  return formatInvoiceNumber(series, invoicePrefix, year, value);
}
