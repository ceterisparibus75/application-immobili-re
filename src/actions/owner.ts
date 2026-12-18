"use server";

import {
  getOptionalAuthenticatedActionContext,
  requireAuthenticatedActionContext,
} from "@/lib/action-auth";
import { UnauthenticatedActionError } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { computeClaimImpact, type ClaimImpact, type ClaimWarning } from "@/lib/plan-limits";
import { assertNoBillingChangeInProgress, BillingChangeInProgressError, lockOwnerBilling, lockSocietySubscriptionRow } from "@/lib/society-subscription";
import { rentAmendmentsInForceSelect, rentInForce, rentRevisionsInForceSelect } from "@/lib/rent-in-force";
import { getOccupyingLeaseWhere, isLeaseOccupyingAt, lotOccupancyPredicate, lotOccupancyRelationsSelect, occupancyLeaseSelect } from "@/lib/reports/lease-scope";
import { monthlyEquivalent } from "@/lib/lease-periodicity";
import { revalidatePath, unstable_cache } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { buildLenderMapping } from "@/lib/utils";
import { buildingMarketValue, type ValuationCoverage } from "@/lib/building-market-value";
import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, unpaidInvoiceWhere } from "@/lib/invoice-unpaid";
import { INVOICE_REVENUE_SELECT, invoiceRevenueAmount, invoiceRevenueWhere } from "@/lib/invoice-revenue-scope";

export type OwnerSocietySummary = {
  id: string;
  name: string;
  legalForm: string;
  city: string;
  logoUrl: string | null;
  buildings: number;
  lots: number;
  occupiedLots: number;
  currentMonthRevenue: number;
  overdueAmount: number;
  activeLeases: number;
  cashBalance: number;
  initialLoanCapital: number;
  totalDebt: number;
  monthlyLoanPayment: number;
  principalAmortizedMonth: number;
  principalAmortizedYTD: number;
  monthlyRentHT: number;
  patrimonyValue: number;
  ltv: number | null;
};

export type OverdueAgeBucket = {
  label: string;
  amount: number;
};

export type ExpiringLease = {
  id: string;
  societyName: string;
  tenantName: string;
  lotLabel: string;
  endDate: string;
  daysLeft: number;
};

export type LenderSummary = {
  lender: string;
  loanCount: number;
  totalCapital: number;
  remainingBalance: number;
  monthlyPayment: number;
  pctRepaid: number;
};

export type OwnerAnalytics = {
  totalSocieties: number;
  totalBuildings: number;
  totalLots: number;
  totalOccupied: number;
  totalMonthRevenue: number;
  totalOverdue: number;
  totalActiveLeases: number;
  totalCash: number;
  totalInitialLoanCapital: number;
  totalDebt: number;
  totalMonthlyLoanPayment: number;
  totalPrincipalAmortizedMonth: number;
  totalPrincipalAmortizedYTD: number;
  totalMonthlyRentHT: number;
  totalRecoverableCharges: number;
  totalPatrimonyValue: number;
  grossYield: number | null;
  /**
   * Immeubles dont le coût complet est connu (> 0) sur le total (A348) : le rendement
   * brut ne porte que sur eux, revenus compris.
   */
  yieldCoverage: ValuationCoverage;
  consolidatedLTV: number | null;
  occupancyRate: number;
  overdueByAge: OverdueAgeBucket[];
  expiringLeases: ExpiringLease[];
  societies: OwnerSocietySummary[];
  lenderSummaries: LenderSummary[];
};

export async function getOwnerSocieties(proprietaireId?: string): Promise<ActionResult<{ id: string; name: string; legalForm: string; siret: string | null; city: string; isActive: boolean; logoUrl: string | null }[]>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifie" };

  const where = proprietaireId
    ? { proprietaireId, proprietaire: { userId: context.userId } }
    : { ownerId: context.userId, isDemo: false }; // hors société de démonstration (A264)

  const societies = await prisma.society.findMany({
    where,
    select: { id: true, name: true, legalForm: true, siret: true, city: true, isActive: true, logoUrl: true },
    orderBy: { name: "asc" },
  });

  return { success: true, data: societies };
}

const EMPTY_ANALYTICS: OwnerAnalytics = {
  totalSocieties: 0, totalBuildings: 0, totalLots: 0, totalOccupied: 0,
  totalMonthRevenue: 0, totalOverdue: 0, totalActiveLeases: 0,
  totalCash: 0, totalInitialLoanCapital: 0, totalDebt: 0, totalMonthlyLoanPayment: 0,
  totalPrincipalAmortizedMonth: 0, totalPrincipalAmortizedYTD: 0,
  totalMonthlyRentHT: 0, totalRecoverableCharges: 0,
  totalPatrimonyValue: 0,
  grossYield: null, yieldCoverage: { valuedBuildings: 0, totalBuildings: 0 }, consolidatedLTV: null, occupancyRate: 0,
  overdueByAge: [], expiringLeases: [], societies: [],
  lenderSummaries: [],
};

