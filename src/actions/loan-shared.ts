// Types, schémas Zod et calcul d'amortissement — pas de "use server".

import { z } from "zod";

export interface AmortizationInput {
  amount: number;
  annualRate: number;     // taux nominal annuel en %
  annualInsuranceRate: number; // taux assurance annuel en %
  durationMonths: number;
  startDate: Date;
  loanType: "AMORTISSABLE" | "IN_FINE" | "BULLET" | "OBLIGATION" | "COMPTE_COURANT";
}

export interface AmortizationLine {
  period: number;
  dueDate: Date;
  principalPayment: number;
  interestPayment: number;
  insurancePayment: number;
  totalPayment: number;
  remainingBalance: number;
}

/**
 * Ajoute `months` mois à une date civile, bornée au dernier jour du mois cible
 * (31/01 + 1 mois = 28/02 ou 29/02, + 2 mois = 31/03). Calcul en UTC sur les
 * composantes année/mois/jour : aucun décalage de fuseau. Toujours appliquer
 * depuis la date d'origine (jamais en chaîne) pour éviter la dérive 31 → 28 → 28.
 */
export function addMonthsClamped(origin: Date, months: number): Date {
  const y = origin.getUTCFullYear();
  const m = origin.getUTCMonth() + months;
  const day = origin.getUTCDate();
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, lastDay)));
}

/** Arrondi au centime, en entiers de centimes pour éviter les résidus flottants. */
function toCents(value: number): number {
  return Math.round(value * 100);
}

function fromCents(cents: number): number {
  return cents / 100;
}

/** Ligne dont le total est exactement la somme de ses composantes, au centime. */
function buildLine(
  period: number,
  dueDate: Date,
  principalCents: number,
  interestCents: number,
  insuranceCents: number,
  remainingCents: number,
): AmortizationLine {
  return {
    period,
    dueDate,
    principalPayment: fromCents(principalCents),
    interestPayment: fromCents(interestCents),
    insurancePayment: fromCents(insuranceCents),
    totalPayment: fromCents(principalCents + interestCents + insuranceCents),
    remainingBalance: fromCents(remainingCents),
  };
}

export function generateAmortizationTable(input: AmortizationInput): AmortizationLine[] {
  const { amount, annualRate, annualInsuranceRate, durationMonths, startDate, loanType } = input;
  const monthlyRate = annualRate / 100 / 12;
  const monthlyInsuranceRate = annualInsuranceRate / 100 / 12;
  const amountCents = toCents(amount);
  const lines: AmortizationLine[] = [];

  if (loanType === "BULLET") {
    // Intérêts + capital en une seule échéance à maturité
    const years = durationMonths / 12;
    const interestCents = toCents(amount * annualRate / 100 * years);
    const insuranceCents = toCents(amount * annualInsuranceRate / 100 * years);
    lines.push(buildLine(1, addMonthsClamped(startDate, durationMonths), amountCents, interestCents, insuranceCents, 0));
    return lines;
  }

  if (loanType === "COMPTE_COURANT") {
    // Pas de tableau d'amortissement pour un compte courant — géré par LoanMovement
    return [];
  }

  if (loanType === "OBLIGATION" || loanType === "IN_FINE") {
    // Coupons/intérêts périodiques + capital remboursé à maturité
    const interestCents = toCents(amount * monthlyRate);
    const insuranceCents = toCents(amount * monthlyInsuranceRate);
    for (let i = 1; i <= durationMonths; i++) {
      const isLast = i === durationMonths;
      lines.push(buildLine(
        i,
        addMonthsClamped(startDate, i),
        isLast ? amountCents : 0,
        interestCents,
        insuranceCents,
        isLast ? 0 : amountCents,
      ));
    }
    return lines;
  }

  // AMORTISSABLE — annuité constante (formule PMT), arrondie au centime à
  // chaque échéance ; la dernière échéance absorbe le reliquat de capital pour
  // que la somme du capital remboursé soit exactement le capital emprunté.
  let monthlyPayment: number;
  if (monthlyRate === 0) {
    monthlyPayment = amount / durationMonths;
  } else {
    monthlyPayment =
      (amount * monthlyRate * Math.pow(1 + monthlyRate, durationMonths)) /
      (Math.pow(1 + monthlyRate, durationMonths) - 1);
  }
  const paymentCents = toCents(monthlyPayment);
  const insuranceCents = toCents(amount * monthlyInsuranceRate);
  let remainingCents = amountCents;

  for (let i = 1; i <= durationMonths; i++) {
    const isLast = i === durationMonths;
    const interestCents = toCents(fromCents(remainingCents) * monthlyRate);
    const principalCents = isLast
      ? remainingCents
      : Math.min(Math.max(0, paymentCents - interestCents), remainingCents);
    remainingCents -= principalCents;

    lines.push(buildLine(i, addMonthsClamped(startDate, i), principalCents, interestCents, insuranceCents, remainingCents));
  }

  return lines;
}

