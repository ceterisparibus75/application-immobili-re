import { describe, it, expect, vi } from "vitest";

const { mockCreateSignedUrl } = vi.hoisted(() => ({
  mockCreateSignedUrl: vi.fn().mockResolvedValue({ data: null }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    storage: { from: vi.fn(() => ({ createSignedUrl: mockCreateSignedUrl })) },
  })),
}));
vi.mock("@/lib/encryption", () => ({
  encrypt: vi.fn((v: string) => `enc:${v}`),
  decrypt: vi.fn((v: string) => v.replace(/^enc:/, "")),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { prismaMock } from "@/test/mocks/prisma";

import {
  computeLines,
  computePeriodDates,
  computeIssueDueDate,
  computeRentForPeriod,
  computeManagementFee,
  getNextInvoiceNumber,
  buildRevisionProrataLines,
  computeInvoicePreview,
  computeRentInvoiceDraft,
} from "./invoice-shared";

// ── computeLines ───────────────────────────────────────────────

describe("computeLines", () => {
  it("calcule les totaux HT, TVA et TTC de chaque ligne", () => {
    const lines = computeLines([
      { label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 },
      { label: "Charges", quantity: 1, unitPrice: 100, vatRate: 20 },
    ]);
    expect(lines[0]).toMatchObject({ totalHT: 800, totalVAT: 0, totalTTC: 800 });
    expect(lines[1]).toMatchObject({ totalHT: 100, totalVAT: 20, totalTTC: 120 });
  });

  it("préserve les propriétés d'origine", () => {
    const [line] = computeLines([{ label: "Test", quantity: 2, unitPrice: 50, vatRate: 10 }]);
    expect(line.label).toBe("Test");
    expect(line.quantity).toBe(2);
    expect(line.unitPrice).toBe(50);
    expect(line.vatRate).toBe(10);
    expect(line.totalHT).toBe(100);
    expect(line.totalVAT).toBe(10);
    expect(line.totalTTC).toBe(110);
  });

  it("retourne un tableau vide si l'entrée est vide", () => {
    expect(computeLines([])).toHaveLength(0);
  });
});

// ── computePeriodDates ─────────────────────────────────────────

describe("computePeriodDates", () => {
  it("calcule les dates pour MENSUEL", () => {
    const { periodStart, periodEnd } = computePeriodDates("2025-03", "MENSUEL");
    expect(periodStart).toEqual(new Date(2025, 2, 1)); // 1er mars
    expect(periodEnd).toEqual(new Date(2025, 3, 0));  // 31 mars
  });

  it("calcule les dates pour TRIMESTRIEL (Q1)", () => {
    const { periodStart, periodEnd } = computePeriodDates("2025-02", "TRIMESTRIEL");
    expect(periodStart).toEqual(new Date(2025, 0, 1)); // 1er janvier
    expect(periodEnd).toEqual(new Date(2025, 3, 0));  // 31 mars
  });

  it("calcule les dates pour TRIMESTRIEL (Q3)", () => {
    const { periodStart, periodEnd } = computePeriodDates("2025-08", "TRIMESTRIEL");
    expect(periodStart).toEqual(new Date(2025, 6, 1)); // 1er juillet
    expect(periodEnd).toEqual(new Date(2025, 9, 0));  // 30 septembre
  });

  it("calcule les dates pour SEMESTRIEL (S1)", () => {
    const { periodStart, periodEnd } = computePeriodDates("2025-04", "SEMESTRIEL");
    expect(periodStart).toEqual(new Date(2025, 0, 1)); // 1er janvier
    expect(periodEnd).toEqual(new Date(2025, 6, 0));  // 30 juin
  });

  it("calcule les dates pour ANNUEL", () => {
    const { periodStart, periodEnd } = computePeriodDates("2025-06", "ANNUEL");
    expect(periodStart).toEqual(new Date(2025, 0, 1)); // 1er janvier
    expect(periodEnd).toEqual(new Date(2025, 12, 0)); // 31 décembre
  });
});

// ── computeIssueDueDate ────────────────────────────────────────

describe("computeIssueDueDate", () => {
  it("pour A_ECHOIR : l'échéance est le début de période", () => {
    const periodStart = new Date(2025, 0, 1);
    const periodEnd = new Date(2025, 0, 31);
    const { dueDate } = computeIssueDueDate(periodStart, periodEnd, "A_ECHOIR");
    expect(dueDate).toEqual(periodStart);
  });

  it("pour ECHU : l'échéance est le lendemain de la fin de période", () => {
    const periodStart = new Date(2025, 0, 1);
    const periodEnd = new Date(2025, 0, 31);
    const { dueDate } = computeIssueDueDate(periodStart, periodEnd, "ECHU");
    expect(dueDate.getDate()).toBe(1); // 1er février
    expect(dueDate.getMonth()).toBe(1);
  });

  it("la date d'émission est proche de maintenant", () => {
    const before = new Date();
    const { issueDate } = computeIssueDueDate(new Date(), new Date(), "A_ECHOIR");
    const after = new Date();
    expect(issueDate.getTime()).toBeGreaterThanOrEqual(before.getTime() - 100);
    expect(issueDate.getTime()).toBeLessThanOrEqual(after.getTime() + 100);
  });
});

// ── computeRentForPeriod ───────────────────────────────────────

describe("computeRentForPeriod", () => {
  const PAST_START = new Date(2020, 0, 1); // bail démarré en 2020

  it("retourne le loyer courant sans franchise ni palier", () => {
    const rent = computeRentForPeriod(PAST_START, 800, null, 0);
    expect(rent).toBe(800);
  });

  it("retourne 0 si la période est dans la franchise (mois entiers)", () => {
    // bail qui a commencé ce mois-ci
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const rent = computeRentForPeriod(start, 800, null, 1);
    expect(rent).toBe(0);
  });

  it("applique le palier de loyer correspondant à la date actuelle", () => {
    const step = {
      startDate: new Date(2020, 0, 1),
      endDate: null,
      rentHT: 950,
    };
    const rent = computeRentForPeriod(PAST_START, 800, null, 0, [step]);
    expect(rent).toBe(950);
  });

  it("applique le loyer progressif pour le bon mois", () => {
    const now = new Date();
    const start = new Date(now.getFullYear() - 1, now.getMonth(), 1);
    // Le bail a ~12 mois → la 2e période progressive s'applique
    const progressive = [
      { months: 6, rentHT: 600 },
      { months: 12, rentHT: 750 },
    ];
    const rent = computeRentForPeriod(start, 800, progressive, 0);
    // 12 mois depuis start → on est dans la 2e plage (600+750=1350 → mois < 18)
    expect(rent).toBe(750);
  });

  it("applique le palier correspondant à la période facturée, pas à la date du jour", () => {
    const rent = computeRentForPeriod(
      new Date("2024-01-01"),
      800,
      null,
      0,
      [
        { startDate: new Date("2024-01-01"), endDate: new Date("2024-12-31"), rentHT: 900 },
        { startDate: new Date("2025-01-01"), endDate: null, rentHT: 1000 },
      ],
      null,
      new Date("2024-06-01")
    );

    expect(rent).toBe(900);
  });
});

// ── computeManagementFee ───────────────────────────────────────

describe("computeManagementFee", () => {
  it("retourne 0 si pas de frais configurés", () => {
    const result = computeManagementFee(
      { managementFeeType: null, managementFeeValue: null, managementFeeBasis: null, managementFeeVatRate: null },
      800, 100, 1080
    );
    expect(result).toEqual({ feeHT: 0, feeVAT: 0, feeTTC: 0 });
  });

  it("calcule un forfait fixe", () => {
    const result = computeManagementFee(
      { managementFeeType: "FORFAIT", managementFeeValue: 50, managementFeeBasis: null, managementFeeVatRate: 20 },
      800, 100, 1080
    );
    expect(result.feeHT).toBe(50);
    expect(result.feeVAT).toBe(10);
    expect(result.feeTTC).toBe(60);
  });

  it("calcule un pourcentage sur le loyer HT", () => {
    const result = computeManagementFee(
      { managementFeeType: "POURCENTAGE", managementFeeValue: 10, managementFeeBasis: "LOYER_HT", managementFeeVatRate: 20 },
      800, 100, 1080
    );
    expect(result.feeHT).toBe(80); // 10% de 800
    expect(result.feeVAT).toBe(16);
    expect(result.feeTTC).toBe(96);
  });

  it("calcule un pourcentage sur loyer + charges HT", () => {
    const result = computeManagementFee(
      { managementFeeType: "POURCENTAGE", managementFeeValue: 10, managementFeeBasis: "LOYER_CHARGES_HT", managementFeeVatRate: 20 },
      800, 100, 1080
    );
    expect(result.feeHT).toBe(90); // 10% de (800+100)
  });

  it("calcule un pourcentage sur le TTC", () => {
    const result = computeManagementFee(
      { managementFeeType: "POURCENTAGE", managementFeeValue: 10, managementFeeBasis: "TTC", managementFeeVatRate: 20 },
      800, 100, 1080
    );
    expect(result.feeHT).toBe(108); // 10% de 1080
  });

  it("utilise 20% comme taux de TVA par défaut", () => {
    const result = computeManagementFee(
      { managementFeeType: "FORFAIT", managementFeeValue: 100, managementFeeBasis: null, managementFeeVatRate: null },
      0, 0, 0
    );
    expect(result.feeVAT).toBe(20);
  });
});

// ── getNextInvoiceNumber ───────────────────────────────────────────

describe("getNextInvoiceNumber", () => {
  const currentYear = new Date().getFullYear();

  it("génère un numéro avec le préfixe et l'année courante", async () => {
    // Attribution atomique via $queryRaw (INSERT … ON CONFLICT DO UPDATE …
    // RETURNING, table InvoiceNumberSequence). On mocke la réponse directe.
    prismaMock.$queryRaw.mockResolvedValue([
      { lastValue: 5, invoicePrefix: "FAC" },
    ] as never);

    const num = await getNextInvoiceNumber("society-1", prismaMock as never);
    expect(num).toBe(`FAC-${currentYear}-0005`);
  });

  it("repart à 1 si l'année a changé", async () => {
    prismaMock.$queryRaw.mockResolvedValue([
      { lastValue: 1, invoicePrefix: "INV" },
    ] as never);

    const num = await getNextInvoiceNumber("society-1", prismaMock as never);
    expect(num).toBe(`INV-${currentYear}-0001`);
  });

  it("utilise le préfixe FAC si aucun préfixe défini", async () => {
    prismaMock.$queryRaw.mockResolvedValue([
      { lastValue: 1, invoicePrefix: null },
    ] as never);

    const num = await getNextInvoiceNumber("society-1", prismaMock as never);
    expect(num).toBe(`FAC-${currentYear}-0001`);
  });
});

// ── buildRevisionProrataLines ─────────────────────────────────────

describe("buildRevisionProrataLines", () => {
  const LEASE_ID = "clh3x2z4k0000qh8g7z1y2v3t";
  const periodStart = new Date("2025-01-01");
  const periodEnd = new Date("2025-01-31");

  it("retourne null si aucune révision dans la période", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    const r = await buildRevisionProrataLines(LEASE_ID, periodStart, periodEnd, 0, "Lot A", "janvier 2025");
    expect(r).toBeNull();
  });

  it("retourne 2 lignes proratisées si révision dans la période", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue({
      effectiveDate: new Date("2025-01-15"),
      previousRentHT: 800,
      newRentHT: 900,
    } as never);

    const r = await buildRevisionProrataLines(LEASE_ID, periodStart, periodEnd, 0, "Lot A", "janvier 2025");
    expect(r).not.toBeNull();
    expect(r?.lines).toHaveLength(2);
    expect(r?.lines[0].label).toContain("avant révision");
    expect(r?.lines[1].label).toContain("révisé au");
    expect(r?.rentHT).toBeGreaterThan(0);
  });

  it("applique la TVA sur les montants proratisés", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue({
      effectiveDate: new Date("2025-01-16"),
      previousRentHT: 1000,
      newRentHT: 1200,
    } as never);

    const r = await buildRevisionProrataLines(LEASE_ID, periodStart, periodEnd, 20, "Lot B", "janvier 2025");
    expect(r).not.toBeNull();
    // Vérifier que la TVA est appliquée (vatRate = 20%)
    const line1 = r?.lines[0];
    expect(line1?.totalVAT).toBeGreaterThan(0);
    expect(line1?.totalTTC).toBeCloseTo((line1?.totalHT ?? 0) * 1.2, 2);
  });
});

