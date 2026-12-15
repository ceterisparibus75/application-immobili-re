import type { Prisma } from "@/generated/prisma/client";
import { invoiceCreditedAmount, invoiceOutstanding, invoicePaidAmount } from "@/lib/invoice-outstanding";
import { isNeutralizedByCreditNotes } from "@/lib/rent-call-guard";
import {
  INVOICE_REMAINING_DUE_SELECT,
  NON_RECEIVABLE_INVOICE_TYPES,
  UNPAID_EPSILON,
  UNPAID_INVOICE_STATUSES,
  unpaidInvoiceWhere,
} from "@/lib/invoice-unpaid";

/**
 * Contrôle de cohérence de la facturation (15/12/2026) — page
 * /administration/coherence-facturation. Lecture seule : chaque anomalie mène à
 * la fiche, aucune correction de masse.
 *
 * Construction des filtres (toujours bornés à UNE société) et détection pures,
 * testées ; les requêtes sont exécutées par `src/actions/billing-consistency.ts`.
 */

export type BillingAnomalyKind =
  | "AVOIR_NON_LETTRE"
  | "AVOIR_POSITIF"
  | "PAYEE_NON_COUVERTE"
  | "NON_SOLDEE_COUVERTE"
  | "QUITTANCE_APPEL_NON_PAYE"
  | "APPEL_LOYER_DOUBLE";

export const BILLING_ANOMALY_LABELS: Record<BillingAnomalyKind, { title: string; description: string }> = {
  AVOIR_NON_LETTRE: {
    title: "Avoirs validés non lettrés",
    description:
      "Avoir émis, non soldé, alors que sa facture d'origine reste due : la facture apparaît encore « à rapprocher » et impayée. Ouvrir l'avoir et utiliser « Solder l'avoir ».",
  },
  AVOIR_POSITIF: {
    title: "Avoirs de montant positif",
    description:
      "Un avoir doit être négatif : un avoir positif augmente la dette du locataire au lieu de la réduire. À annuler (brouillon) ou à neutraliser par une écriture corrective.",
  },
  PAYEE_NON_COUVERTE: {
    title: "Factures payées mais non couvertes",
    description:
      "Facture au statut « Payée » dont les paiements et les avoirs émis ne couvrent pas le montant attendu.",
  },
  NON_SOLDEE_COUVERTE: {
    title: "Factures non soldées déjà couvertes",
    description:
      "Facture encore impayée (statut) alors que ses paiements et ses avoirs émis couvrent déjà le montant attendu : son statut devrait être « Payée ».",
  },
  QUITTANCE_APPEL_NON_PAYE: {
    title: "Quittances dont l'appel de loyer n'est pas payé",
    description:
      "Quittance émise alors que l'appel de loyer de la même période (même locataire) n'existe pas ou n'est pas payé : une quittance atteste le paiement de son appel de loyer, elle ne porte pas de paiement propre.",
  },
  APPEL_LOYER_DOUBLE: {
    title: "Appels de loyer en double",
    description:
      "Au moins deux appels de loyer émis (ni brouillon ni annulé) pour le même bail et la même période. Un appel entièrement neutralisé par un avoir ne compte pas (appel remplacé puis réémis) ; il reste affiché pour mémoire. Décider lequel garder, puis neutraliser l'autre par un avoir depuis sa fiche.",
  },
};

/** Facture d'un groupe (appels en double) : chacune a sa fiche. */
export type BillingAnomalyRelated = {
  invoiceId: string;
  invoiceNumber: string | null;
  status: string;
  amount: number;
  paid: number;
  credited: number;
  neutralized: boolean;
};

export type BillingAnomaly = {
  kind: BillingAnomalyKind;
  invoiceId: string;
  invoiceNumber: string | null;
  tenantName: string;
  amount: number;
  detail: string;
  /** Factures du groupe (appels en double), chacune avec son lien vers la fiche. */
  related?: BillingAnomalyRelated[];
};

type TenantLike = { entityType?: string | null; companyName?: string | null; firstName?: string | null; lastName?: string | null } | null | undefined;

export function billingTenantName(tenant: TenantLike): string {
  if (!tenant) return "—";
  if (tenant.entityType === "PERSONNE_MORALE") return tenant.companyName || "—";
  return [tenant.firstName, tenant.lastName].filter(Boolean).join(" ") || tenant.companyName || "—";
}

