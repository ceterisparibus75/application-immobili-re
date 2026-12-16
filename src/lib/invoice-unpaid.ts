import type { InvoiceStatus, InvoiceType, Prisma } from "@/generated/prisma/client";
import { startOfNextAccountingDay } from "@/lib/accounting-dates";
import { CREDIT_NOTE_NOT_EMITTED_STATUSES, invoiceOutstanding, type OutstandingBasis, type OutstandingInvoice } from "@/lib/invoice-outstanding";

/**
 * Règle unique « facture impayée / reste dû » (15/12/2026).
 *
 * Une facture est IMPAYÉE quand :
 * 1. son type est une créance sur le locataire : tout sauf AVOIR (dû par le
 *    bailleur) et QUITTANCE (reçu d'un paiement) ;
 * 2. son statut est émis et non soldé : VALIDEE, ENVOYEE, EN_ATTENTE, EN_RETARD,
 *    PARTIELLEMENT_PAYE, RELANCEE, LITIGIEUX — jamais BROUILLON (non émise),
 *    ANNULEE, PAYE ni IRRECOUVRABLE (passée en perte, sortie des impayés) ;
 * 3. son reste dû (`invoiceOutstanding` : montant attendu − paiements − avoirs
 *    émis rattachés, net du mandataire en gestion de tiers) dépasse 0,01 €.
 *
 * Elle est ÉCHUE quand, en plus, `dueDate < maintenant`. Le statut EN_RETARD
 * n'est qu'une étiquette posée par la tâche du lundi (et seulement sur une
 * facture envoyée) : il ne sert jamais à décider qu'une facture est échue.
 *
 * Écrans alignés : tableau de bord (`analytics.ts`, `owner.ts`), rapports
 * (`etat-impayes`, `balance-agee`, via `unpaidInvoiceWhere`),
 * relances (page, envoi manuel, tâche du lundi) et rapprochement bancaire.
 * Choix explicites conservés : les rapports d'impayés ne comptent que les types
 * de revenus (`REPORT_REVENUE_INVOICE_TYPES`, sans dépôt de garantie) ; la page
 * Relances écarte les factures LITIGIEUX (on ne relance pas une facture en litige).
 *
 * Dépôts de garantie (décision du 15/12/2026) : exclus des impayés PARTOUT
 * (`unpaidInvoiceWhere` les écarte par défaut) et suivis à part (« Dépôts de
 * garantie non versés » du tableau de bord, `deposits: "only"`). Ils restent des
 * créances : relançables (page Relances, envoi manuel, tâche du lundi) et
 * rapprochables (`deposits: "include"`). `invoiceRemainingDue` / `isInvoiceUnpaid`
 * calculent le reste dû d'une créance, dépôt compris : l'exclusion se décide au
 * filtre de l'écran, jamais dans le calcul.
 */

export const UNPAID_INVOICE_STATUSES = [
  "VALIDEE",
  "ENVOYEE",
  "EN_ATTENTE",
  "EN_RETARD",
  "PARTIELLEMENT_PAYE",
  "RELANCEE",
  "LITIGIEUX",
] as const satisfies readonly InvoiceStatus[];

/** Types qui ne sont jamais une créance sur le locataire. */
export const NON_RECEIVABLE_INVOICE_TYPES = ["AVOIR", "QUITTANCE"] as const satisfies readonly InvoiceType[];

/** Type de la facture d'un dépôt de garantie : créance suivie à part, jamais un impayé. */
export const SECURITY_DEPOSIT_INVOICE_TYPE = "DEPOT_DE_GARANTIE" as const satisfies InvoiceType;

export function isSecurityDepositInvoice(invoiceType: string): boolean {
  return invoiceType === SECURITY_DEPOSIT_INVOICE_TYPE;
}

/**
 * Place des dépôts de garantie dans un filtre :
 * - `exclude` (défaut) : écrans d'impayés (tableau de bord, propriétaire, compteurs,
 *   résumé quotidien, « Impayés anciens », rapports) ;
 * - `include` : créances relançables ou rapprochables (Relances, rapprochement,
 *   contrôle de cohérence) ;
 * - `only` : suivi « Dépôts de garantie non versés ».
 */
export type SecurityDepositScope = "exclude" | "include" | "only";

/** Seuil d'arrondi : en dessous d'un centime, la facture est soldée. */
export const UNPAID_EPSILON = 0.01;

/**
 * Champs à charger pour calculer le reste dû (paiements + avoirs émis rattachés).
 * À fusionner dans le `select` d'une requête Prisma sur Invoice.
 */