const _fetchOwnerAnalyticsData = unstable_cache(
  async (userId: string, proprietaireId: string | null): Promise<OwnerAnalytics> => {
    const where = proprietaireId
      ? { proprietaireId, proprietaire: { userId } }
      : { ownerId: userId, isDemo: false }; // hors société de démonstration (A264)

    const ownedSocieties = await prisma.society.findMany({
      where,
      select: { id: true, name: true, legalForm: true, city: true, logoUrl: true },
      orderBy: { name: "asc" },
    });

    if (ownedSocieties.length === 0) return EMPTY_ANALYTICS;

    const ids = ownedSocieties.map((s) => s.id);
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    const yearStart = new Date(now.getFullYear(), 0, 1);
    const in90Days = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
    const monthPeriod = { from: monthStart, to: monthEnd };

    const [
      buildings, lots, activeLeases, monthRevenueInvoices,
      bankAccounts, loans, allOverdue, expiringLeasesRaw, rentLeases, chargeAgg,
      amortizationLines,
    ] = await Promise.all([
      prisma.building.findMany({
        where: { societyId: { in: ids } },
        select: {
          id: true,
          societyId: true,
          acquisitionPrice: true,
          acquisitionFees: true,
          acquisitionTaxes: true,
          acquisitionOtherCosts: true,
          worksCost: true,
          additionalAcquisitions: {
            select: { acquisitionPrice: true, acquisitionFees: true, acquisitionTaxes: true, otherCosts: true },
          },
        },
      }),
      // Occupation à la date du jour (A349) : règle des rapports, statut stocké jamais modifié.
      prisma.lot.findMany({
        where: { building: { societyId: { in: ids } } },
        select: { id: true, status: true, building: { select: { societyId: true } }, ...lotOccupancyRelationsSelect(now) },
      }),
      prisma.lease.groupBy({
        by: ["societyId"],
        where: { societyId: { in: ids }, status: "EN_COURS", deletedAt: null },
        _count: { id: true },
      }),
      // Revenus du mois : règle unique du périmètre revenu (src/lib/invoice-revenue-scope.ts) —
      // ni brouillon, ni annulée, ni quittance, ni période future ; nets des avoirs émis.
      prisma.invoice.findMany({
        where: invoiceRevenueWhere({ societyId: ids, period: monthPeriod }),
        // Immeuble de rattachement (A348) : explicite, à défaut celui du lot du bail.
        select: { ...INVOICE_REVENUE_SELECT, societyId: true, buildingId: true, lease: { select: { lot: { select: { buildingId: true } } } } },
      }),
      prisma.bankAccount.findMany({
        where: { societyId: { in: ids }, isActive: true },
        select: { societyId: true, currentBalance: true },
      }),
      prisma.loan.findMany({
        where: { societyId: { in: ids }, status: "EN_COURS" },
        select: {
          societyId: true,
          purchaseValue: true,
          amount: true,
          lender: true,
          // loanType + currentBalance pour aligner le calcul de dette
          // sur /emprunts/page.tsx — les comptes courants d'associés sont
          // encourus au solde réel, pas au nominal.
          loanType: true,
          currentBalance: true,
          amortizationLines: {
            where: { dueDate: { lte: now } },
            orderBy: { period: "desc" },
            take: 1,
            select: { remainingBalance: true, totalPayment: true },
          },
        },
      }),
      // Impayés échus : règle unique (src/lib/invoice-unpaid.ts).
      prisma.invoice.findMany({
        where: unpaidInvoiceWhere({ societyId: ids, overdueAt: now }),
        select: { ...INVOICE_REMAINING_DUE_SELECT, societyId: true, dueDate: true, invoiceType: true, status: true },
      }),
      prisma.lease.findMany({
        where: {
          societyId: { in: ids },
          status: "EN_COURS",
          deletedAt: null,
          endDate: { lte: in90Days, gte: now },
        },
        select: {
          id: true, endDate: true, societyId: true,
          tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
          lot: { select: { number: true, building: { select: { name: true } } } },
        },
        orderBy: { endDate: "asc" },
        take: 10,
      }),
      // Loyers en vigueur (une révision validée en avance ne compte qu'à sa date d'effet) des baux
      // qui occupent leur lot aujourd'hui (A349) : jamais un bail qui n'a pas commencé.
      prisma.lease.findMany({
        where: { societyId: { in: ids }, ...getOccupyingLeaseWhere(now) },
        select: { status: true, startDate: true, endDate: true, exitDate: true, deletedAt: true, societyId: true, currentRentHT: true, paymentFrequency: true, rentRevisions: rentRevisionsInForceSelect, amendments: rentAmendmentsInForceSelect },
      }),
      prisma.charge.findMany({
        where: {
          societyId: { in: ids },
          date: { gte: new Date(now.getFullYear() - 1, now.getMonth(), 1) },
          category: { nature: { in: ["RECUPERABLE", "MIXTE"] } },
        },
        select: { amount: true },
      }),
      // Lignes d'amortissement échues à ce jour (mois + YTD).
      // On borne à `now` et pas à `monthEnd` : sinon une échéance prévue plus
      // tard dans le mois serait déjà comptée en début de mois, et le KPI
      // resterait figé au lieu de croître au fil des échéances passées.
      prisma.loanAmortizationLine.findMany({
        where: {
          loan: { societyId: { in: ids }, status: "EN_COURS" },
          dueDate: { gte: yearStart, lte: now },
        },
        select: {
          dueDate: true,
          principalPayment: true,
          loan: { select: { societyId: true } },
        },
      }),
    ]);

    const bMap = new Map<string, number>();
    const patrimonyMap = new Map<string, number>();
    const costedBuildingIds = new Set<string>();
    let totalPatrimonyValue = 0;
    for (const b of buildings) {
      bMap.set(b.societyId, (bMap.get(b.societyId) ?? 0) + 1);
      const baseCost = (b.acquisitionPrice ?? 0) + (b.acquisitionFees ?? 0) + (b.acquisitionTaxes ?? 0) + (b.acquisitionOtherCosts ?? 0) + (b.worksCost ?? 0);
      const additionalCost = (b.additionalAcquisitions ?? []).reduce(
        (s: number, a: { acquisitionPrice: number | null; acquisitionFees: number | null; acquisitionTaxes: number | null; otherCosts: number | null }) =>
          s + (a.acquisitionPrice ?? 0) + (a.acquisitionFees ?? 0) + (a.acquisitionTaxes ?? 0) + (a.otherCosts ?? 0),
        0,
      );
      const buildingTotalCost = baseCost + additionalCost;
      patrimonyMap.set(b.societyId, (patrimonyMap.get(b.societyId) ?? 0) + buildingTotalCost);
      totalPatrimonyValue += buildingTotalCost;
      if (buildingTotalCost > 0) costedBuildingIds.add(b.id);
    }
    const isLotOccupied = lotOccupancyPredicate(lots, now);
    const lMap = new Map<string, { total: number; occupied: number }>();
    for (const l of lots) {
      const sid = l.building.societyId;
      const prev = lMap.get(sid) ?? { total: 0, occupied: 0 };
      lMap.set(sid, {
        total: prev.total + 1,
        occupied: isLotOccupied(l) ? prev.occupied + 1 : prev.occupied,
      });
    }
    const leaseMap = new Map(activeLeases.map((l) => [l.societyId, l._count.id]));
    const revMap = new Map<string, number>();
    const buildingRevMap = new Map<string, number>();
    for (const inv of monthRevenueInvoices ?? []) {
      const amount = invoiceRevenueAmount(inv, monthPeriod);
      if (amount !== 0) revMap.set(inv.societyId, Math.round(((revMap.get(inv.societyId) ?? 0) + amount) * 100) / 100);
      const buildingId = inv.buildingId ?? inv.lease?.lot?.buildingId ?? null;
      if (amount !== 0 && buildingId) buildingRevMap.set(buildingId, (buildingRevMap.get(buildingId) ?? 0) + amount);
    }
    const overdueMap = new Map<string, number>();
    for (const inv of allOverdue) {
      overdueMap.set(inv.societyId, (overdueMap.get(inv.societyId) ?? 0) + invoiceRemainingDue(inv));
    }
    const rentMap = new Map<string, number>();
    for (const l of rentLeases.filter((lease) => isLeaseOccupyingAt(lease, now))) {
      // Loyer par échéance ramené au mois (règle unique src/lib/lease-periodicity.ts).
      rentMap.set(l.societyId, (rentMap.get(l.societyId) ?? 0) + monthlyEquivalent(rentInForce(l, now), l.paymentFrequency));
    }

    const cashMap = new Map<string, number>();
    for (const ba of bankAccounts) {
      cashMap.set(ba.societyId, (cashMap.get(ba.societyId) ?? 0) + Number(ba.currentBalance));
    }

    const debtMap = new Map<string, number>();
    const loanPayMap = new Map<string, number>();
    const initialCapitalMap = new Map<string, number>();
    for (const loan of loans) {
      initialCapitalMap.set(loan.societyId, (initialCapitalMap.get(loan.societyId) ?? 0) + Number(loan.amount));
      // Logique alignée sur /emprunts/page.tsx et analytics.ts :
      // - COMPTE_COURANT → currentBalance (solde du compte, pas le nominal)
      // - Autres → remainingBalance de la dernière échéance passée, fallback
      //   sur amount nominal si aucune échéance encore passée.
      if (loan.loanType === "COMPTE_COURANT") {
        debtMap.set(loan.societyId, (debtMap.get(loan.societyId) ?? 0) + Number(loan.currentBalance ?? 0));
      } else {
        const line = loan.amortizationLines[0];
        if (line) {
          debtMap.set(loan.societyId, (debtMap.get(loan.societyId) ?? 0) + Number(line.remainingBalance));
          loanPayMap.set(loan.societyId, (loanPayMap.get(loan.societyId) ?? 0) + Number(line.totalPayment));
        } else {
          debtMap.set(loan.societyId, (debtMap.get(loan.societyId) ?? 0) + Number(loan.amount));
        }
      }
    }

    // Amortissement capital : mois courant + YTD, agrégé par société
    const principalMonthMap = new Map<string, number>();
    const principalYtdMap = new Map<string, number>();
    for (const line of amortizationLines ?? []) {
      const sid = line.loan.societyId;
      const raw = Number(line.principalPayment);
      const amount = Number.isFinite(raw) ? raw : 0;
      principalYtdMap.set(sid, (principalYtdMap.get(sid) ?? 0) + amount);
      // La borne haute (dueDate <= now) est déjà appliquée par la requête ;
      // on ne garde donc ici que la comparaison au début du mois courant.
      if (line.dueDate >= monthStart) {
        principalMonthMap.set(sid, (principalMonthMap.get(sid) ?? 0) + amount);
      }
    }

    const buckets = { lt30: 0, lt60: 0, lt90: 0, gt90: 0 };
    for (const inv of allOverdue) {
      const days = Math.floor((now.getTime() - new Date(inv.dueDate).getTime()) / (1000 * 60 * 60 * 24));
      const amt = invoiceRemainingDue(inv);
      if (days < 30) buckets.lt30 += amt;
      else if (days < 60) buckets.lt60 += amt;
      else if (days < 90) buckets.lt90 += amt;
      else buckets.gt90 += amt;
    }
    const overdueByAge: OverdueAgeBucket[] = [
      { label: "< 30 jours", amount: buckets.lt30 },
      { label: "30-60 jours", amount: buckets.lt60 },
      { label: "60-90 jours", amount: buckets.lt90 },
      { label: "> 90 jours", amount: buckets.gt90 },
    ];

    const socNameMap = new Map(ownedSocieties.map((s) => [s.id, s.name]));
    const expiringLeases: ExpiringLease[] = expiringLeasesRaw.map((l) => ({
      id: l.id,
      societyName: socNameMap.get(l.societyId) ?? "",
      tenantName: l.tenant.entityType === "PERSONNE_MORALE"
        ? (l.tenant.companyName ?? "—")
        : `${l.tenant.firstName ?? ""} ${l.tenant.lastName ?? ""}`.trim() || "—",
      lotLabel: l.lot ? `${l.lot.building.name} – Lot ${l.lot.number}` : "—",
      endDate: l.endDate.toISOString(),
      daysLeft: Math.max(0, Math.floor((l.endDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))),
    }));

    const societies: OwnerSocietySummary[] = ownedSocieties.map((s) => ({
      id: s.id,
      name: s.name,
      legalForm: s.legalForm,
      city: s.city,
      logoUrl: s.logoUrl,
      buildings: bMap.get(s.id) ?? 0,
      lots: lMap.get(s.id)?.total ?? 0,
      occupiedLots: lMap.get(s.id)?.occupied ?? 0,
      currentMonthRevenue: Number(revMap.get(s.id) ?? 0),
      overdueAmount: Number(overdueMap.get(s.id) ?? 0),
      activeLeases: leaseMap.get(s.id) ?? 0,
      cashBalance: cashMap.get(s.id) ?? 0,
      initialLoanCapital: initialCapitalMap.get(s.id) ?? 0,
      totalDebt: debtMap.get(s.id) ?? 0,
      monthlyLoanPayment: loanPayMap.get(s.id) ?? 0,
      principalAmortizedMonth: principalMonthMap.get(s.id) ?? 0,
      principalAmortizedYTD: principalYtdMap.get(s.id) ?? 0,
      monthlyRentHT: Number(rentMap.get(s.id) ?? 0),
      patrimonyValue: patrimonyMap.get(s.id) ?? 0,
      ltv: (() => {
        const debt = debtMap.get(s.id) ?? 0;
        const patri = patrimonyMap.get(s.id) ?? 0;
        return patri > 0 ? Math.round((debt / patri) * 1000) / 10 : null;
      })(),
    }));

    const rawLenderNames = loans.map((l) => l.lender || "Autre");
    const lenderNameMapping = buildLenderMapping(rawLenderNames);
    const lenderMap = new Map<string, { loanCount: number; totalCapital: number; remainingBalance: number; monthlyPayment: number }>();
    for (const loan of loans) {
      const rawName = loan.lender || "Autre";
      const lender = lenderNameMapping.get(rawName) ?? rawName;
      const prev = lenderMap.get(lender) ?? { loanCount: 0, totalCapital: 0, remainingBalance: 0, monthlyPayment: 0 };
      const line = loan.amortizationLines[0];
      lenderMap.set(lender, {
        loanCount: prev.loanCount + 1,
        totalCapital: prev.totalCapital + Number(loan.amount),
        remainingBalance: prev.remainingBalance + (line ? Number(line.remainingBalance) : Number(loan.amount)),
        monthlyPayment: prev.monthlyPayment + (line ? Number(line.totalPayment) : 0),
      });
    }
    const lenderSummaries: LenderSummary[] = [...lenderMap.entries()]
      .map(([lender, v]) => ({
        lender,
        ...v,
        pctRepaid: v.totalCapital > 0 ? Math.round(((v.totalCapital - v.remainingBalance) / v.totalCapital) * 100) : 0,
      }))
      .sort((a, b) => b.remainingBalance - a.remainingBalance);

    const totalLots = societies.reduce((s, x) => s + x.lots, 0);
    const totalOccupied = societies.reduce((s, x) => s + x.occupiedLots, 0);
    // Rendement brut (A348) : revenus et coûts des MÊMES immeubles. Coût complet connu pour tous :
    // revenus du mois de toutes les sociétés. Sinon : revenus rattachés aux seuls immeubles dont le
    // coût est connu, divisés par leur coût. Aucun coût connu : pas de rendement.
    const yieldCoverage: ValuationCoverage = { valuedBuildings: costedBuildingIds.size, totalBuildings: buildings.length };
    const yieldMonthRevenue = costedBuildingIds.size === buildings.length
      ? societies.reduce((s, x) => s + x.currentMonthRevenue, 0)
      : [...costedBuildingIds].reduce((s, id) => s + (buildingRevMap.get(id) ?? 0), 0);
    const annualRevenue = Math.round(yieldMonthRevenue * 100) / 100 * 12;

    return {
      totalSocieties: ownedSocieties.length,
      totalBuildings: societies.reduce((s, x) => s + x.buildings, 0),
      totalLots,
      totalOccupied,
      totalMonthRevenue: societies.reduce((s, x) => s + x.currentMonthRevenue, 0),
      totalOverdue: societies.reduce((s, x) => s + x.overdueAmount, 0),
      totalActiveLeases: societies.reduce((s, x) => s + x.activeLeases, 0),
      totalCash: societies.reduce((s, x) => s + x.cashBalance, 0),
      totalInitialLoanCapital: societies.reduce((s, x) => s + x.initialLoanCapital, 0),
      totalDebt: societies.reduce((s, x) => s + x.totalDebt, 0),
      totalMonthlyLoanPayment: societies.reduce((s, x) => s + x.monthlyLoanPayment, 0),
      totalPrincipalAmortizedMonth: societies.reduce((s, x) => s + x.principalAmortizedMonth, 0),
      totalPrincipalAmortizedYTD: societies.reduce((s, x) => s + x.principalAmortizedYTD, 0),
      totalMonthlyRentHT: societies.reduce((s, x) => s + x.monthlyRentHT, 0),
      totalRecoverableCharges: chargeAgg.reduce((sum, c) => sum + Number(c.amount ?? 0), 0),
      totalPatrimonyValue,
      grossYield: totalPatrimonyValue > 0 ? Math.round((annualRevenue / totalPatrimonyValue) * 1000) / 10 : null,
      yieldCoverage,
      consolidatedLTV: totalPatrimonyValue > 0
        ? Math.round((societies.reduce((s, x) => s + x.totalDebt, 0) / totalPatrimonyValue) * 1000) / 10
        : null,
      occupancyRate: totalLots > 0 ? Math.round((totalOccupied / totalLots) * 100) : 0,
      overdueByAge,
      expiringLeases,
      societies,
      lenderSummaries,
    };
  },
  // v2 : ajout initialLoanCapital + principalAmortizedMonth/YTD aux sociétés et totaux
  // v4 : périmètre du rendement (yieldCoverage, A348), occupation et loyers à la date du jour (A349)
  ["owner-analytics-data-v4"],
  { revalidate: 60 },
);