function fmt(amount: number): string {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(amount).replace(/[  ]/g, " ");
}

function requireSociety(societyId: string): string {
  if (!societyId) throw new Error("Contrôle de cohérence : société obligatoire");
  return societyId;
}

const TENANT_SELECT = { select: { entityType: true, companyName: true, firstName: true, lastName: true } } as const;

// ─── Filtres (toujours bornés à une société) ────────────────────────────────

export function avoirsNonLettresWhere(societyId: string): Prisma.InvoiceWhereInput {
  return {
    societyId: requireSociety(societyId),
    invoiceType: "AVOIR",
    status: { notIn: ["BROUILLON", "ANNULEE", "PAYE"] },
    creditNoteForId: { not: null },
    creditNoteFor: { is: { societyId, status: { in: [...UNPAID_INVOICE_STATUSES] } } },
  };
}

export const AVOIRS_NON_LETTRES_SELECT = {
  id: true,
  invoiceNumber: true,
  totalTTC: true,
  status: true,
  tenant: TENANT_SELECT,
  creditNoteFor: {
    select: { id: true, invoiceNumber: true, status: true, totalTTC: true, payments: { select: { amount: true } } },
  },
} satisfies Prisma.InvoiceSelect;

export function avoirsPositifsWhere(societyId: string): Prisma.InvoiceWhereInput {
  return { societyId: requireSociety(societyId), invoiceType: "AVOIR", status: { not: "ANNULEE" }, totalTTC: { gt: 0 } };
}

export const AVOIRS_POSITIFS_SELECT = {
  id: true,
  invoiceNumber: true,
  totalTTC: true,
  status: true,
  note: true,
  creditNoteForId: true,
  tenant: TENANT_SELECT,
} satisfies Prisma.InvoiceSelect;

export function facturesPayeesWhere(societyId: string): Prisma.InvoiceWhereInput {
  return { societyId: requireSociety(societyId), invoiceType: { notIn: [...NON_RECEIVABLE_INVOICE_TYPES] }, status: "PAYE" };
}

export function facturesNonSoldeesWhere(societyId: string): Prisma.InvoiceWhereInput {
  return unpaidInvoiceWhere({ societyId: requireSociety(societyId), deposits: "include" });
}

export const FACTURE_COUVERTURE_SELECT = {
  ...INVOICE_REMAINING_DUE_SELECT,
  id: true,
  invoiceNumber: true,
  status: true,
  tenant: TENANT_SELECT,
} satisfies Prisma.InvoiceSelect;

export function quittancesWhere(societyId: string): Prisma.InvoiceWhereInput {
  return { societyId: requireSociety(societyId), invoiceType: "QUITTANCE", status: { notIn: ["BROUILLON", "ANNULEE"] } };
}

export const QUITTANCE_SELECT = {
  id: true,
  invoiceNumber: true,
  tenantId: true,
  leaseId: true,
  periodStart: true,
  periodEnd: true,
  totalTTC: true,
  tenant: TENANT_SELECT,
} satisfies Prisma.InvoiceSelect;

/** Appels de loyer des locataires ayant une quittance (même société). */
export function appelsPourQuittancesWhere(societyId: string, tenantIds: readonly string[]): Prisma.InvoiceWhereInput {
  return {
    societyId: requireSociety(societyId),
    invoiceType: "APPEL_LOYER",
    status: { notIn: ["BROUILLON", "ANNULEE"] },
    tenantId: { in: [...tenantIds] },
  };
}

export const APPEL_POUR_QUITTANCE_SELECT = {
  id: true,
  invoiceNumber: true,
  tenantId: true,
  leaseId: true,
  periodStart: true,
  periodEnd: true,
  status: true,
} satisfies Prisma.InvoiceSelect;

/** Appels de loyer émis (ni brouillon ni annulé) rattachés à un bail : base des doublons. */
export function appelsEmisWhere(societyId: string): Prisma.InvoiceWhereInput {
  return {
    societyId: requireSociety(societyId),
    invoiceType: "APPEL_LOYER",
    status: { notIn: ["BROUILLON", "ANNULEE"] },
    leaseId: { not: null },
    periodStart: { not: null },
    periodEnd: { not: null },
  };
}