// ── computeInvoicePreview ──────────────────────────────────────────────────────

const PREVIEW_LEASE_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const SOCIETY_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const TENANT_ID = "clh3x2z4k0002qh8g7z1y2v3v";

function makeLease(overrides = {}) {
  return {
    id: PREVIEW_LEASE_ID,
    tenantId: TENANT_ID,
    startDate: new Date("2024-01-01"),
    paymentFrequency: "MENSUEL",
    billingTerm: "A_ECHOIR",
    currentRentHT: 800,
    vatApplicable: false,
    vatRate: 0,
    rentFreeMonths: 0,
    progressiveRent: null,
    rentSteps: [],
    chargeProvisions: [],
    tenant: {
      entityType: "PERSONNE_PHYSIQUE",
      companyName: null,
      firstName: "Jean",
      lastName: "Dupont",
      personalAddress: "1 rue de la Paix, 75001 Paris",
      companyAddress: null,
      email: "jean@example.com",
      billingEmail: null,
      phone: null,
    },
    lot: {
      number: "A101",
      building: { name: "Immeuble Test", addressLine1: "1 rue Test", postalCode: "75001", city: "Paris", country: "France" },
    },
    ...overrides,
  };
}

function makeSociety(overrides = {}) {
  return {
    name: "SCI Test",
    logoUrl: null,
    siret: "12345678901234",
    vatNumber: null,
    vatRegime: "FRANCHISE",
    addressLine1: "1 rue Test",
    addressLine2: null,
    postalCode: "75001",
    city: "Paris",
    legalMentions: null,
    bankName: null,
    signatoryName: null,
    ibanEncrypted: null,
    bicEncrypted: null,
    phone: null,
    legalForm: "SCI",
    shareCapital: null,
    email: "contact@sci-test.fr",
    ...overrides,
  };
}