export async function getOwnerAnalytics(proprietaireId?: string): Promise<ActionResult<OwnerAnalytics>> {
  try {
    const context = await requireAuthenticatedActionContext();
    const data = await _fetchOwnerAnalyticsData(context.userId, proprietaireId ?? null);
    return { success: true, data };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    console.error("[getOwnerAnalytics]", error);
    return { success: false, error: "Erreur lors du chargement des analytics propriétaire" };
  }
}

export async function getClaimableSocieties(): Promise<ActionResult<{ id: string; name: string; legalForm: string; siret: string | null; city: string }[]>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifie" };

  const memberships = await prisma.userSociety.findMany({
    where: {
      userId: context.userId,
      role: { in: ["ADMIN_SOCIETE", "SUPER_ADMIN"] },
      society: { ownerId: null },
    },
    select: {
      society: {
        select: { id: true, name: true, legalForm: true, siret: true, city: true },
      },
    },
  });

  return { success: true, data: memberships.map((m) => m.society) };
}

/**
 * Conséquences du rattachement, affichées AVANT validation : société rattachée en
 * lecture seule si le quota de la formule est plein (avertissement à accepter), ou refus
 * (second abonnement, seconde société sans abonnement) — `computeClaimImpact`.
 */
export async function previewClaimSociety(societyId: string): Promise<ActionResult<ClaimImpact>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifie" };
  const membership = await prisma.userSociety.findUnique({
    where: { userId_societyId: { userId: context.userId, societyId } },
    select: { role: true },
  });
  if (!membership || !["ADMIN_SOCIETE", "SUPER_ADMIN"].includes(membership.role)) {
    return { success: false, error: "Vous devez etre administrateur de cette societe pour la rattacher" };
  }
  return { success: true, data: await computeClaimImpact(context.userId, societyId) };
}

