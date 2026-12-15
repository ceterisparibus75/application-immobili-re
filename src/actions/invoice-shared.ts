// Helpers privés et types partagés — pas de "use server" (importé par les sous-modules)

import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encryption";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { logNonBlocking } from "@/lib/non-blocking-log";
import { computeInvoicePreviousBalance } from "@/lib/tenant-balances";
import { allocateInvoiceNumber } from "@/lib/invoice-numbering";
import { tenantSiren } from "@/lib/einvoicing-data";
import {
  computeRentForPeriod,
  buildRevisionProrataLines,
  computeRevisionProrata,
  computeProratedPeriodRent,
  rentAmendmentsSelect,
  rentHistory,
  validatedRevisionsSelect,
  type ProratedPeriodRent,
  type RentAmendmentLike,
  type RevisionProrataResult,
  type ValidatedRevisionLike,
} from "@/lib/rent-period";
import type { PaymentFrequency, BillingTerm, Prisma } from "@/generated/prisma/client";
import {
  chargeProvisionsBillingSelect,
  holdersForPeriod,
  provisionAmountForDays,
  provisionsForRange,
  tenantHistoriesSelect,
  type ChargeProvisionInForceLike,
  type LeaseHolderSource,
} from "@/lib/lease-state-at";
import { formatDateFr } from "@/lib/paris-date";
import { findBlockingRentCall, type RentCallGuardRow } from "@/lib/rent-call-guard";
import {
  findPeriodExclusion,
  INVOICE_GENERATION_EXCLUSION_SELECT,
  invoiceGenerationExclusionWhere,
} from "@/lib/invoice-generation-exclusion";

// ============================================================
// TYPES EXPORTÉS
// ============================================================

export type InvoicePreviewLine = {
  label: string;
  quantity: number;
  unitPrice: number;
  vatRate: number;
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
};

export type InvoicePreviewSociety = {
  name: string;
  logoUrl: string | null;
  siret: string | null;
  vatNumber: string | null;
  vatRegime: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
  legalMentions: string | null;
  bankName: string | null;
  signatoryName: string | null;
  phone: string | null;
  legalForm: string | null;
  shareCapital: number | null;
  email: string | null;
};

// Type des données rendues par InvoicePdf — réexporté pour éviter une
// dépendance circulaire client/serveur sur invoice-pdf.tsx.
export type InvoicePdfData = {
  invoiceNumber: string; invoiceType: string; issueDate: string; dueDate: string;
  periodStart?: string | null; periodEnd?: string | null;
  totalHT: number; totalVAT: number; totalTTC: number;
  previousBalance: number; isAvoir: boolean;
  society: {
    name: string; addressLine1?: string | null; postalCode?: string | null;
    city?: string | null; country?: string | null; phone?: string | null;
    siret?: string | null; vatNumber?: string | null; legalForm?: string | null;
    shareCapital?: number | null; bankName?: string | null;
    vatRegime?: string | null; legalMentions?: string | null;
    signatoryName?: string | null; logoSignedUrl?: string | null;
    iban?: string | null; bic?: string | null; email?: string | null;
  } | null;
  tenant: { name: string; address?: string | null; email?: string | null; siren?: string | null };
  lotLabel?: string | null;
  lines: Array<{ label: string; lotNumber?: string | null; quantity?: number | null; unitPrice?: number | null; totalHT: number; vatRate: number; totalTTC: number }>;
  payments: Array<{ paidAt: string; method?: string | null; amount: number }>;
  creditNoteForNumber?: string | null;
  creditNoteForDate?: string | null;
  vatOnDebits?: boolean | null;
  note?: string | null;
  // Type de bail : les pénalités de retard L.441-10 ne s'impriment pas sur un bail d'habitation (B9).
  leaseType?: string | null;
};

export type InvoicePreview = {
  leaseId: string;
  invoiceType: string;
  tenantName: string;
  tenantAddress: string | null;
  tenantEmail: string | null;
  tenantPhone: string | null;
  lotLabel: string;
  lotNumber: string;
  periodLabel: string;
  periodStartISO: string;
  periodEndISO: string;
  issueDate: string;
  dueDate: string;
  lines: InvoicePreviewLine[];
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
  alreadyExists: boolean;
  generationExcluded: boolean;
  generationExclusionId: string | null;
  generationExclusionReason: string | null;
  society: InvoicePreviewSociety | null;
  iban: string | null;
  bic: string | null;
  logoResolvedUrl: string | null;
  previousBalance: number;
  // Données canoniques utilisées par le composant <InvoicePdf> — garantissent
  // que l'aperçu rend EXACTEMENT ce qui sera émis à la confirmation.
  pdfData: InvoicePdfData;
};

