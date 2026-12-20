import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

const revalidatePath = vi.hoisted(() => vi.fn());

type GroupByMock = {
  mockResolvedValueOnce: (value: unknown) => GroupByMock;
};

vi.mock("next/cache", () => ({
  revalidatePath,
  unstable_cache: (fn: unknown) => fn,
}));

import {
  claimSociety,
  getClaimableSocieties,
  getOwnerProfile,
  getOwnerSocieties,
  updateOwnerProfile,
  getConsolidatedBuildings,
  getConsolidatedLeases,
  getConsolidatedLoans,
  getOwnerAnalytics,
} from "./owner";
import { isOwnerOfSociety } from "@/lib/society-owner";
import { computeClaimImpact } from "@/lib/plan-limits";
import { previewClaimSociety } from "./owner";

describe("owner actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retourne une erreur silencieuse non authentifiée pour les sociétés du propriétaire", async () => {
    mockUnauthenticated();

    const result = await getOwnerSocieties();

    expect(result).toEqual({
      success: false,
      error: "Non authentifie",
    });
  });

  it("liste les sociétés rattachées au propriétaire demandé", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findMany.mockResolvedValue([
      {
        id: "society-1",
        name: "SCI Horizon",
        legalForm: "SCI",
        siret: "12345678901234",
        city: "Lyon",
        isActive: true,
        logoUrl: null,
      },
    ] as never);

    const result = await getOwnerSocieties("prop-1");

    expect(result).toEqual({
      success: true,
      data: [
        {
          id: "society-1",
          name: "SCI Horizon",
          legalForm: "SCI",
          siret: "12345678901234",
          city: "Lyon",
          isActive: true,
          logoUrl: null,
        },
      ],
    });
    expect(prismaMock.society.findMany).toHaveBeenCalledWith({
      where: { userSocieties: { some: { userId: "user-1" } }, proprietaireId: "prop-1", proprietaire: { userId: "user-1" } },
      select: {
        id: true,
        name: true,
        legalForm: true,
        siret: true,
        city: true,
        isActive: true,
        logoUrl: true,
      },
      orderBy: { name: "asc" },
    });
  });

  it("liste toutes les sociétés sans filtre proprietaireId (ligne 84 FALSE branch)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findMany.mockResolvedValue([] as never);
    const result = await getOwnerSocieties();
    expect(result.success).toBe(true);
    expect(prismaMock.society.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId: "user-1", isDemo: false, userSocieties: { some: { userId: "user-1" } } } })
    );
  });

  it("retourne les sociétés revendicables où l'utilisateur est admin", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findMany.mockResolvedValue([
      {
        society: {
          id: "society-2",
          name: "SARL Atlas",
          legalForm: "SARL",
          siret: null,
          city: "Marseille",
        },
      },
    ] as never);

    const result = await getClaimableSocieties();

    expect(result).toEqual({
      success: true,
      data: [
        {
          id: "society-2",
          name: "SARL Atlas",
          legalForm: "SARL",
          siret: null,
          city: "Marseille",
        },
      ],
    });
    expect(prismaMock.userSociety.findMany).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        role: { in: ["ADMIN_SOCIETE", "SUPER_ADMIN"] },
        society: { ownerId: null },
      },
      select: {
        society: {
          select: { id: true, name: true, legalForm: true, siret: true, city: true },
        },
      },
    });
  });

  it("refuse de rattacher une société si l'utilisateur n'est pas administrateur", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "GESTIONNAIRE" } as never);

    const result = await claimSociety("society-3");

    expect(result).toEqual({
      success: false,
      error: "Vous devez etre administrateur de cette societe pour la rattacher",
    });
    expect(prismaMock.society.update).not.toHaveBeenCalled();
  });

  it("refuse de rattacher une société qui a déjà un propriétaire", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({
      ownerId: "user-existing",
      name: "SCI Déjà prise",
    } as never);

    const result = await claimSociety("society-4");

    expect(result).toEqual({
      success: false,
      error: "Cette societe a deja un proprietaire",
    });
  });

  it("rattache une société libre au propriétaire demandé", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({
      ownerId: null,
      name: "SCI Libre",
    } as never);
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-9" } as never);

    const result = await claimSociety("society-5", "prop-9");

    expect(result).toEqual({ success: true });
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith({
      where: { id: "society-5", ownerId: null },
      data: {
        ownerId: "user-1",
        ownerAttachedAt: expect.any(Date),
        proprietaireId: "prop-9",
      },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/proprietaire");
  });

  it("retourne le profil propriétaire courant", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockResolvedValue({
      email: "owner@example.com",
      firstName: "Alice",
      lastName: "Durand",
      phone: "0102030405",
      birthDate: null,
      birthPlace: null,
      address: "1 rue de Lille",
      postalCode: "59000",
      ownerCity: "Lille",
      profession: "Architecte",
      nationality: "Française",
      company: "AD Conseil",
      emailCopyEnabled: true,
      emailCopyAddress: "copie@example.com",
    } as never);

    const result = await getOwnerProfile();

    expect(result).toEqual({
      success: true,
      data: {
        email: "owner@example.com",
        firstName: "Alice",
        lastName: "Durand",
        phone: "0102030405",
        birthDate: null,
        birthPlace: null,
        address: "1 rue de Lille",
        postalCode: "59000",
        ownerCity: "Lille",
        profession: "Architecte",
        nationality: "Française",
        company: "AD Conseil",
        emailCopyEnabled: true,
        emailCopyAddress: "copie@example.com",
      },
    });
  });

  it("valide prénom et nom avant mise à jour du profil", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);

    const result = await updateOwnerProfile({
      firstName: " ",
      lastName: "Durand",
    });

    expect(result).toEqual({
      success: false,
      error: "Le prenom et le nom sont obligatoires",
    });
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("met à jour le profil propriétaire avec des valeurs nettoyées", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);

    const result = await updateOwnerProfile({
      firstName: " Alice ",
      lastName: " Durand ",
      phone: " 0102030405 ",
      birthDate: "2020-01-15",
      birthPlace: " Lille ",
      address: " 1 rue de Lille ",
      postalCode: " 59000 ",
      ownerCity: " Lille ",
      profession: " Architecte ",
      nationality: " Française ",
      company: " AD Conseil ",
      emailCopyEnabled: true,
      emailCopyAddress: " copie@example.com ",
    });

    expect(result).toEqual({ success: true });
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {
        firstName: "Alice",
        lastName: "Durand",
        name: "Alice Durand",
        phone: "0102030405",
        birthDate: new Date("2020-01-15"),
        birthPlace: "Lille",
        address: "1 rue de Lille",
        postalCode: "59000",
        ownerCity: "Lille",
        profession: "Architecte",
        nationality: "Française",
        company: "AD Conseil",
        emailCopyEnabled: true,
        emailCopyAddress: "copie@example.com",
      },
    });
    expect(revalidatePath).toHaveBeenNthCalledWith(1, "/proprietaire");
    expect(revalidatePath).toHaveBeenNthCalledWith(2, "/", "layout");
  });
});

// ── getConsolidatedBuildings ──────────────────────────────────────