/**
 * Rattache une société sans propriétaire à l'utilisateur. Décision « Toujours en dernier »
 * (16/12/2026) : date de rattachement enregistrée (`ownerAttachedAt`), la société passe
 * après les autres dans l'ordre de couverture. Si elle ne sera pas couverte, le serveur
 * exige `options.acceptedWarning` égal à l'avertissement recalculé sous verrou
 * (`ClaimImpact.warning`, relecture R19 : l'accord ne vaut que pour ce qui a été accepté).
 */
export async function claimSociety(
  societyId: string,
  proprietaireId?: string,
  options?: { acceptedWarning?: ClaimWarning; /** Ancienne version de l'écran (avant R19). */ acceptReadOnly?: boolean }
): Promise<ActionResult<void>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifie" };

  const membership = await prisma.userSociety.findUnique({
    where: { userId_societyId: { userId: context.userId, societyId } },
    select: { role: true },
  });

  if (!membership || !["ADMIN_SOCIETE", "SUPER_ADMIN"].includes(membership.role)) {
    return { success: false, error: "Vous devez etre administrateur de cette societe pour la rattacher" };
  }

  const society = await prisma.society.findUnique({
    where: { id: societyId },
    select: { ownerId: true, name: true },
  });

  if (!society) return { success: false, error: "Societe introuvable" };
  if (society.ownerId) return { success: false, error: "Cette societe a deja un proprietaire" };

  if (proprietaireId) {
    const prop = await prisma.proprietaire.findFirst({
      where: { id: proprietaireId, userId: context.userId },
      select: { id: true },
    });
    if (!prop) return { success: false, error: "Propriétaire introuvable" };
  }

  // Verrou de facturation du propriétaire (commun avec la création de société et le
  // changement de formule) et conséquences relues sous ce verrou (relecture R12, point 6).
  let refusal: string | null;
  try {
    refusal = await prisma.$transaction(async (tx) => {
      await lockOwnerBilling(tx, context.userId);
      await assertNoBillingChangeInProgress(tx, context.userId);
      // Fiche d'abonnement de la société rattachée verrouillée (relecture R15, M1) : un
      // webhook qui annule sa résiliation programmée attend la fin du rattachement, et le
      // contrôle ci-dessous lit l'état qui sera conservé. Attente de plus de 5 s : message
      // « changement en cours » (relecture R17).
      await lockSocietySubscriptionRow(tx, societyId);
      const impact = await computeClaimImpact(context.userId, societyId, tx);
      if (!impact.allowed) return impact.message ?? "Rattachement impossible.";
      // Avertissement non accepté (lecture seule, ou couverture limitée à la fin de période ;
      // ex. : une création dans un autre onglet a pris la dernière place depuis l'aperçu) :
      // rien n'est rattaché sans l'accord de l'utilisateur.
      // L'accord ne vaut que pour l'avertissement accepté (relecture R19, I-1) : si la
      // situation a changé sous le verrou (ex. : « couverte jusqu'au … » accepté, mais
      // une création dans un autre onglet la fait passer en lecture seule), l'accord est
      // redemandé.
      // Décision « Message puis reclic » (17/12/2026) : le message invite à cliquer de
      // nouveau sur « Rattacher » (nouvel aperçu, nouvelle question).
      if (impact.requiresAcceptance && options?.acceptedWarning !== impact.warning) {
        // Onglet resté sur une version précédente (envoie `acceptReadOnly`, relecture R20
        // m-7) : rechargement demandé, sinon la question reviendrait en boucle.
        if (options && "acceptReadOnly" in options && !options.acceptedWarning) {
          return "Cette page date d'une version précédente de MyGestia : rechargez-la, puis cliquez de nouveau sur « Rattacher ».";
        }
        const changed = options?.acceptedWarning ? "La situation a changé depuis votre accord : " : "La situation a changé depuis l'aperçu : ";
        return `${changed}${impact.message} Rien n'a été rattaché : cliquez de nouveau sur « Rattacher » pour voir la nouvelle situation et décider.`;
      }
      const updated = await tx.society.updateMany({
        where: { id: societyId, ownerId: null },
        data: {
          ownerId: context.userId,
          ownerAttachedAt: new Date(),
          ...(proprietaireId ? { proprietaireId } : {}),
        },
      });
      if ((updated?.count ?? 1) === 0) return "Cette societe a deja un proprietaire";
      return null;
    });
  } catch (error) {
    if (error instanceof BillingChangeInProgressError) return { success: false, error: error.message };
    throw error;
  }
  if (refusal) return { success: false, error: refusal };

  revalidatePath("/proprietaire");
  return { success: true };
}