// ============================================================
// HELPERS PURS
// ============================================================

export function computeLines(
  lines: { label: string; quantity: number; unitPrice: number; vatRate: number }[]
) {
  return lines.map((line) => {
    const totalHT = line.quantity * line.unitPrice;
    const totalVAT = totalHT * (line.vatRate / 100);
    return {
      label: line.label,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      vatRate: line.vatRate,
      totalHT,
      totalVAT,
      totalTTC: totalHT + totalVAT,
    };
  });
}

/**
 * Numérotation à l'émission — table de compteurs "InvoiceNumberSequence"
 * (décision du 14/12/2026, src/lib/invoice-numbering.ts) : une suite par
 * société, série (factures, avoirs, quittances) et année, attribuée par
 * INSERT … ON CONFLICT DO UPDATE … RETURNING dans la transaction d'émission.
 * Continue, sans trou ni doublon, même en émission simultanée.
 */
export async function getNextInvoiceNumber(
  societyId: string,
  tx: Prisma.TransactionClient
): Promise<string> {
  return allocateInvoiceNumber(tx, societyId, "FACTURE");
}

/** Numérotation des quittances de loyer — suite séparée des factures.
 *  Les quittances sont des reçus de paiement, pas des titres de créance : elles
 *  ne doivent pas consommer la suite facture. Préfixe fixe "QIT" (indépendant
 *  du préfixe société) pour rester lisible dans la liste consolidée. */
export async function getNextReceiptNumber(
  societyId: string,
  tx: Prisma.TransactionClient
): Promise<string> {
  return allocateInvoiceNumber(tx, societyId, "QUITTANCE");
}

/** Numérotation des avoirs — suite séparée des factures, préfixe dérivé « …AV ». */
export async function getNextCreditNoteNumber(
  societyId: string,
  tx: Prisma.TransactionClient
): Promise<string> {
  return allocateInvoiceNumber(tx, societyId, "AVOIR");
}

/** Calcule les dates de début/fin d'une période à partir d'un mois (ex: "2025-01").
 *  Pour ANNUEL avec un billingAnchor (date contractuelle d'échéance non
 *  alignée sur l'année civile, ex: 1er juillet), la période est calée sur
 *  l'anchor : periodEnd = jour anchor de l'année cible, periodStart =
 *  periodEnd - 1 an + 1 jour. */
export function computePeriodDates(
  periodMonth: string,
  frequency: PaymentFrequency,
  billingAnchor?: { month: number; day: number } | null
): { periodStart: Date; periodEnd: Date } {
  const [y, m] = periodMonth.split("-").map(Number);

  switch (frequency) {
    case "TRIMESTRIEL": {
      const q = Math.floor((m - 1) / 3);
      return {
        periodStart: new Date(y, q * 3, 1),
        periodEnd: new Date(y, q * 3 + 3, 0),
      };
    }
    case "SEMESTRIEL": {
      const s = Math.floor((m - 1) / 6);
      return {
        periodStart: new Date(y, s * 6, 1),
        periodEnd: new Date(y, s * 6 + 6, 0),
      };
    }
    case "ANNUEL": {
      if (billingAnchor) {
        const anchorMonth = billingAnchor.month - 1;
        const anchorDay = billingAnchor.day;
        // Année cible de l'échéance : si periodMonth ≤ mois anchor, l'échéance
        // tombe dans l'année courante. Sinon, dans l'année suivante.
        const targetYear = m <= billingAnchor.month ? y : y + 1;
        // Le cycle couvre [anchor année précédente, anchor - 1 jour] : la
        // facture émise au jour anchor solde la période qui s'achève la veille.
        // Ex: anchor = 1er juillet → cycle [01/07/N-1, 30/06/N], facture due
        // le 01/07/N (terme échu via computeIssueDueDate).
        const periodEnd = new Date(targetYear, anchorMonth, anchorDay);
        periodEnd.setDate(periodEnd.getDate() - 1);
        const periodStart = new Date(periodEnd);
        periodStart.setFullYear(periodStart.getFullYear() - 1);
        periodStart.setDate(periodStart.getDate() + 1);
        return { periodStart, periodEnd };
      }
      return {
        periodStart: new Date(y, 0, 1),
        periodEnd: new Date(y, 12, 0),
      };
    }
    default: // MENSUEL
      return {
        periodStart: new Date(y, m - 1, 1),
        periodEnd: new Date(y, m, 0),
      };
  }
}