describe("getConsolidatedBuildings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(false);
  });

  it("retourne [] si l'utilisateur n'a aucune société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([] as never);
    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(true);
    expect(r.data).toEqual([]);
  });

  it("retourne les immeubles consolidés avec calculs de rendement", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        id: "b-1", name: "Résidence Les Pins", city: "Nice", buildingType: "COLLECTIF",
        totalArea: 500,
        acquisitionPrice: 200000, acquisitionFees: 10000, acquisitionTaxes: 5000,
        acquisitionOtherCosts: 2000, worksCost: 3000,
        additionalAcquisitions: [],
        lots: [
          { id: "lot-1", status: "OCCUPE", area: 50, leases: [{ id: "bail-1", lotId: "lot-1", status: "EN_COURS", startDate: new Date(2020, 0, 1), currentRentHT: 700, paymentFrequency: "MENSUEL" }] },
          { status: "VACANT", area: 50, leases: [] },
        ],
        propertyValuations: [{ estimatedValueMid: 250000 }],
        society: { id: "soc-1", name: "SCI Les Pins" },
      },
    ] as never);

    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(true);
    expect(r.data).toHaveLength(1);
    expect(r.data![0].name).toBe("Résidence Les Pins");
    expect(r.data![0].totalLots).toBe(2);
    expect(r.data![0].occupiedLots).toBe(1);
    expect(r.data![0].annualRent).toBe(8400); // 700 * 12
    expect(r.data![0].totalCost).toBe(220000); // 200000+10000+5000+2000+3000
    expect(r.data![0].venalValue).toBe(250000);
    expect(r.data![0].societyName).toBe("SCI Les Pins");
  });
});

// ── getConsolidatedLeases ─────────────────────────────────────────

describe("getConsolidatedLeases", () => {
  beforeEach(() => vi.clearAllMocks());

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getConsolidatedLeases();
    expect(r.success).toBe(false);
  });

  it("retourne [] si aucune société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([] as never);
    const r = await getConsolidatedLeases();
    expect(r.success).toBe(true);
    expect(r.data).toEqual([]);
  });

  it("retourne les baux avec le nom du locataire physique calculé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-1", status: "EN_COURS", leaseType: "HABITATION", destination: null,
        startDate: new Date("2024-01-01"), endDate: null,
        currentRentHT: 750, paymentFrequency: "MENSUEL", indexType: "IRL",
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
        lot: { number: "3A", building: { name: "Les Lilas", postalCode: "75010", city: "Paris" } },
        rentRevisions: [],
        society: { id: "soc-1", name: "SCI Paris" },
      },
    ] as never);

    const r = await getConsolidatedLeases();
    expect(r.success).toBe(true);
    expect(r.data).toHaveLength(1);
    expect(r.data![0].tenantName).toBe("Jean Dupont");
    expect(r.data![0].lotLabel).toBe("Lot 3A");
    expect(r.data![0].currentRentHT).toBe(750);
    expect(r.data![0].lastRevisionDate).toBeNull();
  });

  it("utilise companyName pour un locataire personne morale", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-2", status: "EN_COURS", leaseType: "COMMERCIAL", destination: "Commerce",
        startDate: new Date("2023-06-01"), endDate: null,
        currentRentHT: 2000, paymentFrequency: "MENSUEL", indexType: "ILC",
        tenant: { entityType: "PERSONNE_MORALE", companyName: "ACME SARL", firstName: null, lastName: null },
        lot: { number: "1", building: { name: "Centre Commercial", postalCode: "69001", city: "Lyon" } },
        rentRevisions: [{ effectiveDate: new Date("2024-06-01") }],
        society: { id: "soc-1", name: "SCI Lyon" },
      },
    ] as never);

    const r = await getConsolidatedLeases();
    expect(r.success).toBe(true);
    expect(r.data![0].tenantName).toBe("ACME SARL");
    expect(r.data![0].lastRevisionDate).toEqual(new Date("2024-06-01"));
  });
});

// ── getConsolidatedLoans ──────────────────────────────────────────

describe("getConsolidatedLoans", () => {
  beforeEach(() => vi.clearAllMocks());

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getConsolidatedLoans();
    expect(r.success).toBe(false);
  });

  it("retourne [] si aucune société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([] as never);
    const r = await getConsolidatedLoans();
    expect(r.success).toBe(true);
    expect(r.data).toEqual([]);
  });

  it("retourne les emprunts avec le solde restant issu de la dernière ligne d'amortissement", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.loan.findMany.mockResolvedValue([
      {
        id: "loan-1", label: "Prêt BNP", lender: "BNP Paribas", loanType: "AMORTISSABLE",
        status: "EN_COURS", amount: 150000, interestRate: 2.5, insuranceRate: 0.3,
        durationMonths: 240, startDate: new Date("2020-01-01"), endDate: new Date("2040-01-01"),
        amortizationLines: [{ remainingBalance: 120000, period: 48, totalPayment: 750 }],
        building: { name: "Les Pins", city: "Nice" },
        society: { id: "soc-1", name: "SCI Nice" },
      },
    ] as never);

    const r = await getConsolidatedLoans();
    expect(r.success).toBe(true);
    expect(r.data).toHaveLength(1);
    expect(r.data![0].label).toBe("Prêt BNP");
    expect(r.data![0].remainingBalance).toBe(120000);
    expect(r.data![0].currentPeriod).toBe(48);
    expect(r.data![0].monthlyPayment).toBe(750);
    expect(r.data![0].buildingName).toBe("Les Pins");
    expect(r.data![0].societyName).toBe("SCI Nice");
  });

  it("utilise le montant initial si aucune ligne d'amortissement", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.loan.findMany.mockResolvedValue([
      {
        id: "loan-2", label: "Prêt CA", lender: null, loanType: "IN_FINE",
        status: "EN_COURS", amount: 80000, interestRate: 3.0, insuranceRate: 0.2,
        durationMonths: 120, startDate: new Date("2023-01-01"), endDate: new Date("2033-01-01"),
        amortizationLines: [],
        building: null,
        society: { id: "soc-1", name: "SCI CA" },
      },
    ] as never);

    const r = await getConsolidatedLoans();
    expect(r.success).toBe(true);
    expect(r.data![0].remainingBalance).toBe(80000); // fallback au montant initial
    expect(r.data![0].currentPeriod).toBe(0);
    expect(r.data![0].lender).toBe("Autre"); // lender null → "Autre"
    expect(r.data![0].buildingName).toBeNull();
  });
});

// ── getOwnerAnalytics ─────────────────────────────────────────────

