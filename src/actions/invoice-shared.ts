// Helpers privés et types partagés — pas de "use server" (importé par les sous-modules)

import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encryption";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { logNonBlocking } from "@/lib/non-blocking-log";
import { computeInvoicePreviousBalance } from "@/actions/tenant-queries";
import {
  computeRentForPeriod,
  buildRevisionProrataLines,
  resolveRentFromRevisions,
  validatedRevisionsSelect,
} from "@/lib/rent-period";
import type { PaymentFrequency, BillingTerm, Prisma } from "@/generated/prisma/client";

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
  tenant: { name: string; address?: string | null; email?: string | null };
  lotLabel?: string | null;
  lines: Array<{ label: string; lotNumber?: string | null; totalHT: number; vatRate: number; totalTTC: number }>;
  payments: Array<{ paidAt: string; method?: string | null; amount: number }>;
  creditNoteForNumber?: string | null;
  note?: string | null;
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
 * Numérotation atomique — incrément en 1 round-trip SQL pour éviter la race
 * condition « findUnique puis update » : deux validations simultanées
 * pouvaient toutes deux voir l'ancien état et chacune reset à 1 (ou renvoyer
 * le même increment) → doublon de numéro. Le CASE ... WHEN à l'intérieur du
 * UPDATE verrouille la ligne et bascule reset / increment de manière atomique.
 */
export async function getNextInvoiceNumber(
  societyId: string,
  tx: Prisma.TransactionClient
): Promise<string> {
  const currentYear = new Date().getFullYear();

  const rows = await tx.$queryRaw<Array<{ nextInvoiceNumber: number; invoicePrefix: string | null }>>`
    UPDATE "Society"
    SET
      "invoiceNumberYear" = ${currentYear},
      "nextInvoiceNumber" = CASE
        WHEN "invoiceNumberYear" = ${currentYear} THEN "nextInvoiceNumber" + 1
        ELSE 1
      END
    WHERE id = ${societyId}
    RETURNING "nextInvoiceNumber", "invoicePrefix"
  `;
  if (!rows || rows.length === 0) throw new Error("Société introuvable pour la numérotation");
  const { nextInvoiceNumber, invoicePrefix } = rows[0];

  const prefix = (invoicePrefix?.toUpperCase() || "FAC");
  return `${prefix}-${currentYear}-${String(nextInvoiceNumber).padStart(4, "0")}`;
}

/** Numérotation atomique des quittances de loyer — séquence séparée des factures.
 *  Les quittances sont des reçus de paiement, pas des titres de créance : elles
 *  ne doivent pas consommer la séquence facture. Préfixe fixe "QIT" (indépendant
 *  du préfixe société) pour rester lisible dans la liste consolidée. */
export async function getNextReceiptNumber(
  societyId: string,
  tx: Prisma.TransactionClient
): Promise<string> {
  const currentYear = new Date().getFullYear();

  const rows = await tx.$queryRaw<Array<{ nextReceiptNumber: number }>>`
    UPDATE "Society"
    SET
      "receiptNumberYear" = ${currentYear},
      "nextReceiptNumber" = CASE
        WHEN "receiptNumberYear" = ${currentYear} THEN "nextReceiptNumber" + 1
        ELSE 1
      END
    WHERE id = ${societyId}
    RETURNING "nextReceiptNumber"
  `;
  if (!rows || rows.length === 0) throw new Error("Société introuvable pour la numérotation");
  return `QIT-${currentYear}-${String(rows[0].nextReceiptNumber).padStart(4, "0")}`;
}