export type OwnerProfileInput = {
  firstName: string;
  lastName: string;
  phone?: string;
  birthDate?: string;
  birthPlace?: string;
  address?: string;
  postalCode?: string;
  ownerCity?: string;
  profession?: string;
  nationality?: string;
  company?: string;
  emailCopyEnabled?: boolean;
  emailCopyAddress?: string;
};

export async function getOwnerProfile(): Promise<ActionResult<{
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  birthDate: Date | null;
  birthPlace: string | null;
  address: string | null;
  postalCode: string | null;
  ownerCity: string | null;
  profession: string | null;
  nationality: string | null;
  company: string | null;
  email: string;
  emailCopyEnabled: boolean;
  emailCopyAddress: string | null;
}>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifie" };

  const user = await prisma.user.findUnique({
    where: { id: context.userId },
    select: {
      email: true,
      firstName: true,
      lastName: true,
      phone: true,
      birthDate: true,
      birthPlace: true,
      address: true,
      postalCode: true,
      ownerCity: true,
      profession: true,
      nationality: true,
      company: true,
      emailCopyEnabled: true,
      emailCopyAddress: true,
    },
  });

  if (!user) return { success: false, error: "Utilisateur introuvable" };
  return { success: true, data: user };
}

// ── Consolidated data for proprietaire tabs ──