describe("getOwnerAnalytics", () => {
  beforeEach(() => vi.clearAllMocks());

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getOwnerAnalytics();
    expect(r.success).toBe(false);
  });

  it("retourne des zéros si l'utilisateur n'a aucune société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([] as never);
    const r = await getOwnerAnalytics();
    expect(r.success).toBe(true);
    expect(r.data?.totalSocieties).toBe(0);
    expect(r.data?.totalBuildings).toBe(0);
    expect(r.data?.totalLots).toBe(0);
    expect(r.data?.grossYield).toBeNull();
  });

  it("A47 : loyer mensuel HT consolidé ramené au mois (bail trimestriel de 3 000 € → 1 000 €)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);

    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI Test", legalForm: "SCI", city: "Lyon", logoUrl: null },
    ] as never);

    // Promise.all order: building, lot, lease.groupBy(activeLeases), invoice.groupBy(monthRev),
    //   invoice.groupBy(overdue), bankAccount, loan, invoice.findMany(allOverdue),
    //   lease.findMany(expiring), lease.findMany(rent en vigueur), charge.findMany
    prismaMock.building.findMany.mockResolvedValue([
      {
        societyId: "soc-1",
        acquisitionPrice: 200000, acquisitionFees: 10000, acquisitionTaxes: 5000,
        acquisitionOtherCosts: 0, worksCost: 5000,
        additionalAcquisitions: [],
      },
    ] as never);
    prismaMock.lot.findMany.mockResolvedValue([
      { status: "OCCUPE", building: { societyId: "soc-1" } },
      { status: "VACANT", building: { societyId: "soc-1" } },
    ] as never);
    (prismaMock.lease.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([{ societyId: "soc-1", _count: { id: 1 } }] as never); // activeLeases
    (prismaMock.invoice.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([{ societyId: "soc-1", _sum: { totalTTC: 900 } }] as never)  // monthRevAgg
      .mockResolvedValueOnce([] as never); // overdueInvoices
    prismaMock.bankAccount.findMany.mockResolvedValue([
      { societyId: "soc-1", currentBalance: 5000 },
    ] as never);
    prismaMock.loan.findMany.mockResolvedValue([
      {
        societyId: "soc-1", lender: "BNP", amount: 150000, purchaseValue: null,
        amortizationLines: [{ remainingBalance: 120000, totalPayment: 700 }],
      },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never); // allOverdue
    prismaMock.lease.findMany
      .mockResolvedValueOnce([] as never) // expiringLeasesRaw
      .mockResolvedValueOnce([
        { status: "EN_COURS", startDate: new Date(2020, 0, 1), societyId: "soc-1", currentRentHT: 3000, paymentFrequency: "TRIMESTRIEL", rentRevisions: [] },
        { status: "EN_COURS", startDate: new Date(2020, 0, 1), societyId: "soc-1", currentRentHT: 500, paymentFrequency: "MENSUEL", rentRevisions: [] },
      ] as never); // rentLeases
    prismaMock.charge.findMany.mockResolvedValue([
      { amount: 500 },
    ] as never);

    const r = await getOwnerAnalytics();

    expect(r.success).toBe(true);
    expect(r.data?.totalMonthlyRentHT).toBe(1500);
    expect(r.data?.societies[0].monthlyRentHT).toBe(1500);
  });

  it("calcule les agrégats consolidés avec une société et des données", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);

    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI Test", legalForm: "SCI", city: "Lyon", logoUrl: null },
    ] as never);

    // Promise.all order: building, lot, lease.groupBy(activeLeases), invoice.groupBy(monthRev),
    //   invoice.groupBy(overdue), bankAccount, loan, invoice.findMany(allOverdue),
    //   lease.findMany(expiring), lease.findMany(rent en vigueur), charge.findMany
    prismaMock.building.findMany.mockResolvedValue([
      {
        societyId: "soc-1",
        acquisitionPrice: 200000, acquisitionFees: 10000, acquisitionTaxes: 5000,
        acquisitionOtherCosts: 0, worksCost: 5000,
        additionalAcquisitions: [],
      },
    ] as never);
    prismaMock.lot.findMany.mockResolvedValue([
      { status: "OCCUPE", building: { societyId: "soc-1" } },
      { status: "VACANT", building: { societyId: "soc-1" } },
    ] as never);
    (prismaMock.lease.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([{ societyId: "soc-1", _count: { id: 1 } }] as never); // activeLeases
    prismaMock.bankAccount.findMany.mockResolvedValue([
      { societyId: "soc-1", currentBalance: 5000 },
    ] as never);
    prismaMock.loan.findMany.mockResolvedValue([
      {
        societyId: "soc-1", lender: "BNP", amount: 150000, purchaseValue: null,
        amortizationLines: [{ remainingBalance: 120000, totalPayment: 700 }],
      },
    ] as never);
    const thisMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    prismaMock.invoice.findMany
      .mockResolvedValueOnce([
        { societyId: "soc-1", invoiceType: "APPEL_LOYER", status: "PAYE", totalTTC: 900, periodStart: thisMonth, issueDate: thisMonth, creditNoteFor: null },
      ] as never) // revenus du mois (périmètre revenu)
      .mockResolvedValueOnce([] as never); // allOverdue
    prismaMock.lease.findMany
      .mockResolvedValueOnce([] as never) // expiringLeasesRaw
      .mockResolvedValueOnce([
        // Loyer en vigueur 800 : la révision à 850 validée en avance n'a pas encore pris effet.
        {
          status: "EN_COURS", startDate: new Date(2020, 0, 1),
          societyId: "soc-1",
          currentRentHT: 850,
          rentRevisions: [{ effectiveDate: new Date(Date.now() + 30 * 86400000), previousRentHT: 800, newRentHT: 850 }],
        },
      ] as never); // rentLeases
    prismaMock.charge.findMany.mockResolvedValue([
      { amount: 500 },
    ] as never);

    const r = await getOwnerAnalytics();

    expect(r.success).toBe(true);
    expect(r.data?.totalSocieties).toBe(1);
    expect(r.data?.totalBuildings).toBe(1);
    expect(r.data?.totalLots).toBe(2);
    expect(r.data?.totalOccupied).toBe(1);
    expect(r.data?.occupancyRate).toBe(50);
    expect(r.data?.totalMonthRevenue).toBe(900);
    expect(r.data?.totalActiveLeases).toBe(1);
    expect(r.data?.totalCash).toBe(5000);
    expect(r.data?.totalDebt).toBe(120000);
    expect(r.data?.totalMonthlyLoanPayment).toBe(700);
    expect(r.data?.totalMonthlyRentHT).toBe(800);
    expect(r.data?.totalRecoverableCharges).toBe(500);
    expect(r.data?.totalPatrimonyValue).toBe(220000); // 200000+10000+5000+0+5000
    expect(r.data?.grossYield).toBeGreaterThan(0);
    expect(r.data?.consolidatedLTV).toBeGreaterThan(0);
    expect(r.data?.lenderSummaries).toHaveLength(1);
    expect(r.data?.lenderSummaries[0].lender).toBe("BNP");
    expect(r.data?.overdueByAge).toHaveLength(4);
    expect(r.data?.expiringLeases).toEqual([]);
  });
});


// ── isOwnerOfSociety ──────────────────────────────────────────────

describe("isOwnerOfSociety", () => {
  it("retourne true si la société appartient à l'user (ligne 401)", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: "soc-1" } as never);
    const r = await isOwnerOfSociety("user-1", "soc-1");
    expect(r).toBe(true);
  });

  it("retourne false si la société n'appartient pas à l'user (ligne 405)", async () => {
    prismaMock.society.findFirst.mockResolvedValue(null);
    const r = await isOwnerOfSociety("user-1", "soc-other");
    expect(r).toBe(false);
  });
});

// ── getClaimableSocieties unauthenticated ─────────────────────────

