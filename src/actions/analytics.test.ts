import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  unstable_cache: vi.fn().mockImplementation((fn: () => unknown) => fn),
}));
vi.mock("@/lib/utils", () => ({
  buildLenderMapping: vi.fn().mockReturnValue(new Map()),
  cn: vi.fn(),
  formatCurrency: vi.fn(),
  formatDate: vi.fn(),
}));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { getAnalyticsData, getConsolidatedAnalyticsData } from "./analytics";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";

describe("getAnalyticsData", () => {
  it("retourne null si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getAnalyticsData(SOCIETY_ID);
    expect(result).toBeNull();
  });
});

describe("getConsolidatedAnalyticsData", () => {
  it("retourne null si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getConsolidatedAnalyticsData();
    expect(result).toBeNull();
  });

  it("retourne null si aucune société trouvée pour le propriétaire", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.society.findMany.mockResolvedValue([]);

    const result = await getConsolidatedAnalyticsData();
    expect(result).toBeNull();
  });
});

// ─── fetchAnalyticsCore (via getAnalyticsData) ───────────────────────────────

const S = SOCIETY_ID;

/**
 * Sets up the exact sequence of Prisma mock calls expected by fetchAnalyticsCore.
 * Order matters: calls happen synchronously in source order before the big Promise.all.
 */
function setupCoreMocks({
  includeTopTenants = false,
  monthlyRaw = [] as Array<{ month: Date; revenue: number }>,
  topTenantsRaw = [] as Array<{ tenantId: string; total: number; companyName: string | null; firstName: string | null; lastName: string | null; entityType: string }>,
  currentMonthTTC = null as number | null,
  prevMonthTTC = null as number | null,
  buildingsRaw = [] as Array<{ name: string; lots: Array<{ status: string }> }>,
  overdueInvoices = [] as Array<{ totalTTC: number; dueDate: Date; invoiceType?: string; status?: string; payments?: Array<{ amount: number }>; creditNotes?: Array<{ totalTTC: number; status: string }> }>,
  buildingsForPatrimony = [] as Array<{ id: string; acquisitionDate: Date | null; marketValue: number | null; acquisitionPrice: number | null; acquisitionFees: number | null; acquisitionTaxes: number | null; acquisitionOtherCosts: number | null; worksCost: number | null; additionalAcquisitions: Array<{ acquisitionPrice: number | null; acquisitionFees: number | null; acquisitionTaxes: number | null; otherCosts: number | null }> }>,
  latestValuations = [] as Array<{ buildingId: string; estimatedValueMid: number | null }>,
  riskLeases = [] as Array<unknown>,
  activeLeases = [] as Array<unknown>,
  activeUnmanagedLeasesForIssue = [] as Array<{ id: string; paymentFrequency: "MENSUEL" | "TRIMESTRIEL" | "SEMESTRIEL" | "ANNUEL" }>,
  bankBalance = null as number | null,
  expiringLeaseCount = 0,
  activeLeasesForRent = [] as Array<{ currentRentHT: number; paymentFrequency?: string }>,
  recoverableCharges = null as number | null,
  loans = [] as Array<unknown>,
  totalBuildings = 0,
  totalTenants = 0,
  activeLeaseCount = 0,
  expiringDiagnosticCount = 0,
  openMaintenanceCount = 0,
  managementFeesTTC = null as number | null,
  pendingRevisionCount = 0,
  leasesWithCurrentInvoice = [] as Array<{ leaseId: string | null; periodStart?: Date | null; periodEnd?: Date | null }>,
  generationExclusions = [] as Array<{ leaseId: string; periodStart: Date; periodEnd: Date }>,
  invoicesToIssueCount = 0,
  revenueInvoices = [] as Array<Record<string, unknown>>,
} = {}) {
  // Revenus facturés : une seule lecture (périmètre revenu, src/lib/invoice-revenue-scope.ts).
  // Les raccourcis historiques (monthlyRaw, currentMonthTTC, prevMonthTTC, topTenantsRaw)
  // sont traduits en appels de loyer émis rattachés au mois voulu.
  const now = new Date();
  const revenueRow = (date: Date, totalTTC: number, tenantId = "t-default") => ({
    invoiceType: "APPEL_LOYER", status: "ENVOYEE", totalTTC, periodStart: date, issueDate: date, creditNoteFor: null, tenantId,
  });
  const rows: Array<Record<string, unknown>> = [
    ...monthlyRaw.map((m) => revenueRow(new Date(m.month), m.revenue)),
    ...(currentMonthTTC ? [revenueRow(new Date(now.getFullYear(), now.getMonth(), 1), currentMonthTTC)] : []),
    ...(prevMonthTTC ? [revenueRow(new Date(now.getFullYear(), now.getMonth() - 1, 1), prevMonthTTC)] : []),
    ...(includeTopTenants ? topTenantsRaw.map((t) => revenueRow(new Date(now.getFullYear(), now.getMonth(), 1), t.total, t.tenantId)) : []),
    ...revenueInvoices,
  ];
  if (includeTopTenants && topTenantsRaw.length > 0) {
    prismaMock.tenant.findMany.mockResolvedValueOnce(
      topTenantsRaw.map((t) => ({ id: t.tenantId, entityType: t.entityType, companyName: t.companyName, firstName: t.firstName, lastName: t.lastName })) as never,
    );
  }

  // invoice.aggregate : honoraires de gestion tiers
  prismaMock.invoice.aggregate
    .mockResolvedValueOnce({ _sum: { managementFeeTTC: managementFeesTTC } } as never);

  // building.findMany: #1 buildingsRaw, #2 buildingsForPatrimony
  prismaMock.building.findMany
    .mockResolvedValueOnce(buildingsRaw as never)
    .mockResolvedValueOnce(buildingsForPatrimony as never);

  // invoice.findMany: #1 revenus facturés, #2 overdueInvoices, #3 leasesWithCurrentInvoice
  prismaMock.invoice.findMany
    .mockResolvedValueOnce(rows as never)
    .mockResolvedValueOnce(overdueInvoices.map((i) => ({ invoiceType: "APPEL_LOYER", status: "EN_RETARD", ...i })) as never)
    .mockResolvedValueOnce(leasesWithCurrentInvoice as never);

  prismaMock.propertyValuation.findMany.mockResolvedValueOnce(latestValuations as never);

  // lease.findMany: #1 riskLeases, #2 activeLeases, #3 activeLeasesForRent
  // Loyers en cours : baux commencés qui occupent leur lot (A349) — valeurs par défaut des mocks.
  const occupying = (l: unknown) => ({ status: "EN_COURS", startDate: new Date(2020, 0, 1), endDate: null, exitDate: null, deletedAt: null, ...(l as object) });
  prismaMock.lease.findMany
    .mockResolvedValueOnce(riskLeases.map(occupying) as never)
    .mockResolvedValueOnce(activeLeases as never)
    .mockResolvedValueOnce(activeLeasesForRent.map(occupying) as never)
    .mockResolvedValueOnce(activeUnmanagedLeasesForIssue as never);

  prismaMock.bankAccount.aggregate.mockResolvedValueOnce({ _sum: { currentBalance: bankBalance } } as never);

  // lease.count: #1 expiring, #2 active (in dashboardCounts), #3 invoicesToIssue (after Promise.all)
  prismaMock.lease.count
    .mockResolvedValueOnce(expiringLeaseCount)
    .mockResolvedValueOnce(activeLeaseCount)
    .mockResolvedValueOnce(invoicesToIssueCount);

  prismaMock.charge.aggregate.mockResolvedValueOnce({ _sum: { amount: recoverableCharges } } as never);
  prismaMock.loan.findMany.mockResolvedValueOnce(loans as never);

  // dashboardCounts order: building.count, tenant.count, lease.count, diagnostic.count, maintenance.count
  // (le nombre d'impayés est déduit des factures échues chargées, règle unique invoice-unpaid.ts)
  prismaMock.building.count.mockResolvedValueOnce(totalBuildings);
  prismaMock.tenant.count.mockResolvedValueOnce(totalTenants);
  prismaMock.diagnostic.count.mockResolvedValueOnce(expiringDiagnosticCount);
  prismaMock.maintenance.count.mockResolvedValueOnce(openMaintenanceCount);
  prismaMock.rentRevision.count.mockResolvedValueOnce(pendingRevisionCount);
  prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValueOnce(generationExclusions as never);
}

