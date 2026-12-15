/**
 * Formats et libellés du PDF des factures, avoirs et quittances (invoice-pdf.tsx).
 * Fonctions pures, testées sans rendu PDF.
 */

/**
 * Espaces insécables et étroites → espace simple : Helvetica (@react-pdf) ne
 * rend pas U+202F, séparateur de milliers d'Intl.NumberFormat("fr-FR").
 */
export function sanitizeSpaces(str: string): string {
  return str.replace(/[\u00A0\u2000-\u200B\u2028\u2029\u202F\u205F\u3000]/g, " ");
}

/** Montant en euros au format français (« -360,00 € »). */
export function formatEuro(value: number): string {
  // Évite « -0,00 € » pour un solde arrondi à zéro.
  const v = Math.abs(value) < 0.005 ? 0 : value;
  return sanitizeSpaces(new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(v));
}

/** Taux de TVA au format français : « 20 % », « 5,5 % », « 2,1 % », « 0 % ». */
export function formatVatRate(rate: number): string {
  return sanitizeSpaces(new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(rate)) + " %";
}

/** « Émise le » pour une facture, « Émis le » pour un avoir. */
export function issueDateLabel(isAvoir: boolean): string {
  return isAvoir ? "Émis le" : "Émise le";
}

export type AccountSituation = {
  /** Solde réel du compte locataire après ce document (négatif = crédit du locataire). */
  balance: number;
  /** Montant imprimé sur la ligne de solde : sans signe moins quand le solde est en faveur du locataire (le libellé le dit déjà). */
  displayAmount: number;
  /** Libellé de la ligne de solde, sans la date. */
  label: string;
  /** Date d'échéance à afficher après le libellé, ou null (avoir, solde créditeur). */
  showDueDate: boolean;
  /** Phrase d'explication au-dessus du tableau. */
  explanation: string;
};

/**
 * Situation de compte imprimée sous les totaux.
 *
 * Même convention que le compte locataire (tenant-balances.ts) : facture en
 * débit, avoir en crédit (signe forcé : la base stocke parfois l'avoir en
 * positif), règlements en crédit. Aucun plafonnement à zéro : un solde négatif
 * est un crédit en faveur du locataire et s'affiche comme tel.
 */
export function computeAccountSituation(data: {
  invoiceType?: string;
  isAvoir: boolean;
  totalTTC: number;
  previousBalance: number;
  payments: Array<{ amount: number }>;
}): AccountSituation {
  if (data.invoiceType === "QUITTANCE") {
    return {
      balance: data.previousBalance,
      displayAmount: Math.abs(data.previousBalance),
      label: data.previousBalance < 0 ? "Solde en votre faveur" : "Solde du compte",
      showDueDate: false,
      explanation: "Cette quittance constate un règlement déjà comptabilisé. Elle ne modifie pas le solde.",
    };
  }
  const paid = data.payments.reduce((sum, p) => sum + p.amount, 0);
  const signedTotal = data.isAvoir ? -Math.abs(data.totalTTC) : data.totalTTC;
  const balance = Math.round((data.previousBalance + signedTotal - paid) * 100) / 100;
  const inFavour = balance < -0.005;
  const displayAmount = inFavour ? Math.abs(balance) : balance;

  if (data.isAvoir) {
    return {
      balance,
      displayAmount,
      label: inFavour ? "Solde en votre faveur" : "Nouveau solde",
      showDueDate: false,
      explanation: inFavour
        ? "Retrouvez ci-dessous le solde de votre compte après prise en compte de cet avoir. Il est en votre faveur : ce montant vous sera remboursé ou viendra en déduction de vos prochaines échéances."
        : "Retrouvez ci-dessous le solde de votre compte après prise en compte de cet avoir, qui vient en déduction du montant précédemment dû.",
    };
  }
  if (inFavour) {
    return {
      balance,
      displayAmount,
      label: "Solde en votre faveur",
      showDueDate: false,
      explanation:
        "Votre compte reste créditeur après cette facture : aucun paiement n'est attendu. Le montant ci-dessous est en votre faveur.",
    };
  }
  return {
    balance,
    displayAmount,
    label: "Total à payer au",
    showDueDate: true,
    explanation:
      "Retrouvez ci-dessous la somme totale dont vous êtes redevable. Il s'agit du montant de votre solde précédent auquel s'ajoute le montant de cette facture.",
  };
}

/** Récapitulatif par taux (art. 242 nonies A, I-11° ann. II CGI) : total HT et taxe de chaque taux, distinctement. */
export function vatBreakdown(lines: Array<{ vatRate: number; totalHT: number; totalTTC: number }>): Array<{ rate: number; baseHT: number; vat: number }> {
  const byRate = new Map<number, { baseHT: number; vat: number }>();
  for (const l of lines) {
    const cur = byRate.get(l.vatRate) ?? { baseHT: 0, vat: 0 };
    cur.baseHT += l.totalHT;
    cur.vat += l.totalTTC - l.totalHT;
    byRate.set(l.vatRate, cur);
  }
  return [...byRate.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([rate, v]) => ({ rate, baseHT: Math.round(v.baseHT * 100) / 100, vat: Math.round(v.vat * 100) / 100 }));
}

/** Quantité et prix unitaire HT d'une ligne (art. 242 nonies A, I-8°) : à défaut, quantité 1 et prix = total HT. */
export function lineQuantityAndUnitPrice(line: { quantity?: number | null; unitPrice?: number | null; totalHT: number }): { quantity: number; unitPrice: number } {
  const quantity = line.quantity && line.quantity !== 0 ? line.quantity : 1;
  const unitPrice = line.unitPrice ?? Math.round((line.totalHT / quantity) * 100) / 100;
  return { quantity, unitPrice };
}

export function formatQuantity(q: number): string {
  return Number.isInteger(q) ? String(q) : q.toLocaleString("fr-FR", { maximumFractionDigits: 3 });
}