describe("getClaimableSocieties — non authentifie", () => {
  it("retourne une erreur si non authentifie (ligne 410)", async () => {
    mockUnauthenticated();
    const r = await getClaimableSocieties();
    expect(r).toEqual({ success: false, error: "Non authentifie" });
  });
});

// ── claimSociety — branches manquantes ───────────────────────────

describe("claimSociety — branches manquantes", () => {
  it("retourne une erreur si non authentifie (ligne 431)", async () => {
    mockUnauthenticated();
    const r = await claimSociety("soc-1");
    expect(r).toEqual({ success: false, error: "Non authentifie" });
  });

  it("retourne une erreur si societe introuvable (ligne 449)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue(null);
    const r = await claimSociety("soc-unknown");
    expect(r).toEqual({ success: false, error: "Societe introuvable" });
  });

  it("retourne une erreur si proprietaire introuvable (ligne 458)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: null, name: "SCI Test" } as never);
    prismaMock.proprietaire.findFirst.mockResolvedValue(null);
    const r = await claimSociety("soc-1", "prop-unknown");
    expect(r).toEqual({ success: false, error: "Propriétaire introuvable" });
  });
});

// ── getOwnerProfile — branches manquantes ────────────────────────

describe("getOwnerProfile — branches manquantes", () => {
  it("retourne une erreur si non authentifie (ligne 506)", async () => {
    mockUnauthenticated();
    const r = await getOwnerProfile();
    expect(r).toEqual({ success: false, error: "Non authentifie" });
  });

  it("retourne une erreur si utilisateur introuvable (ligne 528)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockResolvedValue(null);
    const r = await getOwnerProfile();
    expect(r).toEqual({ success: false, error: "Utilisateur introuvable" });
  });
});

// ── updateOwnerProfile — non authentifie ─────────────────────────

describe("updateOwnerProfile — non authentifie", () => {
  it("retourne une erreur si non authentifie (ligne 792)", async () => {
    mockUnauthenticated();
    const r = await updateOwnerProfile({ firstName: "Alice", lastName: "Durand" });
    expect(r).toEqual({ success: false, error: "Non authentifie" });
  });
});

// ── getConsolidatedBuildings — branches manquantes ───────────────

describe("getConsolidatedBuildings — branches manquantes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("calcule le cout additionnel via additionalAcquisitions (ligne 646)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        id: "b-1", name: "Imm Test", city: "Paris", buildingType: "BUREAU",
        totalArea: 200,
        acquisitionPrice: 100000, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: [
          { acquisitionPrice: 20000, acquisitionFees: 1000, acquisitionTaxes: 500, otherCosts: 200 },
        ],
        lots: [],
        propertyValuations: [],
        society: { id: "soc-1", name: "SCI" },
      },
    ] as never);

    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(true);
    expect(r.data![0].totalCost).toBe(121700); // 100000 + 20000+1000+500+200
  });

  it("calcule totalArea depuis les lots si totalArea est null (ligne 650)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        id: "b-2", name: "Imm 2", city: "Lyon", buildingType: "COLLECTIF",
        totalArea: null,
        acquisitionPrice: 0, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: [],
        lots: [
          { status: "VACANT", area: 30, leases: [] },
          { status: "VACANT", area: 20, leases: [] },
        ],
        propertyValuations: [],
        society: { id: "soc-1", name: "SCI" },
      },
    ] as never);

    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(true);
    expect(r.data![0].totalArea).toBe(50); // 30 + 20
  });

  it("retourne une erreur generique si la BDD echoue (lignes 672-673)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockRejectedValue(new Error("DB error"));
    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(false);
  });
});

// ── getConsolidatedLeases — erreur BDD ───────────────────────────

describe("getConsolidatedLeases — erreur BDD", () => {
  it("retourne une erreur generique si la BDD echoue (lignes 731-732)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockRejectedValue(new Error("DB error"));
    const r = await getConsolidatedLeases();
    expect(r.success).toBe(false);
  });
});

// ── getConsolidatedLoans — erreur BDD ────────────────────────────

describe("getConsolidatedLoans — erreur BDD", () => {
  it("retourne une erreur generique si la BDD echoue (lignes 785-786)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockRejectedValue(new Error("DB error"));
    const r = await getConsolidatedLoans();
    expect(r.success).toBe(false);
  });
});

// ── getOwnerAnalytics — branches manquantes ───────────────────────