describe("computeInvoicePreview", () => {
  it("retourne null si le bail est introuvable", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(null);
    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).toBeNull();
  });

  it("retourne un aperçu complet avec loyer simple", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never); // pas d'impayés
    prismaMock.rentRevision.findFirst.mockResolvedValue(null); // pas de révision
    prismaMock.invoice.findFirst.mockResolvedValue(null); // pas de doublon

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.lines).toHaveLength(1);
    expect(result?.lines[0].label).toContain("Loyer");
    expect(result?.lines[0].totalHT).toBe(800);
    expect(result?.totalHT).toBe(800);
    expect(result?.previousBalance).toBe(0);
    expect(result?.alreadyExists).toBe(false);
  });

  it("révision validée en avance : la période antérieure à l'effet reste à l'ancien loyer", async () => {
    // Révision effet 01/04/2025, validée avant : currentRentHT déjà à 850
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      currentRentHT: 850,
      rentRevisions: [{ effectiveDate: new Date(2025, 3, 1), previousRentHT: 800, newRentHT: 850 }],
    }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const march = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(march?.totalHT).toBe(800);
    const april = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-04");
    expect(april?.totalHT).toBe(850);
  });

  it("calcule le solde précédent depuis les factures impayées", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { totalTTC: 1000, payments: [{ amount: 400 }] }, // solde = 600
    ] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result?.previousBalance).toBe(600);
  });

  it("marque alreadyExists=true si une facture existe déjà pour la période", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue({ id: "existing-invoice" } as never);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result?.alreadyExists).toBe(true);
  });

  it("inclut les provisions de charges dans les lignes", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      chargeProvisions: [{ monthlyAmount: 100, vatRate: 0, label: "Charges locatives" }],
    }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result?.lines).toHaveLength(2);
    // Label aligné sur generateBatchInvoices : "<charge> — <période>"
    expect(result?.lines[1].label).toBe("Charges locatives — mars 2025");
    expect(result?.lines[1].totalHT).toBe(100);
  });

  it("applique le prorata si le bail commence en milieu de mois (ligne 445)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      startDate: new Date("2025-03-15"),
    }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.lines[0].label).toContain("prorata");
    expect(result?.lines[0].totalHT).toBeLessThan(800);
  });

  it("applique la franchise partielle si rentFreeMonths est fractionnaire (lignes 451-461)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      startDate: new Date("2024-01-01"),
      rentFreeMonths: 0.5,
    }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2024-01");
    expect(result).not.toBeNull();
    expect(result?.lines[0].label).toContain("franchise");
    expect(result?.lines[0].totalHT).toBeLessThan(800);
  });

  it("utilise les lignes de révision proratisées si une révision est active (ligne 484)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue({
      effectiveDate: new Date("2025-03-15"),
      previousRentHT: 800,
      newRentHT: 850,
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.lines).toHaveLength(2);
    expect(result?.lines[0].label).toContain("avant révision");
    expect(result?.lines[1].label).toContain("révisé");
  });

  it("résout le logo via Supabase si logoUrl est un chemin relatif (lignes 381-402)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety({ logoUrl: "logos/society.png" }) as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
  });

  it("résout le logo via Supabase et stocke l'URL signée (ligne 403)", async () => {
    const prevSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    try {
      mockCreateSignedUrl.mockResolvedValueOnce({ data: { signedUrl: "https://cdn.example.com/logo.png" } });
      prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
      prismaMock.society.findUnique.mockResolvedValue(
        makeSociety({ logoUrl: "https://supabase.example.com/storage/v1/object/public/logos/society.png" }) as never,
      );
      prismaMock.invoice.findMany.mockResolvedValue([] as never);
      prismaMock.rentRevision.findFirst.mockResolvedValue(null);
      prismaMock.invoice.findFirst.mockResolvedValue(null);

      const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
      expect(result).not.toBeNull();
      expect(result?.logoResolvedUrl).toBe("https://cdn.example.com/logo.png");
    } finally {
      if (prevSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevSupabaseUrl;
      if (prevSupabaseKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSupabaseKey;
    }
  });

  it("ne renvoie au navigateur que l'IBAN masqué (revue de sécurité du 20/12/2026)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    prismaMock.society.findUnique.mockResolvedValue(
      makeSociety({ ibanEncrypted: "enc:FR7612345678901234567890189", bicEncrypted: "enc:BNPAFRPP" }) as never,
    );
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.iban).toBe("FR76 •••• 0189");
    expect(result?.bic).toBeNull();
    expect(result?.societyId).toBe(SOCIETY_ID);
    expect(result?.pdfData.society?.iban).toBeNull();
    expect(result?.pdfData.society?.bic).toBeNull();
    expect(JSON.stringify(result)).not.toContain("FR7612345678901234567890189");
    expect(JSON.stringify(result)).not.toContain("BNPAFRPP");
  });
});