describe("fetchAnalyticsCore — via getAnalyticsData", () => {
  beforeEach(() => {
    mockAuthSession("GESTIONNAIRE", S);
  });

  it("retourne les KPIs à zéro quand toutes les données sont vides (fallbacks ??)", async () => {
    setupCoreMocks();
    const result = await getAnalyticsData(S);
    expect(result).not.toBeNull();
    expect(result!.kpis.currentMonthRevenue).toBe(0);
    expect(result!.kpis.prevMonthRevenue).toBe(0);
    expect(result!.kpis.revenueChange).toBe(0); // both zero → 0
    expect(result!.kpis.occupancyRate).toBe(0); // totalLots=0 → 0
    expect(result!.kpis.grossYield).toBeNull(); // totalPatrimony=0 → null
    expect(result!.kpis.ltv).toBeNull(); // totalCostForLtv=0 → null
    expect(result!.kpis.availableCash).toBe(0); // bankBalance null → 0
    expect(result!.kpis.recoverableCharges).toBe(0);
    expect(result!.kpis.totalManagementFees).toBe(0);
    expect(result!.topTenants).toEqual([]);
    expect(result!.patrimonyPoints).toEqual([]);
  });

  it("revenueChange = 100 si prevMonth=0 et currentMonth>0 (B: prevMonth=0 arm1, currentMonth>0 arm0)", async () => {
    setupCoreMocks({ currentMonthTTC: 500, prevMonthTTC: null });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.currentMonthRevenue).toBe(500);
    expect(result!.kpis.prevMonthRevenue).toBe(0);
    expect(result!.kpis.revenueChange).toBe(100);
  });

  it("revenueChange calculé si prevMonth>0 (B: prevMonthRevenue>0 arm0)", async () => {
    setupCoreMocks({ currentMonthTTC: 1200, prevMonthTTC: 1000 });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.revenueChange).toBe(20); // (1200-1000)/1000 * 100 = 20
  });

  it("tronque le nom d'immeuble > 22 chars et calcule l'occupation (B: name>22 arm0, totalLots>0)", async () => {
    setupCoreMocks({
      buildingsRaw: [
        { name: "Immeuble Les Acacias de Versailles", lots: [{ status: "OCCUPE" }, { status: "LIBRE" }] },
        { name: "Appt Paris 15e", lots: [{ status: "OCCUPE" }] },
      ],
    });
    const result = await getAnalyticsData(S);
    expect(result!.buildingOccupancy[0].name).toBe("Immeuble Les Acacias…"); // truncated (slice 0,20 + …)
    expect(result!.buildingOccupancy[1].name).toBe("Appt Paris 15e"); // kept as-is
    expect(result!.kpis.occupancyRate).toBe(67); // 2 occupés / 3 totaux
    expect(result!.kpis.totalLots).toBe(3);
    expect(result!.kpis.occupiedLots).toBe(2);
  });

  it("monthlyRevenue utilise la valeur de la map si présente (??  0 arm0)", async () => {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), 1);
    setupCoreMocks({ monthlyRaw: [{ month: d, revenue: 1500 }] });
    const result = await getAnalyticsData(S);
    const lastMonth = result!.monthlyRevenue[11]; // dernier mois = mois courant
    expect(lastMonth.revenue).toBe(1500);
  });

  it("displayTenantName — PERSONNE_MORALE avec companyName (arm0) et null (arm1)", async () => {
    setupCoreMocks({
      includeTopTenants: true,
      topTenantsRaw: [
        { tenantId: "t1", total: 1000, entityType: "PERSONNE_MORALE", companyName: "SARL Dupont", firstName: null, lastName: null },
        { tenantId: "t2", total: 800, entityType: "PERSONNE_MORALE", companyName: null, firstName: null, lastName: null },
      ],
    });
    const result = await getAnalyticsData(S, { includeTopTenants: true });
    expect(result!.topTenants[0].name).toBe("SARL Dupont");
    expect(result!.topTenants[1].name).toBe("—"); // companyName null → "—"
  });

  it("displayTenantName — PERSONNE_PHYSIQUE avec noms (arm0) et sans noms (arm1='')", async () => {
    const makeTenant = (firstName: string | null, lastName: string | null) => ({
      entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName, lastName,
    });
    const makeLease = (tenant: unknown) => ({
      currentRentHT: 500, paymentFrequency: "MENSUEL",
      tenant,
      lot: { building: { name: "Bat A" } },
    });
    setupCoreMocks({
      riskLeases: [
        makeLease(makeTenant("Jean", "Dupont")),
        makeLease(makeTenant(null, null)),
      ],
    });
    const result = await getAnalyticsData(S);
    const byTenant = result!.riskConcentration.byTenant;
    const names = byTenant.map((t) => t.name);
    expect(names).toContain("Jean Dupont");
    expect(names).toContain("—"); // trim("") || "—"
  });

  it("A47 : loyers mensuels HT ramenés au mois selon la périodicité (4 baux de 1 000 €/mois → 4 000 €, pas 22 000 €)", async () => {
    setupCoreMocks({
      activeLeasesForRent: [
        { currentRentHT: 1000, paymentFrequency: "MENSUEL" },
        { currentRentHT: 3000, paymentFrequency: "TRIMESTRIEL" },
        { currentRentHT: 6000, paymentFrequency: "SEMESTRIEL" },
        { currentRentHT: 12000, paymentFrequency: "ANNUEL" },
      ],
    });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.monthlyRentHT).toBe(4000);
  });

  it("FREQ_MULT[frequency] ?? 12 — fréquence inconnue utilise le fallback 12", async () => {
    setupCoreMocks({
      riskLeases: [{
        currentRentHT: 100, paymentFrequency: "HEBDOMADAIRE", // inconnue
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "A", lastName: "B" },
        lot: { building: { name: "Bat" } },
      }],
    });
    const result = await getAnalyticsData(S);
    // annual = 100 * 12 = 1200 (fallback 12)
    const byBuilding = result!.riskConcentration.byBuilding;
    expect(byBuilding[0].annualRent).toBe(1200);
  });

  it("totalAnnualRentRisk=0 → pct=0 pour tous les items de riskConcentration", async () => {
    setupCoreMocks({
      riskLeases: [{
        currentRentHT: 0, paymentFrequency: "MENSUEL",
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "A", lastName: "B" },
        lot: { building: { name: "Bat" } },
      }],
    });
    const result = await getAnalyticsData(S);
    expect(result!.riskConcentration.byBuilding[0].pct).toBe(0);
    expect(result!.riskConcentration.byTenant[0].pct).toBe(0);
  });

  it("patrimony — building sans acquisitionDate pousse 'Actuel' si cumulative>0 (B: length=0 && cumulative>0)", async () => {
    setupCoreMocks({
      buildingsForPatrimony: [{
        id: "b1", acquisitionDate: null, marketValue: 200000, acquisitionPrice: null,
        acquisitionFees: null, acquisitionTaxes: null, acquisitionOtherCosts: null, worksCost: null,
        additionalAcquisitions: [],
      }],
    });
    const result = await getAnalyticsData(S);
    expect(result!.patrimonyPoints).toHaveLength(1);
    expect(result!.patrimonyPoints[0].date).toBe("Actuel");
    expect(result!.patrimonyPoints[0].value).toBe(200000);
    expect(result!.kpis.grossYield).not.toBeNull(); // totalPatrimony>0
  });

  it("patrimony — aiValue prioritaire sur marketValue, marketValue sur acquisitionPrice", async () => {
    setupCoreMocks({
      buildingsForPatrimony: [
        {
          id: "b-with-ai", acquisitionDate: new Date("2020-01-01"), marketValue: 100000,
          acquisitionPrice: null, acquisitionFees: null, acquisitionTaxes: null,
          acquisitionOtherCosts: null, worksCost: null, additionalAcquisitions: [],
        },
        {
          id: "b-market-only", acquisitionDate: new Date("2021-01-01"), marketValue: 150000,
          acquisitionPrice: null, acquisitionFees: null, acquisitionTaxes: null,
          acquisitionOtherCosts: null, worksCost: null, additionalAcquisitions: [],
        },
        {
          id: "b-acq-only", acquisitionDate: new Date("2022-01-01"), marketValue: null,
          acquisitionPrice: 90000, acquisitionFees: null, acquisitionTaxes: null,
          acquisitionOtherCosts: null, worksCost: null, additionalAcquisitions: [],
        },
      ],
      latestValuations: [{ buildingId: "b-with-ai", estimatedValueMid: 180000 }],
    });
    const result = await getAnalyticsData(S);
    // b-with-ai: aiValue=180000 (prime sur marketValue 100000); b-market-only: marketValue=150000; b-acq-only: acquisitionPrice=90000
    expect(result!.kpis.patrimonyValue).toBe(180000 + 150000 + 90000);
    // totalCostForLtv: b-with-ai=0, b-market-only=0, b-acq-only=90000 → ltv not null
    expect(result!.kpis.ltv).not.toBeNull();
  });

  it("patrimony — ltv calculé si totalCostForLtv>0 (B: totalCostForLtv>0 arm0)", async () => {
    setupCoreMocks({
      buildingsForPatrimony: [{
        id: "b1", acquisitionDate: null, marketValue: null, acquisitionPrice: 100000,
        acquisitionFees: 10000, acquisitionTaxes: 5000, acquisitionOtherCosts: null, worksCost: null,
        additionalAcquisitions: [{ acquisitionPrice: 20000, acquisitionFees: 1000, acquisitionTaxes: 500, otherCosts: null }],
      }],
      loans: [{
        id: "l1", amount: 80000, purchaseValue: null, lender: null,
        amortizationLines: [{ remainingBalance: 60000, totalPayment: 800 }],
      }],
    });
    const result = await getAnalyticsData(S);
    // totalCostForLtv = 100000+10000+5000 + 20000+1000+500 = 136500
    const expectedLtv = Math.round((60000 / 136500) * 1000) / 10;
    expect(result!.kpis.ltv).toBe(expectedLtv);
    expect(result!.kpis.totalDebt).toBe(60000);
    expect(result!.kpis.monthlyLoanPayment).toBe(800);
  });

  it("loan sans amortizationLines → utilise loan.amount pour la dette (B: lines.length=0 arm1)", async () => {
    setupCoreMocks({
      loans: [{
        id: "l2", amount: 50000, purchaseValue: null, lender: "Crédit Mutuel",
        amortizationLines: [],
      }],
    });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.totalDebt).toBe(50000);
    expect(result!.kpis.monthlyLoanPayment).toBe(0); // pas de line → pas ajouté
    expect(result!.lenderSummaries).toHaveLength(1);
    // lender: lenderNameMapping.get("Crédit Mutuel") = undefined → ?? rawName = "Crédit Mutuel"
    expect(result!.lenderSummaries[0].lender).toBe("Crédit Mutuel");
  });

  it("loan.lender null → 'Autre' comme rawName (B: l.lender || 'Autre')", async () => {
    setupCoreMocks({
      loans: [{
        id: "l3", amount: 30000, purchaseValue: null, lender: null,
        amortizationLines: [],
      }],
    });
    const result = await getAnalyticsData(S);
    expect(result!.lenderSummaries[0].lender).toBe("Autre");
  });

  it("ne compte pas un bail déjà facturé pour la période courante", async () => {
    const now = new Date();
    const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const periodEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    setupCoreMocks({
      activeUnmanagedLeasesForIssue: [
        { id: "lease-abc", paymentFrequency: "MENSUEL" },
        { id: "lease-def", paymentFrequency: "MENSUEL" },
      ],
      leasesWithCurrentInvoice: [{ leaseId: "lease-abc", periodStart, periodEnd }],
    });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.invoicesToIssueCount).toBe(1);
  });

  it("retire du compteur dashboard les baux exclus pour la période de génération", async () => {
    const now = new Date();
    const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const periodEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    setupCoreMocks({
      activeUnmanagedLeasesForIssue: [
        { id: "lease-a", paymentFrequency: "MENSUEL" },
        { id: "lease-b", paymentFrequency: "MENSUEL" },
      ],
      generationExclusions: [{ leaseId: "lease-a", periodStart, periodEnd }],
      invoicesToIssueCount: 2,
    });

    const result = await getAnalyticsData(S);

    expect(result!.kpis.invoicesToIssueCount).toBe(1);
  });

  it("leaseTimeline — progressPct=0 si endDate<=startDate (B: end>start arm1)", async () => {
    const d = "2024-01-01";
    setupCoreMocks({
      activeLeases: [{
        id: "l1", startDate: d, endDate: d,
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "A", lastName: "B" },
        lot: { number: "1", building: { name: "Bat" } },
      }],
    });
    const result = await getAnalyticsData(S);
    expect(result!.leaseTimeline[0].progressPct).toBe(0);
  });

  it("monthlyRevenue — valeurs positives dans rawMonthly sont bien agrégées (map.get arm0)", async () => {
    const now = new Date();
    const d11 = new Date(now.getFullYear(), now.getMonth() - 11, 1);
    setupCoreMocks({ monthlyRaw: [{ month: d11, revenue: 999 }] });
    const result = await getAnalyticsData(S);
    expect(result!.monthlyRevenue[0].revenue).toBe(999);
  });

  it("inclut les KPI de gestion tiers et révisions en attente", async () => {
    setupCoreMocks({ managementFeesTTC: 350, pendingRevisionCount: 2, totalBuildings: 5, totalTenants: 10 });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.totalManagementFees).toBe(350);
    expect(result!.kpis.pendingRevisionCount).toBe(2);
    expect(result!.kpis.totalBuildings).toBe(5);
    expect(result!.kpis.totalTenants).toBe(10);
  });

  it("overdueByAge — classer les factures en 4 tranches d'ancienneté (B lignes 284-285)", async () => {
    const now = new Date();
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86400000);
    setupCoreMocks({
      overdueInvoices: [
        { totalTTC: 100, dueDate: daysAgo(15) },   // < 30 j
        { totalTTC: 200, dueDate: daysAgo(45) },   // 30-60 j
        { totalTTC: 300, dueDate: daysAgo(75) },   // 60-90 j
        { totalTTC: 400, dueDate: daysAgo(120) },  // > 90 j
      ],
    });
    const result = await getAnalyticsData(S);
    expect(result!.overdueByAge[0].label).toBe("< 30 j");
    expect(result!.overdueByAge[0].amount).toBe(100);
    expect(result!.overdueByAge[3].label).toBe("> 90 j");
    expect(result!.overdueByAge[3].amount).toBe(400);
  });

  it("impayés — règle unique : RELANCEE et LITIGIEUX comptés, avoirs et paiements déduits, facture soldée par avoir écartée", async () => {
    const now = new Date();
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86400000);
    setupCoreMocks({
      overdueInvoices: [
        { totalTTC: 100, dueDate: daysAgo(10), status: "RELANCEE" },
        { totalTTC: 200, dueDate: daysAgo(10), status: "LITIGIEUX", payments: [{ amount: 50 }] },
        // Avoir validé non lettré couvrant toute la facture : plus rien n'est dû.
        { totalTTC: 300, dueDate: daysAgo(10), status: "EN_ATTENTE", creditNotes: [{ totalTTC: -300, status: "VALIDEE" }] },
        // Avoir partiel : 400 − 100 = 300.
        { totalTTC: 400, dueDate: daysAgo(10), status: "PARTIELLEMENT_PAYE", creditNotes: [{ totalTTC: -100, status: "PAYE" }] },
      ],
    });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.unpaidInvoiceCount).toBe(3);
    expect(result!.kpis.totalOverdueAmount).toBe(550);
  });

  it("dépôts de garantie — jamais dans les impayés, suivis à part (décision du 15/12/2026)", async () => {
    const now = new Date();
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86400000);
    setupCoreMocks({
      overdueInvoices: [
        { invoiceType: "APPEL_LOYER", totalTTC: 100, dueDate: daysAgo(10), status: "ENVOYEE" },
        { invoiceType: "DEPOT_DE_GARANTIE", totalTTC: 1200, dueDate: daysAgo(40), status: "ENVOYEE", payments: [{ amount: 200 }] },
        // Dépôt versé : plus rien n'est dû, ni impayé ni dépôt non versé.
        { invoiceType: "DEPOT_DE_GARANTIE", totalTTC: 800, dueDate: daysAgo(40), status: "ENVOYEE", payments: [{ amount: 800 }] },
      ],
    });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.unpaidInvoiceCount).toBe(1);
    expect(result!.kpis.totalOverdueAmount).toBe(100);
    expect(result!.overdueByAge.reduce((sum, bucket) => sum + bucket.amount, 0)).toBe(100);
    expect(result!.kpis.unpaidDepositCount).toBe(1);
    expect(result!.kpis.unpaidDepositAmount).toBe(1000);
  });

  it("impayés — le filtre envoyé à la base suit la règle unique (statuts émis non soldés, échus, hors avoirs et quittances ; dépôts lus pour être séparés)", async () => {
    setupCoreMocks();
    await getAnalyticsData(S);
    const where = prismaMock.invoice.findMany.mock.calls[1]![0]!.where as Record<string, unknown>;
    expect(where.societyId).toEqual({ in: [S] });
    expect(where.invoiceType).toEqual({ notIn: ["AVOIR", "QUITTANCE"] });
    expect((where.status as { in: string[] }).in).toEqual(["VALIDEE", "ENVOYEE", "EN_ATTENTE", "EN_RETARD", "PARTIELLEMENT_PAYE", "RELANCEE", "LITIGIEUX"]);
    expect(where.dueDate).toHaveProperty("lt");
  });

  it("lenderSummaries trié par remainingBalance desc — sort comparateur (B ligne 430)", async () => {
    setupCoreMocks({
      loans: [
        { id: "l1", amount: 50000, purchaseValue: null, lender: "BNP", amortizationLines: [{ remainingBalance: 30000, totalPayment: 500 }] },
        { id: "l2", amount: 80000, purchaseValue: null, lender: "LCL", amortizationLines: [{ remainingBalance: 70000, totalPayment: 900 }] },
      ],
    });
    const result = await getAnalyticsData(S);
    expect(result!.lenderSummaries).toHaveLength(2);
    // LCL a remainingBalance=70000 > BNP 30000 → LCL en premier
    expect(result!.lenderSummaries[0].lender).toBe("LCL");
    expect(result!.lenderSummaries[1].lender).toBe("BNP");
  });
});