/** Détermine la date d'émission et l'échéance selon le terme. */
export function computeIssueDueDate(
  periodStart: Date,
  periodEnd: Date,
  billingTerm: BillingTerm
): { issueDate: Date; dueDate: Date } {
  const issueDate = new Date();
  if (billingTerm === "A_ECHOIR") {
    return { issueDate, dueDate: periodStart };
  }
  const dueDate = new Date(periodEnd);
  dueDate.setDate(dueDate.getDate() + 1);
  return { issueDate, dueDate };
}

// Calcul du loyer par période et prorata de révision : implémentation unique
// dans src/lib/rent-period.ts (partagée avec le cron generate-drafts).
export { computeRentForPeriod, buildRevisionProrataLines };

/** Calcule les honoraires de gestion tiers */
export function computeManagementFee(
  lease: {
    managementFeeType: string | null;
    managementFeeValue: number | null;
    managementFeeBasis: string | null;
    managementFeeVatRate: number | null;
  },
  rentHT: number,
  chargesHT: number,
  totalTTC: number
): { feeHT: number; feeVAT: number; feeTTC: number } {
  if (!lease.managementFeeType || !lease.managementFeeValue) {
    return { feeHT: 0, feeVAT: 0, feeTTC: 0 };
  }

  let feeHT: number;
  if (lease.managementFeeType === "FORFAIT") {
    feeHT = lease.managementFeeValue;
  } else {
    const base =
      lease.managementFeeBasis === "LOYER_HT"
        ? rentHT
        : lease.managementFeeBasis === "LOYER_CHARGES_HT"
          ? rentHT + chargesHT
          : totalTTC;
    feeHT = Math.round(base * (lease.managementFeeValue / 100) * 100) / 100;
  }

  const vatRate = lease.managementFeeVatRate ?? 20;
  const feeVAT = Math.round(feeHT * (vatRate / 100) * 100) / 100;
  return { feeHT, feeVAT, feeTTC: Math.round((feeHT + feeVAT) * 100) / 100 };
}

/**
 * Lignes de loyer ventilées avant / après une révision validée ou un avenant
 * de loyer (A14) prenant effet dans la période. Période entièrement payée :
 * lecture en base (comportement historique) ou historique déjà chargé
 * (`revisionsFromLease`, cron). Période partiellement occupée ou en
 * franchise : ventilation sur les seuls jours payants, rapportés à la
 * période entière.
 */
async function revisionProrataForPeriod(
  lease: { id: string; rentRevisions?: ValidatedRevisionLike[] | null; amendments?: RentAmendmentLike[] | null },
  prorated: ProratedPeriodRent,
  periodStart: Date,
  periodEnd: Date,
  vatRate: number,
  lotLabel: string,
  periodLabel: string,
  separator: string,
  revisionsFromLease: boolean,
): Promise<RevisionProrataResult | null> {
  if (prorated.paidDays === 0 || !prorated.paidStart || !prorated.occupancy.occupiedEnd) return null;
  const history = rentHistory(lease.rentRevisions, lease.amendments);
  if (prorated.paidDays === prorated.occupancy.totalDays) {
    return revisionsFromLease
      ? computeRevisionProrata(history, periodStart, periodEnd, vatRate, lotLabel, periodLabel, separator)
      : buildRevisionProrataLines(lease.id, periodStart, periodEnd, vatRate, lotLabel, periodLabel, separator);
  }
  return computeRevisionProrata(
    history, periodStart, periodEnd, vatRate, lotLabel, periodLabel, separator,
    { start: prorated.paidStart, end: prorated.occupancy.occupiedEnd },
  );
}

const FREQUENCY_MONTHS: Record<string, number> = { MENSUEL: 1, TRIMESTRIEL: 3, SEMESTRIEL: 6, ANNUEL: 12 };

/** Nombre de mois couverts par une période de la périodicité donnée. */
export function monthsPerPeriod(frequency: string): number {
  return FREQUENCY_MONTHS[frequency] ?? 1;
}

export type RentCallLease = {
  id: string;
  paymentFrequency: string;
  vatApplicable: boolean;
  vatRate: number | null;
  rentRevisions?: ValidatedRevisionLike[] | null;
  amendments?: RentAmendmentLike[] | null;
  /** Provisions du bail avec leurs dates d'effet (`chargeProvisionsBillingSelect`). */
  chargeProvisions: ChargeProvisionInForceLike[];
};

/**
 * Période affichée sur l'appel : cycle annuel ancré dont la 1ʳᵉ échéance
 * commence après le début du cycle → la période réellement louée.
 */
export function rentCallDisplayStart(
  prorated: ProratedPeriodRent,
  periodStart: Date,
  frequency: string,
  anchored: boolean,
): Date {
  if (frequency === "ANNUEL" && anchored && prorated.occupancy.occupiedStart && prorated.occupancy.occupiedStart > periodStart) {
    return prorated.occupancy.occupiedStart;
  }
  return periodStart;
}

