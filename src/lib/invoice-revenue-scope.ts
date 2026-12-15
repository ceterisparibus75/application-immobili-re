import type { InvoiceStatus, InvoiceType, Prisma } from "@/generated/prisma/client";
import { CREDIT_NOTE_NOT_EMITTED_STATUSES } from "@/lib/invoice-outstanding";

/**
 * Règle unique « périmètre revenu » (17/12/2026) : quelles factures comptent
 * comme revenus facturés, et pour quel montant. Pendant de la règle des impayés
 * (`src/lib/invoice-unpaid.ts`).
 *
 * Une ligne compte dans les revenus facturés d'une période quand :
 * 1. elle est émise : ni BROUILLON (non émise) ni ANNULEE (brouillon abandonné).
 *    Une facture IRRECOUVRABLE reste facturée : la perte se constate ailleurs,
 *    elle n'efface pas la facturation ;
 * 2. c'est une facture de revenu (`REVENUE_INVOICE_TYPES` : appel de loyer,
 *    régularisation de charges, refacturation) — jamais une QUITTANCE (reçu d'un
 *    paiement déjà appelé : la compter doublerait l'appel de loyer) ni un dépôt
 *    de garantie (somme à restituer, pas un revenu) ;
 *    OU c'est un AVOIR émis, de montant négatif, qui vient en déduction : avoir
 *    libre (régularisation remboursée) ou rattaché à une facture de revenu émise.
 *    Un avoir rattaché à une facture annulée (ancienne « annulation + avoir »),
 *    à une quittance ou à un dépôt de garantie n'est pas déduit ;
 * 3. sa date de rattachement — début de la période facturée (`periodStart`), à
 *    défaut date d'émission (`issueDate`) — est comprise entre les bornes
 *    inférieure ET supérieure de la période (incluses). Un avoir reprend la
 *    période de sa facture d'origine : il se déduit du même mois.
 *
 * Montant : `totalTTC` (négatif pour un avoir). Revenus nets = somme des lignes.
 *
 * Outils : `invoiceRevenueWhere` (filtre Prisma, société obligatoire),
 * `INVOICE_REVENUE_SELECT` (champs à charger), `invoiceRevenueAmount` /
 * `sumInvoiceRevenue` (montant net, qui revérifie le périmètre sur la ligne).
 * Écrans alignés : tableau de bord (revenus du mois, graphique 12 mois,
 * rendement brut, principaux locataires de l'export PDF — `analytics.ts`),
 * consolidation propriétaire (`owner.ts`), ventilation par bénéficiaire d'un lot
 * (`lot-revenue-breakdown.ts`), rapport « Rentabilité par lot ».
 */

/** Types de factures de revenu (hors quittance, avoir et dépôt de garantie). */
export const REVENUE_INVOICE_TYPES = [
  "APPEL_LOYER",
  "REGULARISATION_CHARGES",
  "REFACTURATION",
] as const satisfies readonly InvoiceType[];

/** Statuts jamais comptés : facture non émise ou abandonnée. */
export const NOT_BILLED_INVOICE_STATUSES = CREDIT_NOTE_NOT_EMITTED_STATUSES satisfies readonly InvoiceStatus[];

/** Période de rattachement, bornes incluses. */
export type RevenuePeriod = { from: Date; to: Date };

export type RevenueWhereOptions = {
  /** Société (ou sociétés) — obligatoire : jamais de requête inter-sociétés. */
  societyId: string | readonly string[];
  /** Période de rattachement (bornes incluses). Sans période : toutes dates. */
  period?: RevenuePeriod;
};

/** Filtre de période : `periodStart` dans la période, à défaut `issueDate`. */
export function invoiceRevenuePeriodWhere(period: RevenuePeriod): Prisma.InvoiceWhereInput {
  const range = { gte: period.from, lte: period.to };
  return {
    OR: [
      { periodStart: range },
      { periodStart: null, issueDate: range },
    ],
  };
}