describe("getOwnerAnalytics — branches manquantes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("retourne une erreur generique si la BDD echoue (lignes 395-396)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockRejectedValue(new Error("DB error"));
    const r = await getOwnerAnalytics();
    expect(r.success).toBe(false);
  });

  it("calcule les seaux d'impayes et les baux expirants (lignes 246,264,287-292,303,360)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    const now = new Date();
    const past35Days = new Date(now.getTime() - 35 * 24 * 60 * 60 * 1000);
    const past65Days = new Date(now.getTime() - 65 * 24 * 60 * 60 * 1000);
    const past95Days = new Date(now.getTime() - 95 * 24 * 60 * 60 * 1000);
    const past25Days = new Date(now.getTime() - 25 * 24 * 60 * 60 * 1000);
    const in30Days = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI Test", legalForm: "SCI", city: "Lyon", logoUrl: null },
    ] as never);

    prismaMock.building.findMany.mockResolvedValue([
      {
        societyId: "soc-1",
        acquisitionPrice: 100000, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: [
          { acquisitionPrice: 10000, acquisitionFees: 0, acquisitionTaxes: 0, otherCosts: 0 },
        ],
      },
    ] as never);
    prismaMock.lot.findMany.mockResolvedValue([
      { status: "OCCUPE", building: { societyId: "soc-1" } },
    ] as never);
    type GroupByMock = { mockResolvedValueOnce: (v: unknown) => GroupByMock };
    (prismaMock.lease.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([{ societyId: "soc-1", _count: { id: 1 } }] as never);
    (prismaMock.invoice.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([{ societyId: "soc-1", _sum: { totalTTC: 500 } }] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);
    prismaMock.loan.findMany
      .mockResolvedValueOnce([
        { societyId: "soc-1", lender: "BNP", amount: 100000, purchaseValue: null, amortizationLines: [{ remainingBalance: 80000, totalPayment: 600 }] },
        { societyId: "soc-1", lender: "CA", amount: 50000, purchaseValue: null, amortizationLines: [{ remainingBalance: 40000, totalPayment: 400 }] },
      ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { dueDate: past25Days, totalTTC: 100, invoiceType: "APPEL_LOYER", status: "EN_RETARD" },   // < 30 days
      { dueDate: past35Days, totalTTC: 200, invoiceType: "APPEL_LOYER", status: "EN_RETARD" },   // 30-60 days
      { dueDate: past65Days, totalTTC: 300, invoiceType: "APPEL_LOYER", status: "EN_RETARD" },   // 60-90 days
      { dueDate: past95Days, totalTTC: 400, invoiceType: "APPEL_LOYER", status: "EN_RETARD" },   // > 90 days
    ] as never);
    prismaMock.lease.findMany
      .mockResolvedValueOnce([
        {
          id: "lease-exp-1",
          endDate: in30Days,
          societyId: "soc-1",
          tenant: { firstName: "Jean", lastName: "Dupont", companyName: null, entityType: "PERSONNE_PHYSIQUE" },
          lot: { number: "3A", building: { name: "Les Lilas" } },
        },
      ] as never)
      .mockResolvedValueOnce([{ status: "EN_COURS", startDate: new Date(2020, 0, 1), societyId: "soc-1", currentRentHT: 800, rentRevisions: [] }] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const r = await getOwnerAnalytics();
    expect(r.success).toBe(true);
    expect(r.data?.totalPatrimonyValue).toBe(110000); // 100000+10000
    expect(r.data?.overdueByAge[0].amount).toBe(100);  // < 30j
    expect(r.data?.overdueByAge[1].amount).toBe(200);  // 30-60j
    expect(r.data?.overdueByAge[2].amount).toBe(300);  // 60-90j
    expect(r.data?.overdueByAge[3].amount).toBe(400);  // > 90j
    expect(r.data?.expiringLeases).toHaveLength(1);
    expect(r.data?.expiringLeases[0].tenantName).toBe("Jean Dupont");
    expect(r.data?.lenderSummaries).toHaveLength(2);
    // Sort by remainingBalance desc: BNP 80000 > CA 40000
    expect(r.data?.lenderSummaries[0].lender).toBe("BNP");
  });

  it("society sans bâtiment/lot/prêt → ?? 0 right branches 327-330, ltv null 334, null 382-385, 0 ligne 386", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-empty", name: "SCI Vide", legalForm: "SCI", city: null, logoUrl: null },
    ] as never);
    prismaMock.building.findMany.mockResolvedValue([] as never);
    prismaMock.lot.findMany.mockResolvedValue([] as never);
    (prismaMock.lease.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([] as never);
    (prismaMock.invoice.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);
    prismaMock.loan.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const r = await getOwnerAnalytics();
    expect(r.success).toBe(true);
    expect(r.data?.grossYield).toBeNull();
    expect(r.data?.consolidatedLTV).toBeNull();
    expect(r.data?.occupancyRate).toBe(0);
    const soc = r.data?.societies[0];
    expect(soc?.totalDebt).toBe(0);
    expect(soc?.monthlyLoanPayment).toBe(0);
    expect(soc?.monthlyRentHT).toBe(0);
    expect(soc?.ltv).toBeNull();
  });

  it("prêt avec lender null et sans amortizationLines → || 'Autre' lignes 339/343, FALSE lignes 350-351", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI Test", legalForm: "SCI", city: "Lyon", logoUrl: null },
    ] as never);
    prismaMock.building.findMany.mockResolvedValue([] as never);
    prismaMock.lot.findMany.mockResolvedValue([] as never);
    (prismaMock.lease.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never);
    (prismaMock.invoice.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);
    prismaMock.loan.findMany.mockResolvedValue([
      { societyId: "soc-1", lender: null, amount: 100000, purchaseValue: null, amortizationLines: [] },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const r = await getOwnerAnalytics();
    expect(r.success).toBe(true);
    expect(r.data?.lenderSummaries).toHaveLength(1);
    expect(r.data?.lenderSummaries[0].lender).toBe("Autre");
    expect(r.data?.lenderSummaries[0].remainingBalance).toBe(100000);
    expect(r.data?.lenderSummaries[0].monthlyPayment).toBe(0);
  });

  it("filtre par proprietaireId dans getOwnerAnalytics → ligne 102 TRUE branch", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findMany.mockResolvedValue([] as never);
    const r = await getOwnerAnalytics("prop-xyz");
    expect(r.success).toBe(true);
    expect(prismaMock.society.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ proprietaireId: "prop-xyz" }) })
    );
  });

  it("coûts null, agrégats _sum null, locataires expirants → branches ?? lignes 243-265, 305-308", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    const in30Days = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI", legalForm: "SCI", city: "Paris", logoUrl: null },
    ] as never);
    prismaMock.building.findMany.mockResolvedValue([
      // L243 right (×5): all null costs; L244 right: additionalAcquisitions = null
      {
        societyId: "soc-1",
        acquisitionPrice: null, acquisitionFees: null, acquisitionTaxes: null,
        acquisitionOtherCosts: null, worksCost: null,
        additionalAcquisitions: null,
      },
      // L246 right (×4): additionalAcquisitions items with null fields
      {
        societyId: "soc-1",
        acquisitionPrice: 0, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: [
          { acquisitionPrice: null, acquisitionFees: null, acquisitionTaxes: null, otherCosts: null },
        ],
      },
    ] as never);
    prismaMock.lot.findMany.mockResolvedValue([] as never);
    // L263 right: monthRevAgg null; L264 right: overdueInvoices null
    (prismaMock.lease.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([] as never);
    (prismaMock.invoice.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([{ societyId: "soc-1", _sum: { totalTTC: null } }] as never)
      .mockResolvedValueOnce([{ societyId: "soc-1", _sum: { totalTTC: null } }] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);
    prismaMock.loan.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValueOnce([
      // L306 TRUE: PERSONNE_MORALE; L307 right: companyName = null → "—"
      {
        id: "lease-pm",
        endDate: in30Days,
        societyId: "soc-1",
        tenant: { entityType: "PERSONNE_MORALE", companyName: null, firstName: null, lastName: null },
        lot: { number: "1A", building: { name: "Imm" } },
      },
      // L308 right (×3): PERSONNE_PHYSIQUE null names → trim → || "—"
      {
        id: "lease-pp-null",
        endDate: in30Days,
        societyId: "soc-1",
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: null, lastName: null },
        lot: { number: "1B", building: { name: "Imm" } },
      },
      // L305 right: societyId pas dans socNameMap → "" ?? "" right branch
      {
        id: "lease-unknown",
        endDate: in30Days,
        societyId: "soc-unknown",
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "X", lastName: "Y" },
        lot: { number: "2A", building: { name: "Autre" } },
      },
    ] as never);
    prismaMock.lease.findMany.mockResolvedValueOnce([] as never); // loyers en vigueur : aucun bail
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const r = await getOwnerAnalytics();
    expect(r.success).toBe(true);
    expect(r.data?.expiringLeases[0].tenantName).toBe("—");
    expect(r.data?.expiringLeases[1].tenantName).toBe("—");
    expect(r.data?.expiringLeases[2].societyName).toBe("");
    expect(r.data?.societies[0].currentMonthRevenue).toBe(0);
    expect(r.data?.societies[0].overdueAmount).toBe(0);
    expect(r.data?.societies[0].monthlyRentHT).toBe(0);
  });

  it("bail expirant sans lot → '—' ligne 309 FALSE, amount null charge → ?? 0 ligne 380, prêt amount 0 → pctRepaid 0 ligne 358 FALSE", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    const in30Days = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI Test", legalForm: "SCI", city: "Lyon", logoUrl: null },
    ] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        societyId: "soc-1",
        acquisitionPrice: 100000, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: [],
      },
    ] as never);
    prismaMock.lot.findMany.mockResolvedValue([] as never);
    (prismaMock.lease.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never);
    (prismaMock.invoice.groupBy as unknown as GroupByMock)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);
    prismaMock.loan.findMany.mockResolvedValue([
      { societyId: "soc-1", lender: "BNP", amount: 0, purchaseValue: null, amortizationLines: [{ remainingBalance: 0, totalPayment: 0 }] },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-no-lot",
        endDate: in30Days,
        societyId: "soc-1",
        tenant: { firstName: "Jean", lastName: "Dupont", companyName: null, entityType: "PERSONNE_PHYSIQUE" },
        lot: null,
      },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([{ amount: null }] as never);

    const r = await getOwnerAnalytics();
    expect(r.success).toBe(true);
    expect(r.data?.expiringLeases[0].lotLabel).toBe("—");
    expect(r.data?.totalRecoverableCharges).toBe(0);
    expect(r.data?.lenderSummaries[0].pctRepaid).toBe(0);
  });
});