/**
 * Lignes d'un appel de loyer — implémentation unique pour l'aperçu, la
 * génération unitaire et en masse, l'actualisation des brouillons et le cron.
 * Loyer ET provisions sont proratisés aux jours réellement occupés
 * (`computeProratedPeriodRent`) ; provisions limitées à leurs dates d'effet
 * (`provisionsForRange`, `lease-state-at.ts`).
 */
export async function buildRentCallLines(input: {
  lease: RentCallLease;
  prorated: ProratedPeriodRent;
  periodStart: Date;
  periodEnd: Date;
  lotLabel: string;
  periodLabel: string;
  separator?: string;
  revisionsFromLease?: boolean;
}): Promise<{ rentHT: number; chargesHT: number; lines: InvoicePreviewLine[] }> {
  const { lease, prorated, periodStart, periodEnd, lotLabel, periodLabel } = input;
  const separator = input.separator ?? "—";
  const vatRate = lease.vatApplicable ? (lease.vatRate ?? 20) : 0;
  const mult = monthsPerPeriod(lease.paymentFrequency);

  const revisionProrata = await revisionProrataForPeriod(
    lease, prorated, periodStart, periodEnd, vatRate, lotLabel, periodLabel, separator, input.revisionsFromLease ?? false,
  );

  const lines: InvoicePreviewLine[] = [];
  let rentHT = prorated.rentHT;
  if (revisionProrata) {
    lines.push(...revisionProrata.lines);
    rentHT = revisionProrata.rentHT;
  } else {
    const rentVAT = rentHT * (vatRate / 100);
    lines.push({
      label: `Loyer ${lotLabel} ${separator} ${periodLabel}${prorated.prorataLabel}`,
      quantity: 1,
      unitPrice: rentHT,
      vatRate,
      totalHT: rentHT,
      totalVAT: rentVAT,
      totalTTC: rentHT + rentVAT,
    });
  }

  // Provisions en vigueur sur les jours occupés de la période (A93, audit du
  // 17/12/2026) : une provision n'est due qu'à compter de sa date d'effet et
  // jusqu'à sa date de fin, au prorata des jours (filtre unique `provisionsForRange`).
  let chargesHT = 0;
  const occupied = prorated.occupancy;
  const inForce = occupied.occupiedStart && occupied.occupiedEnd
    ? provisionsForRange(lease.chargeProvisions, occupied.occupiedStart, occupied.occupiedEnd)
    : [];
  for (const { provision: cp, days, start, end } of inForce) {
    const ht = provisionAmountForDays(cp.monthlyAmount, mult, days, occupied.totalDays);
    chargesHT += ht;
    const vat = ht * (cp.vatRate / 100);
    let mention = "";
    if (days < occupied.occupiedDays) {
      const from = occupied.occupiedStart && start > occupied.occupiedStart ? `à compter du ${formatDateFr(start)}` : null;
      const to = occupied.occupiedEnd && end < occupied.occupiedEnd ? `jusqu'au ${formatDateFr(end)}` : null;
      mention = ` (${[from, to].filter(Boolean).join(", ")}, ${days}/${occupied.totalDays} j.)`;
    }
    lines.push({
      label: `${cp.label} ${separator} ${periodLabel}${mention}`,
      quantity: 1,
      unitPrice: ht,
      vatRate: cp.vatRate,
      totalHT: ht,
      totalVAT: vat,
      totalTTC: ht + vat,
    });
  }

  return { rentHT, chargesHT, lines };
}

// ─── Appel de loyer par titulaire (A88, audit du 17/12/2026) ──────────────────

/**
 * Part d'un appel de loyer due par un titulaire. Une période à cheval sur la
 * date d'effet d'un transfert de bail donne deux parts proratisées (une
 * facture par titulaire, chacune sur ses jours de titularité) ; sans
 * transfert, une seule part couvre la période.
 */
export type RentCallPart = {
  tenantId: string;
  /** Période portée par la facture (début affiché, fin). */
  periodStart: Date;
  periodEnd: Date;
  prorated: ProratedPeriodRent;
  /** Plusieurs titulaires sur la période du cycle. */
  split: boolean;
};

type RentCallPartLease = LeaseHolderSource & Parameters<typeof computeProratedPeriodRent>[0]["lease"] & {
  paymentFrequency: string;
};

/**
 * Découpe une période de facturation selon les titulaires en vigueur
 * (`holdersForPeriod`) et calcule le loyer proratisé de chaque part.
 * Utilisé par la génération unitaire et par lot, l'aperçu et la tâche
 * quotidienne : la facture va au titulaire de la période facturée, jamais au
 * titulaire actuel du bail.
 */