export type ConsolidatedBuilding = {
  id: string;
  name: string;
  city: string;
  buildingType: string;
  totalArea: number;
  totalLots: number;
  occupiedLots: number;
  annualRent: number;
  totalCost: number;
  venalValue: number | null;
  yieldRate: number | null;
  societyName: string;
  societyId: string;
};

export type ConsolidatedLease = {
  id: string;
  lotLabel: string;
  buildingName: string;
  buildingCity: string;
  tenantName: string;
  status: string;
  leaseType: string;
  destination: string | null;
  startDate: Date;
  endDate: Date | null;
  currentRentHT: number;
  paymentFrequency: string;
  indexType: string | null;
  lastRevisionDate: Date | null;
  societyName: string;
  societyId: string;
};

export type ConsolidatedLoan = {
  id: string;
  label: string;
  lender: string;
  loanType: string;
  status: string;
  amount: number;
  interestRate: number;
  insuranceRate: number | null;
  durationMonths: number;
  startDate: Date;
  endDate: Date | null;
  remainingBalance: number;
  currentPeriod: number;
  monthlyPayment: number;
  buildingName: string | null;
  buildingCity: string | null;
  societyName: string;
  societyId: string;
};

const FREQ_MULT: Record<string, number> = { MENSUEL: 12, TRIMESTRIEL: 4, SEMESTRIEL: 2, ANNUEL: 1 };

