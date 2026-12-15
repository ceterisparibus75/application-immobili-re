/**
 * Ventile les revenus encaissés et restant dus d'un lot entre ses bénéficiaires
 * effectifs en fonction du régime de propriété **à la date de chaque flux**.
 *
 * - Pour les paiements : on utilise `paidAt` pour résoudre l'usufruitier actif.
 * - Pour le quittancement : règle unique du périmètre revenu
 *   (`src/lib/invoice-revenue-scope.ts`) — factures de revenu émises dont la
 *   période facturée (à défaut la date d'émission) tombe DANS l'exercice, bornes
 *   inférieure et supérieure, nettes des avoirs émis ; imputé à cette date.
 * - Pour les factures non soldées : reste dû selon la règle unique des impayés
 *   (`invoiceRemainingDue`, paiements ET avoirs émis déduits), imputé à
 *   `issueDate` faute d'une notion d'encaissement effectif.
 *
 * Si un lot change de régime entre l'émission de la facture et l'encaissement,
 * le paiement va au bénéficiaire actif au moment du paiement (cohérent avec la
 * règle civile : l'usufruitier en place perçoit les fruits effectivement perçus).
 */

import { prisma } from "@/lib/prisma";
import { allocateAmount, snapshotOwnership, type OwnershipShare } from "@/lib/ownership";
import {
  REPORT_ACTIVE_INVOICE_STATUSES,
  REPORT_REVENUE_INVOICE_TYPES,
} from "@/lib/reports/invoice-metrics";
import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue } from "@/lib/invoice-unpaid";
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
        ...INVOICE_REMAINING_DUE_SELECT,
        ...INVOICE_REVENUE_SELECT,
        id: true,
        payments: { select: { amount: true, paidAt: true } },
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

  // Agrégation par proprietaireId (rôle stocké en plus pour l'affichage)
  const aggregator = new Map<
    string,
    { proprietaireId: string; role: BeneficiaryLine["role"]; encaisse: number; quittance: number; outstanding: number }
  >();

  function addAllocation(
    bucket: "encaisse" | "quittance" | "outstanding",
    amount: number,
    at: Date,
  ) {
    if (amount === 0 || !Number.isFinite(amount)) return;
    const allocations = allocateAmount(amount, "REVENU", ownerships, at);
    for (const line of allocations) {
      const existing = aggregator.get(line.proprietaireId) ?? {
        proprietaireId: line.proprietaireId,
        role: line.role,
        encaisse: 0,
        quittance: 0,
        outstanding: 0,
      };
      existing[bucket] += line.amount;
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

    // Règle unique des impayés : paiements ET avoirs émis (lettrés ou non) déduits.
    const outstanding = invoiceRemainingDue(invoice);
    if (outstanding > 0) {
      addAllocation("outstanding", outstanding, invoice.issueDate);
    }
  }

  const snap = snapshotOwnership(ownerships, to);

  const byBeneficiary: BeneficiaryLine[] = Array.from(aggregator.values()).map((entry) => ({
    proprietaireId: entry.proprietaireId,
    proprietaireLabel: proprietaireLabels.get(entry.proprietaireId) ?? entry.proprietaireId,
    role: entry.role,
    encaisse: round2(entry.encaisse),
    quittance: round2(entry.quittance),
    outstanding: round2(entry.outstanding),
  }));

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

  const totals = byBeneficiary.reduce(
    (acc, line) => ({
      encaisse: acc.encaisse + line.encaisse,
      quittance: acc.quittance + line.quittance,
      outstanding: acc.outstanding + line.outstanding,
    }),
    { encaisse: 0, quittance: 0, outstanding: 0 },
  );

  return {
    lotId,
    isDismembered: snap.isDismembered,
    hasOwnershipData: ownerships.length > 0,
    totals: {
      encaisse: round2(totals.encaisse),
      quittance: round2(totals.quittance),
      outstanding: round2(totals.outstanding),
    },
    byBeneficiary,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