export function rentCallParts(
  lease: RentCallPartLease,
  cyclePeriodStart: Date,
  periodEnd: Date,
  anchored: boolean,
): RentCallPart[] {
  const holders = holdersForPeriod(lease, cyclePeriodStart, periodEnd);
  if (holders.length <= 1) {
    const prorated = computeProratedPeriodRent({ periodStart: cyclePeriodStart, periodEnd, lease });
    return [{
      tenantId: holders[0]?.tenantId ?? lease.tenantId,
      periodStart: rentCallDisplayStart(prorated, cyclePeriodStart, lease.paymentFrequency, anchored),
      periodEnd,
      prorated,
      split: false,
    }];
  }
  const parts: RentCallPart[] = [];
  for (const holder of holders) {
    const prorated = computeProratedPeriodRent({
      periodStart: cyclePeriodStart,
      periodEnd,
      lease,
      restrictTo: { start: holder.start, end: holder.end },
    });
    if (prorated.occupancy.occupiedDays === 0 || !prorated.occupancy.occupiedStart || !prorated.occupancy.occupiedEnd) continue;
    parts.push({
      tenantId: holder.tenantId,
      periodStart: prorated.occupancy.occupiedStart,
      periodEnd: prorated.occupancy.occupiedEnd,
      prorated,
      split: true,
    });
  }
  return parts;
}

/**
 * Appel déjà émis qui bloque une part : appel actif inclus dans le cycle
 * (règle `contained` de `rent-call-guard.ts`) ET qui chevauche la part. Sans
 * transfert, la part couvre le cycle : règle inchangée.
 */
export function findBlockingRentCallForPart<T extends RentCallGuardRow>(
  existing: readonly T[],
  cycle: { leaseId?: string | null; periodStart: Date; periodEnd: Date },
  part: Pick<RentCallPart, "periodStart" | "periodEnd">,
): T | null {
  const from = part.periodStart.getTime();
  const to = part.periodEnd.getTime();
  const overlapping = existing.filter((inv) => {
    if (!inv.periodStart || !inv.periodEnd) return false;
    return new Date(inv.periodStart).getTime() <= to && new Date(inv.periodEnd).getTime() >= from;
  });
  return findBlockingRentCall(overlapping, cycle, "contained");
}

/** Sélections Prisma communes aux chargements de bail pour la facturation (titulaires, provisions datées). */
export const rentCallHistorySelect = {
  tenantHistories: tenantHistoriesSelect,
  chargeProvisions: chargeProvisionsBillingSelect,
};