// ============================================================
// RÉGÉNÉRATION — conservation des paiements
// ============================================================

/** Ligne existante telle que lue avant une régénération de l'échéancier. */
export interface ExistingAmortizationLine {
  period: number;
  dueDate: Date;
  principalPayment: number;
  interestPayment: number;
  insurancePayment: number;
  totalPayment: number;
  isPaid: boolean;
  paidAt: Date | null;
  principalPaidAt: Date | null;
  interestPaidAt: Date | null;
  insurancePaidAt: Date | null;
  principalBankTransactionId: string | null;
  interestBankTransactionId: string | null;
  insuranceBankTransactionId: string | null;
}

export interface RegenerationPlan {
  /** Lignes à créer (sans loanId), statut de paiement repris si l'échéance est inchangée. */
  rows: Array<AmortizationLine & {
    isPaid: boolean;
    paidAt: Date | null;
    principalPaidAt: Date | null;
    interestPaidAt: Date | null;
    insurancePaidAt: Date | null;
    principalBankTransactionId: string | null;
    interestBankTransactionId: string | null;
    insuranceBankTransactionId: string | null;
  }>;
  /** Échéances payées ou rapprochées qui changeraient (date, montant) ou disparaîtraient. */
  blockedPeriods: number[];
}

function civilDateKey(date: Date): string {
  return new Date(date).toISOString().slice(0, 10);
}

function hasPayment(line: ExistingAmortizationLine): boolean {
  return Boolean(
    line.isPaid ||
      line.principalPaidAt || line.interestPaidAt || line.insurancePaidAt ||
      line.principalBankTransactionId || line.interestBankTransactionId || line.insuranceBankTransactionId,
  );
}

/** Même date civile et mêmes montants au centime (capital, intérêts, assurance, total). */
export function isSameInstallment(a: ExistingAmortizationLine, b: AmortizationLine): boolean {
  return (
    civilDateKey(a.dueDate) === civilDateKey(b.dueDate) &&
    toCents(a.principalPayment) === toCents(b.principalPayment) &&
    toCents(a.interestPayment) === toCents(b.interestPayment) &&
    toCents(a.insurancePayment) === toCents(b.insurancePayment) &&
    toCents(a.totalPayment) === toCents(b.totalPayment)
  );
}

/**
 * Prépare une régénération : le paiement et le rapprochement d'une échéance ne
 * sont repris que si elle est strictement inchangée. Une échéance payée ou
 * rapprochée qui changerait de date ou de montant (ou disparaîtrait) est
 * signalée dans `blockedPeriods` : l'appelant refuse alors la régénération.
 */
export function planAmortizationRegeneration(
  existing: ExistingAmortizationLine[],
  generated: AmortizationLine[],
): RegenerationPlan {
  const existingByPeriod = new Map(existing.map((line) => [line.period, line]));
  const generatedByPeriod = new Map(generated.map((line) => [line.period, line]));
  const blockedPeriods: number[] = [];

  for (const old of existing) {
    if (!hasPayment(old)) continue;
    const next = generatedByPeriod.get(old.period);
    if (!next || !isSameInstallment(old, next)) blockedPeriods.push(old.period);
  }

  const rows = generated.map((line) => {
    const old = existingByPeriod.get(line.period);
    const keep = old && hasPayment(old) && isSameInstallment(old, line) ? old : null;
    return {
      ...line,
      isPaid: keep?.isPaid ?? false,
      paidAt: keep?.paidAt ?? null,
      principalPaidAt: keep?.principalPaidAt ?? null,
      interestPaidAt: keep?.interestPaidAt ?? null,
      insurancePaidAt: keep?.insurancePaidAt ?? null,
      principalBankTransactionId: keep?.principalBankTransactionId ?? null,
      interestBankTransactionId: keep?.interestBankTransactionId ?? null,
      insuranceBankTransactionId: keep?.insuranceBankTransactionId ?? null,
    };
  });

  return { rows, blockedPeriods: blockedPeriods.sort((a, b) => a - b) };
}

/** Message affiché quand une régénération toucherait des échéances payées ou rapprochées. */
export function regenerationRefusedMessage(count: number): string {
  const s = count > 1;
  return (
    `Modification refusée : ${count} échéance${s ? "s" : ""} déjà payée${s ? "s" : ""} ou rapprochée${s ? "s" : ""} ` +
    `changerai${s ? "en" : ""}t de date ou de montant. Les échéances payées doivent rester inchangées. ` +
    "Décochez d'abord « Payée » sur les échéances réglées manuellement ; une échéance rapprochée d'une opération bancaire ne peut pas être modifiée."
  );
}