describe("getConsolidatedAnalyticsData — avec proprietaireId (B: proprietaireId arm0)", () => {
  it("utilise le filtre proprietaireId si fourni", async () => {
    mockAuthSession("GESTIONNAIRE", S);
    prismaMock.society.findMany.mockResolvedValue([{ id: S } as never]);

    setupCoreMocks();

    const result = await getConsolidatedAnalyticsData("proprio-1");
    expect(result).not.toBeNull();
    const societyCall = prismaMock.society.findMany.mock.calls[0][0] as { where?: unknown };
    expect(societyCall?.where).toHaveProperty("proprietaireId", "proprio-1");
  });

  it("utilise ownerId si proprietaireId absent (B: proprietaireId arm1)", async () => {
    mockAuthSession("GESTIONNAIRE", S);
    prismaMock.society.findMany.mockResolvedValue([{ id: S } as never]);

    setupCoreMocks();

    await getConsolidatedAnalyticsData(); // pas de proprietaireId
    const societyCall = prismaMock.society.findMany.mock.calls[0][0] as { where?: unknown };
    expect(societyCall?.where).toHaveProperty("ownerId");
    expect(societyCall?.where).not.toHaveProperty("proprietaireId");
  });
});

// ─── Périmètre revenu (règle unique src/lib/invoice-revenue-scope.ts, audit du 17/12/2026) ───

