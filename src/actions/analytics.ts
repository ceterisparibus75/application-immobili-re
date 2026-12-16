"use server";

import { getOptionalAuthenticatedActionContext } from "@/lib/action-auth";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { rentAmendmentsInForceSelect, rentInForce, rentRevisionsInForceSelect } from "@/lib/rent-in-force";
import { monthlyEquivalent } from "@/lib/lease-periodicity";
import { unstable_cache } from "next/cache";
import { societyAnalyticsTag } from "@/lib/revalidate-analytics";
import { buildLenderMapping } from "@/lib/utils";
import { buildingMarketValue, type ValuationCoverage } from "@/lib/building-market-value";
import { getOccupyingLeaseWhere, isLeaseOccupyingAt, lotOccupancyAt, occupancyLeaseSelect, type OccupancyLease } from "@/lib/reports/lease-scope";
import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, isSecurityDepositInvoice, UNPAID_EPSILON, unpaidInvoiceWhere } from "@/lib/invoice-unpaid";
import { INVOICE_REVENUE_SELECT, invoiceRevenueAmount, invoiceRevenueDate, invoiceRevenueWhere, sumInvoiceRevenue } from "@/lib/invoice-revenue-scope";
import {
  annualizeRent,
  calculateHhi,
  calculateRevenueChange,
  displayTenantName,
  monthLabel,
  normalizeTenantKey,
  toRiskItems,
  truncateBuildingName,
} from "./analytics-helpers";
import type { PaymentFrequency } from "@/generated/prisma/client";

export type MonthlyRevenue = { month: string; revenue: number };
export type BuildingOccupancy = { name: string; occupied: number; vacant: number; total: number; rate: number };
export type OverdueByAge = { label: string; count: number; amount: number };
export type PatrimonyPoint = { date: string; value: number };
export type TopTenant = { name: string; total: number };
export type RiskConcentrationItem = { name: string; annualRent: number; pct: number };
export type RiskConcentration = { byBuilding: RiskConcentrationItem[]; byTenant: RiskConcentrationItem[]; hhiBuilding: number; hhiTenant: number };
export type LeaseTimelineItem = { id: string; tenantName: string; lotRef: string; startDate: string; endDate: string; daysRemaining: number; progressPct: number };
export type AnalyticsKpis = { currentMonthRevenue: number; prevMonthRevenue: number; revenueChange: number; occupancyRate: number; totalOverdueAmount: number; expiringLeaseCount: number; grossYield: number | null; valuationCoverage: ValuationCoverage; availableCash: number; monthlyRentHT: number; recoverableCharges: number; initialLoanCapital: number; totalDebt: number; monthlyLoanPayment: number; principalAmortizedMonth: number; principalAmortizedYTD: number; activeLoanCount: number; patrimonyValue: number; ltv: number | null; totalBuildings: number; totalLots: number; occupiedLots: number; vacantLots: number; totalTenants: number; activeLeaseCount: number; expiringDiagnosticCount: number; openMaintenanceCount: number; unpaidInvoiceCount: number; unpaidDepositCount: number; unpaidDepositAmount: number; totalManagementFees: number; pendingRevisionCount: number; invoicesToIssueCount: number };
export type LenderSummary = { lender: string; loanCount: number; totalCapital: number; remainingBalance: number; monthlyPayment: number; pctRepaid: number };
export type AnalyticsData = { kpis: AnalyticsKpis; monthlyRevenue: MonthlyRevenue[]; buildingOccupancy: BuildingOccupancy[]; overdueByAge: OverdueByAge[]; patrimonyPoints: PatrimonyPoint[]; topTenants: TopTenant[]; riskConcentration: RiskConcentration; leaseTimeline: LeaseTimelineItem[]; lenderSummaries: LenderSummary[] };
type AnalyticsCoreOptions = { includeTopTenants?: boolean };

/** Champs relus par isLeaseOccupyingAt (A349). */
const LEASE_OCCUPANCY_FIELDS = { status: true, startDate: true, endDate: true, exitDate: true, deletedAt: true } as const;