// ============================================================
// SCHÉMAS DE VALIDATION
// ============================================================

export const updateAmortizationLineSchema = z.object({
  principalPayment: z.number().min(0),
  interestPayment: z.number().min(0),
  insurancePayment: z.number().min(0),
  totalPayment: z.number().min(0),
  remainingBalance: z.number().min(0),
});

export const createLoanSchema = z.object({
  label: z.string().min(1),
  lender: z.string().min(1),
  loanType: z.enum(["AMORTISSABLE", "IN_FINE", "BULLET", "OBLIGATION", "COMPTE_COURANT"]),
  amount: z.number().positive(),
  interestRate: z.number().min(0),
  insuranceRate: z.number().min(0).default(0),
  durationMonths: z.number().int().positive(),
  startDate: z.string().min(1),
  buildingId: z.string().min(1).optional().nullable(),
  purchaseValue: z.number().positive().optional().nullable(),
  notes: z.string().optional().nullable(),
  // Champs spécifiques Émission obligataire
  nominalValue: z.number().positive().optional().nullable(),
  bondCount: z.number().int().positive().optional().nullable(),
  couponFrequency: z.enum(["MENSUEL", "TRIMESTRIEL", "SEMESTRIEL", "ANNUEL"]).optional().nullable(),
  issuePrice: z.number().positive().optional().nullable(),
  // Champs spécifiques Compte courant d'associé
  partnerName: z.string().optional().nullable(),
  partnerShare: z.number().min(0).max(100).optional().nullable(),
  maxAmount: z.number().positive().optional().nullable(),
  conventionDate: z.string().optional().nullable(),
});

export const createLoanFromPdfSchema = z.object({
  label: z.string().min(1),
  lender: z.string().min(1),
  loanType: z.enum(["AMORTISSABLE", "IN_FINE", "BULLET", "OBLIGATION", "COMPTE_COURANT"]),
  amount: z.number().positive(),
  interestRate: z.number().min(0),
  insuranceRate: z.number().min(0).default(0),
  durationMonths: z.number().int().positive(),
  startDate: z.string().min(1),
  buildingId: z.string().min(1, "L'immeuble est obligatoire"),
  purchaseValue: z.number().positive().optional().nullable(),
  notes: z.string().optional().nullable(),
  schedule: z.array(
    z.object({
      period: z.number().int().positive(),
      dueDate: z.string().min(1),
      principal: z.number(),
      interest: z.number(),
      insurance: z.number().default(0),
      total: z.number(),
      balance: z.number(),
    })
  ).min(1, "Le tableau d'amortissement est requis"),
});

// ============================================================
// ACTIONS CRUD
// ============================================================

export const updateLoanSchema = z.object({
  label: z.string().min(1, "Libellé requis"),
  lender: z.string().min(1, "Établissement prêteur requis"),
  amount: z.number().positive("Le capital emprunté doit être positif"),
  interestRate: z.number().min(0, "Le taux nominal doit être >= 0"),
  insuranceRate: z.number().min(0).default(0),
  durationMonths: z.number().int().positive("La durée doit être positive"),
  startDate: z.string().min(1, "La date de début est requise"),
  purchaseValue: z.number().positive().optional().nullable(),
  notes: z.string().optional().nullable(),
  partnerName: z.string().optional().nullable(),
  partnerShare: z.number().min(0).max(100).optional().nullable(),
  maxAmount: z.number().positive().optional().nullable(),
  conventionDate: z.string().optional().nullable(),
  nominalValue: z.number().positive().optional().nullable(),
  bondCount: z.number().int().positive().optional().nullable(),
  couponFrequency: z.enum(["MENSUEL", "TRIMESTRIEL", "SEMESTRIEL", "ANNUEL"]).optional().nullable(),
  issuePrice: z.number().positive().optional().nullable(),
});

export const budgetLineSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12).optional().nullable(),
  accountId: z.string().cuid(),
  budgetAmount: z.number(),
  label: z.string().optional().nullable(),
});

export const addMovementSchema = z.object({
  loanId: z.string().min(1),
  date: z.string().min(1),
  type: z.enum(["APPORT", "RETRAIT", "INTERETS"]),
  amount: z.number().positive("Le montant doit être positif"),
  description: z.string().optional().nullable(),
});

/** Modification d'un mouvement de compte courant (le compte ne change pas). */
export const updateMovementSchema = addMovementSchema.omit({ loanId: true });