export const INVOICE_REMAINING_DUE_SELECT = {
  totalTTC: true,
  isThirdPartyManaged: true,
  expectedNetAmount: true,
  payments: { select: { amount: true } },
  creditNotes: {
    where: { invoiceType: "AVOIR", status: { notIn: [...CREDIT_NOTE_NOT_EMITTED_STATUSES] } },
    select: { totalTTC: true, status: true, invoiceType: true },
  },
} satisfies Prisma.InvoiceSelect;

/**
 * Variante de `INVOICE_REMAINING_DUE_SELECT` pour un reste dû à une date d'arrêté
 * (`invoiceRemainingDue(…, { asOf })`, A178) : dates des paiements, des avoirs
 * et de la facture.
 */
export const INVOICE_REMAINING_DUE_AS_OF_SELECT = {
  ...INVOICE_REMAINING_DUE_SELECT,
  issueDate: true,
  payments: { select: { amount: true, paidAt: true } },
  creditNotes: {
    where: { invoiceType: "AVOIR", status: { notIn: [...CREDIT_NOTE_NOT_EMITTED_STATUSES] } },
    select: { totalTTC: true, status: true, invoiceType: true, issueDate: true },
  },
} satisfies Prisma.InvoiceSelect;

/**
 * Statuts retenus pour un reste dû à une date passée : statuts impayés et PAYE
 * (une facture soldée APRÈS la date d'arrêté était due à cette date ; le solde se
 * recalcule avec les seuls règlements datés). BROUILLON, ANNULEE et IRRECOUVRABLE
 * restent exclus (date de l'annulation ou de la passation en perte non tracée).
 */
export const UNPAID_AS_OF_INVOICE_STATUSES = [...UNPAID_INVOICE_STATUSES, "PAYE"] as const satisfies readonly InvoiceStatus[];

export type UnpaidWhereOptions = {
  /** Société (ou sociétés) — obligatoire : jamais de requête inter-sociétés. */
  societyId: string | readonly string[];
  /** Ne garder que les factures échues à cette date (`dueDate < overdueAt`). */
  overdueAt?: Date;
  /** Restreint les types (ex. rapports de revenus) ; AVOIR et QUITTANCE restent exclus. */
  invoiceTypes?: readonly InvoiceType[];
  /** Statuts impayés écartés par un choix d'écran documenté (ex. LITIGIEUX pour les relances). */
  excludeStatuses?: readonly InvoiceStatus[];
  /** Dépôts de garantie : exclus par défaut (décision du 15/12/2026). */
  deposits?: SecurityDepositScope;
};

/**
 * Filtre Prisma des factures candidates « impayées » (types et statuts). Le reste
 * dû, qui dépend des paiements et des avoirs, se vérifie ensuite avec
 * `isInvoiceUnpaid` / `invoiceRemainingDue` sur les lignes chargées avec
 * `INVOICE_REMAINING_DUE_SELECT`.
 */
export function unpaidInvoiceWhere(options: UnpaidWhereOptions): Prisma.InvoiceWhereInput {
  const { societyId } = options;
  // Filtre société toujours présent : chaîne vide ou absente refusée ; une liste vide
  // donne `{ in: [] }`, qui ne renvoie rien (jamais de requête sans filtre société).
  if (typeof societyId === "string" ? !societyId : !Array.isArray(societyId)) {
    throw new Error("unpaidInvoiceWhere : société obligatoire");
  }
  const excluded = new Set<string>(options.excludeStatuses ?? []);
  const statuses = UNPAID_INVOICE_STATUSES.filter((s) => !excluded.has(s));
  const deposits = options.deposits ?? "exclude";
  let invoiceType: Prisma.InvoiceWhereInput["invoiceType"];
  if (deposits === "only") {
    const allowed = !options.invoiceTypes || options.invoiceTypes.includes(SECURITY_DEPOSIT_INVOICE_TYPE);
    invoiceType = { in: allowed ? [SECURITY_DEPOSIT_INVOICE_TYPE] : [] };
  } else {
    const excludedTypes: InvoiceType[] = [...NON_RECEIVABLE_INVOICE_TYPES];
    if (deposits === "exclude") excludedTypes.push(SECURITY_DEPOSIT_INVOICE_TYPE);
    const types = options.invoiceTypes?.filter((t) => !excludedTypes.includes(t));
    invoiceType = types ? { in: [...types] } : { notIn: excludedTypes };
  }
  return {
    societyId: typeof societyId === "string" ? societyId : { in: [...societyId] },
    invoiceType,
    status: { in: statuses },
    ...(options.overdueAt ? { dueDate: { lt: options.overdueAt } } : {}),
  };
}

export type UnpaidCandidate = OutstandingInvoice & {
  invoiceType: string;
  status: string;
  dueDate?: Date | string | null;
  /** Date d'émission : une facture émise après la date d'arrêté n'est pas due à cette date. */
  issueDate?: Date | string | null;
};