/** Appels des groupes (bail + période) repérés en double par le regroupement. */
export function appelsDoublesWhere(
  societyId: string,
  groups: ReadonlyArray<{ leaseId: string | null; periodStart: Date | null; periodEnd: Date | null }>,
): Prisma.InvoiceWhereInput {
  return {
    ...appelsEmisWhere(societyId),
    OR: groups.map((g) => ({ leaseId: g.leaseId, periodStart: g.periodStart, periodEnd: g.periodEnd })),
  };
}

export const APPEL_DOUBLE_SELECT = {
  ...INVOICE_REMAINING_DUE_SELECT,
  id: true,
  invoiceNumber: true,
  status: true,
  tenantId: true,
  leaseId: true,
  periodStart: true,
  periodEnd: true,
  createdAt: true,
  tenant: TENANT_SELECT,
} satisfies Prisma.InvoiceSelect;

// ─── Détection (pure) ───────────────────────────────────────────────────────

type InvoiceRef = { id: string; invoiceNumber: string | null; tenant?: TenantLike };

export function detectAvoirsNonLettres(
  rows: Array<InvoiceRef & { totalTTC: number; status: string; creditNoteFor: { id: string; invoiceNumber: string | null; status: string; totalTTC: number; payments?: Array<{ amount: number | null }> } | null }>,
): BillingAnomaly[] {
  const out: BillingAnomaly[] = [];
  for (const row of rows) {
    const origin = row.creditNoteFor;
    if (!origin || !(UNPAID_INVOICE_STATUSES as readonly string[]).includes(origin.status)) continue;
    // Reste dû de l'origine hors avoirs (base du lettrage : TTC − paiements).
    const resteDu = Math.max(0, Math.round((origin.totalTTC - invoicePaidAmount(origin)) * 100) / 100);
    if (resteDu <= UNPAID_EPSILON) continue;
    out.push({
      kind: "AVOIR_NON_LETTRE",
      invoiceId: row.id,
      invoiceNumber: row.invoiceNumber,
      tenantName: billingTenantName(row.tenant),
      amount: row.totalTTC,
      detail: `Facture d'origine ${origin.invoiceNumber ?? "sans numéro"} encore due (${fmt(resteDu)} hors avoir) ; avoir au statut ${row.status}.`,
    });
  }
  return out;
}

export function detectAvoirsPositifs(
  rows: Array<InvoiceRef & { totalTTC: number; status: string; note?: string | null; creditNoteForId?: string | null }>,
): BillingAnomaly[] {
  return rows
    .filter((row) => row.totalTTC > 0)
    .map((row) => ({
      kind: "AVOIR_POSITIF" as const,
      invoiceId: row.id,
      invoiceNumber: row.invoiceNumber,
      tenantName: billingTenantName(row.tenant),
      amount: row.totalTTC,
      detail: [
        `Montant ${fmt(row.totalTTC)} (statut ${row.status})`,
        row.creditNoteForId ? null : "sans facture d'origine",
        row.note ? null : "sans note",
      ].filter(Boolean).join(", ") + ".",
    }));
}

type CouvertureRow = InvoiceRef & Parameters<typeof invoiceOutstanding>[0] & { status: string };

export function detectPayeesNonCouvertes(rows: CouvertureRow[]): BillingAnomaly[] {
  const out: BillingAnomaly[] = [];
  for (const row of rows) {
    if (row.status !== "PAYE") continue;
    const resteDu = invoiceOutstanding(row);
    if (resteDu <= UNPAID_EPSILON) continue;
    out.push({
      kind: "PAYEE_NON_COUVERTE",
      invoiceId: row.id,
      invoiceNumber: row.invoiceNumber,
      tenantName: billingTenantName(row.tenant),
      amount: resteDu,
      detail: `Statut « Payée » mais ${fmt(resteDu)} non couverts par les paiements et avoirs émis.`,
    });
  }
  return out;
}

export function detectNonSoldeesCouvertes(rows: CouvertureRow[]): BillingAnomaly[] {
  const out: BillingAnomaly[] = [];
  for (const row of rows) {
    if (!(UNPAID_INVOICE_STATUSES as readonly string[]).includes(row.status)) continue;
    if (invoiceOutstanding(row) > UNPAID_EPSILON) continue;
    out.push({
      kind: "NON_SOLDEE_COUVERTE",
      invoiceId: row.id,
      invoiceNumber: row.invoiceNumber,
      tenantName: billingTenantName(row.tenant),
      amount: row.totalTTC,
      detail: `Statut ${row.status} alors que paiements et avoirs émis couvrent déjà le montant attendu.`,
    });
  }
  return out;
}