describe("revenus facturés — périmètre revenu", () => {
  beforeEach(() => {
    mockAuthSession("GESTIONNAIRE", S);
  });

  const at = (monthOffset: number) => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  };
  const row = (over: Record<string, unknown>) => ({
    invoiceType: "APPEL_LOYER", status: "PAYE", totalTTC: 0, periodStart: at(0), issueDate: at(0), creditNoteFor: null, tenantId: "t1", ...over,
  });

  it("A46 — revenus du mois : brouillon, facture annulée et période future exclus (1 000 € et non 2 900 €)", async () => {
    setupCoreMocks({
      revenueInvoices: [
        row({ totalTTC: 1000 }),
        row({ totalTTC: 300, status: "BROUILLON" }),
        row({ totalTTC: 400, status: "ANNULEE" }),
        row({ totalTTC: 1200, status: "ENVOYEE", periodStart: at(1), issueDate: at(0) }),
      ],
    });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.currentMonthRevenue).toBe(1000);
    expect(result!.monthlyRevenue[11].revenue).toBe(1000);

    // Filtre envoyé à la base : statuts émis, bornes inférieure ET supérieure.
    const where = prismaMock.invoice.findMany.mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.status).toEqual({ notIn: ["BROUILLON", "ANNULEE"] });
    expect(JSON.stringify(where)).toContain('"lte"');
    expect(JSON.stringify(where)).toContain('"gte"');
  });

  it("A46 — les avoirs émis se déduisent des revenus du mois", async () => {
    setupCoreMocks({
      revenueInvoices: [
        row({ totalTTC: 1000 }),
        row({ invoiceType: "AVOIR", status: "VALIDEE", totalTTC: -200, creditNoteFor: { invoiceType: "APPEL_LOYER", status: "PAYE" } }),
        // Avoir d'une facture annulée (ancienne « annulation + avoir ») : jamais déduit.
        row({ invoiceType: "AVOIR", status: "VALIDEE", totalTTC: -400, creditNoteFor: { invoiceType: "APPEL_LOYER", status: "ANNULEE" } }),
      ],
    });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.currentMonthRevenue).toBe(800);
  });

  it("A48 — principaux locataires : une quittance ne compte pas dans le volume facturé", async () => {
    setupCoreMocks({
      includeTopTenants: true,
      revenueInvoices: [
        row({ tenantId: "A", totalTTC: 1000 }),
        row({ tenantId: "A", totalTTC: 1000, invoiceType: "QUITTANCE" }),
        row({ tenantId: "B", totalTTC: 1500 }),
      ],
    });
    prismaMock.tenant.findMany.mockResolvedValueOnce([
      { id: "A", entityType: "PERSONNE_MORALE", companyName: "Locataire A", firstName: null, lastName: null },
      { id: "B", entityType: "PERSONNE_MORALE", companyName: "Locataire B", firstName: null, lastName: null },
    ] as never);
    const result = await getAnalyticsData(S, { includeTopTenants: true });
    expect(result!.topTenants).toEqual([
      { name: "Locataire B", total: 1500 },
      { name: "Locataire A", total: 1000 },
    ]);
  });

  it("A49 — rendement brut sur les seuls revenus valides des 12 derniers mois (6 % et non 9 %)", async () => {
    const valides = Array.from({ length: 12 }, (_, i) => row({ totalTTC: 1000, periodStart: at(-i), issueDate: at(-i) }));
    setupCoreMocks({
      revenueInvoices: [
        ...valides,
        row({ totalTTC: 3000, status: "ANNULEE", periodStart: at(-2), issueDate: at(-2) }),
        row({ totalTTC: 3000, status: "BROUILLON", periodStart: at(-5), issueDate: at(-5) }),
      ],
      buildingsForPatrimony: [{
        id: "b1", acquisitionDate: null, marketValue: 200000, acquisitionPrice: null, acquisitionFees: null,
        acquisitionTaxes: null, acquisitionOtherCosts: null, worksCost: null, additionalAcquisitions: [],
      }],
    });
    const result = await getAnalyticsData(S);
    expect(result!.kpis.grossYield).toBe(6);
  });
});

