import { beforeEach, describe, expect, it, vi } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";

import { buildLotRevenueBreakdown } from "./lot-revenue-breakdown";

const SOCIETY_ID = "society-1";
const LOT_ID = "lot-1";

function ownershipRow(over: Partial<{
  proprietaireId: string;
  type: "PLEINE_PROPRIETE" | "USUFRUIT" | "NUE_PROPRIETE";
  share: number;
  startDate: Date;
  endDate: Date | null;
  label: string;
}>) {
  const proprietaireId = over.proprietaireId ?? "p1";
  return {
    proprietaireId,
    type: over.type ?? "PLEINE_PROPRIETE",
    share: over.share ?? 1,
    startDate: over.startDate ?? new Date("2020-01-01"),
    endDate: over.endDate ?? null,
    isViager: false,
    usufruitierBirthDate: null,
    proprietaire: { id: proprietaireId, label: over.label ?? proprietaireId.toUpperCase() },
  };
}

function invoiceRow(over: Partial<{
  issueDate: Date;
  periodStart: Date | null;
  totalTTC: number;
  invoiceType: string;
  status: string;
  payments: Array<{ amount: number; paidAt: Date | null }>;
  creditNotes: Array<{ totalTTC: number; status: string; invoiceType: string; issueDate?: Date }>;
  creditNoteFor: { invoiceType: string; status: string } | null;
}>) {
  return {
    id: "inv-" + Math.random().toString(36).slice(2, 8),
    invoiceType: over.invoiceType ?? "APPEL_LOYER",
    status: over.status ?? "ENVOYEE",
    issueDate: over.issueDate ?? new Date("2026-02-01"),
    periodStart: over.periodStart ?? null,
    totalTTC: over.totalTTC ?? 1200,
    isThirdPartyManaged: false,
    expectedNetAmount: null,
    payments: over.payments ?? [],
    creditNotes: over.creditNotes ?? [],
    creditNoteFor: over.creditNoteFor ?? null,
  };
}