function computeCurrentInvoicePeriod(
  periodMonth: string,
  frequency: PaymentFrequency
): { periodStart: Date; periodEnd: Date } {
  const [year, month] = periodMonth.split("-").map(Number);

  if (frequency === "TRIMESTRIEL") {
    const quarter = Math.floor((month - 1) / 3);
    return {
      periodStart: new Date(year, quarter * 3, 1),
      periodEnd: new Date(year, quarter * 3 + 3, 0),
    };
  }
  if (frequency === "SEMESTRIEL") {
    const semester = Math.floor((month - 1) / 6);
    return {
      periodStart: new Date(year, semester * 6, 1),
      periodEnd: new Date(year, semester * 6 + 6, 0),
    };
  }
  if (frequency === "ANNUEL") {
    return {
      periodStart: new Date(year, 0, 1),
      periodEnd: new Date(year, 12, 0),
    };
  }
  return {
    periodStart: new Date(year, month - 1, 1),
    periodEnd: new Date(year, month, 0),
  };
}

async function fetchAnalyticsCore(societyIds: string[], options: AnalyticsCoreOptions = {}): Promise<AnalyticsData> {
  const now = new Date();
  const in90Days = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const currentMonthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  const currentYearStart = new Date(now.getFullYear(), 0, 1);
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
  const twelveMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 11, 1);

  // Revenus facturés : règle unique du périmètre revenu (src/lib/invoice-revenue-scope.ts) —
  // factures de revenu émises (ni brouillon, ni annulée, ni quittance, ni dépôt de garantie),
  // nettes des avoirs émis, rattachées à leur période (periodStart, à défaut issueDate).
  // Une seule lecture, bornée des 12 derniers mois à la fin du mois courant, alimente le
  // graphique, les revenus du mois et du mois précédent, le rendement brut et les
  // principaux locataires de l'export PDF.
  const revenueWindow = { from: twelveMonthsAgo, to: currentMonthEnd };
  const revenueInvoicesPromise = prisma.invoice.findMany({
    where: invoiceRevenueWhere({ societyId: societyIds, period: revenueWindow }),
    // Immeuble de rattachement (A348) : explicite (facture sans bail), à défaut celui du lot du bail.
    select: { ...INVOICE_REVENUE_SELECT, tenantId: true, buildingId: true, lease: { select: { lot: { select: { buildingId: true } } } } },
  });
  // Occupation à la date du jour (A349) : règle unique des rapports (src/lib/reports/lease-scope.ts).
  // Un lot est occupé s'il porte (lot principal ou secondaire) un bail qui l'occupe aujourd'hui ;
  // un bail qui n'a pas commencé n'occupe rien, même si sa création a déjà passé le lot à OCCUPE.
  // Le statut saisi OCCUPE d'un lot sans aucun bail reste pris en compte (occupation déclarée).
  const occupyingWhere = getOccupyingLeaseWhere(now);
  const buildingsRawPromise = prisma.building.findMany({
    where: { societyId: { in: societyIds } },
    select: {
      name: true,
      lots: {
        select: {
          id: true,
          status: true,
          leases: { where: occupyingWhere, select: occupancyLeaseSelect },
          leaseLots: { where: { lease: occupyingWhere }, select: { lease: { select: occupancyLeaseSelect } } },
          _count: { select: { leases: { where: { deletedAt: null } }, leaseLots: { where: { lease: { deletedAt: null } } } } },
        },
      },
    },
  });
  // Impayés échus : règle unique (src/lib/invoice-unpaid.ts) — tous les statuts émis non
  // soldés (dont RELANCEE, LITIGIEUX, VALIDEE/ENVOYEE échues), reste dû net des avoirs.
  // Les dépôts de garantie échus sont lus par la même requête puis séparés : ils ne sont
  // jamais des impayés (décision du 15/12/2026) et alimentent « Dépôts de garantie non versés ».
  const overdueInvoicesPromise = prisma.invoice.findMany({
    where: unpaidInvoiceWhere({ societyId: societyIds, overdueAt: now, deposits: "include" }),
    select: { ...INVOICE_REMAINING_DUE_SELECT, invoiceType: true, status: true, dueDate: true },
  });
  const buildingsForPatrimonyPromise = prisma.building.findMany({
    where: { societyId: { in: societyIds } },
    select: {
      id: true, acquisitionDate: true, marketValue: true, acquisitionPrice: true,
      acquisitionFees: true, acquisitionTaxes: true, acquisitionOtherCosts: true, worksCost: true,
      additionalAcquisitions: { select: { acquisitionPrice: true, acquisitionFees: true, acquisitionTaxes: true, otherCosts: true } },
    },
    orderBy: { acquisitionDate: "asc" },
  });
  const latestValuationsPromise = prisma.propertyValuation.findMany({
    where: { societyId: { in: societyIds }, status: "COMPLETED", estimatedValueMid: { not: null } },
    orderBy: { valuationDate: "desc" },
    select: { buildingId: true, estimatedValueMid: true },
  });
  // Loyers en cours (A349) : baux qui occupent leur lot à la date du jour (règle des rapports),
  // jamais un bail qui n'a pas commencé ; résultat refiltré par isLeaseOccupyingAt.
  const riskLeasesPromise = prisma.lease.findMany({
    where: { societyId: { in: societyIds }, ...occupyingWhere },
    select: {
      ...LEASE_OCCUPANCY_FIELDS,
      currentRentHT: true,
      rentRevisions: rentRevisionsInForceSelect, amendments: rentAmendmentsInForceSelect,
      paymentFrequency: true,
      tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
      lot: { select: { building: { select: { name: true } } } },
    },
  });
  const activeLeasesPromise = prisma.lease.findMany({
    where: { societyId: { in: societyIds }, status: "EN_COURS" },
    select: {
      id: true, startDate: true, endDate: true,
      tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
      lot: { select: { number: true, building: { select: { name: true } } } },
    },
    orderBy: { endDate: "asc" },
    take: 10,
  });
  const bankAggPromise = prisma.bankAccount.aggregate({
    where: { societyId: { in: societyIds }, isActive: true },
    _sum: { currentBalance: true },
  });
  const expiringLeaseCountPromise = prisma.lease.count({
    where: { societyId: { in: societyIds }, status: "EN_COURS", endDate: { gte: now, lte: in90Days } },
  });
  const activeLeasesForRentPromise = prisma.lease.findMany({
    where: { societyId: { in: societyIds }, ...occupyingWhere },
    select: { ...LEASE_OCCUPANCY_FIELDS, currentRentHT: true, paymentFrequency: true, rentRevisions: rentRevisionsInForceSelect, amendments: rentAmendmentsInForceSelect },
  });
  const recoverableChargesAggPromise = prisma.charge.aggregate({
    where: {
      societyId: { in: societyIds },
      date: { gte: twelveMonthsAgo },
      category: { nature: { in: ["RECUPERABLE", "MIXTE"] } },
    },
    _sum: { amount: true },
  });
  const activeLoansForDebtPromise = prisma.loan.findMany({
    where: { societyId: { in: societyIds }, status: "EN_COURS" },
    select: {
      // loanType + currentBalance pour aligner le calcul de dette sur
      // /emprunts/page.tsx — les comptes courants d'associés sont encourus
      // au solde réel (currentBalance), pas au nominal (amount).
      id: true, amount: true, purchaseValue: true, lender: true,
      loanType: true, currentBalance: true,
      amortizationLines: {
        orderBy: { period: "desc" },
        where: { dueDate: { lte: now } },
        take: 1,
        select: { remainingBalance: true, totalPayment: true },
      },
    },
  });
  // Échéances effectivement passées (dueDate <= now) — on ne pré-compte pas
  // les échéances à venir dans le mois courant, sinon le KPI mensuel resterait
  // figé au lieu de croître au fil du mois.
  const amortizationLinesPromise = prisma.loanAmortizationLine.findMany({
    where: {
      loan: { societyId: { in: societyIds }, status: "EN_COURS" },
      dueDate: { gte: currentYearStart, lte: now },
    },
    select: { dueDate: true, principalPayment: true },
  });
  const dashboardCountsPromise = Promise.all([
    prisma.building.count({ where: { societyId: { in: societyIds } } }),
    prisma.tenant.count({ where: { societyId: { in: societyIds }, isActive: true } }),
    prisma.lease.count({ where: { societyId: { in: societyIds }, status: "EN_COURS" } }),
    prisma.diagnostic.count({ where: { building: { societyId: { in: societyIds } }, expiresAt: { lte: in90Days, gte: now } } }),
    prisma.maintenance.count({ where: { building: { societyId: { in: societyIds } }, completedAt: null } }),
  ]);
  const managementFeesAggPromise = prisma.invoice.aggregate({
    where: {
      societyId: { in: societyIds },
      isThirdPartyManaged: true,
      issueDate: { gte: twelveMonthsAgo },
      invoiceType: { not: "AVOIR" },
    },
    _sum: { managementFeeTTC: true },
  });
  const pendingRevisionCountPromise = prisma.rentRevision.count({
    where: { status: "PROPOSEE", lease: { societyId: { in: societyIds }, status: "EN_COURS" } },
  });
  const activeUnmanagedLeasesForIssuePromise = prisma.lease.findMany({
    where: {
      societyId: { in: societyIds },
      status: "EN_COURS",
      isThirdPartyManaged: false,
    },
    select: { id: true, paymentFrequency: true },
  });
  const [
    revenueInvoices,
    buildingsRaw,
    overdueInvoiceCandidates,
    [buildingsForPatrimony, latestValuations],
    riskLeasesRaw,
    activeLeases,
    bankAgg,
    expiringLeaseCount,
    activeLeasesForRentRaw,
    recoverableChargesAgg,
    activeLoansForDebt,
    [totalBuildings, totalTenants, activeLeaseCount, expiringDiagnosticCount, openMaintenanceCount],
    managementFeesAgg,
    pendingRevisionCount,
    activeUnmanagedLeasesForIssue,
    amortizationLinesForKpi,
  ] = await Promise.all([
    revenueInvoicesPromise,
    buildingsRawPromise,
    overdueInvoicesPromise,
    Promise.all([buildingsForPatrimonyPromise, latestValuationsPromise]),
    riskLeasesPromise,
    activeLeasesPromise,
    bankAggPromise,
    expiringLeaseCountPromise,
    activeLeasesForRentPromise,
    recoverableChargesAggPromise,
    activeLoansForDebtPromise,
    dashboardCountsPromise,
    managementFeesAggPromise,
    pendingRevisionCountPromise,
    activeUnmanagedLeasesForIssuePromise,
    amortizationLinesPromise,
  ]);

  const riskLeases = riskLeasesRaw.filter((l) => isLeaseOccupyingAt(l, now));
  const activeLeasesForRent = activeLeasesForRentRaw.filter((l) => isLeaseOccupyingAt(l, now));

  // 1. Revenus mensuels (périmètre revenu, nets des avoirs, par mois de rattachement)
  const monthlyMap = new Map<string, number>();
  const tenantRevenue = new Map<string, number>();
  const buildingRevenue = new Map<string, number>();
  for (const invoice of revenueInvoices) {
    const amount = invoiceRevenueAmount(invoice, revenueWindow);
    const date = invoiceRevenueDate(invoice);
    if (amount === 0 || !date) continue;
    const key = `${date.getFullYear()}-${date.getMonth()}`;
    monthlyMap.set(key, (monthlyMap.get(key) ?? 0) + amount);
    tenantRevenue.set(invoice.tenantId, (tenantRevenue.get(invoice.tenantId) ?? 0) + amount);
    const buildingId = invoice.buildingId ?? invoice.lease?.lot?.buildingId ?? null;
    if (buildingId) buildingRevenue.set(buildingId, (buildingRevenue.get(buildingId) ?? 0) + amount);
  }
  const monthlyRevenue: MonthlyRevenue[] = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (11 - i), 1);
    return {
      month: monthLabel(d),
      revenue: Math.round((monthlyMap.get(`${d.getFullYear()}-${d.getMonth()}`) ?? 0) * 100) / 100,
    };
  });

  // 2. KPI revenus mois courant vs précédent (bornes inférieure ET supérieure : une période
  // future, un brouillon ou une facture annulée ne gonflent plus le mois)
  const currentMonthRevenue = sumInvoiceRevenue(revenueInvoices, { from: currentMonthStart, to: currentMonthEnd });
  const prevMonthRevenue = sumInvoiceRevenue(revenueInvoices, { from: prevMonthStart, to: prevMonthEnd });
  const revenueChange = calculateRevenueChange(currentMonthRevenue, prevMonthRevenue);

  // 3. Taux d'occupation par immeuble, à la date du jour (A349, règle des rapports)
  const occupancyCandidates = new Map<string, OccupancyLease>();
  for (const b of buildingsRaw) {
    for (const lot of b.lots) {
      for (const lease of lot.leases ?? []) occupancyCandidates.set(lease.id, lease);
      for (const link of lot.leaseLots ?? []) occupancyCandidates.set(link.lease.id, link.lease);
    }
  }
  const lotOccupancy = lotOccupancyAt([...occupancyCandidates.values()], now);
  const isLotOccupied = (lot: (typeof buildingsRaw)[number]["lots"][number]) => {
    if (lotOccupancy.has(lot.id)) return true;
    // Aucun bail rattaché : le statut saisi fait foi. Un lot OCCUPE par un bail futur ou terminé
    // (statut posé à la création du bail) n'est pas occupé aujourd'hui.
    const linkedLeases = (lot._count?.leases ?? 0) + (lot._count?.leaseLots ?? 0);
    return lot.status === "OCCUPE" && linkedLeases === 0;
  };
  const buildingOccupancy: BuildingOccupancy[] = buildingsRaw
    .filter((b) => b.lots.length > 0)
    .map((b) => {
      const total = b.lots.length;
      const occupied = b.lots.filter(isLotOccupied).length;
      return {
        name: truncateBuildingName(b.name),
        total, occupied, vacant: total - occupied,
        rate: Math.round((occupied / total) * 100),
      };
    });

  const totalLots = buildingOccupancy.reduce((s, b) => s + b.total, 0);
  const occupiedLots = buildingOccupancy.reduce((s, b) => s + b.occupied, 0);
  const occupancyRate = totalLots > 0 ? Math.round((occupiedLots / totalLots) * 100) : 0;

  // 4. Impayés par ancienneté (reste dû > 0,01 € selon la règle unique), dépôts de garantie à part
  const overdueReceivables = overdueInvoiceCandidates
    .map((inv) => ({ dueDate: inv.dueDate, remaining: invoiceRemainingDue(inv), deposit: isSecurityDepositInvoice(inv.invoiceType) }))
    .filter((inv) => inv.remaining > UNPAID_EPSILON);
  const overdueInvoices = overdueReceivables.filter((inv) => !inv.deposit);
  const unpaidDeposits = overdueReceivables.filter((inv) => inv.deposit);
  const unpaidInvoiceCount = overdueInvoices.length;
  const unpaidDepositCount = unpaidDeposits.length;
  const unpaidDepositAmount = Math.round(unpaidDeposits.reduce((s, i) => s + i.remaining, 0) * 100) / 100;
  const ageBuckets = [
    { label: "< 30 j", min: 0, max: 30 },
    { label: "30-60 j", min: 30, max: 60 },
    { label: "60-90 j", min: 60, max: 90 },
    { label: "> 90 j", min: 90, max: Infinity },
  ];
  const overdueByAge: OverdueByAge[] = ageBuckets.map(({ label, min, max }) => {
    const bucket = overdueInvoices.filter((inv) => {
      const days = Math.floor((now.getTime() - new Date(inv.dueDate).getTime()) / 86400000);
      return days >= min && days < max;
    });
    return { label, count: bucket.length, amount: Math.round(bucket.reduce((s, i) => s + i.remaining, 0) * 100) / 100 };
  });
  const totalOverdueAmount = Math.round(overdueInvoices.reduce((s, i) => s + i.remaining, 0) * 100) / 100;

  // 5. Évolution patrimoine (cumul par date d'acquisition)
  const valuationMap = new Map<string, number>();
  for (const v of latestValuations) {
    if (!valuationMap.has(v.buildingId) && v.estimatedValueMid != null) {
      valuationMap.set(v.buildingId, v.estimatedValueMid);
    }
  }

  let cumulative = 0;
  const patrimonyPoints: PatrimonyPoint[] = [];
  for (const b of buildingsForPatrimony) {
    // Priorité : évaluation IA > marketValue > acquisitionPrice
    const aiValue = valuationMap.get(b.id);
    cumulative += aiValue ?? b.marketValue ?? b.acquisitionPrice ?? 0;
    if (b.acquisitionDate) {
      patrimonyPoints.push({
        date: new Date(b.acquisitionDate).toLocaleDateString("fr-FR", { month: "short", year: "numeric" }),
        value: cumulative,
      });
    }
  }
  if (patrimonyPoints.length === 0 && cumulative > 0) {
    patrimonyPoints.push({ date: "Actuel", value: cumulative });
  }

  // 6. Top 5 locataires : revenus facturés des 12 derniers mois (périmètre revenu — une
  // quittance ne double plus l'appel de loyer qu'elle constate), nets des avoirs
  const topTenantTotals = options.includeTopTenants
    ? [...tenantRevenue.entries()]
        .map(([tenantId, total]) => ({ tenantId, total: Math.round(total * 100) / 100 }))
        .filter((t) => t.total > 0)
        .sort((a, b) => b.total - a.total)
        .slice(0, 5)
    : [];
  const topTenantRows = topTenantTotals.length > 0
    ? (await prisma.tenant.findMany({
        where: { id: { in: topTenantTotals.map((t) => t.tenantId) }, societyId: { in: societyIds } },
        select: { id: true, entityType: true, companyName: true, firstName: true, lastName: true },
      })) ?? []
    : [];
  const topTenantById = new Map(topTenantRows.map((t) => [t.id, t]));
  const topTenants: TopTenant[] = topTenantTotals.map((t) => {
    const tenant = topTenantById.get(t.tenantId);
    return {
      name: tenant ? displayTenantName(tenant) : "—",
      total: t.total,
    };
  });

  // 6b. Concentration du risque (par immeuble et par locataire)
  const buildingRentMap = new Map<string, number>();
  const tenantRentMap = new Map<string, number>();
  const tenantDisplayNames = new Map<string, string>();
  for (const l of riskLeases) {
    // Loyer en vigueur : une révision validée en avance ne compte qu'à sa date d'effet.
    const annual = annualizeRent(rentInForce(l, now), l.paymentFrequency);
    const bName = l.lot.building.name;
    buildingRentMap.set(bName, (buildingRentMap.get(bName) ?? 0) + annual);
    const tName = displayTenantName(l.tenant);
    const tKey = normalizeTenantKey(tName);
    tenantRentMap.set(tKey, (tenantRentMap.get(tKey) ?? 0) + annual);
    if (!tenantDisplayNames.has(tKey)) tenantDisplayNames.set(tKey, tName);
  }
  const totalAnnualRentRisk = riskLeases.reduce((sum, lease) => sum + annualizeRent(rentInForce(lease, now), lease.paymentFrequency), 0);
  const byBuilding = toRiskItems(buildingRentMap, totalAnnualRentRisk);
  const byTenant = toRiskItems(tenantRentMap, totalAnnualRentRisk, tenantDisplayNames);
  const riskConcentration: RiskConcentration = { byBuilding, byTenant, hhiBuilding: calculateHhi(byBuilding), hhiTenant: calculateHhi(byTenant) };

  // 7. Échéancier baux (10 plus proches expirations)
  const leaseTimeline: LeaseTimelineItem[] = activeLeases.map((l) => {
    const start = new Date(l.startDate).getTime();
    const end = new Date(l.endDate).getTime();
    const progressPct = end > start ? Math.min(100, Math.max(0, Math.round(((now.getTime() - start) / (end - start)) * 100))) : 0;
    return {
      id: l.id,
      tenantName: displayTenantName(l.tenant),
      lotRef: `${l.lot.building.name} — Lot ${l.lot.number}`,
      startDate: new Date(l.startDate).toLocaleDateString("fr-FR"),
      endDate: new Date(l.endDate).toLocaleDateString("fr-FR"),
      daysRemaining: Math.ceil((end - now.getTime()) / 86400000),
      progressPct,
    };
  });

  // 8. Rendement brut (basé sur la valeur vénale actualisée) — revenus facturés des
  // 12 derniers mois selon le périmètre revenu (ni brouillon, ni annulée, nets des avoirs).
  // A348 : revenus et valeurs portent sur les MÊMES immeubles. Valorisation complète : tous
  // les revenus. Valorisation incomplète : seuls les revenus rattachés aux immeubles valorisés
  // (jamais les revenus de N immeubles divisés par la valeur de M < N) ; le périmètre couvert
  // est transmis (valuationCoverage) et affiché. Aucun immeuble valorisé : pas de rendement.
  const annualRevenue = monthlyRevenue.reduce((s, m) => s + m.revenue, 0);
  const valuedBuildingIds = new Set<string>();
  let totalPatrimony = 0;
  for (const b of buildingsForPatrimony) {
    const value = buildingMarketValue({ aiValue: valuationMap.get(b.id), marketValue: b.marketValue, acquisitionPrice: b.acquisitionPrice });
    if (value != null && value > 0) {
      valuedBuildingIds.add(b.id);
      totalPatrimony += value;
    }
  }
  const valuationCoverage: ValuationCoverage = { valuedBuildings: valuedBuildingIds.size, totalBuildings: buildingsForPatrimony.length };
  const yieldRevenue = valuedBuildingIds.size === buildingsForPatrimony.length
    ? annualRevenue
    : Math.round([...valuedBuildingIds].reduce((s, id) => s + (buildingRevenue.get(id) ?? 0), 0) * 100) / 100;
  const grossYield = totalPatrimony > 0 ? Math.round((yieldRevenue / totalPatrimony) * 1000) / 10 : null;

  // 9. Trésorerie
  const availableCash = bankAgg._sum.currentBalance ?? 0;

  // 10. Baux expirant dans 90j

  // 11. Loyers mensuels HT (baux actifs) — loyer par échéance ramené au mois
  // (règle unique src/lib/lease-periodicity.ts) : un bail trimestriel de 3 000 € compte 1 000 €.
  const monthlyRentHT = activeLeasesForRent.reduce(
    (s, l) => s + monthlyEquivalent(rentInForce(l, now), l.paymentFrequency),
    0,
  );

  // 12. Charges récupérables (12 derniers mois)
  const recoverableCharges = recoverableChargesAgg._sum.amount ?? 0;

  // 13. Dette (emprunts en cours) — logique alignée sur /emprunts/page.tsx :
  // - COMPTE_COURANT → currentBalance (solde du compte, pas le nominal)
  // - Autres → remainingBalance de la dernière échéance passée, fallback
  //   sur amount nominal si aucune échéance encore passée
  let totalDebt = 0;
  let monthlyLoanPayment = 0;
  let initialLoanCapital = 0;
  for (const loan of activeLoansForDebt) {
    initialLoanCapital += Number(loan.amount);
    if (loan.loanType === "COMPTE_COURANT") {
      totalDebt += Number(loan.currentBalance ?? 0);
      // Pas d'échéance mensuelle fixe pour un CC — on ne compte pas dans monthlyLoanPayment.
    } else if (loan.amortizationLines.length > 0) {
      totalDebt += loan.amortizationLines[0].remainingBalance;
      monthlyLoanPayment += loan.amortizationLines[0].totalPayment;
    } else {
      totalDebt += loan.amount;
    }
  }
  const activeLoanCount = activeLoansForDebt.length;

  // Amortissement capital : mois courant + cumul depuis le 1er janvier
  let principalAmortizedMonth = 0;
  let principalAmortizedYTD = 0;
  for (const line of amortizationLinesForKpi ?? []) {
    const raw = Number(line.principalPayment);
    const amount = Number.isFinite(raw) ? raw : 0;
    principalAmortizedYTD += amount;
    // La requête cape déjà la borne haute à `now`.
    if (line.dueDate >= currentMonthStart) {
      principalAmortizedMonth += amount;
    }
  }

  // LTV basé sur le coût complet (prix + frais + taxes + travaux + acquisitions complémentaires)
  const totalCostForLtv = buildingsForPatrimony.reduce((s, b) => {
    let cost = (b.acquisitionPrice ?? 0) + (b.acquisitionFees ?? 0) + (b.acquisitionTaxes ?? 0) + (b.acquisitionOtherCosts ?? 0) + (b.worksCost ?? 0);
    for (const aa of b.additionalAcquisitions) {
      cost += (aa.acquisitionPrice ?? 0) + (aa.acquisitionFees ?? 0) + (aa.acquisitionTaxes ?? 0) + (aa.otherCosts ?? 0);
    }
    return s + cost;
  }, 0);
  const patrimonyValue = totalPatrimony;
  const ltv = totalCostForLtv > 0 ? Math.round((totalDebt / totalCostForLtv) * 1000) / 10 : null;

  // 14. Compteurs de patrimoine et alertes
  const vacantLots = totalLots - occupiedLots;

  // Encours par établissement prêteur
  const rawLenderNames = activeLoansForDebt.map((l) => l.lender || "Autre");
  const lenderNameMapping = buildLenderMapping(rawLenderNames);
  const lenderMap = new Map<string, { loanCount: number; totalCapital: number; remainingBalance: number; monthlyPayment: number }>();
  for (const loan of activeLoansForDebt) {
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

  // 15. Honoraires de gestion tiers (12 derniers mois)
  const totalManagementFees = managementFeesAgg._sum.managementFeeTTC ?? 0;

  // 16. Révisions de loyer en attente

  // 17. Baux sans appel de loyer/quittance ni exclusion sur la période courante
  const periodKey = (leaseId: string, periodStart: Date | null, periodEnd: Date | null) =>
    `${leaseId}:${periodStart?.getTime() ?? "null"}:${periodEnd?.getTime() ?? "null"}`;
  const currentPeriodMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const leasePeriods = activeUnmanagedLeasesForIssue.map((lease) => ({
    leaseId: lease.id,
    ...computeCurrentInvoicePeriod(currentPeriodMonth, lease.paymentFrequency),
  }));
  const periodStarts = leasePeriods.map((period) => period.periodStart.getTime());
  const periodEnds = leasePeriods.map((period) => period.periodEnd.getTime());
  const [currentPeriodInvoices, currentPeriodExclusions] = leasePeriods.length > 0
    ? await Promise.all([
        prisma.invoice.findMany({
          where: {
            societyId: { in: societyIds },
            leaseId: { in: leasePeriods.map((period) => period.leaseId) },
            invoiceType: { in: ["APPEL_LOYER", "QUITTANCE"] },
            periodStart: { gte: new Date(Math.min(...periodStarts)) },
            periodEnd: { lte: new Date(Math.max(...periodEnds)) },
          },
          select: { leaseId: true, periodStart: true, periodEnd: true },
        }),
        prisma.invoiceGenerationExclusion.findMany({
          where: {
            societyId: { in: societyIds },
            leaseId: { in: leasePeriods.map((period) => period.leaseId) },
            periodStart: { gte: new Date(Math.min(...periodStarts)) },
            periodEnd: { lte: new Date(Math.max(...periodEnds)) },
          },
          select: { leaseId: true, periodStart: true, periodEnd: true },
        }),
      ])
    : [[], []];
  const periodInvoiceKeys = new Set(
    currentPeriodInvoices
      .filter((invoice) => invoice.leaseId)
      .map((invoice) => periodKey(invoice.leaseId!, invoice.periodStart, invoice.periodEnd))
  );
  const periodExclusionKeys = new Set(
    currentPeriodExclusions.map((exclusion) =>
      periodKey(exclusion.leaseId, exclusion.periodStart, exclusion.periodEnd)
    )
  );
  const invoicesToIssueCount = leasePeriods.filter((period) => {
    const key = periodKey(period.leaseId, period.periodStart, period.periodEnd);
    return !periodInvoiceKeys.has(key) && !periodExclusionKeys.has(key);
  }).length;

  return {
    kpis: { currentMonthRevenue, prevMonthRevenue, revenueChange, occupancyRate, totalOverdueAmount, expiringLeaseCount, grossYield, valuationCoverage, availableCash, monthlyRentHT, recoverableCharges, initialLoanCapital, totalDebt, monthlyLoanPayment, principalAmortizedMonth, principalAmortizedYTD, activeLoanCount, patrimonyValue, ltv, totalBuildings, totalLots, occupiedLots, vacantLots, totalTenants, activeLeaseCount, expiringDiagnosticCount, openMaintenanceCount, unpaidInvoiceCount, unpaidDepositCount, unpaidDepositAmount, totalManagementFees, pendingRevisionCount, invoicesToIssueCount },
    monthlyRevenue, buildingOccupancy, overdueByAge, patrimonyPoints, topTenants, riskConcentration, leaseTimeline, lenderSummaries,
  };
}