async function getOwnerSocietyIds(userId: string, proprietaireId?: string): Promise<string[]> {
  const where = proprietaireId
    ? { proprietaireId, proprietaire: { userId } }
    : { ownerId: userId, isDemo: false }; // hors société de démonstration (A264)
  const societies = await prisma.society.findMany({
    where,
    select: { id: true },
  });
  return societies.map((s) => s.id);
}

const _fetchConsolidatedBuildingsData = unstable_cache(
  async (userId: string, proprietaireId: string | null): Promise<ConsolidatedBuilding[]> => {
    const ids = await getOwnerSocietyIds(userId, proprietaireId ?? undefined);
    if (ids.length === 0) return [];

    const occupancyDate = new Date();
    const buildings = await prisma.building.findMany({
      where: { societyId: { in: ids } },
      include: {
        society: { select: { id: true, name: true } },
        // Occupation et loyer à la date du jour (A349, règle des rapports) : un bail qui n'a pas
        // commencé n'occupe pas le lot et ne porte aucun loyer.
        lots: {
          select: {
            id: true,
            status: true,
            area: true,
            ...lotOccupancyRelationsSelect(occupancyDate),
            leases: {
              where: getOccupyingLeaseWhere(occupancyDate),
              select: { ...occupancyLeaseSelect, currentRentHT: true, paymentFrequency: true, rentRevisions: rentRevisionsInForceSelect },
            },
          },
        },
        propertyValuations: {
          where: { status: "COMPLETED", estimatedValueMid: { not: null } },
          select: { estimatedValueMid: true },
          orderBy: { valuationDate: "desc" },
          take: 1,
        },
        additionalAcquisitions: {
          select: { acquisitionPrice: true, acquisitionFees: true, acquisitionTaxes: true, otherCosts: true },
        },
      },
      orderBy: { name: "asc" },
    });

    const now = occupancyDate;
    return buildings.map((b) => {
      const isLotOccupied = lotOccupancyPredicate(b.lots, now);
      const occupied = b.lots.filter(isLotOccupied).length;
      const annualRent = b.lots.reduce((s, lot) => {
        const lease = lot.leases
          .filter((l) => isLeaseOccupyingAt(l, now))
          .sort((x, y) => new Date(y.startDate).getTime() - new Date(x.startDate).getTime())[0];
        if (!lease) return s;
        return s + rentInForce(lease, now) * (FREQ_MULT[lease.paymentFrequency] ?? 12);
      }, 0);
      const baseCost = (b.acquisitionPrice ?? 0) + (b.acquisitionFees ?? 0) + (b.acquisitionTaxes ?? 0) + (b.acquisitionOtherCosts ?? 0) + (b.worksCost ?? 0);
      const additionalCost = (b.additionalAcquisitions ?? []).reduce((s, a) => s + (a.acquisitionPrice ?? 0) + (a.acquisitionFees ?? 0) + (a.acquisitionTaxes ?? 0) + (a.otherCosts ?? 0), 0);
      const totalCost = baseCost + additionalCost;
      // Même repli que le tableau de bord : évaluation IA, valeur de marché saisie, prix d'acquisition (A84).
      const venalValue = buildingMarketValue({
        aiValue: b.propertyValuations?.[0]?.estimatedValueMid,
        marketValue: b.marketValue,
        acquisitionPrice: b.acquisitionPrice,
      });
      const yieldRate = totalCost > 0 && annualRent > 0 ? Math.round((annualRent / totalCost) * 1000) / 10 : null;
      const totalArea = b.totalArea ?? b.lots.reduce((s, l) => s + (l.area ?? 0), 0);

      return {
        id: b.id,
        name: b.name,
        city: b.city,
        buildingType: b.buildingType,
        totalArea,
        totalLots: b.lots.length,
        occupiedLots: occupied,
        annualRent,
        totalCost,
        venalValue,
        yieldRate,
        societyName: b.society.name,
        societyId: b.society.id,
      };
    });
  },
  ["owner-consolidated-buildings"],
  { revalidate: 120 },
);

export async function getConsolidatedBuildings(proprietaireId?: string): Promise<ActionResult<ConsolidatedBuilding[]>> {
  try {
    const context = await requireAuthenticatedActionContext();
    const data = await _fetchConsolidatedBuildingsData(context.userId, proprietaireId ?? null);
    return { success: true, data };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    console.error("[getConsolidatedBuildings]", error);
    return { success: false, error: "Erreur lors du chargement des immeubles consolidés" };
  }
}