/** Calcule les lignes d'une facture sans la créer. */
export async function computeInvoicePreview(
  societyId: string,
  leaseId: string,
  periodMonth: string
): Promise<InvoicePreview | null> {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, societyId, status: "EN_COURS" },
    select: {
      id: true,
      leaseType: true,
      tenantId: true,
      startDate: true,
      entryDate: true,
      endDate: true,
      exitDate: true,
      status: true,
      paymentFrequency: true,
      billingTerm: true,
      billingAnchorMonth: true,
      billingAnchorDay: true,
      currentRentHT: true,
      vatApplicable: true,
      vatRate: true,
      rentFreeMonths: true,
      progressiveRent: true,
      rentSteps: {
        orderBy: { position: "asc" as const },
        select: { startDate: true, endDate: true, rentHT: true },
      },
      rentRevisions: validatedRevisionsSelect,
      amendments: rentAmendmentsSelect,
      ...rentCallHistorySelect,
      tenant: {
        select: {
          entityType: true,
          displayName: true,
          companyName: true,
          firstName: true,
          lastName: true,
          personalAddress: true,
          companyAddress: true,
          email: true,
          billingEmail: true,
          phone: true,
          siren: true,
          siret: true,
          autoEntrepreneurSiret: true,
        },
      },
      lot: {
        select: {
          number: true,
          building: { select: { name: true, addressLine1: true, postalCode: true, city: true, country: true } },
        },
      },
    },
  });
  if (!lease) return null;

  const society = await prisma.society.findUnique({
    where: { id: societyId },
    select: {
      name: true,
      logoUrl: true,
      siret: true,
      vatNumber: true,
      vatRegime: true,
      addressLine1: true,
      addressLine2: true,
      postalCode: true,
      city: true,
      legalMentions: true,
      bankName: true,
      signatoryName: true,
      ibanEncrypted: true,
      bicEncrypted: true,
      phone: true,
      legalForm: true,
      shareCapital: true,
      email: true,
    },
  });

  let iban: string | null = null;
  let bic: string | null = null;
  try {
    if (society?.ibanEncrypted) iban = decrypt(society.ibanEncrypted);
    if (society?.bicEncrypted)  bic  = decrypt(society.bicEncrypted);
  } catch (e) { logNonBlocking("invoice-shared.decryptBank", e); }

  let logoResolvedUrl: string | null = null;
  if (society?.logoUrl) {
    try {
      if (env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
        const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
        const logoUrl = society.logoUrl;
        let storagePath: string | null = null;

        if (!logoUrl.startsWith("http")) {
          storagePath = logoUrl.replace(/^\//, "");
        } else {
          const m = logoUrl.match(
            /\/storage\/v1\/object\/(?:sign\/|upload\/sign\/|public\/)[^/]+\/(.+?)(?:\?|$)/
          );
          if (m) storagePath = decodeURIComponent(m[1]);
        }

        if (storagePath) {
          const clean = storagePath.replace(/\.\.\//g, "").replace(/^\//, "");
          const { data } = await supabase.storage
            .from(env.SUPABASE_STORAGE_BUCKET ?? "documents")
            .createSignedUrl(clean, 3600);
          if (data?.signedUrl) logoResolvedUrl = data.signedUrl;
        }
      }
    } catch (e) { logNonBlocking("invoice-shared.signedLogoUrl", e); }
  }


  const billingAnchor =
    lease.billingAnchorMonth != null && lease.billingAnchorDay != null
      ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
      : null;
  // eslint-disable-next-line prefer-const
  let { periodStart, periodEnd } = computePeriodDates(periodMonth, lease.paymentFrequency, billingAnchor);
  const { issueDate, dueDate } = computeIssueDueDate(periodStart, periodEnd, lease.billingTerm);

  // Loyer et provisions proratisés aux jours réellement occupés (entrée /
  // sortie en cours de période, toute périodicité) — src/lib/rent-period.ts.
  // Titulaire de la période facturée (A88) : une période à cheval sur un
  // transfert de bail donne une part par titulaire ; l'aperçu les cumule.
  const nominalPeriodStart = periodStart;
  const parts = rentCallParts(lease, nominalPeriodStart, periodEnd, !!billingAnchor);
  const firstPart = parts[0]!;
  periodStart = firstPart.split ? nominalPeriodStart : firstPart.periodStart;

  // Locataire facturé : titulaire de la période (premier titulaire si la
  // période est partagée), pas forcément le titulaire actuel du bail.
  let tenant = lease.tenant;
  if (firstPart.tenantId !== lease.tenantId) {
    const holder = await prisma.tenant.findFirst({
      where: { id: firstPart.tenantId, societyId },
      select: {
        entityType: true, displayName: true, companyName: true, firstName: true, lastName: true,
        personalAddress: true, companyAddress: true, email: true, billingEmail: true, phone: true,
        siren: true, siret: true, autoEntrepreneurSiret: true,
      },
    });
    if (holder) tenant = holder;
  }

  // Solde précédent = solde du compte locataire tel qu'affiché dans
  // /locataires/[id]. La facture en cours d'aperçu n'est pas encore
  // persistée : aucune exclusion nécessaire.
  const previousBalance = await computeInvoicePreviousBalance(societyId, firstPart.tenantId);

  const lotLabel = lease.lot
    ? `${lease.lot.number} — ${[lease.lot.building.addressLine1, lease.lot.building.postalCode, lease.lot.building.city].filter(Boolean).join(" ")}`
    : "Lot non précisé";
  const lotNumber = lease.lot?.number ?? "";
  const periodLabel = periodStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const baseTenantName =
    tenant.entityType === "PERSONNE_MORALE"
      ? (tenant.companyName ?? "—")
      : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "—";
  const tenantName = parts.length > 1
    ? `${baseTenantName} (changement de titulaire au ${formatDateFr(parts[1]!.periodStart)} : un appel par titulaire)`
    : baseTenantName;

  const lines: InvoicePreviewLine[] = [];
  for (const part of parts) {
    const built = await buildRentCallLines({
      lease, prorated: part.prorated, periodStart: nominalPeriodStart, periodEnd, lotLabel, periodLabel,
    });
    lines.push(...built.lines);
  }

  const totalHT = lines.reduce((s, l) => s + l.totalHT, 0);
  const totalVAT = lines.reduce((s, l) => s + l.totalVAT, 0);

  const existing = await prisma.invoice.findFirst({
    where: {
      societyId,
      leaseId: lease.id,
      invoiceType: "APPEL_LOYER",
      periodStart: { gte: periodStart },
      periodEnd: { lte: periodEnd },
    },
  });

  const exclusions = await prisma.invoiceGenerationExclusion.findMany({
    where: invoiceGenerationExclusionWhere(societyId, lease.id, { from: nominalPeriodStart, to: periodEnd }),
    select: INVOICE_GENERATION_EXCLUSION_SELECT,
  });
  const generationExclusion = findPeriodExclusion(exclusions, { leaseId: lease.id, periodStart, periodEnd });

  const tenantAddress =
    tenant.entityType === "PERSONNE_MORALE"
      ? (tenant.companyAddress ?? null)
      : (tenant.personalAddress ?? null);

  const societyClean = society ? {
    name: society.name,
    logoUrl: society.logoUrl,
    siret: society.siret,
    vatNumber: society.vatNumber,
    vatRegime: society.vatRegime,
    addressLine1: society.addressLine1,
    addressLine2: society.addressLine2,
    postalCode: society.postalCode,
    city: society.city,
    legalMentions: society.legalMentions,
    bankName: society.bankName,
    signatoryName: society.signatoryName,
    phone: society.phone,
    legalForm: society.legalForm,
    shareCapital: society.shareCapital,
    email: society.email,
  } : null;

  const tenantEmailValue = tenant.billingEmail || tenant.email || null;
  const pdfData: InvoicePdfData = {
    invoiceNumber: "",
    invoiceType: "APPEL_LOYER",
    issueDate: issueDate.toISOString(),
    dueDate: dueDate.toISOString(),
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    totalHT,
    totalVAT,
    totalTTC: totalHT + totalVAT,
    previousBalance,
    isAvoir: false,
    society: society ? {
      name: society.name,
      addressLine1: society.addressLine1,
      postalCode: society.postalCode,
      city: society.city,
      country: null,
      phone: society.phone,
      siret: society.siret,
      vatNumber: society.vatNumber,
      legalForm: society.legalForm,
      shareCapital: society.shareCapital,
      bankName: society.bankName,
      vatRegime: society.vatRegime,
      legalMentions: society.legalMentions,
      signatoryName: society.signatoryName,
      logoSignedUrl: logoResolvedUrl,
      iban,
      bic,
      email: society.email,
    } : null,
    tenant: { name: tenantName, address: tenantAddress, email: tenantEmailValue, siren: tenantSiren(tenant) },
    lotLabel,
    lines: lines.map((l) => ({
      label: l.label,
      lotNumber: lotNumber || null,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      totalHT: l.totalHT,
      vatRate: l.vatRate,
      totalTTC: l.totalTTC,
    })),
    payments: [],
    creditNoteForNumber: null,
    note: null,
    leaseType: lease.leaseType,
  };

  return {
    leaseId: lease.id,
    invoiceType: "APPEL_LOYER",
    tenantName,
    tenantAddress,
    tenantEmail: tenantEmailValue,
    tenantPhone: tenant.phone ?? null,
    lotLabel,
    lotNumber,
    periodLabel,
    periodStartISO: periodStart.toISOString(),
    periodEndISO: periodEnd.toISOString(),
    issueDate: issueDate.toISOString(),
    dueDate: dueDate.toISOString(),
    lines,
    totalHT,
    totalVAT,
    totalTTC: totalHT + totalVAT,
    alreadyExists: !!existing,
    generationExcluded: !!generationExclusion,
    generationExclusionId: generationExclusion?.id ?? null,
    generationExclusionReason: generationExclusion?.reason ?? null,
    society: societyClean,
    iban,
    bic,
    logoResolvedUrl,
    previousBalance,
    pdfData,
  };
}

export type RentInvoiceDraftLine = {
  label: string; quantity: number; unitPrice: number;
  vatRate: number; totalHT: number; totalVAT: number; totalTTC: number;
};

export type RentInvoiceDraftManagementFee = {
  isThirdPartyManaged: boolean;
  managementFeeHT?: number;
  managementFeeVAT?: number;
  managementFeeTTC?: number;
  expectedNetAmount?: number;
};

/**
 * Calcule (sans rien écrire) le contenu d'un appel de loyer pour un bail et
 * une période débutant à `periodStart`, avec les paramètres ACTUELS du bail
 * (loyer par date de période, paliers, franchise, prorata de révision,
 * provisions, honoraires de gestion).
 *
 * Utilisé par `refreshDraftInvoice` (actualisation d'un brouillon) et par
 * `src/actions/revision-invoice-impact.ts` (impact d'une révision validée
 * sur les brouillons déjà générés). Retourne `null` si le bail est introuvable
 * dans la société.
 *
 * `periodEndOverride` permet de conserver la fin de période d'une facture
 * existante ; à défaut elle est recalculée depuis la fréquence du bail.
 */
export async function computeRentInvoiceDraft(
  societyId: string,
  leaseId: string,
  periodStart: Date,
  periodEndOverride?: Date | null,
): Promise<{
  lease: { id: string; tenantId: string };
  issueDate: Date;
  dueDate: Date;
  periodEnd: Date;
  rentHT: number;
  invoiceLines: RentInvoiceDraftLine[];
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
  managementFeeData: RentInvoiceDraftManagementFee;
} | null> {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, societyId },
    select: {
      id: true,
      tenantId: true,
      tenant: { select: { defaultInvoiceNote: true } },
      startDate: true,
      entryDate: true,
      endDate: true,
      exitDate: true,
      status: true,
      paymentFrequency: true,
      billingTerm: true,
      currentRentHT: true,
      vatApplicable: true,
      vatRate: true,
      rentFreeMonths: true,
      progressiveRent: true,
      rentSteps: {
        orderBy: { position: "asc" as const },
        select: { startDate: true, endDate: true, rentHT: true },
      },
      rentRevisions: validatedRevisionsSelect,
      amendments: rentAmendmentsSelect,
      isThirdPartyManaged: true,
      managementFeeType: true,
      managementFeeValue: true,
      managementFeeBasis: true,
      managementFeeVatRate: true,
      ...rentCallHistorySelect,
      lot: {
        select: { number: true, building: { select: { name: true } } },
      },
    },
  });
  if (!lease) return null;
  const nominal = computePeriodDates(
    `${periodStart.getFullYear()}-${String(periodStart.getMonth() + 1).padStart(2, "0")}`,
    lease.paymentFrequency,
  );
  let periodEnd = periodEndOverride ?? nominal.periodEnd;
  // Période nominale (calendaire) servant de base au prorata : un brouillon
  // dont la période affichée commence à l'entrée dans les lieux, ou ne porte
  // que la part d'un titulaire, reste proratisé sur la période entière.
  const withinNominal =
    nominal.periodStart.getTime() <= periodStart.getTime() && periodEnd.getTime() <= nominal.periodEnd.getTime();
  const nominalPeriodStart = withinNominal ? nominal.periodStart : periodStart;
  const basePeriodEnd = withinNominal ? nominal.periodEnd : periodEnd;

  // Titulaire de la période du brouillon (A88) : celui en vigueur à son
  // début ; si un transfert prend effet pendant la période, le brouillon ne
  // garde que les jours de ce titulaire (l'autre part relève d'un autre appel).
  const holders = holdersForPeriod(lease, periodStart, periodEnd);
  const holder = holders[0];
  if (holder && holders.length > 1) periodEnd = holder.end;
  const tenantId = holder?.tenantId ?? lease.tenantId;
  const restricted = withinNominal &&
    (nominalPeriodStart.getTime() !== periodStart.getTime() || basePeriodEnd.getTime() !== periodEnd.getTime());

  const prorated = computeProratedPeriodRent({
    periodStart: nominalPeriodStart,
    periodEnd: basePeriodEnd,
    lease,
    restrictTo: restricted ? { start: periodStart, end: periodEnd } : null,
  });

  const { issueDate, dueDate } = computeIssueDueDate(periodStart, periodEnd, lease.billingTerm);
  const lotLabel = lease.lot ? `${lease.lot.building.name} – Lot ${lease.lot.number}` : "Lot non précisé";
  const periodLabel = periodStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

  const { rentHT, chargesHT, lines: invoiceLines } = await buildRentCallLines({
    lease, prorated, periodStart: nominalPeriodStart, periodEnd: basePeriodEnd, lotLabel, periodLabel,
  });

  const totalHT = invoiceLines.reduce((s, l) => s + l.totalHT, 0);
  const totalVAT = invoiceLines.reduce((s, l) => s + l.totalVAT, 0);
  const totalTTC = totalHT + totalVAT;

  let managementFeeData: {
    isThirdPartyManaged: boolean;
    managementFeeHT?: number;
    managementFeeVAT?: number;
    managementFeeTTC?: number;
    expectedNetAmount?: number;
  } = { isThirdPartyManaged: false };

  if (lease.isThirdPartyManaged) {
    const fee = computeManagementFee(lease, rentHT, chargesHT, totalTTC);
    if (fee.feeTTC > 0) {
      managementFeeData = {
        isThirdPartyManaged: true,
        managementFeeHT: fee.feeHT,
        managementFeeVAT: fee.feeVAT,
        managementFeeTTC: fee.feeTTC,
        expectedNetAmount: Math.round((totalTTC - fee.feeTTC) * 100) / 100,
      };
    }
  }

  return {
    lease: { id: lease.id, tenantId },
    issueDate,
    dueDate,
    periodEnd,
    rentHT,
    invoiceLines,
    totalHT,
    totalVAT,
    totalTTC,
    managementFeeData,
  };
}