describe("buildRevisionProrataLines — retourne null si daysBefore=0 (ligne 276)", () => {
  it("retourne null si l'effectiveDate coïncide avec periodStart (daysBefore=0)", async () => {
    const periodStart = new Date("2025-01-01");
    const periodEnd = new Date("2025-01-31");
    prismaMock.rentRevision.findFirst.mockResolvedValue({
      effectiveDate: new Date("2025-01-01"),
      previousRentHT: 800,
      newRentHT: 900,
    } as never);
    const r = await buildRevisionProrataLines("clease01234", periodStart, periodEnd, 0, "Lot A", "janvier 2025");
    expect(r).toBeNull();
  });
});

// ── computeRentForPeriod — branches step.endDate ──────────────────────

describe("computeRentForPeriod — paliers avec endDate (B8/B9/B10)", () => {
  const PAST_START = new Date(2020, 0, 1);

  it("applique le palier dont endDate est dans le futur (B8 arm0 — endDate non null)", () => {
    const futureEnd = new Date();
    futureEnd.setFullYear(futureEnd.getFullYear() + 1);
    const step = { startDate: new Date(2020, 0, 1), endDate: futureEnd, rentHT: 950 };
    const rent = computeRentForPeriod(PAST_START, 800, null, 0, [step]);
    expect(rent).toBe(950);
  });

  it("ignore un palier expiré et retourne le loyer courant (B8 arm0 + B9 arm1 + B10 arm2)", () => {
    const expiredEnd = new Date(2021, 5, 30); // expiré en juin 2021
    const step = { startDate: new Date(2020, 0, 1), endDate: expiredEnd, rentHT: 950 };
    const rent = computeRentForPeriod(PAST_START, 800, null, 0, [step]);
    expect(rent).toBe(800);
  });
});