// ─── Audit du 15/12/2026 : A348 (périmètre du rendement) et A349 (bail à effet futur) ───

describe("rendement brut — périmètre de la valorisation (A348)", () => {
  beforeEach(() => {
    mockAuthSession("GESTIONNAIRE", S);
  });

  const at = (monthOffset: number) => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + monthOffset, 2);
  };
  const asset = (id: string, marketValue: number | null) => ({
    id, acquisitionDate: null, marketValue, acquisitionPrice: null, acquisitionFees: null,
    acquisitionTaxes: null, acquisitionOtherCosts: null, worksCost: null, additionalAcquisitions: [],
  });
  // 12 mois × 1 000 € par immeuble, rattachés à l'immeuble par le lot du bail (ou explicitement).
  const revenueOf = (buildingId: string, explicit = false) =>
    Array.from({ length: 12 }, (_, i) => ({
      invoiceType: "APPEL_LOYER", status: "ENVOYEE", totalTTC: 1000, periodStart: at(-i), issueDate: at(-i),
      creditNoteFor: null, tenantId: `t-${buildingId}`,
      buildingId: explicit ? buildingId : null,
      lease: explicit ? null : { lot: { buildingId } },
    }));

  it("valorisation complète : 24 000 € sur 400 000 € → 6 %, périmètre complet", async () => {
    setupCoreMocks({ revenueInvoices: [...revenueOf("A"), ...revenueOf("B")], buildingsForPatrimony: [asset("A", 200000), asset("B", 200000)] });
    const { kpis } = (await getAnalyticsData(S))!;
    expect(kpis.grossYield).toBe(6);
    expect(kpis.valuationCoverage).toEqual({ valuedBuildings: 2, totalBuildings: 2 });
  });

  it("valeur du second immeuble manquante : 6 % sur le seul immeuble valorisé, et non 12 %", async () => {
    setupCoreMocks({ revenueInvoices: [...revenueOf("A"), ...revenueOf("B", true)], buildingsForPatrimony: [asset("A", 200000), asset("B", null)] });
    const { kpis } = (await getAnalyticsData(S))!;
    expect(kpis.grossYield).not.toBe(12);
    expect(kpis.grossYield).toBe(6); // 12 000 € de A / 200 000 € de A
    expect(kpis.valuationCoverage).toEqual({ valuedBuildings: 1, totalBuildings: 2 });
    expect(kpis.patrimonyValue).toBe(200000);
  });

  it("scénario de l'audit (revenus non rattachés, une valeur manquante) : jamais 12 %", async () => {
    const monthlyRaw = Array.from({ length: 12 }, (_, i) => ({ month: at(-i), revenue: 2000 }));
    setupCoreMocks({ monthlyRaw, buildingsForPatrimony: [asset("A", 200000), asset("B", null)], totalBuildings: 2 });
    const { kpis } = (await getAnalyticsData(S))!;
    expect(kpis.grossYield).not.toBe(12);
    expect(kpis.valuationCoverage).toEqual({ valuedBuildings: 1, totalBuildings: 2 });
  });

  it("aucun immeuble valorisé : pas de rendement", async () => {
    setupCoreMocks({ revenueInvoices: revenueOf("A"), buildingsForPatrimony: [asset("A", null)] });
    const { kpis } = (await getAnalyticsData(S))!;
    expect(kpis.grossYield).toBeNull();
    expect(kpis.valuationCoverage).toEqual({ valuedBuildings: 0, totalBuildings: 1 });
  });

  it("charge l'immeuble de rattachement des factures (explicite ou par le lot du bail)", async () => {
    setupCoreMocks();
    await getAnalyticsData(S);
    const select = prismaMock.invoice.findMany.mock.calls[0]![0]!.select as Record<string, unknown>;
    expect(select).toMatchObject({ buildingId: true, lease: { select: { lot: { select: { buildingId: true } } } } });
  });
});