/** Filtre Prisma du périmètre revenu (factures de revenu émises + avoirs émis déductibles). */
export function invoiceRevenueWhere(options: RevenueWhereOptions): Prisma.InvoiceWhereInput {
  const { societyId } = options;
  if (typeof societyId === "string" ? !societyId : !Array.isArray(societyId)) {
    throw new Error("invoiceRevenueWhere : société obligatoire");
  }
  const and: Prisma.InvoiceWhereInput[] = [
    {
      OR: [
        { invoiceType: { in: [...REVENUE_INVOICE_TYPES] } },
        {
          invoiceType: "AVOIR",
          totalTTC: { lt: 0 },
          OR: [
            { creditNoteForId: null },
            {
              creditNoteFor: {
                invoiceType: { in: [...REVENUE_INVOICE_TYPES] },
                status: { notIn: [...NOT_BILLED_INVOICE_STATUSES] },
              },
            },
          ],
        },
      ],
    },
  ];
  if (options.period) and.push(invoiceRevenuePeriodWhere(options.period));
  return {
    societyId: typeof societyId === "string" ? societyId : { in: [...societyId] },
    status: { notIn: [...NOT_BILLED_INVOICE_STATUSES] },
    AND: and,
  };
}

/** Champs à charger pour `invoiceRevenueAmount`. */
export const INVOICE_REVENUE_SELECT = {
  invoiceType: true,
  status: true,
  totalTTC: true,
  periodStart: true,
  issueDate: true,
  creditNoteFor: { select: { invoiceType: true, status: true } },
} satisfies Prisma.InvoiceSelect;

export type RevenueCandidate = {
  invoiceType: string;
  status: string;
  totalTTC: number;
  periodStart?: Date | string | null;
  issueDate?: Date | string | null;
  /** Facture d'origine d'un avoir : `null` = avoir libre ; non chargée = non contrôlée. */
  creditNoteFor?: { invoiceType: string; status: string } | null;
};

const REVENUE_TYPES: readonly string[] = REVENUE_INVOICE_TYPES;
const NOT_BILLED: readonly string[] = NOT_BILLED_INVOICE_STATUSES;

/** Date de rattachement : début de la période facturée, à défaut date d'émission. */
export function invoiceRevenueDate(invoice: Pick<RevenueCandidate, "periodStart" | "issueDate">): Date | null {
  const raw = invoice.periodStart ?? invoice.issueDate;
  if (raw == null) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** La ligne entre-t-elle dans le périmètre revenu (et dans la période, si elle est donnée) ? */
export function isInvoiceInRevenueScope(invoice: RevenueCandidate, period?: RevenuePeriod): boolean {
  if (NOT_BILLED.includes(invoice.status)) return false;
  if (invoice.invoiceType === "AVOIR") {
    if (!(invoice.totalTTC < 0)) return false;
    const origin = invoice.creditNoteFor;
    if (origin && (!REVENUE_TYPES.includes(origin.invoiceType) || NOT_BILLED.includes(origin.status))) return false;
  } else if (!REVENUE_TYPES.includes(invoice.invoiceType)) {
    return false;
  }
  if (period) {
    const date = invoiceRevenueDate(invoice);
    if (!date) return false;
    const t = date.getTime();
    if (t < period.from.getTime() || t > period.to.getTime()) return false;
  }
  return true;
}

/** Montant compté en revenu : TTC de la facture, négatif pour un avoir, 0 hors périmètre. */
export function invoiceRevenueAmount(invoice: RevenueCandidate, period?: RevenuePeriod): number {
  if (!isInvoiceInRevenueScope(invoice, period)) return 0;
  return Number.isFinite(invoice.totalTTC) ? invoice.totalTTC : 0;
}

/** Revenus nets facturés (factures − avoirs), arrondis au centime. */
export function sumInvoiceRevenue(invoices: readonly RevenueCandidate[], period?: RevenuePeriod): number {
  const total = invoices.reduce((sum, invoice) => sum + invoiceRevenueAmount(invoice, period), 0);
  return Math.round(total * 100) / 100;
}
