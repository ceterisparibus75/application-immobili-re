/**
 * Champs financiers verrouillés d'une facture fournisseur (15/12/2026, audit A64-A65).
 *
 * Une facture validée a produit sa charge et son écriture d'achat : modifier
 * ensuite son montant (120 € → 240 €) puis la payer laissait un écart de 120 €
 * entre l'achat et le règlement. Une fois la facture sortie des statuts
 * éditables, ses montants, son fournisseur, sa date, son compte, sa catégorie
 * et son immeuble ne bougent plus — ni par la fiche (`updateSupplierInvoiceData`),
 * ni par une analyse IA terminée après la validation (route `analyze`).
 * Les autres champs (description, échéance, période, locataire…) restent
 * modifiables.
 *
 * Il n'existe pas d'annulation de validation : la correction passe par un avoir
 * du fournisseur et une écriture de régularisation.
 *
 * Module pur (import de type uniquement) : utilisable côté serveur et dans le formulaire.
 */

import type { SupplierInvoiceStatus } from "@/generated/prisma/client";

/** Statuts où la facture n'a encore produit aucune charge ni écriture. */
export const SUPPLIER_INVOICE_EDITABLE_STATUSES = [
  "PENDING_REVIEW",
  "REJECTED",
] as const satisfies readonly SupplierInvoiceStatus[];

export const SUPPLIER_INVOICE_LOCKED_FIELDS = [
  "supplierName",
  "supplierIban",
  "invoiceDate",
  "amountHT",
  "amountVAT",
  "amountTTC",
  "vatRate",
  "accountingAccountId",
  "categoryId",
  "buildingId",
] as const;

export type SupplierInvoiceLockedField = (typeof SUPPLIER_INVOICE_LOCKED_FIELDS)[number];

export const SUPPLIER_INVOICE_LOCKED_MESSAGE =
  "Facture validée : les montants, le fournisseur, son IBAN, la date, le compte, la catégorie et l'immeuble ne sont plus modifiables. " +
  "Pour la corriger, demandez un avoir au fournisseur et passez une écriture de régularisation (la validation ne s'annule pas).";

export const SUPPLIER_INVOICE_ANALYSIS_DISCARDED_MESSAGE =
  "La facture a été validée pendant l'analyse : résultats non appliqués";

export function isSupplierInvoiceFinanciallyEditable(status: string): boolean {
  return (SUPPLIER_INVOICE_EDITABLE_STATUSES as readonly string[]).includes(status);
}

function normalize(value: unknown): string | number | null {
  if (value === undefined || value === null || value === "") return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number") return Math.round(value * 100) / 100;
  if (typeof value === "string") {
    // Date saisie (AAAA-MM-JJ ou ISO) comparée au jour près.
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
    return value.trim();
  }
  return String(value);
}

/**
 * Champs verrouillés que la saisie modifie réellement (un champ absent ou
 * renvoyé à l'identique n'est pas une modification).
 */
export function lockedFieldChanges(
  existing: Partial<Record<SupplierInvoiceLockedField, unknown>>,
  input: Partial<Record<SupplierInvoiceLockedField, unknown>>
): SupplierInvoiceLockedField[] {
  return SUPPLIER_INVOICE_LOCKED_FIELDS.filter(
    (field) => input[field] !== undefined && (field === "supplierIban" || normalize(input[field]) !== normalize(existing[field]))
  );
}