export async function getAnalyticsData(societyId: string, options: AnalyticsCoreOptions = {}): Promise<AnalyticsData | null> {
  if (!(await getOptionalSocietyActionContext(societyId))) return null;
  const cacheKeySuffix = options.includeTopTenants ? "with-top-tenants" : "base";
  // v4 : dépôts de garantie séparés des impayés (unpaidDepositCount / unpaidDepositAmount)
  // v5 : périmètre de valorisation du rendement brut (valuationCoverage, A348)
  return unstable_cache(
    () => fetchAnalyticsCore([societyId], options),
    [`dashboard-analytics-${societyId}-${cacheKeySuffix}-v5`],
    { revalidate: 300, tags: [societyAnalyticsTag(societyId)] }
  )();
}

export async function getConsolidatedAnalyticsData(proprietaireId?: string): Promise<AnalyticsData | null> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return null;

  const where = proprietaireId
    ? { proprietaireId, proprietaire: { userId: context.userId } }
    : { ownerId: context.userId, isDemo: false }; // hors société de démonstration (A264)

  const societies = await prisma.society.findMany({
    where,
    select: { id: true },
  });

  if (societies.length === 0) return null;

  const societyIds = societies.map((s) => s.id);
  // v2 : ajout de initialLoanCapital + principalAmortizedMonth/YTD aux kpis.
  // Bump la clé pour invalider les entrées de cache antérieures dont l'objet
  // sérialisé ne contient pas encore ces champs (sinon fmt(undefined) → "NaN €").
  const cacheKey = proprietaireId
    ? `owner-consolidated-${proprietaireId}-v5`
    : `owner-consolidated-${context.userId}-v5`;

  return unstable_cache(
    () => fetchAnalyticsCore(societyIds),
    [cacheKey],
    { revalidate: 300, tags: societyIds.map(societyAnalyticsTag) }
  )();
}
