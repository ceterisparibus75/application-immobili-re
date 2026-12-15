/**
 * Ventile les revenus encaissés et restant dus d'un lot entre ses bénéficiaires
 * effectifs en fonction du régime de propriété **à la date de chaque flux**.
 *
 * - Pour les paiements : on utilise `paidAt` pour résoudre l'usufruitier actif.
 * - Pour le quittancement : règle unique du périmètre revenu
 *   (`src/lib/invoice-revenue-scope.ts`) — factures de revenu émises dont la
 *   période facturée (à défaut la date d'émission) tombe DANS l'exercice, bornes
 *   inférieure et supérieure, nettes des avoirs émis ; imputé à cette date.
 * - Pour les factures non soldées : reste dû À LA DATE `to` selon la règle unique
 *   des impayés (`invoiceRemainingDue(…, { asOf: to })`, A178 : paiements et
 *   avoirs émis datés jusqu'à ce jour civil de Paris), imputé à `issueDate` faute
 *   d'une notion d'encaissement effectif. Bornes attendues en jours de Paris
 *   (`calendarYearDateRange`).
 *
 * Droits de propriété (audit Codex du 16/12/2026) :
 * - A181 : un flux n'est ventilé que si les droits actifs à sa date totalisent
 *   100 % pour chaque droit (`ownershipCompleteness`) ; sinon il est compté dans
 *   `suspended` et le message (« Droits incomplets : 40 % renseignés ») est
 *   rendu dans `ownershipWarnings` — jamais attribué en entier aux seuls
 *   propriétaires renseignés, jamais 0 € en silence.
 * - A180 : usufruit expiré → pleine propriété réunie au nu-propriétaire
 *   (`snapshotOwnership`, `consolidatedUsufruct`).
 * - A182 : agrégation en centimes, puis répartition de chaque total par la
 *   méthode des plus grands restes (`distributeCents`) : trois tiers de 12 000 €
 *   font 4 000 € chacun, et la somme des lignes égale le total.
 *
 * Si un lot change de régime entre l'émission de la facture et l'encaissement,
 * le paiement va au bénéficiaire actif au moment du paiement (cohérent avec la
 * règle civile : l'usufruitier en place perçoit les fruits effectivement perçus).
 */

import { prisma } from "@/lib/prisma";
import { distributeCents } from "@/lib/charge-allocation";
import {
  allocateAmount,
  ownershipCompleteness,
  snapshotOwnership,
  type OwnershipShare,
} from "@/lib/ownership";
import {
  REPORT_ACTIVE_INVOICE_STATUSES,
  REPORT_REVENUE_INVOICE_TYPES,
} from "@/lib/reports/invoice-metrics";
import { INVOICE_REMAINING_DUE_AS_OF_SELECT, invoiceRemainingDue } from "@/lib/invoice-unpaid";
import {
  INVOICE_REVENUE_SELECT,
  invoiceRevenueAmount,
  invoiceRevenueDate,
  invoiceRevenueWhere,
  type RevenuePeriod,
} from "@/lib/invoice-revenue-scope";

export interface BeneficiaryLine {
  proprietaireId: string;
  proprietaireLabel: string;
  role: "PLEIN_PROPRIETAIRE" | "USUFRUITIER" | "NU_PROPRIETAIRE";
  /** Loyers encaissés (paiements imputés à ce bénéficiaire selon date d'encaissement). */
  encaisse: number;
  /** Quittancement de la période (TTC des factures de revenu émises, net des avoirs émis). */
  quittance: number;
  /** Solde restant dû (factures non soldées). */
  outstanding: number;
}

export interface LotRevenueBreakdown {
  lotId: string;
  isDismembered: boolean;
  hasOwnershipData: boolean;
  totals: {
    encaisse: number;
    quittance: number;
    outstanding: number;
  };
  byBeneficiary: BeneficiaryLine[];
  /** Montants non ventilés faute de droits complets à la date du flux (A181). Inclus dans `totals`. */
  suspended: {
    encaisse: number;
    quittance: number;
    outstanding: number;
  };
  /** Messages des droits incomplets ou incohérents rencontrés (dédoublonnés). */
  ownershipWarnings: string[];
  /** Usufruit éteint à la fin de la période : pleine propriété réunie au nu-propriétaire (A180). */
  consolidatedUsufruct: boolean;
}