// ── computeInvoicePreview — branches supplémentaires ─────────────────

describe("computeInvoicePreview — branches non couvertes", () => {
  it("logo http sans pattern Supabase → storagePath null (B28 arm1 + B29 arm1)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    prismaMock.society.findUnique.mockResolvedValue(
      makeSociety({ logoUrl: "https://cdn.example.com/logo.png" }) as never,
    );
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.logoResolvedUrl).toBeNull();
  });

  it("rentFreeMonths null → ?? 0 arm droit (B33 arm1 + B37 arm1)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({ rentFreeMonths: null }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.lines[0].totalHT).toBe(800);
  });

  it("franchise fractionnaire sur période ultérieure → B40 arm1 (condition FALSE)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(
      makeLease({ startDate: new Date("2024-01-01"), rentFreeMonths: 0.5 }) as never,
    );
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    // Période 2024-02 : monthsSinceLease=1 ≠ Math.floor(0.5)=0 → B40 arm1
    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2024-02");
    expect(result).not.toBeNull();
    expect(result?.lines[0].label).not.toContain("franchise");
  });

  it("vatApplicable=true + fréquence inconnue → B41 arm0 + B42 arm1", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(
      makeLease({ vatApplicable: true, vatRate: 20, paymentFrequency: "HEBDOMADAIRE" }) as never,
    );
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.lines[0].totalVAT).toBeGreaterThan(0);
  });

  it("lot null → 'Lot non précisé' + lotNumber='' (B43 arm1 + B44 arm1)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({ lot: null }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.lotLabel).toBe("Lot non précisé");
    expect(result?.lotNumber).toBe("");
  });

  it("PERSONNE_MORALE avec companyName et companyAddress (B45/B46 arm0 + B51/B52 arm0)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      tenant: {
        entityType: "PERSONNE_MORALE",
        companyName: "SCI Dupont",
        companyAddress: "5 rue de la SCI, 75002 Paris",
        firstName: null,
        lastName: null,
        personalAddress: null,
        email: "contact@sci.fr",
        billingEmail: null,
        phone: null,
      },
    }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result?.tenantName).toBe("SCI Dupont");
    expect(result?.tenantAddress).toBe("5 rue de la SCI, 75002 Paris");
  });

  it("PERSONNE_MORALE sans companyName ni companyAddress → '—' + null (B46 arm1 + B52 arm1)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      tenant: {
        entityType: "PERSONNE_MORALE",
        companyName: null,
        companyAddress: null,
        firstName: null,
        lastName: null,
        personalAddress: null,
        email: "contact@sci.fr",
        billingEmail: null,
        phone: null,
      },
    }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result?.tenantName).toBe("—");
    expect(result?.tenantAddress).toBeNull();
  });

  it("PERSONNE_PHYSIQUE sans nom ni prénom ni adresse ni email (B47/B48/B49 + B53 arm1 + B55 arm2)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      tenant: {
        entityType: "PERSONNE_PHYSIQUE",
        companyName: null,
        firstName: null,
        lastName: null,
        personalAddress: null,
        companyAddress: null,
        email: null,
        billingEmail: null,
        phone: null,
      },
    }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result?.tenantName).toBe("—");
    expect(result?.tenantAddress).toBeNull();
    expect(result?.tenantEmail).toBeNull();
  });

  it("society null → societyClean null (B54 arm1)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    prismaMock.society.findUnique.mockResolvedValue(null as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.society).toBeNull();
  });

  it("lease.id vide → previousBalance=0 sans requête Prisma (B32 arm1 L409)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({ id: "" }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result).not.toBeNull();
    expect(result?.previousBalance).toBe(0);
  });
});