// ── getConsolidatedLeases — branches nom locataire (lignes 713-714) ──────────

describe("getConsolidatedLeases — branches nom locataire (lignes 713-714)", () => {
  it("PERSONNE_MORALE sans companyName → '—' (ligne 713 right branch)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-morale-null", status: "EN_COURS", leaseType: "COMMERCIAL", destination: null,
        startDate: new Date("2024-01-01"), endDate: null,
        currentRentHT: 500, paymentFrequency: "MENSUEL", indexType: null,
        tenant: { entityType: "PERSONNE_MORALE", companyName: null, firstName: null, lastName: null },
        lot: { number: "2B", building: { name: "Centre", postalCode: "75001", city: "Paris" } },
        rentRevisions: [],
        society: { id: "soc-1", name: "SCI" },
      },
    ] as never);

    const r = await getConsolidatedLeases();
    expect(r.success).toBe(true);
    expect(r.data![0].tenantName).toBe("—");
  });

  it("PERSONNE_PHYSIQUE noms null → '—' (ligne 714 right branches || et ??)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-physique-null", status: "EN_COURS", leaseType: "HABITATION", destination: null,
        startDate: new Date("2024-01-01"), endDate: null,
        currentRentHT: 600, paymentFrequency: "MENSUEL", indexType: null,
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: null, lastName: null },
        lot: { number: "1A", building: { name: "Résidence", postalCode: "69001", city: "Lyon" } },
        rentRevisions: [],
        society: { id: "soc-1", name: "SCI Lyon" },
      },
    ] as never);

    const r = await getConsolidatedLeases();
    expect(r.success).toBe(true);
    expect(r.data![0].tenantName).toBe("—");
  });
});

// ── updateOwnerProfile — champs optionnels absents (lignes 804-814) ──────────

describe("updateOwnerProfile — champs optionnels absents (lignes 804-814)", () => {
  it("met à jour avec seulement firstName/lastName — champs optionnels undefined (FALSE branches ?? et !== undefined)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);

    const result = await updateOwnerProfile({ firstName: "Alice", lastName: "Durand" });

    expect(result).toEqual({ success: true });
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          firstName: "Alice",
          lastName: "Durand",
          phone: null,
          birthDate: null,
          birthPlace: null,
        }),
      })
    );
    // emailCopyEnabled and emailCopyAddress should NOT be in the update data (undefined → {} spread)
    const callData = prismaMock.user.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(callData.emailCopyEnabled).toBeUndefined();
    expect(callData.emailCopyAddress).toBeUndefined();
  });

  it("emailCopyAddress vide après trim → null (ligne 814 right branch || null)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);

    await updateOwnerProfile({ firstName: "Alice", lastName: "Durand", emailCopyAddress: "   " });

    const callData = prismaMock.user.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(callData.emailCopyAddress).toBeNull();
  });
});

// ── getConsolidatedBuildings — branches lignes 643-646, 650 ─────────────────

describe("getConsolidatedBuildings — branches null fields (lignes 643-646, 650)", () => {
  it("additionalAcquisitions null → ?? [] (ligne 646 right branch)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        id: "b-null-add", name: "Null add", city: "Paris", buildingType: "COLLECTIF",
        totalArea: 100,
        acquisitionPrice: 50000, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: null,
        lots: [],
        propertyValuations: [],
        society: { id: "soc-1", name: "SCI" },
      },
    ] as never);

    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(true);
    expect(r.data![0].totalCost).toBe(50000);
  });

  it("champs coût null → ?? 0 (ligne 645 right branches)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        id: "b-null-costs", name: "Null costs", city: "Lyon", buildingType: "COLLECTIF",
        totalArea: 80,
        acquisitionPrice: null, acquisitionFees: null, acquisitionTaxes: null,
        acquisitionOtherCosts: null, worksCost: null,
        additionalAcquisitions: [],
        lots: [],
        propertyValuations: [],
        society: { id: "soc-1", name: "SCI" },
      },
    ] as never);

    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(true);
    expect(r.data![0].totalCost).toBe(0);
  });

  it("paymentFrequency hors FREQ_MULT → ?? 12 (ligne 643 right branch)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        id: "b-freq-null", name: "Freq inconnu", city: "Bordeaux", buildingType: "COLLECTIF",
        totalArea: 60,
        acquisitionPrice: 0, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: [],
        lots: [
          { id: "lot-1", status: "OCCUPE", area: 60, leases: [{ id: "bail-1", lotId: "lot-1", status: "EN_COURS", startDate: new Date(2020, 0, 1), currentRentHT: 500, paymentFrequency: "HEBDOMADAIRE" }] },
        ],
        propertyValuations: [],
        society: { id: "soc-1", name: "SCI" },
      },
    ] as never);

    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(true);
    // HEBDOMADAIRE not in FREQ_MULT → fallback 12 → annualRent = 500 * 12 = 6000
    expect(r.data![0].annualRent).toBe(6000);
  });

  it("lot avec area null quand totalArea null → ?? 0 (ligne 650 inner right branch)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        id: "b-null-area", name: "Area null", city: "Nantes", buildingType: "COLLECTIF",
        totalArea: null,
        acquisitionPrice: 0, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: [],
        lots: [{ status: "VACANT", area: null, leases: [] }],
        propertyValuations: [],
        society: { id: "soc-1", name: "SCI" },
      },
    ] as never);

    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(true);
    expect(r.data![0].totalArea).toBe(0);
  });

  it("additionalAcquisitions avec champs null → ?? 0 dans reduce (ligne 646 inner right branches)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        id: "b-null-items", name: "Null items", city: "Paris", buildingType: "COLLECTIF",
        totalArea: 100,
        acquisitionPrice: 0, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: [
          { acquisitionPrice: null, acquisitionFees: null, acquisitionTaxes: null, otherCosts: null },
        ],
        lots: [],
        propertyValuations: [],
        society: { id: "soc-1", name: "SCI" },
      },
    ] as never);

    const r = await getConsolidatedBuildings();
    expect(r.success).toBe(true);
    expect(r.data![0].totalCost).toBe(0);
  });
});

// ── claimSociety — FALSE branch ligne 453 + 465 ──────────────────────────────

describe("claimSociety — FALSE branch lignes 453 et 465", () => {
  it("rattache une société sans proprietaireId → ligne 453 FALSE + 465 FALSE", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: null, name: "SCI Sans Prop" } as never);

    const result = await claimSociety("society-free");

    expect(result).toEqual({ success: true });
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ownerId: "user-1" }),
      })
    );
    // Without proprietaireId, the update should NOT include proprietaireId
    const callData = prismaMock.society.updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(callData.proprietaireId).toBeUndefined();
  });
});