type PeriodKeyed = { tenantId: string; leaseId?: string | null; periodStart: Date | string | null; periodEnd: Date | string | null };

function periodKey(row: PeriodKeyed): string {
  const iso = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : "");
  return `${row.tenantId}|${row.leaseId ?? ""}|${iso(row.periodStart)}|${iso(row.periodEnd)}`;
}

export function detectQuittancesAppelNonPaye(
  quittances: Array<InvoiceRef & PeriodKeyed & { totalTTC: number }>,
  appels: Array<PeriodKeyed & { id: string; invoiceNumber: string | null; status: string }>,
): BillingAnomaly[] {
  const appelsParPeriode = new Map<string, typeof appels>();
  for (const appel of appels) {
    const key = periodKey(appel);
    appelsParPeriode.set(key, [...(appelsParPeriode.get(key) ?? []), appel]);
  }
  const out: BillingAnomaly[] = [];
  for (const q of quittances) {
    // Plus de contrôle du « paiement propre » : une quittance n'en porte plus (15/12/2026).
    const motifs: string[] = [];
    const correspondants = appelsParPeriode.get(periodKey(q)) ?? [];
    if (correspondants.length === 0) motifs.push("aucun appel de loyer de la même période");
    else if (!correspondants.some((a) => a.status === "PAYE")) {
      motifs.push(`appel de loyer ${correspondants.map((a) => a.invoiceNumber ?? "sans numéro").join(", ")} non payé`);
    }
    if (motifs.length === 0) continue;
    out.push({
      kind: "QUITTANCE_APPEL_NON_PAYE",
      invoiceId: q.id,
      invoiceNumber: q.invoiceNumber,
      tenantName: billingTenantName(q.tenant),
      amount: q.totalTTC,
      detail: `${motifs.join(" ; ")}.`.replace(/^./, (c) => c.toUpperCase()),
    });
  }
  return out;
}

function formatPeriod(start: Date | string | null, end: Date | string | null): string {
  const d = (x: Date | string | null) => (x ? new Date(x).toLocaleDateString("fr-FR", { timeZone: "UTC" }) : "?");
  return `du ${d(start)} au ${d(end)}`;
}

/**
 * Appels de loyer en double : même bail, même période, au moins deux appels
 * émis non neutralisés par un avoir total. Toutes les factures du groupe sont
 * rendues (`related`), y compris celles neutralisées, pour décider laquelle garder.
 */
export function detectAppelsEnDouble(
  rows: Array<
    InvoiceRef &
      Parameters<typeof invoiceOutstanding>[0] & {
        status: string;
        leaseId: string | null;
        periodStart: Date | string | null;
        periodEnd: Date | string | null;
        createdAt?: Date | string | null;
      }
  >,
): BillingAnomaly[] {
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!row.leaseId || !row.periodStart || !row.periodEnd) continue;
    if (row.status === "BROUILLON" || row.status === "ANNULEE") continue;
    const key = `${row.leaseId}|${new Date(row.periodStart).getTime()}|${new Date(row.periodEnd).getTime()}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const out: BillingAnomaly[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime());
    const related: BillingAnomalyRelated[] = sorted.map((inv) => ({
      invoiceId: inv.id,
      invoiceNumber: inv.invoiceNumber,
      status: inv.status,
      amount: inv.totalTTC,
      paid: invoicePaidAmount(inv),
      credited: invoiceCreditedAmount(inv),
      neutralized: isNeutralizedByCreditNotes(inv),
    }));
    const actifs = related.filter((r) => !r.neutralized);
    if (actifs.length < 2) continue;
    const first = sorted[0]!;
    out.push({
      kind: "APPEL_LOYER_DOUBLE",
      invoiceId: first.id,
      invoiceNumber: first.invoiceNumber,
      tenantName: billingTenantName(first.tenant),
      amount: actifs.reduce((sum, r) => sum + r.amount, 0),
      detail: `${actifs.length} appels actifs pour la période ${formatPeriod(first.periodStart, first.periodEnd)} : ${actifs
        .map((r) => r.invoiceNumber ?? "sans numéro")
        .join(", ")}.`,
      related,
    });
  }
  return out;
}