// ── B6 : prorata d'entrée / de sortie (loyer ET provisions) ────────────────────

describe("computeInvoicePreview — prorata d'occupation toutes périodicités", () => {
  function mockCommon() {
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
  }

  it("trimestriel 3 000 € entré le 15/02/2026 : T1 = 1 500 € de loyer et 150 € de provisions", async () => {
    // T1 = 90 j., occupé 45 j. : 3 000 × 45/90 = 1 500 ; provision 100 × 3 × 45/90 = 150
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      startDate: new Date(2026, 1, 15),
      endDate: new Date(2035, 1, 14),
      paymentFrequency: "TRIMESTRIEL",
      currentRentHT: 3000,
      chargeProvisions: [{ monthlyAmount: 100, vatRate: 0, label: "Provision sur charges" }],
    }) as never);
    mockCommon();

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2026-01");
    expect(result?.lines[0]?.totalHT).toBe(1500);
    expect(result?.lines[0]?.label).toContain("(prorata 45/90 j.)");
    expect(result?.lines[1]?.totalHT).toBe(150);
    expect(result?.totalHT).toBe(1650);
  });

  it("mensuel entré le 15/03/2025 : loyer et provision au prorata 17/31", async () => {
    // 800 × 17/31 = 438,71 ; 100 × 17/31 = 54,84
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      startDate: new Date(2025, 2, 15),
      chargeProvisions: [{ monthlyAmount: 100, vatRate: 0, label: "Charges locatives" }],
    }) as never);
    mockCommon();

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2025-03");
    expect(result?.lines[0]?.totalHT).toBe(438.71);
    expect(result?.lines[1]?.totalHT).toBe(54.84);
  });

  it("annuel 12 000 € entré le 01/07/2026 : 184/365 j.", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      startDate: new Date(2026, 6, 1),
      paymentFrequency: "ANNUEL",
      currentRentHT: 12000,
      chargeProvisions: [{ monthlyAmount: 50, vatRate: 0, label: "Provision sur charges" }],
    }) as never);
    mockCommon();

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2026-01");
    expect(result?.lines[0]?.totalHT).toBe(6049.32);
    expect(result?.lines[1]?.totalHT).toBe(302.47);
  });

  it("sortie effective en cours de trimestre : loyer et provisions arrêtés à la sortie", async () => {
    // T2 2026 = 91 j., sortie le 15/05 → 45 j. : 3 000 × 45/91 = 1 483,52 ; 300 × 45/91 = 148,35
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      paymentFrequency: "TRIMESTRIEL",
      currentRentHT: 3000,
      exitDate: new Date(2026, 4, 15),
      chargeProvisions: [{ monthlyAmount: 100, vatRate: 0, label: "Provision sur charges" }],
    }) as never);
    mockCommon();

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2026-04");
    expect(result?.lines[0]?.totalHT).toBe(1483.52);
    expect(result?.lines[1]?.totalHT).toBe(148.35);
  });
});