// ── getConsolidatedBuildings — avec proprietaireId (ligne 593 TRUE branch) ───

describe("getConsolidatedBuildings — avec proprietaireId (ligne 593 TRUE branch)", () => {
  it("filtre par proprietaireId quand fourni", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-prop" }] as never);
    prismaMock.building.findMany.mockResolvedValue([
      {
        id: "b-prop", name: "Imm Prop", city: "Paris", buildingType: "COLLECTIF",
        totalArea: 80,
        acquisitionPrice: 50000, acquisitionFees: 0, acquisitionTaxes: 0,
        acquisitionOtherCosts: 0, worksCost: 0,
        additionalAcquisitions: [],
        lots: [],
        propertyValuations: [],
        society: { id: "soc-prop", name: "SCI Prop" },
      },
    ] as never);

    const r = await getConsolidatedBuildings("prop-1");
    expect(r.success).toBe(true);
    // getOwnerSocietyIds is called with proprietaireId → uses WHERE proprietaireId filter
    expect(prismaMock.society.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ proprietaireId: "prop-1" }),
      })
    );
  });
});


describe("getOwnerAnalytics — revenus du mois (périmètre revenu, audit du 17/12/2026)", () => {
  it("A46 — brouillon, facture annulée, quittance et période future exclus, avoirs déduits (1 000 € et non 2 900 €)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI Test", legalForm: "SCI", city: "Lyon", logoUrl: null },
    ] as never);
    prismaMock.building.findMany.mockResolvedValue([] as never);
    prismaMock.lot.findMany.mockResolvedValue([] as never);
    (prismaMock.lease.groupBy as unknown as GroupByMock).mockResolvedValueOnce([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);
    prismaMock.loan.findMany.mockResolvedValue([] as never);
    const now = new Date();
    const thisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const inv = (over: Record<string, unknown>) => ({
      societyId: "soc-1", invoiceType: "APPEL_LOYER", status: "PAYE", totalTTC: 0, periodStart: thisMonth, issueDate: thisMonth, creditNoteFor: null, ...over,
    });
    prismaMock.invoice.findMany
      .mockResolvedValueOnce([
        inv({ totalTTC: 1000 }),
        inv({ totalTTC: 300, status: "BROUILLON" }),
        inv({ totalTTC: 400, status: "ANNULEE" }),
        inv({ totalTTC: 1200, status: "ENVOYEE", periodStart: nextMonth }),
        inv({ totalTTC: 1000, invoiceType: "QUITTANCE" }),
      ] as never)
      .mockResolvedValueOnce([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const r = await getOwnerAnalytics();

    expect(r.data?.societies[0].currentMonthRevenue).toBe(1000);
    expect(r.data?.totalMonthRevenue).toBe(1000);
    const where = prismaMock.invoice.findMany.mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.status).toEqual({ notIn: ["BROUILLON", "ANNULEE"] });
    expect(JSON.stringify(where)).toContain('"lte"');
  });
});

// ─── Audit du 15/12/2026 : A348 (périmètre du rendement) et A349 (bail à effet futur) ───

describe("getOwnerAnalytics — périmètre du rendement et bail futur (A348, A349)", () => {
  beforeEach(() => vi.clearAllMocks());

  const now = new Date();
  const thisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const future = new Date(now.getFullYear() + 1, 0, 1);
  const building = (id: string, acquisitionPrice: number | null) => ({
    id, societyId: "soc-1", acquisitionPrice, acquisitionFees: null, acquisitionTaxes: null,
    acquisitionOtherCosts: null, worksCost: null, additionalAcquisitions: [],
  });
  const revenue = (buildingId: string, totalTTC: number) => ({
    societyId: "soc-1", invoiceType: "APPEL_LOYER", status: "ENVOYEE", totalTTC, periodStart: thisMonth, issueDate: thisMonth,
    creditNoteFor: null, buildingId: null, lease: { lot: { buildingId } },
  });
  const futureLease = {
    id: "bail-futur", lotId: "lot-1", status: "EN_COURS", startDate: future, endDate: null, exitDate: null, deletedAt: null,
    leaseLots: [{ lotId: "lot-1" }], amendments: [], societyId: "soc-1", currentRentHT: 1000, paymentFrequency: "MENSUEL", rentRevisions: [],
  };

  function setup(buildings: unknown[], revenues: unknown[], lots: unknown[] = [], rentLeases: unknown[] = []) {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1", name: "SCI", legalForm: "SCI", city: "Lyon", logoUrl: null }] as never);
    prismaMock.building.findMany.mockResolvedValue(buildings as never);
    prismaMock.lot.findMany.mockResolvedValue(lots as never);
    (prismaMock.lease.groupBy as unknown as GroupByMock).mockResolvedValueOnce([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);
    prismaMock.loan.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValueOnce(revenues as never).mockResolvedValueOnce([] as never);
    prismaMock.lease.findMany.mockResolvedValueOnce([] as never).mockResolvedValueOnce(rentLeases as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
  }

  it("coût complet connu pour tous : revenus du mois × 12 / coût total", async () => {
    setup([building("A", 200000), building("B", 200000)], [revenue("A", 1000), revenue("B", 1000)]);
    const r = await getOwnerAnalytics();
    expect(r.data?.grossYield).toBe(6); // 24 000 / 400 000
    expect(r.data?.yieldCoverage).toEqual({ valuedBuildings: 2, totalBuildings: 2 });
  });

  it("coût du second immeuble inconnu : 6 % sur le seul immeuble connu, et non 12 %", async () => {
    setup([building("A", 200000), building("B", null)], [revenue("A", 1000), revenue("B", 1000)]);
    const r = await getOwnerAnalytics();
    expect(r.data?.grossYield).toBe(6); // 12 000 / 200 000
    expect(r.data?.yieldCoverage).toEqual({ valuedBuildings: 1, totalBuildings: 2 });
  });

  it("aucun coût connu : pas de rendement", async () => {
    setup([building("A", null)], [revenue("A", 1000)]);
    const r = await getOwnerAnalytics();
    expect(r.data?.grossYield).toBeNull();
  });

  it("bail qui n'a pas commencé : lot non occupé, aucun loyer consolidé", async () => {
    setup(
      [building("A", 200000)],
      [],
      [{ id: "lot-1", status: "OCCUPE", building: { societyId: "soc-1" }, leases: [], leaseLots: [], _count: { leases: 1, leaseLots: 1 } }],
      [futureLease],
    );
    const r = await getOwnerAnalytics();
    expect(r.data?.totalOccupied).toBe(0);
    expect(r.data?.occupancyRate).toBe(0);
    expect(r.data?.totalMonthlyRentHT).toBe(0);
  });
});

describe("getConsolidatedBuildings — bail qui n'a pas commencé (A349)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("un lot OCCUPE dont le bail commence plus tard n'est ni occupé ni loué aujourd'hui", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
    const future = new Date(new Date().getFullYear() + 1, 0, 1);
    const lease = { id: "bail-futur", lotId: "lot-1", status: "EN_COURS", startDate: future, currentRentHT: 1000, paymentFrequency: "MENSUEL" };
    prismaMock.building.findMany.mockResolvedValue([{
      id: "b-1", name: "Atlas", city: "Lyon", buildingType: "COLLECTIF", totalArea: 100,
      acquisitionPrice: 200000, acquisitionFees: null, acquisitionTaxes: null, acquisitionOtherCosts: null, worksCost: null,
      additionalAcquisitions: [],
      // La base ne renvoie que les baux qui occupent ; le mock en renvoie un futur pour vérifier le refiltrage.
      lots: [{ id: "lot-1", status: "OCCUPE", area: 100, leases: [lease], leaseLots: [], _count: { leases: 1, leaseLots: 1 } }],
      propertyValuations: [],
      society: { id: "soc-1", name: "SCI" },
    }] as never);
    const r = await getConsolidatedBuildings();
    expect(r.data![0].occupiedLots).toBe(0);
    expect(r.data![0].annualRent).toBe(0);
    expect(r.data![0].yieldRate).toBeNull();
  });
});