/** Reste dû selon la règle unique (0 si la facture n'est pas une créance non soldée). */
/**
 * Reste dû d'une créance. Avec `asOf` (date d'arrêté, A178) : reste dû à ce jour
 * civil de Paris — paiements et avoirs datés jusqu'à ce jour, facture émise au
 * plus tard ce jour, statut actuel impayé ou PAYE (`UNPAID_AS_OF_INVOICE_STATUSES`).
 * Charger alors `INVOICE_REMAINING_DUE_AS_OF_SELECT`.
 */
export function invoiceRemainingDue(
  invoice: UnpaidCandidate,
  options: { basis?: OutstandingBasis; asOf?: Date } = {},
): number {
  if ((NON_RECEIVABLE_INVOICE_TYPES as readonly string[]).includes(invoice.invoiceType)) return 0;
  if (options.asOf) {
    if (!(UNPAID_AS_OF_INVOICE_STATUSES as readonly string[]).includes(invoice.status)) return 0;
    if (invoice.issueDate && new Date(invoice.issueDate).getTime() >= startOfNextAccountingDay(options.asOf).getTime()) {
      return 0;
    }
    return invoiceOutstanding(invoice, options);
  }
  if (!(UNPAID_INVOICE_STATUSES as readonly string[]).includes(invoice.status)) return 0;
  return invoiceOutstanding(invoice, options);
}

export function isInvoiceUnpaid(invoice: UnpaidCandidate, options: { basis?: OutstandingBasis } = {}): boolean {
  return invoiceRemainingDue(invoice, options) > UNPAID_EPSILON;
}

/** Impayée ET échue (`dueDate` strictement antérieure à `now`). */
export function isInvoiceOverdue(invoice: UnpaidCandidate, now: Date = new Date(), options: { basis?: OutstandingBasis } = {}): boolean {
  if (!invoice.dueDate) return false;
  return new Date(invoice.dueDate).getTime() < now.getTime() && isInvoiceUnpaid(invoice, options);
}

/**
 * Reprises de solde encore dues (règle du 17/12/2026, anomalie A11) : débitrices
 * (montant positif), échues et NON rapprochées. Une reprise rapprochée d'un
 * virement est réglée : elle compte 0 € dans le compte locataire et ne doit
 * figurer ni dans l'état des impayés ni dans la balance âgée.
 */
export function unpaidBalanceAdjustmentWhere(
  societyId: string,
  overdueAt: Date,
): Prisma.TenantBalanceAdjustmentWhereInput {
  if (!societyId) throw new Error("unpaidBalanceAdjustmentWhere : société obligatoire");
  return { societyId, dueDate: { lt: overdueAt }, amount: { gt: 0 }, isReconciled: false };
}

/**
 * Reprises de solde ouvertes à une date d'arrêté (audits A278-A279 du 16/12/2026) :
 * même règle que `unpaidBalanceAdjustmentWhere` — débitrices, échues au plus tard
 * le jour d'arrêté (calendrier de Paris) —, une reprise rapprochée APRÈS l'arrêté
 * étant encore due à cette date. Une reprise rapprochée sans date de
 * rapprochement (données anciennes) est réputée réglée. Annuler le rapprochement
 * (`isReconciled` remis à faux) la rend de nouveau ouverte.
 */
export function openBalanceAdjustmentAsOfWhere(
  societyId: string,
  asOf: Date,
): Prisma.TenantBalanceAdjustmentWhereInput {
  const cutoff = startOfNextAccountingDay(asOf);
  const base = unpaidBalanceAdjustmentWhere(societyId, cutoff);
  return {
    societyId: base.societyId,
    dueDate: base.dueDate,
    amount: base.amount,
    OR: [{ isReconciled: false }, { isReconciled: true, reconciledAt: { gte: cutoff } }],
  };
}

export type BalanceAdjustmentCandidate = {
  amount: number;
  dueDate: Date | string;
  isReconciled?: boolean | null;
  reconciledAt?: Date | string | null;
};

/** Pendant en mémoire d'`openBalanceAdjustmentAsOfWhere` : la reprise est-elle due à l'arrêté ? */
export function isBalanceAdjustmentOpenAsOf(adjustment: BalanceAdjustmentCandidate, asOf: Date): boolean {
  const cutoff = startOfNextAccountingDay(asOf).getTime();
  if (!(adjustment.amount > 0)) return false;
  if (new Date(adjustment.dueDate).getTime() >= cutoff) return false;
  if (!adjustment.isReconciled) return true;
  return adjustment.reconciledAt != null && new Date(adjustment.reconciledAt).getTime() >= cutoff;
}