/** Numérotation atomique des avoirs — séquence séparée des factures. */
export async function getNextCreditNoteNumber(
  societyId: string,
  tx: Prisma.TransactionClient
): Promise<string> {
  const currentYear = new Date().getFullYear();

  const rows = await tx.$queryRaw<Array<{ nextCreditNoteNumber: number; invoicePrefix: string | null }>>`
    UPDATE "Society"
    SET
      "creditNoteNumberYear" = ${currentYear},
      "nextCreditNoteNumber" = CASE
        WHEN "creditNoteNumberYear" = ${currentYear} THEN "nextCreditNoteNumber" + 1
        ELSE 1
      END
    WHERE id = ${societyId}
    RETURNING "nextCreditNoteNumber", "invoicePrefix"
  `;
  if (!rows || rows.length === 0) throw new Error("Société introuvable pour la numérotation");
  const { nextCreditNoteNumber, invoicePrefix } = rows[0];

  // Dériver le préfixe avoir : remplacer les 2 derniers caractères par "AV"
  // Ex : MTGOI → MTGAV, FAC → FAV
  const prefix = invoicePrefix?.toUpperCase() ?? "FAC";
  const avoirPrefix = prefix.length >= 2 ? prefix.slice(0, -2) + "AV" : prefix + "AV";
  return `${avoirPrefix}-${currentYear}-${String(nextCreditNoteNumber).padStart(4, "0")}`;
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
      tenantId: true,
      startDate: true,
      entryDate: true,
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
      chargeProvisions: { where: { isActive: true }, select: { monthlyAmount: true, vatRate: true, label: true } },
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

  // Solde précédent = solde du compte locataire tel qu'affiché dans
  // /locataires/[id]. La facture en cours d'aperçu n'est pas encore
  // persistée : aucune exclusion nécessaire.
  const previousBalance = await computeInvoicePreviousBalance(societyId, lease.tenantId);

  const billingAnchor =
    lease.billingAnchorMonth != null && lease.billingAnchorDay != null
      ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
      : null;
  // eslint-disable-next-line prefer-const
  let { periodStart, periodEnd } = computePeriodDates(periodMonth, lease.paymentFrequency, billingAnchor);
  const { issueDate, dueDate } = computeIssueDueDate(periodStart, periodEnd, lease.billingTerm);
  const effectiveStart = lease.entryDate ?? lease.startDate;

  let rentHT = computeRentForPeriod(
    lease.startDate,
    lease.currentRentHT,
    lease.progressiveRent,
    lease.rentFreeMonths ?? 0,
    lease.rentSteps,
    lease.entryDate,
    periodStart,
    lease.rentRevisions
  );

  const rfm = lease.rentFreeMonths ?? 0;
  const rfmFloor = Math.floor(rfm);
  const rfmFrac = rfm - rfmFloor;
  const effectiveFirstPaidDate = new Date(effectiveStart);
  effectiveFirstPaidDate.setMonth(effectiveFirstPaidDate.getMonth() + rfmFloor);

  let prorataLabel = "";
  const leaseStartDay = effectiveFirstPaidDate.getDate();
  const isFirstPeriod =
    periodStart.getFullYear() === effectiveFirstPaidDate.getFullYear() &&
    periodStart.getMonth() === effectiveFirstPaidDate.getMonth();
  if (isFirstPeriod && rentHT > 0 && leaseStartDay > 1 && rfmFrac === 0) {
    const y = effectiveFirstPaidDate.getFullYear();
    const m = effectiveFirstPaidDate.getMonth();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const daysRemaining = daysInMonth - leaseStartDay + 1;
    rentHT = Math.round((rentHT * daysRemaining / daysInMonth) * 100) / 100;
    prorataLabel = ` (prorata ${daysRemaining}/${daysInMonth} j.)`;
  }

  if (rfmFrac > 0 && rentHT > 0) {
    const leaseStartNorm = new Date(effectiveStart);
    leaseStartNorm.setDate(1);
    const monthsSinceLease =
      (periodStart.getFullYear() - leaseStartNorm.getFullYear()) * 12 +
      (periodStart.getMonth() - leaseStartNorm.getMonth());
    if (monthsSinceLease === rfmFloor) {
      const daysInMonth = new Date(periodStart.getFullYear(), periodStart.getMonth() + 1, 0).getDate();
      const freeDays = Math.round(rfmFrac * daysInMonth);
      const paidDays = daysInMonth - freeDays;
      rentHT = Math.round((rentHT * paidDays / daysInMonth) * 100) / 100;
      prorataLabel = prorataLabel + " (franchise " + freeDays + "/" + daysInMonth + " j.)";
    }
  }

  // Prorata annuel custom : si la période ANNUEL avec anchor démarre avant
  // l'entrée effective dans les lieux (fallback startDate si entryDate vide),
  // la 1ère facture ne couvre que la fraction réellement louée. On recale
  // periodStart sur la date d'entrée pour que la facture affiche la période
  // réellement facturée (et non le cycle complet).
  if (
    lease.paymentFrequency === "ANNUEL" &&
    billingAnchor &&
    lease.currentRentHT > 0
  ) {
    const entry = new Date(lease.entryDate ?? lease.startDate);
    if (entry > periodStart && entry <= periodEnd) {
      const dayMs = 86400000;
      const daysTotal = Math.round((periodEnd.getTime() - periodStart.getTime()) / dayMs) + 1;
      const daysEffective = Math.round((periodEnd.getTime() - entry.getTime()) / dayMs) + 1;
      rentHT = Math.round((resolveRentFromRevisions(lease.currentRentHT, lease.rentRevisions, periodStart) * daysEffective / daysTotal) * 100) / 100;
      prorataLabel = prorataLabel + ` (prorata ${daysEffective}/${daysTotal} j.)`;
      periodStart = entry;
    }
  }

  const vatRate = lease.vatApplicable ? lease.vatRate : 0;
  const freqMultiplier: Record<string, number> = { MENSUEL: 1, TRIMESTRIEL: 3, SEMESTRIEL: 6, ANNUEL: 12 };
  const mult = freqMultiplier[lease.paymentFrequency] ?? 1;

  const lotLabel = lease.lot
    ? `${lease.lot.number} — ${[lease.lot.building.addressLine1, lease.lot.building.postalCode, lease.lot.building.city].filter(Boolean).join(" ")}`
    : "Lot non précisé";
  const lotNumber = lease.lot?.number ?? "";
  const periodLabel = periodStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const tenantName =
    lease.tenant.entityType === "PERSONNE_MORALE"
      ? (lease.tenant.companyName ?? "—")
      : `${lease.tenant.firstName ?? ""} ${lease.tenant.lastName ?? ""}`.trim() || "—";

  const revisionProrata = await buildRevisionProrataLines(
    lease.id, periodStart, periodEnd, vatRate, lotLabel, periodLabel,
  );

  const lines: InvoicePreviewLine[] = [];
  if (revisionProrata) {
    lines.push(...revisionProrata.lines);
  } else {
    const rentVAT = rentHT * (vatRate / 100);
    // Format identique à generateBatchInvoices : "Loyer <lot> — <période>(prorata...)"
    lines.push({
      label: `Loyer ${lotLabel} — ${periodLabel}${prorataLabel}`,
      quantity: 1,
      unitPrice: rentHT,
      vatRate,
      totalHT: rentHT,
      totalVAT: rentVAT,
      totalTTC: rentHT + rentVAT,
    });
  }
  for (const cp of lease.chargeProvisions) {
    const ht = cp.monthlyAmount * mult;
    const cpVatRate = cp.vatRate;
    const vat = ht * (cpVatRate / 100);
    lines.push({
      label: `${cp.label} — ${periodLabel}`,
      quantity: 1,
      unitPrice: ht,
      vatRate: cpVatRate,
      totalHT: ht,
      totalVAT: vat,
      totalTTC: ht + vat,
    });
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

  const generationExclusion = await prisma.invoiceGenerationExclusion.findFirst({
    where: {
      societyId,
      leaseId: lease.id,
      periodStart,
      periodEnd,
    },
    select: {
      id: true,
      reason: true,
    },
  });

  const tenantAddress =
    lease.tenant.entityType === "PERSONNE_MORALE"
      ? (lease.tenant.companyAddress ?? null)
      : (lease.tenant.personalAddress ?? null);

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

  const tenantEmailValue = lease.tenant.billingEmail || lease.tenant.email || null;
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
    tenant: { name: tenantName, address: tenantAddress, email: tenantEmailValue },
    lotLabel,
    lines: lines.map((l) => ({
      label: l.label,
      lotNumber: lotNumber || null,
      totalHT: l.totalHT,
      vatRate: l.vatRate,
      totalTTC: l.totalTTC,
    })),
    payments: [],
    creditNoteForNumber: null,
    note: null,
  };

  return {
    leaseId: lease.id,
    invoiceType: "APPEL_LOYER",
    tenantName,
    tenantAddress,
    tenantEmail: tenantEmailValue,
    tenantPhone: lease.tenant.phone ?? null,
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
      isThirdPartyManaged: true,
      managementFeeType: true,
      managementFeeValue: true,
      managementFeeBasis: true,
      managementFeeVatRate: true,
      chargeProvisions: {
        where: {
          isActive: true,
          startDate: { lte: periodStart },
          OR: [{ endDate: null }, { endDate: { gte: periodStart } }],
        },
        select: { monthlyAmount: true, vatRate: true, label: true },
      },
      lot: {
        select: { number: true, building: { select: { name: true } } },
      },
    },
  });
  if (!lease) return null;
  const periodEnd = periodEndOverride ?? computePeriodDates(
    `${periodStart.getFullYear()}-${String(periodStart.getMonth() + 1).padStart(2, "0")}`,
    lease.paymentFrequency,
  ).periodEnd;

  const effectiveStart = lease.entryDate ?? lease.startDate;

  let rentHT = computeRentForPeriod(
    lease.startDate,
    lease.currentRentHT,
    lease.progressiveRent,
    lease.rentFreeMonths ?? 0,
    lease.rentSteps,
    lease.entryDate,
    periodStart,
    lease.rentRevisions
  );

  const rfm = lease.rentFreeMonths ?? 0;
  const rfmFloor = Math.floor(rfm);
  const rfmFrac = rfm - rfmFloor;
  const effectiveFirstPaidDate = new Date(effectiveStart);
  effectiveFirstPaidDate.setMonth(effectiveFirstPaidDate.getMonth() + rfmFloor);

  let prorataLabel = "";
  const leaseStartDay = effectiveFirstPaidDate.getDate();
  const isFirstPeriod =
    periodStart.getFullYear() === effectiveFirstPaidDate.getFullYear() &&
    periodStart.getMonth() === effectiveFirstPaidDate.getMonth();
  if (isFirstPeriod && rentHT > 0 && leaseStartDay > 1 && rfmFrac === 0) {
    const y = effectiveFirstPaidDate.getFullYear();
    const m = effectiveFirstPaidDate.getMonth();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const daysRemaining = daysInMonth - leaseStartDay + 1;
    rentHT = Math.round((rentHT * daysRemaining / daysInMonth) * 100) / 100;
    prorataLabel = ` (prorata ${daysRemaining}/${daysInMonth} j.)`;
  }

  if (rfmFrac > 0 && rentHT > 0) {
    const leaseStartNorm = new Date(effectiveStart);
    leaseStartNorm.setDate(1);
    const monthsSinceLease =
      (periodStart.getFullYear() - leaseStartNorm.getFullYear()) * 12 +
      (periodStart.getMonth() - leaseStartNorm.getMonth());
    if (monthsSinceLease === rfmFloor) {
      const daysInMonth = new Date(periodStart.getFullYear(), periodStart.getMonth() + 1, 0).getDate();
      const freeDays = Math.round(rfmFrac * daysInMonth);
      const paidDays = daysInMonth - freeDays;
      rentHT = Math.round((rentHT * paidDays / daysInMonth) * 100) / 100;
      prorataLabel = prorataLabel + " (franchise " + freeDays + "/" + daysInMonth + " j.)";
    }
  }

  const vatRate = lease.vatApplicable ? lease.vatRate : 0;
  const { issueDate, dueDate } = computeIssueDueDate(periodStart, periodEnd, lease.billingTerm);
  const lotLabel = lease.lot ? `${lease.lot.building.name} – Lot ${lease.lot.number}` : "Lot non précisé";
  const periodLabel = periodStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const freqMultiplier: Record<string, number> = { MENSUEL: 1, TRIMESTRIEL: 3, SEMESTRIEL: 6, ANNUEL: 12 };
  const mult = freqMultiplier[lease.paymentFrequency] ?? 1;

  const revisionProrata = await buildRevisionProrataLines(lease.id, periodStart, periodEnd, vatRate, lotLabel, periodLabel);

  const invoiceLines: Array<{
    label: string; quantity: number; unitPrice: number;
    vatRate: number; totalHT: number; totalVAT: number; totalTTC: number;
  }> = [];

  if (revisionProrata) {
    invoiceLines.push(...revisionProrata.lines);
    rentHT = revisionProrata.rentHT;
  } else {
    const rentVAT = rentHT * (vatRate / 100);
    invoiceLines.push({
      label: `Loyer ${lotLabel} — ${periodLabel}${prorataLabel}`,
      quantity: 1, unitPrice: rentHT, vatRate,
      totalHT: rentHT, totalVAT: rentVAT, totalTTC: rentHT + rentVAT,
    });
  }

  for (const cp of lease.chargeProvisions) {
    const ht = cp.monthlyAmount * mult;
    const cpVatRate = cp.vatRate;
    const vat = ht * (cpVatRate / 100);
    invoiceLines.push({
      label: `${cp.label} — ${periodLabel}`,
      quantity: 1, unitPrice: ht, vatRate: cpVatRate,
      totalHT: ht, totalVAT: vat, totalTTC: ht + vat,
    });
  }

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
    const chargesHT = lease.chargeProvisions.reduce((s, cp) => s + cp.monthlyAmount * mult, 0);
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
    lease: { id: lease.id, tenantId: lease.tenantId },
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