type Bucket = "encaisse" | "quittance" | "outstanding";
const BUCKETS: readonly Bucket[] = ["encaisse", "quittance", "outstanding"];

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

/**
 * Calcule la ventilation des loyers d'un lot sur une période donnée.
 * Période bornée par `from` / `to` (inclusives).
 */
export async function buildLotRevenueBreakdown(
  societyId: string,
  lotId: string,
  from: Date,
  to: Date,
): Promise<LotRevenueBreakdown> {
  const period: RevenuePeriod = { from, to };
  const [ownershipRows, invoices] = await Promise.all([
    prisma.lotOwnership.findMany({
      where: { societyId, lotId },
      include: { proprietaire: { select: { id: true, label: true } } },
    }),
    prisma.invoice.findMany({
      where: {
        societyId,
        lease: { lotId },
        OR: [
          // Quittancement de l'exercice (périmètre revenu, avoirs compris).
          invoiceRevenueWhere({ societyId, period }),
          // Factures émises jusqu'à la fin de l'exercice : encaissements de la période
          // (une facture de décembre réglée en janvier) et reste à percevoir.
          {
            invoiceType: { in: [...REPORT_REVENUE_INVOICE_TYPES] },
            status: { in: [...REPORT_ACTIVE_INVOICE_STATUSES] },
            issueDate: { lte: to },
          },
        ],
      },
      select: {
        ...INVOICE_REVENUE_SELECT,
        ...INVOICE_REMAINING_DUE_AS_OF_SELECT,
        id: true,
      },
    }),
  ]);

  const ownerships: OwnershipShare[] = ownershipRows.map((row) => ({
    proprietaireId: row.proprietaireId,
    type: row.type,
    share: row.share,
    startDate: row.startDate,
    endDate: row.endDate,
    isViager: row.isViager,
    usufruitierBirthDate: row.usufruitierBirthDate,
  }));

  const proprietaireLabels = new Map<string, string>();
  for (const row of ownershipRows) {
    proprietaireLabels.set(row.proprietaireId, row.proprietaire.label);
  }

  // Agrégation par proprietaireId : parts exactes (non arrondies) par bénéficiaire,
  // totaux ventilés en centimes ; arrondi final par plus grands restes (A182).
  const aggregator = new Map<
    string,
    { proprietaireId: string; role: BeneficiaryLine["role"]; raw: Record<Bucket, number> }
  >();
  const allocatedCents: Record<Bucket, number> = { encaisse: 0, quittance: 0, outstanding: 0 };
  const suspendedCents: Record<Bucket, number> = { encaisse: 0, quittance: 0, outstanding: 0 };
  const warnings = new Set<string>();

  function addAllocation(bucket: Bucket, amount: number, at: Date) {
    if (amount === 0 || !Number.isFinite(amount)) return;
    const cents = toCents(amount);
    const completeness = ownershipCompleteness(ownerships, at);
    if (!completeness.complete) {
      // Droits incomplets à la date du flux : ventilation suspendue, montant signalé (A181).
      suspendedCents[bucket] += cents;
      if (completeness.message) warnings.add(completeness.message);
      return;
    }
    const allocations = allocateAmount(amount, "REVENU", ownerships, at);
    if (allocations.length === 0) {
      suspendedCents[bucket] += cents;
      warnings.add("Droits incomplets : aucun bénéficiaire des revenus à cette date");
      return;
    }
    allocatedCents[bucket] += cents;
    for (const line of allocations) {
      const existing = aggregator.get(line.proprietaireId) ?? {
        proprietaireId: line.proprietaireId,
        role: line.role,
        raw: { encaisse: 0, quittance: 0, outstanding: 0 },
      };
      existing.raw[bucket] += cents * line.share;
      // Garder le rôle le plus récent observé pour ce proprio.
      existing.role = line.role;
      aggregator.set(line.proprietaireId, existing);
    }
  }

  const revenueTypes: readonly string[] = REPORT_REVENUE_INVOICE_TYPES;
  const activeStatuses: readonly string[] = REPORT_ACTIVE_INVOICE_STATUSES;
  for (const invoice of invoices) {
    // Quittancement : seulement l'exercice (bornes incluses), net des avoirs émis.
    const billed = invoiceRevenueAmount(invoice, period);
    if (billed !== 0) addAllocation("quittance", billed, invoiceRevenueDate(invoice) ?? invoice.issueDate);

    // Encaissements et reste dû : factures de revenu émises jusqu'à la fin de l'exercice.
    if (!revenueTypes.includes(invoice.invoiceType) || !activeStatuses.includes(invoice.status)) continue;
    if (new Date(invoice.issueDate) > to) continue;

    for (const payment of invoice.payments) {
      if (!payment.paidAt) continue;
      const paidAt = new Date(payment.paidAt);
      if (paidAt < from || paidAt > to) continue;
      addAllocation("encaisse", payment.amount ?? 0, paidAt);
    }

    // Règle unique des impayés, à la date d'arrêté `to` (A178) : seuls les paiements
    // et avoirs émis datés jusqu'à ce jour (Paris) sont déduits ; le statut actuel
    // (PAYE en 2027) ne solde pas une facture due au 31/12/2026.
    const outstanding = invoiceRemainingDue(invoice, { asOf: to });
    if (outstanding > 0) {
      addAllocation("outstanding", outstanding, invoice.issueDate);
    }
  }

  const snap = snapshotOwnership(ownerships, to);

  const entries = Array.from(aggregator.values());
  // Répartition de chaque total ventilé au centime (plus grands restes) selon les parts exactes.
  const finalCents = new Map<string, Record<Bucket, number>>();
  for (const entry of entries) finalCents.set(entry.proprietaireId, { encaisse: 0, quittance: 0, outstanding: 0 });
  for (const bucket of BUCKETS) {
    const rawTotal = entries.reduce((sum, e) => sum + e.raw[bucket], 0);
    if (allocatedCents[bucket] === 0 || rawTotal === 0) continue;
    const amounts = distributeCents(
      allocatedCents[bucket] / 100,
      entries.map((e) => e.raw[bucket] / rawTotal),
    );
    entries.forEach((e, i) => {
      finalCents.get(e.proprietaireId)![bucket] = toCents(amounts[i] ?? 0);
    });
  }

  const byBeneficiary: BeneficiaryLine[] = entries.map((entry) => {
    const cents = finalCents.get(entry.proprietaireId)!;
    return {
      proprietaireId: entry.proprietaireId,
      proprietaireLabel: proprietaireLabels.get(entry.proprietaireId) ?? entry.proprietaireId,
      role: entry.role,
      encaisse: cents.encaisse / 100,
      quittance: cents.quittance / 100,
      outstanding: cents.outstanding / 100,
    };
  });

  // Tri stable : usufruitier en premier, puis nu-propriétaire, puis PP, puis alpha.
  const roleOrder: Record<BeneficiaryLine["role"], number> = {
    USUFRUITIER: 0,
    NU_PROPRIETAIRE: 1,
    PLEIN_PROPRIETAIRE: 2,
  };
  byBeneficiary.sort((a, b) => {
    const r = roleOrder[a.role] - roleOrder[b.role];
    if (r !== 0) return r;
    return a.proprietaireLabel.localeCompare(b.proprietaireLabel, "fr");
  });

  return {
    lotId,
    isDismembered: snap.isDismembered,
    hasOwnershipData: ownerships.length > 0,
    totals: {
      encaisse: (allocatedCents.encaisse + suspendedCents.encaisse) / 100,
      quittance: (allocatedCents.quittance + suspendedCents.quittance) / 100,
      outstanding: (allocatedCents.outstanding + suspendedCents.outstanding) / 100,
    },
    byBeneficiary,
    suspended: {
      encaisse: suspendedCents.encaisse / 100,
      quittance: suspendedCents.quittance / 100,
      outstanding: suspendedCents.outstanding / 100,
    },
    ownershipWarnings: Array.from(warnings),
    consolidatedUsufruct: snap.consolidated,
  };
}