describe("buildLotRevenueBreakdown", () => {
  beforeEach(() => vi.clearAllMocks());

  it("alloue tout au plein propriétaire en PP simple", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice SCI" }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({
        issueDate: new Date("2026-02-01"),
        totalTTC: 1200,
        payments: [{ amount: 1200, paidAt: new Date("2026-02-10") }],
      }),
    ] as never);

    const result = await buildLotRevenueBreakdown(
      SOCIETY_ID,
      LOT_ID,
      new Date("2026-01-01"),
      new Date("2026-12-31"),
    );

    expect(result.isDismembered).toBe(false);
    expect(result.byBeneficiary).toHaveLength(1);
    expect(result.byBeneficiary[0].proprietaireLabel).toBe("Alice SCI");
    expect(result.byBeneficiary[0].role).toBe("PLEIN_PROPRIETAIRE");
    expect(result.byBeneficiary[0].encaisse).toBe(1200);
    expect(result.byBeneficiary[0].quittance).toBe(1200);
    expect(result.byBeneficiary[0].outstanding).toBe(0);
  });

  it("alloue 100 % à l'usufruitier en démembrement", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "bob", type: "USUFRUIT", label: "Bob" }),
      ownershipRow({ proprietaireId: "alice", type: "NUE_PROPRIETE", label: "Alice SCI" }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({
        issueDate: new Date("2026-02-01"),
        totalTTC: 1200,
        payments: [{ amount: 1200, paidAt: new Date("2026-02-10") }],
      }),
    ] as never);

    const result = await buildLotRevenueBreakdown(
      SOCIETY_ID,
      LOT_ID,
      new Date("2026-01-01"),
      new Date("2026-12-31"),
    );

    expect(result.isDismembered).toBe(true);
    expect(result.byBeneficiary).toHaveLength(1);
    expect(result.byBeneficiary[0].proprietaireLabel).toBe("Bob");
    expect(result.byBeneficiary[0].role).toBe("USUFRUITIER");
    expect(result.byBeneficiary[0].encaisse).toBe(1200);
  });

  it("respecte un changement de régime au cours de l'année", async () => {
    // PP Alice jusqu'au 1er juillet, puis démembrement → usufruit Bob
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({
        proprietaireId: "alice",
        type: "PLEINE_PROPRIETE",
        startDate: new Date("2020-01-01"),
        endDate: new Date("2026-07-01"),
        label: "Alice SCI",
      }),
      ownershipRow({
        proprietaireId: "bob",
        type: "USUFRUIT",
        startDate: new Date("2026-07-01"),
        label: "Bob",
      }),
      ownershipRow({
        proprietaireId: "alice",
        type: "NUE_PROPRIETE",
        startDate: new Date("2026-07-01"),
        label: "Alice SCI",
      }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({
        issueDate: new Date("2026-03-01"),
        totalTTC: 1200,
        payments: [{ amount: 1200, paidAt: new Date("2026-03-10") }],
      }),
      invoiceRow({
        issueDate: new Date("2026-09-01"),
        totalTTC: 1200,
        payments: [{ amount: 1200, paidAt: new Date("2026-09-10") }],
      }),
    ] as never);

    const result = await buildLotRevenueBreakdown(
      SOCIETY_ID,
      LOT_ID,
      new Date("2026-01-01"),
      new Date("2026-12-31"),
    );

    const alice = result.byBeneficiary.find((b) => b.proprietaireLabel === "Alice SCI");
    const bob = result.byBeneficiary.find((b) => b.proprietaireLabel === "Bob");

    expect(alice?.encaisse).toBe(1200); // paiement de mars (avant démembrement)
    expect(bob?.encaisse).toBe(1200); // paiement de septembre (après démembrement)
  });

  it("comptabilise l'outstanding sur les factures non soldées", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "bob", type: "USUFRUIT", label: "Bob" }),
      ownershipRow({ proprietaireId: "alice", type: "NUE_PROPRIETE", label: "Alice SCI" }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({
        issueDate: new Date("2026-02-01"),
        totalTTC: 1200,
        payments: [{ amount: 500, paidAt: new Date("2026-02-15") }],
      }),
    ] as never);

    const result = await buildLotRevenueBreakdown(
      SOCIETY_ID,
      LOT_ID,
      new Date("2026-01-01"),
      new Date("2026-12-31"),
    );

    const bob = result.byBeneficiary.find((b) => b.proprietaireLabel === "Bob");
    expect(bob?.encaisse).toBe(500);
    expect(bob?.outstanding).toBe(700);
    expect(bob?.quittance).toBe(1200);
  });

  it("ignore les paiements hors période", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice SCI" }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({
        issueDate: new Date("2026-01-01"),
        totalTTC: 1200,
        payments: [
          { amount: 600, paidAt: new Date("2026-06-01") },
          { amount: 600, paidAt: new Date("2027-01-01") }, // hors période
        ],
      }),
    ] as never);

    const result = await buildLotRevenueBreakdown(
      SOCIETY_ID,
      LOT_ID,
      new Date("2026-01-01"),
      new Date("2026-12-31"),
    );

    expect(result.byBeneficiary[0].encaisse).toBe(600);
  });

  it("indique l'absence de données propriétaire si le lot n'a aucune ownership", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);

    const result = await buildLotRevenueBreakdown(
      SOCIETY_ID,
      LOT_ID,
      new Date("2026-01-01"),
      new Date("2026-12-31"),
    );

    expect(result.hasOwnershipData).toBe(false);
    expect(result.byBeneficiary).toEqual([]);
    expect(result.totals).toEqual({ encaisse: 0, quittance: 0, outstanding: 0 });
  });

  it("A44 / A177 — quittancement des exercices antérieurs : 900 € en 2025 et 1 000 € en 2026 → 1 000 € pour 2026 (et non 1 900 €)", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice SCI" }),
    ] as never);
    // 900 € facturés en 2025 (soldés en 2025), 1 000 € en 2026.
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({
        issueDate: new Date("2025-06-01"),
        periodStart: new Date("2025-06-01"),
        totalTTC: 900,
        status: "PAYE",
        payments: [{ amount: 900, paidAt: new Date("2025-06-10") }],
      }),
      invoiceRow({
        issueDate: new Date("2026-03-01"),
        periodStart: new Date("2026-03-01"),
        totalTTC: 1000,
        status: "PAYE",
        payments: [{ amount: 1000, paidAt: new Date("2026-03-10") }],
      }),
    ] as never);

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, new Date("2026-01-01"), new Date("2026-12-31T23:59:59"));

    expect(result.totals.quittance).toBe(1000); // et non 1 900 €
    expect(result.totals.encaisse).toBe(1000);
    // Le filtre envoyé à la base borne aussi le quittancement par le bas.
    const where = prismaMock.invoice.findMany.mock.calls[0]![0]!.where!;
    expect(JSON.stringify(where)).toContain("2026-01-01");
  });

  it("A44 — une facture de décembre réglée en janvier compte en encaissement, pas en quittancement", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice SCI" }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({
        issueDate: new Date("2025-12-01"),
        periodStart: new Date("2025-12-01"),
        totalTTC: 800,
        status: "PAYE",
        payments: [{ amount: 800, paidAt: new Date("2026-01-05") }],
      }),
    ] as never);

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, new Date("2026-01-01"), new Date("2026-12-31T23:59:59"));

    expect(result.totals.quittance).toBe(0);
    expect(result.totals.encaisse).toBe(800);
  });

  it("A45 — le reste à percevoir déduit les avoirs émis (1 000 € − 800 € payés − 200 € d'avoir = 0 €)", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice SCI" }),
    ] as never);
    const facture = invoiceRow({
      issueDate: new Date("2026-04-01"),
      periodStart: new Date("2026-04-01"),
      totalTTC: 1000,
      status: "PARTIELLEMENT_PAYE",
      payments: [{ amount: 800, paidAt: new Date("2026-04-10") }],
      creditNotes: [{ totalTTC: -200, status: "VALIDEE", invoiceType: "AVOIR", issueDate: new Date("2026-03-15") }],
    });
    const avoir = invoiceRow({
      invoiceType: "AVOIR",
      status: "VALIDEE",
      issueDate: new Date("2026-04-20"),
      periodStart: new Date("2026-04-01"),
      totalTTC: -200,
      creditNoteFor: { invoiceType: "APPEL_LOYER", status: "PARTIELLEMENT_PAYE" },
    });
    prismaMock.invoice.findMany.mockResolvedValue([facture, avoir] as never);

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, new Date("2026-01-01"), new Date("2026-12-31T23:59:59"));

    expect(result.totals.outstanding).toBe(0); // et non 200 €
    expect(result.totals.quittance).toBe(800); // 1 000 € − 200 € d'avoir
    expect(result.totals.encaisse).toBe(800);
    // Les avoirs émis sont chargés avec chaque facture.
    const select = prismaMock.invoice.findMany.mock.calls[0]![0]!.select as Record<string, unknown>;
    expect(select.creditNotes).toBeDefined();
  });

  it("A45 / A179 — déduction des avoirs : facture de 1 000 € avec un avoir de 400 € → 600 € quittancés et 600 € restant dus", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice SCI" }),
    ] as never);
    const facture = invoiceRow({
      issueDate: new Date("2026-05-01"),
      periodStart: new Date("2026-05-01"),
      totalTTC: 1000,
      status: "ENVOYEE",
      payments: [],
      creditNotes: [{ totalTTC: -400, status: "VALIDEE", invoiceType: "AVOIR", issueDate: new Date("2026-05-15") }],
    });
    const avoir = invoiceRow({
      invoiceType: "AVOIR",
      status: "VALIDEE",
      issueDate: new Date("2026-05-15"),
      periodStart: new Date("2026-05-01"),
      totalTTC: -400,
      creditNoteFor: { invoiceType: "APPEL_LOYER", status: "ENVOYEE" },
    });
    prismaMock.invoice.findMany.mockResolvedValue([facture, avoir] as never);

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, new Date("2026-01-01"), new Date("2026-12-31T23:59:59"));

    expect(result.totals.quittance).toBe(600);
    expect(result.totals.outstanding).toBe(600); // et non 1 000 €
    expect(result.totals.encaisse).toBe(0);
  });

  it("le quittancement écarte brouillons, factures annulées et quittances", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice SCI" }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({ totalTTC: 1000, status: "PAYE", payments: [{ amount: 1000, paidAt: new Date("2026-02-05") }] }),
      invoiceRow({ totalTTC: 300, status: "BROUILLON" }),
      invoiceRow({ totalTTC: 400, status: "ANNULEE" }),
      invoiceRow({ totalTTC: 1000, invoiceType: "QUITTANCE", status: "PAYE" }),
    ] as never);

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, new Date("2026-01-01"), new Date("2026-12-31T23:59:59"));

    expect(result.totals.quittance).toBe(1000);
    expect(result.totals.encaisse).toBe(1000);
    expect(result.totals.outstanding).toBe(0);
  });
});