describe("bail qui n'a pas commencé (A349)", () => {
  beforeEach(() => {
    mockAuthSession("GESTIONNAIRE", S);
  });

  const now = new Date();
  const future = new Date(now.getFullYear() + 1, 0, 1);
  const past = new Date(now.getFullYear() - 2, 0, 1);
  const lease = (id: string, startDate: Date, lotId = "lot-1") => ({
    id, lotId, status: "EN_COURS", startDate, endDate: null, exitDate: null, deletedAt: null, leaseLots: [{ lotId }], amendments: [],
    currentRentHT: 1000, paymentFrequency: "MENSUEL", rentRevisions: [],
    tenant: { entityType: "PERSONNE_MORALE", companyName: "SCI", firstName: null, lastName: null },
    lot: { building: { name: "A" } },
  });

  it("au jour du calcul, un bail à effet futur n'apporte ni occupation ni loyer en cours", async () => {
    const futureLease = lease("l-futur", future);
    setupCoreMocks({
      // Lot passé à OCCUPE par la création du bail futur : la base ne renvoie aucun bail en cours.
      buildingsRaw: [{ name: "A", lots: [{ id: "lot-1", status: "OCCUPE", leases: [], leaseLots: [], _count: { leases: 1, leaseLots: 1 } }] }] as never,
      riskLeases: [futureLease],
      activeLeasesForRent: [futureLease],
    });
    const { kpis, riskConcentration } = (await getAnalyticsData(S))!;
    expect(kpis.occupancyRate).toBe(0);
    expect(kpis.monthlyRentHT).toBe(0);
    expect(riskConcentration.byBuilding).toEqual([]);

    // Requêtes : règle d'occupation des rapports (bail commencé, non sorti).
    const rentQuery = prismaMock.lease.findMany.mock.calls.find(([a]) => a?.select?.currentRentHT && a?.select?.paymentFrequency && !a?.select?.id);
    expect(rentQuery?.[0]?.where).toMatchObject({ societyId: { in: [S] }, deletedAt: null, startDate: { lte: expect.any(Date) } });
    expect(rentQuery?.[0]?.where).not.toEqual({ societyId: { in: [S] }, status: "EN_COURS" });
  });

  it("un bail commencé occupe son lot principal et ses lots secondaires", async () => {
    const current = { ...lease("l-1", past), leaseLots: [{ lotId: "lot-1" }, { lotId: "lot-2" }] };
    setupCoreMocks({
      buildingsRaw: [{
        name: "A",
        lots: [
          { id: "lot-1", status: "OCCUPE", leases: [current], leaseLots: [{ lease: current }], _count: { leases: 1, leaseLots: 1 } },
          { id: "lot-2", status: "OCCUPE", leases: [], leaseLots: [{ lease: current }], _count: { leases: 0, leaseLots: 1 } },
          { id: "lot-3", status: "VACANT", leases: [], leaseLots: [], _count: { leases: 0, leaseLots: 0 } },
        ],
      }] as never,
      activeLeasesForRent: [current],
    });
    const { kpis } = (await getAnalyticsData(S))!;
    expect(kpis.occupiedLots).toBe(2);
    expect(kpis.vacantLots).toBe(1);
    expect(kpis.monthlyRentHT).toBe(1000);
  });

  it("un lot déclaré OCCUPE sans aucun bail reste occupé (statut saisi)", async () => {
    setupCoreMocks({
      buildingsRaw: [{ name: "A", lots: [{ id: "lot-1", status: "OCCUPE", leases: [], leaseLots: [], _count: { leases: 0, leaseLots: 0 } }] }] as never,
    });
    const { kpis } = (await getAnalyticsData(S))!;
    expect(kpis.occupancyRate).toBe(100);
  });
});