describe("computeRentInvoiceDraft — prorata d'occupation", () => {
  it("brouillon mensuel d'avril avec sortie le 10/04 : 10/30 j. sur loyer et provisions", async () => {
    // 800 × 10/30 = 266,67 ; 90 × 10/30 = 30
    prismaMock.lease.findFirst.mockResolvedValue({
      ...makeLease({ exitDate: new Date(2026, 3, 10) }),
      chargeProvisions: [{ monthlyAmount: 90, vatRate: 0, label: "Provision sur charges" }],
      isThirdPartyManaged: false,
    } as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);

    const draft = await computeRentInvoiceDraft(SOCIETY_ID, PREVIEW_LEASE_ID, new Date(2026, 3, 1));
    expect(draft?.invoiceLines[0]?.totalHT).toBe(266.67);
    expect(draft?.invoiceLines[1]?.totalHT).toBe(30);
    expect(draft?.totalHT).toBe(296.67);
  });
});

describe("computeInvoicePreview — échéance de la 1ʳᵉ période partielle (décision du 16/12/2026)", () => {
  it("bail trimestriel à échoir débutant le 01/02/2026 : aperçu de janvier-mars exigible le 01/02", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({
      startDate: new Date(2026, 1, 1),
      paymentFrequency: "TRIMESTRIEL",
      currentRentHT: 3000,
    }) as never);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await computeInvoicePreview(SOCIETY_ID, PREVIEW_LEASE_ID, "2026-01");
    expect(result?.dueDate).toBe(new Date(2026, 1, 1).toISOString());
    // 59 jours sur 90 : 1 966,67 € HT, même règle que la tâche quotidienne.
    expect(result?.totalHT).toBe(1966.67);
  });
});