// ─── Audit Codex du 16/12/2026 : A180, A181, A182 ───

describe("buildLotRevenueBreakdown — droits de propriété (A180 à A182)", () => {
  beforeEach(() => vi.clearAllMocks());

  const FROM = new Date("2026-01-01T00:00:00");
  const TO = new Date("2026-12-31T23:59:59");

  it("A180 : usufruit temporaire expiré, nue-propriété seule → pleine propriété réunie au nu-propriétaire", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "usu", label: "Usufruitier", type: "USUFRUIT", startDate: new Date("2016-01-01"), endDate: new Date("2026-01-01") }),
      ownershipRow({ proprietaireId: "nu", label: "Nu-propriétaire", type: "NUE_PROPRIETE", startDate: new Date("2016-01-01") }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({ issueDate: new Date("2026-03-01"), totalTTC: 1000, status: "PAYE", payments: [{ amount: 1000, paidAt: new Date("2026-03-05") }] }),
    ] as never);

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, FROM, TO);

    expect(result.totals.encaisse).toBe(1000);
    expect(result.byBeneficiary).toEqual([
      expect.objectContaining({ proprietaireId: "nu", role: "PLEIN_PROPRIETAIRE", encaisse: 1000, quittance: 1000 }),
    ]);
    expect(result.isDismembered).toBe(false);
    expect(result.ownershipWarnings).toEqual([]);
    expect(result.consolidatedUsufruct).toBe(true);
  });

  it("A181 : quote-part de 40 % → ventilation suspendue avec avertissement, jamais 100 % attribués", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice", share: 0.4 }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({ issueDate: new Date("2026-03-01"), totalTTC: 1000, status: "PAYE", payments: [{ amount: 1000, paidAt: new Date("2026-03-05") }] }),
    ] as never);

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, FROM, TO);

    expect(result.byBeneficiary).toEqual([]);
    expect(result.ownershipWarnings).toEqual(["Droits incomplets : 40 % renseignés"]);
    expect(result.suspended).toEqual({ encaisse: 1000, quittance: 1000, outstanding: 0 });
    expect(result.totals.encaisse).toBe(1000);
  });

  it("A182 : trois propriétaires à un tiers chacun reçoivent exactement 12 000 € (4 000 € chacun)", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "a", label: "A", share: 1 / 3 }),
      ownershipRow({ proprietaireId: "b", label: "B", share: 1 / 3 }),
      ownershipRow({ proprietaireId: "c", label: "C", share: 1 / 3 }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue(
      Array.from({ length: 12 }, (_, m) =>
        invoiceRow({
          issueDate: new Date(2026, m, 1, 12),
          totalTTC: 1000,
          status: "PAYE",
          payments: [{ amount: 1000, paidAt: new Date(2026, m, 5, 12) }],
        }),
      ) as never,
    );

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, FROM, TO);

    const sum = result.byBeneficiary.reduce((s, l) => s + Math.round(l.encaisse * 100), 0);
    expect(sum).toBe(1_200_000);
    expect(result.totals.encaisse).toBe(12000);
    expect(result.byBeneficiary.map((l) => l.encaisse)).toEqual([4000, 4000, 4000]);
  });
});