const _fetchConsolidatedLeasesData = unstable_cache(
  async (userId: string, proprietaireId: string | null): Promise<ConsolidatedLease[]> => {
    const ids = await getOwnerSocietyIds(userId, proprietaireId ?? undefined);
    if (ids.length === 0) return [];

    const leases = await prisma.lease.findMany({
      // Baux supprimés (corbeille) exclus (A83).
      where: { societyId: { in: ids }, deletedAt: null },
      include: {
        society: { select: { id: true, name: true } },
        lot: {
          select: {
            number: true,
            building: { select: { name: true, postalCode: true, city: true } },
          },
        },
        tenant: {
          select: { entityType: true, companyName: true, firstName: true, lastName: true },
        },
        rentRevisions: {
          where: { isValidated: true },
          orderBy: { effectiveDate: "desc" },
          select: { effectiveDate: true, previousRentHT: true, newRentHT: true },
        },
        // Avenants de loyer (A199) : un avenant à effet futur ne compte qu'à sa date d'effet.
        amendments: rentAmendmentsInForceSelect,
      },
      orderBy: [{ status: "asc" }, { startDate: "desc" }],
    });
    const now = new Date();

    return leases.map((l) => ({
      id: l.id,
      lotLabel: `Lot ${l.lot.number}`,
      buildingName: l.lot.building.name,
      buildingCity: `${l.lot.building.postalCode} ${l.lot.building.city}`,
      tenantName: l.tenant.entityType === "PERSONNE_MORALE"
        ? (l.tenant.companyName ?? "—")
        : `${l.tenant.firstName ?? ""} ${l.tenant.lastName ?? ""}`.trim() || "—",
      status: l.status,
      leaseType: l.leaseType,
      destination: l.destination,
      startDate: l.startDate,
      endDate: l.endDate,
      // Loyer en vigueur aujourd'hui (révision validée en avance exclue avant son effet).
      currentRentHT: rentInForce(l, now),
      paymentFrequency: l.paymentFrequency,
      indexType: l.indexType,
      lastRevisionDate: l.rentRevisions?.[0]?.effectiveDate ?? null,
      societyName: l.society.name,
      societyId: l.society.id,
    }));
  },
  ["owner-consolidated-leases"],
  { revalidate: 120 },
);

export async function getConsolidatedLeases(proprietaireId?: string): Promise<ActionResult<ConsolidatedLease[]>> {
  try {
    const context = await requireAuthenticatedActionContext();
    const data = await _fetchConsolidatedLeasesData(context.userId, proprietaireId ?? null);
    return { success: true, data };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    console.error("[getConsolidatedLeases]", error);
    return { success: false, error: "Erreur lors du chargement des baux consolidés" };
  }
}

const _fetchConsolidatedLoansData = unstable_cache(
  async (userId: string, proprietaireId: string | null): Promise<ConsolidatedLoan[]> => {
    const ids = await getOwnerSocietyIds(userId, proprietaireId ?? undefined);
    if (ids.length === 0) return [];

    const loans = await prisma.loan.findMany({
      where: { societyId: { in: ids } },
      include: {
        society: { select: { id: true, name: true } },
        building: { select: { name: true, city: true } },
        amortizationLines: {
          where: { isPaid: true },
          orderBy: { period: "desc" },
          take: 1,
          select: { remainingBalance: true, period: true, totalPayment: true },
        },
      },
      orderBy: [{ status: "asc" }, { startDate: "desc" }],
    });

    return loans.map((l) => {
      const lastLine = l.amortizationLines[0];
      return {
        id: l.id,
        label: l.label,
        lender: l.lender || "Autre",
        loanType: l.loanType,
        status: l.status,
        amount: l.amount,
        interestRate: l.interestRate,
        insuranceRate: l.insuranceRate,
        durationMonths: l.durationMonths,
        startDate: l.startDate,
        endDate: l.endDate,
        // Compte courant d'associé : solde courant, comme /emprunts, le tableau
        // de bord (analytics.ts) et la dette consolidée ci-dessus (A82).
        remainingBalance: l.loanType === "COMPTE_COURANT"
          ? (l.currentBalance ?? 0)
          : (lastLine?.remainingBalance ?? l.amount),
        currentPeriod: lastLine?.period ?? 0,
        monthlyPayment: lastLine?.totalPayment ?? 0,
        buildingName: l.building?.name ?? null,
        buildingCity: l.building?.city ?? null,
        societyName: l.society.name,
        societyId: l.society.id,
      };
    });
  },
  ["owner-consolidated-loans"],
  { revalidate: 120 },
);

export async function getConsolidatedLoans(proprietaireId?: string): Promise<ActionResult<ConsolidatedLoan[]>> {
  try {
    const context = await requireAuthenticatedActionContext();
    const data = await _fetchConsolidatedLoansData(context.userId, proprietaireId ?? null);
    return { success: true, data };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    console.error("[getConsolidatedLoans]", error);
    return { success: false, error: "Erreur lors du chargement des emprunts consolidés" };
  }
}

export async function updateOwnerProfile(input: OwnerProfileInput): Promise<ActionResult<void>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifie" };

  if (!input.firstName?.trim() || !input.lastName?.trim()) {
    return { success: false, error: "Le prenom et le nom sont obligatoires" };
  }

  await prisma.user.update({
    where: { id: context.userId },
    data: {
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      name: `${input.firstName.trim()} ${input.lastName.trim()}`,
      phone: input.phone?.trim() || null,
      birthDate: input.birthDate ? new Date(input.birthDate) : null,
      birthPlace: input.birthPlace?.trim() || null,
      address: input.address?.trim() || null,
      postalCode: input.postalCode?.trim() || null,
      ownerCity: input.ownerCity?.trim() || null,
      profession: input.profession?.trim() || null,
      nationality: input.nationality?.trim() || null,
      company: input.company?.trim() || null,
      ...(input.emailCopyEnabled !== undefined ? { emailCopyEnabled: input.emailCopyEnabled } : {}),
      ...(input.emailCopyAddress !== undefined ? { emailCopyAddress: input.emailCopyAddress?.trim() || null } : {}),
    },
  });

  revalidatePath("/proprietaire");
  revalidatePath("/", "layout");
  return { success: true };
}
