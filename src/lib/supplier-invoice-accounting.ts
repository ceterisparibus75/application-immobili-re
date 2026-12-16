/**
 * Écriture d'achat d'une facture fournisseur (15/12/2026, audit A41).
 *
 * Facture de 120 € TTC dont 20 € de TVA : la charge est débitée du HT (100 €),
 * la TVA déductible de 20 €, le fournisseur (401) crédité de 120 €. Avant ce
 * module, un compte de TVA absent donnait débit 100 / crédit 120 et un HT non
 * renseigné débit 140 / crédit 120, sans bloquer la validation.
 *
 * Règles :
 * - HT manquant : HT = TTC − TVA ; TVA manquante : TVA = TTC − HT ; les deux
 *   manquants : facture sans TVA (HT = TTC).
 * - HT + TVA doit égaler le TTC au centime, sinon la validation est refusée.
 * - Société en franchise en base (`vatRegime` = FRANCHISE, art. 293 B du CGI) :
 *   elle ne déduit pas la TVA, la charge est débitée du TTC.
 * - Société assujettie sans compte de TVA déductible (44566, 44562 pour une
 *   immobilisation) : validation refusée, jamais d'écriture déséquilibrée.
 * - L'écriture passe par `assertBalancedEntry` avant sa création.
 *
 * Module pur, sans dépendance hors `journal-balance`.
 */

import { assertBalancedEntry } from "@/lib/journal-balance";

export class SupplierInvoiceAccountingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupplierInvoiceAccountingError";
  }
}

export type SupplierInvoiceAmounts = {
  ht: number;
  vat: number;
  ttc: number;
};

function toCents(value: number): number {
  return Math.round(value * 100);
}

function fromCents(cents: number): number {
  return cents / 100;
}

function euros(cents: number): string {
  return `${(cents / 100).toFixed(2).replace(".", ",")} €`;
}

export function computeSupplierInvoiceAmounts(input: {
  amountTTC: number;
  amountHT?: number | null;
  amountVAT?: number | null;
}): SupplierInvoiceAmounts {
  const ttcCents = toCents(input.amountTTC);
  const hasHT = input.amountHT != null && Number.isFinite(input.amountHT);
  const hasVAT = input.amountVAT != null && Number.isFinite(input.amountVAT);
  let htCents: number;
  let vatCents: number;
  if (hasHT && hasVAT) {
    htCents = toCents(input.amountHT!);
    vatCents = toCents(input.amountVAT!);
  } else if (hasVAT) {
    vatCents = toCents(input.amountVAT!);
    htCents = ttcCents - vatCents;
  } else if (hasHT) {
    htCents = toCents(input.amountHT!);
    vatCents = ttcCents - htCents;
  } else {
    htCents = ttcCents;
    vatCents = 0;
  }

  if (ttcCents <= 0) {
    throw new SupplierInvoiceAccountingError("Le montant TTC doit être positif.");
  }
  if (htCents < 0 || vatCents < 0) {
    throw new SupplierInvoiceAccountingError(
      `Montants incohérents : HT ${euros(htCents)} et TVA ${euros(vatCents)} pour un TTC de ${euros(ttcCents)}. Corrigez les montants avant de valider.`
    );
  }
  if (htCents + vatCents !== ttcCents) {
    throw new SupplierInvoiceAccountingError(
      `Montants incohérents : HT ${euros(htCents)} + TVA ${euros(vatCents)} ne font pas le TTC de ${euros(ttcCents)}. Corrigez les montants avant de valider.`
    );
  }
  return { ht: fromCents(htCents), vat: fromCents(vatCents), ttc: fromCents(ttcCents) };
}

export type PurchaseEntryLine = {
  accountId: string;
  debit: number;
  credit: number;
  label: string;
};

export function buildSupplierInvoicePurchaseLines(input: {
  amounts: SupplierInvoiceAmounts;
  chargeAccountId: string;
  supplierAccountId: string;
  /** Compte de TVA déductible trouvé, null s'il manque. */
  vatAccountId: string | null;
  isFixedAsset: boolean;
  /** Société en franchise en base : TVA non déductible, incluse dans la charge. */
  vatFranchise: boolean;
  chargeLabel: string;
  supplierLabel: string;
}): PurchaseEntryLine[] {
  const { amounts } = input;
  const deductVat = amounts.vat > 0 && !input.vatFranchise;
  if (deductVat && !input.vatAccountId) {
    const code = input.isFixedAsset ? "44562" : "44566";
    throw new SupplierInvoiceAccountingError(
      `Compte de TVA déductible ${code} introuvable : créez-le dans le plan comptable (Comptabilité › Plan comptable) avant de valider cette facture.`
    );
  }

  // Ligne de charge omise si son montant arrondi au centime est nul (facture
  // de TVA seule, HT 0) : la règle unique refuse une ligne sans montant
  // (relecture R1).
  const chargeAmount = deductVat ? amounts.ht : amounts.ttc;
  const lines: PurchaseEntryLine[] = [];
  if (Math.round(chargeAmount * 100) !== 0) {
    lines.push({
      accountId: input.chargeAccountId,
      debit: chargeAmount,
      credit: 0,
      label: input.chargeLabel,
    });
  }
  if (deductVat) {
    lines.push({
      accountId: input.vatAccountId!,
      debit: amounts.vat,
      credit: 0,
      label: input.isFixedAsset ? "TVA déductible sur immobilisations" : "TVA déductible",
    });
  }
  lines.push({
    accountId: input.supplierAccountId,
    debit: 0,
    credit: amounts.ttc,
    label: input.supplierLabel,
  });

  assertBalancedEntry(lines);
  return lines;
}