// ─── Audit Codex du 16/12/2026, A178 : reste dû à la date d'arrêté ───

describe("buildLotRevenueBreakdown — reste dû au 31/12 (A178)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("une facture de 2026 réglée en 2027 reste due de 1 000 € au 31/12/2026", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice SCI" }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoiceRow({
        issueDate: new Date("2026-12-01T10:00:00Z"),
        totalTTC: 1000,
        status: "PAYE",
        payments: [{ amount: 1000, paidAt: new Date("2027-01-05T10:00:00Z") }],
      }),
    ] as never);

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, new Date("2026-01-01"), new Date("2026-12-31T23:59:59"));

    expect(result.totals.outstanding).toBe(1000);
    expect(result.totals.encaisse).toBe(0);
  });

  it("un règlement du 31/12 à 23 h 30 (Paris) est compté au 31/12, un avoir de janvier ne l'est pas", async () => {
    prismaMock.lotOwnership.findMany.mockResolvedValue([
      ownershipRow({ proprietaireId: "alice", label: "Alice SCI" }),
    ] as never);
    const facture = {
      ...invoiceRow({
        issueDate: new Date("2026-12-01T10:00:00Z"),
        totalTTC: 1000,
        status: "PAYE",
        // 31/12/2026 23:30 à Paris = 22:30 UTC.
        payments: [{ amount: 300, paidAt: new Date("2026-12-31T22:30:00Z") }],
      }),
      creditNotes: [{ totalTTC: -700, status: "VALIDEE", invoiceType: "AVOIR", issueDate: new Date("2027-01-10T10:00:00Z") }],
    };
    prismaMock.invoice.findMany.mockResolvedValue([facture] as never);

    const result = await buildLotRevenueBreakdown(SOCIETY_ID, LOT_ID, new Date("2026-01-01"), new Date("2026-12-31T23:59:59"));

    expect(result.totals.outstanding).toBe(700);
  });
});