// ── claimSociety — abonnement du propriétaire (relecture R12, point 6) ───────

describe("claimSociety — quota de la formule du propriétaire", () => {
  it("refuse le rattachement s'il ferait perdre la couverture à une société déjà couverte, sans rien écrire", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: null, name: "SCI Ancienne" } as never);
    vi.mocked(computeClaimImpact).mockResolvedValueOnce({ allowed: false, covered: false, message: "Passez à la formule supérieure" });

    const result = await claimSociety("society-old");

    expect(result).toEqual({ success: false, error: "Passez à la formule supérieure" });
    expect(prismaMock.$executeRaw).toHaveBeenCalled(); // verrou de facturation du propriétaire
    expect(computeClaimImpact).toHaveBeenCalledWith("user-1", "society-old", prismaMock);
    expect(prismaMock.society.updateMany).not.toHaveBeenCalled();
  });

  it("aperçu avant validation : rattachement en lecture seule annoncé", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    vi.mocked(computeClaimImpact).mockResolvedValueOnce({ allowed: true, covered: false, message: "rattachée en lecture seule" });
    expect(await previewClaimSociety("society-new")).toEqual({
      success: true,
      data: { allowed: true, covered: false, message: "rattachée en lecture seule" },
    });
  });

  it("lecture seule non acceptée : rien n'est rattaché ; acceptée : rattachement avec sa date (« Toujours en dernier »)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: null, name: "SCI Nouvelle" } as never);
    vi.mocked(computeClaimImpact).mockResolvedValue({ allowed: true, covered: false, requiresAcceptance: true, warning: "readOnly", message: "« SCI Nouvelle » sera rattachée en lecture seule" });

    const refused = await claimSociety("society-new");
    expect(refused.success).toBe(false);
    expect(refused.error).toContain("cliquez de nouveau sur « Rattacher »");
    expect(prismaMock.society.updateMany).not.toHaveBeenCalled();

    const accepted = await claimSociety("society-new", undefined, { acceptedWarning: "readOnly" });
    expect(accepted).toEqual({ success: true });
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ownerId: "user-1", ownerAttachedAt: expect.any(Date) }),
    }));
  });

  it("couverte seulement jusqu'à la fin de la période (relecture R15, I1) : accord exigé ; fiche d'abonnement verrouillée (M1)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: null, name: "SCI X" } as never);
    vi.mocked(computeClaimImpact).mockResolvedValue({
      allowed: true,
      covered: true,
      requiresAcceptance: true,
      warning: "coveredUntil",
      message: "« SCI X » sera couverte jusqu'au 10/01/2027, puis en lecture seule",
    });

    const refused = await claimSociety("society-x");
    expect(refused.error).toContain("Rien n'a été rattaché : cliquez de nouveau sur « Rattacher »");
    expect(prismaMock.society.updateMany).not.toHaveBeenCalled();
    const sql = prismaMock.$executeRaw.mock.calls.map((c) => (c[0] as unknown as string[]).join("?"));
    expect(sql.some((q) => q.includes('FROM "Subscription"') && q.includes("FOR NO KEY UPDATE"))).toBe(true);

    expect(await claimSociety("society-x", undefined, { acceptedWarning: "coveredUntil" })).toEqual({ success: true });
  });

  it("accord périmé (relecture R19, scénario D) : « couverte jusqu'au … » accepté, lecture seule sous verrou : accord redemandé, rien n'est rattaché", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: null, name: "SCI X" } as never);
    // Sous le verrou, une création dans un autre onglet a pris la dernière place.
    vi.mocked(computeClaimImpact).mockResolvedValue({
      allowed: true,
      covered: false,
      requiresAcceptance: true,
      warning: "readOnly",
      message: "Votre formule Pro couvre 3 sociétés, toutes déjà utilisées : « SCI X » sera rattachée en lecture seule",
    });
    const result = await claimSociety("society-x", undefined, { acceptedWarning: "coveredUntil" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^La situation a changé depuis votre accord : .*lecture seule.*Rien n'a été rattaché : cliquez de nouveau sur « Rattacher » pour voir la nouvelle situation et décider\.$/);
    expect(result.error).not.toContain("Confirmez");
    expect(prismaMock.society.updateMany).not.toHaveBeenCalled();
  });

  it("onglet resté sur l'ancienne version (acceptReadOnly, relecture R20 m-7) : rechargement demandé, rien n'est rattaché", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: null, name: "SCI X" } as never);
    vi.mocked(computeClaimImpact).mockResolvedValue({ allowed: true, covered: false, requiresAcceptance: true, warning: "readOnly", message: "« SCI X » sera rattachée en lecture seule" });
    const result = await claimSociety("society-x", undefined, { acceptReadOnly: true });
    expect(result.success).toBe(false);
    expect(result.error).toContain("rechargez-la");
    expect(prismaMock.society.updateMany).not.toHaveBeenCalled();
  });

  it("fiche d'abonnement verrouillée plus de 5 s (55P03, relecture R17) : message clair, pas l'erreur Prisma brute", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: null, name: "SCI X" } as never);
    prismaMock.$executeRaw.mockImplementation(((query: TemplateStringsArray) => {
      if (query.join("?").includes("FOR NO KEY UPDATE")) {
        return Promise.reject(Object.assign(new Error("canceling statement due to lock timeout"), { code: "P2010", meta: { code: "55P03" } }));
      }
      return Promise.resolve(1);
    }) as never);
    expect(await claimSociety("society-x")).toEqual({ success: false, error: "Un changement d'abonnement est en cours, réessayez dans un instant." });
    expect(prismaMock.society.updateMany).not.toHaveBeenCalled();
  });

  it("changement d'abonnement en cours : rattachement refusé avec un message clair", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: null, name: "SCI Nouvelle" } as never);
    prismaMock.verificationToken.findFirst.mockResolvedValue({ identifier: "mygestia:owner-billing-change", token: "owner-billing-change:u#r", expires: new Date(Date.now() + 60_000) } as never);
    expect(await claimSociety("society-new")).toEqual({ success: false, error: "Un changement d'abonnement est en cours, réessayez dans un instant." });
  });

  it("aperçu refusé à un non-administrateur", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.userSociety.findUnique.mockResolvedValue({ role: "LECTURE" } as never);
    expect((await previewClaimSociety("society-new")).success).toBe(false);
  });
});
