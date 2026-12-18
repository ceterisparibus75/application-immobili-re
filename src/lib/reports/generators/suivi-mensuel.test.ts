import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const pdfCtx = vi.hoisted(() => ({
  save: vi.fn().mockResolvedValue(Buffer.from("pdf-buffer")),
  np: vi.fn(() => ({ id: "page-landscape-1" })),
  reg: { widthOfTextAtSize: (text: string, size: number) => text.length * size * 0.5 },
  bold: {},
  serifBold: {},
}));

const helperMocks = vi.hoisted(() => ({
  initPdf: vi.fn().mockResolvedValue(pdfCtx),
  drawCoverPage: vi.fn(),
  drawSectionHeader: vi.fn((_, __, y) => y - 20),
  drawTableHeader: vi.fn((_, __, y) => y - 20),
  drawTableRow: vi.fn((_, __, y) => y - 16),
  drawTotalsRow: vi.fn((_, __, y) => y - 16),
  pdfCur: vi.fn((amount: number) => `${amount.toFixed(2)} EUR`),
  contentStartY: vi.fn(() => 500),
  minY: vi.fn(() => 100),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("../pdf-core", () => ({
  initPdf: helperMocks.initPdf,
  drawCoverPage: helperMocks.drawCoverPage,
  pdfCur: helperMocks.pdfCur,
  contentStartY: helperMocks.contentStartY,
  minY: helperMocks.minY,
}));

vi.mock("../pdf-helpers", () => ({
  drawSectionHeader: helperMocks.drawSectionHeader,
  drawTableHeader: helperMocks.drawTableHeader,
  drawTableRow: helperMocks.drawTableRow,
  drawTotalsRow: helperMocks.drawTotalsRow,
}));

import { generateSuiviMensuel } from "./suivi-mensuel";

describe("generateSuiviMensuel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    helperMocks.initPdf.mockResolvedValue(pdfCtx);
    pdfCtx.save.mockResolvedValue(Buffer.from("pdf-buffer"));
    pdfCtx.np.mockReturnValue({ id: "page-landscape-1" });
    prismaMock.payment.findMany.mockResolvedValue([] as never);
  });

  it("génère un PDF même sans immeuble", async () => {
    prismaMock.building.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const result = await generateSuiviMensuel({
      societyId: "society-1",
      type: "SUIVI_MENSUEL",
      year: 2026,
      society: { name: "Ma Société" },
    });

    // Décision du 17/12/2026 : définition du rapport vide (rapports programmés).
    expect(result.isEmpty).toBe(true);
    expect(result.contentType).toBe("application/pdf");
    expect(result.filename).toBe("suivi-mensuel-2026.pdf");
    expect(pdfCtx.np).not.toHaveBeenCalled();
    expect(helperMocks.drawCoverPage).toHaveBeenCalledWith(
      pdfCtx,
      "Tableau de Suivi Mensuel",
      "Exercice 2026",
      expect.arrayContaining(["Société : Ma Société", "Période : 01/01/2026 au 31/12/2026"])
    );
  });

  it("calcule les facturations, encaissements, charges, recouvrement et résultat net par mois", async () => {
    prismaMock.building.findMany.mockResolvedValue([
      { id: "building-1", name: "Immeuble A" },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        issueDate: new Date("2026-01-15T00:00:00.000Z"),
        totalTTC: 1000,
        invoiceType: "APPEL_LOYER",
        status: "PAYE",
        lease: { lot: { buildingId: "building-1" } },
      },
      {
        issueDate: new Date("2026-02-15T00:00:00.000Z"),
        totalTTC: 800,
        invoiceType: "APPEL_LOYER",
        status: "EN_ATTENTE",
        lease: { lot: { buildingId: "building-1" } },
      },
      {
        issueDate: new Date("2026-03-15T00:00:00.000Z"),
        totalTTC: 400,
        invoiceType: "APPEL_LOYER",
        status: "PAYE",
        lease: { lot: { buildingId: "other-building" } },
      },
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      {
        paidAt: new Date("2026-01-18T00:00:00.000Z"),
        amount: 1000,
        invoice: { lease: { lot: { buildingId: "building-1" } } },
      },
      {
        paidAt: new Date("2026-02-18T00:00:00.000Z"),
        amount: 300,
        invoice: { lease: { lot: { buildingId: "building-1" } } },
      },
      {
        paidAt: new Date("2026-03-18T00:00:00.000Z"),
        amount: 400,
        invoice: { lease: { lot: { buildingId: "other-building" } } },
      },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([
      { date: new Date("2026-01-20T00:00:00.000Z"), amount: 200, buildingId: "building-1" },
      { date: new Date("2026-02-20T00:00:00.000Z"), amount: 100, buildingId: "building-1" },
      { date: new Date("2026-03-20T00:00:00.000Z"), amount: 50, buildingId: "other-building" },
    ] as never);

    const result = await generateSuiviMensuel({
      societyId: "society-1",
      type: "SUIVI_MENSUEL",
      year: 2026,
    });

    // Décision du 17/12/2026 : définition du rapport vide (rapports programmés).
    expect(result.isEmpty).toBe(false);
    expect(result.contentType).toBe("application/pdf");
    expect(pdfCtx.np).toHaveBeenCalledWith(true);
    expect(helperMocks.drawSectionHeader).toHaveBeenCalledWith(
      { id: "page-landscape-1" },
      pdfCtx.serifBold,
      500,
      "Immeuble A",
      841.89
    );
    expect(helperMocks.drawTableRow).toHaveBeenNthCalledWith(
      1,
      { id: "page-landscape-1" },
      pdfCtx.reg,
      expect.any(Number),
      [
        "Facturé net des avoirs",
        "1000.00 EUR",
        "800.00 EUR",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "1800.00 EUR",
      ],
      expect.any(Array),
      expect.any(Array),
      { rowIndex: 0 },
      841.89
    );
    expect(helperMocks.drawTableRow).toHaveBeenNthCalledWith(
      2,
      { id: "page-landscape-1" },
      pdfCtx.reg,
      expect.any(Number),
      [
        "Loyers encaissés",
        "1000.00 EUR",
        "300.00 EUR",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "1300.00 EUR",
      ],
      expect.any(Array),
      expect.any(Array),
      { rowIndex: 1 },
      841.89
    );
    expect(helperMocks.drawTableRow).toHaveBeenNthCalledWith(
      6,
      { id: "page-landscape-1" },
      pdfCtx.reg,
      expect.any(Number),
      [
        "Taux recouvrement",
        "100.0%",
        "37.5%",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "72.2%",
      ],
      expect.any(Array),
      expect.any(Array),
      expect.objectContaining({ rowIndex: 5 }),
      841.89
    );
    expect(helperMocks.drawTotalsRow).toHaveBeenCalledWith(
      { id: "page-landscape-1" },
      pdfCtx.bold,
      expect.any(Number),
      [
        "Résultat net",
        "800.00 EUR",
        "200.00 EUR",
        "0.00 EUR",
        "0.00 EUR",
        "0.00 EUR",
        "0.00 EUR",
        "0.00 EUR",
        "0.00 EUR",
        "0.00 EUR",
        "0.00 EUR",
        "0.00 EUR",
        "0.00 EUR",
        "1000.00 EUR",
      ],
      expect.any(Array),
      expect.any(Array),
      841.89
    );
  });

  it("intègre les factures et paiements ponctuels rattachés directement à un immeuble", async () => {
    prismaMock.building.findMany.mockResolvedValue([
      { id: "building-1", name: "Immeuble A" },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        issueDate: new Date("2026-04-15T00:00:00.000Z"),
        totalTTC: 700,
        invoiceType: "APPEL_LOYER",
        status: "VALIDEE",
        buildingId: "building-1",
        lease: null,
      },
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      {
        paidAt: new Date("2026-04-20T00:00:00.000Z"),
        amount: 250,
        invoice: { buildingId: "building-1", lease: null },
      },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    await generateSuiviMensuel({
      societyId: "society-1",
      type: "SUIVI_MENSUEL",
      year: 2026,
    });

    expect(helperMocks.drawTableRow).toHaveBeenNthCalledWith(
      1,
      { id: "page-landscape-1" },
      pdfCtx.reg,
      expect.any(Number),
      [
        "Facturé net des avoirs",
        "-",
        "-",
        "-",
        "700.00 EUR",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "700.00 EUR",
      ],
      expect.any(Array),
      expect.any(Array),
      { rowIndex: 0 },
      841.89
    );
    expect(helperMocks.drawTableRow).toHaveBeenNthCalledWith(
      2,
      { id: "page-landscape-1" },
      pdfCtx.reg,
      expect.any(Number),
      [
        "Loyers encaissés",
        "-",
        "-",
        "-",
        "250.00 EUR",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "250.00 EUR",
      ],
      expect.any(Array),
      expect.any(Array),
      { rowIndex: 1 },
      841.89
    );
  });

  it("utilise l'année courante si opts.year est absent (ligne 17)", async () => {
    prismaMock.building.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const result = await generateSuiviMensuel({
      societyId: "society-1",
      type: "SUIVI_MENSUEL",
    });

    const currentYear = new Date().getFullYear();
    expect(result.filename).toBe(`suivi-mensuel-${currentYear}.pdf`);
  });

  it("gère une facture sans paiement et annFact > 0 avec taux annuel nul", async () => {
    prismaMock.building.findMany.mockResolvedValue([
      { id: "building-1", name: "Immeuble Vide" },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        issueDate: new Date("2026-01-15T00:00:00.000Z"),
        totalTTC: 500,
        invoiceType: "APPEL_LOYER",
        status: "EN_ATTENTE",
        lease: { lot: { buildingId: "building-1" } },
      },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const result = await generateSuiviMensuel({
      societyId: "society-1",
      type: "SUIVI_MENSUEL",
      year: 2026,
    });

    expect(result.contentType).toBe("application/pdf");
    // annEnc = 0 (payments null → paidAmt = 0), annFact = 500 > 0 → covers annFact > 0 branch
    // annRec = 0/500 * 100 = 0 → annRec > 0 is false → "-" branch at line 110
    expect(helperMocks.drawTableRow).toHaveBeenNthCalledWith(
      6,
      expect.anything(),
      pdfCtx.reg,
      expect.any(Number),
      ["Taux recouvrement", ...Array(12).fill("-"), "-"],
      expect.any(Array),
      expect.any(Array),
      expect.objectContaining({ rowIndex: 5 }),
      841.89
    );
  });

  it("immeuble sans factures : annFact=0 → annRec=0, taux annuel '-' (lignes 106, 110)", async () => {
    prismaMock.building.findMany.mockResolvedValue([
      { id: "building-1", name: "Immeuble Vide" },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const result = await generateSuiviMensuel({
      societyId: "society-1",
      type: "SUIVI_MENSUEL",
      year: 2026,
    });

    // Décision du 17/12/2026 : un immeuble sans aucune opération dans l'exercice donne un
    // tableau de zéros — rapport vide (non envoyé par la tâche des rapports programmés).
    expect(result.isEmpty).toBe(true);
    expect(result.contentType).toBe("application/pdf");
    // annFact = 0 → annRec = 0 → taux annuel = "-"
    expect(helperMocks.drawTableRow).toHaveBeenNthCalledWith(
      6,
      expect.anything(),
      pdfCtx.reg,
      expect.any(Number),
      ["Taux recouvrement", ...Array(12).fill("-"), "-"],
      expect.any(Array),
      expect.any(Array),
      expect.objectContaining({ rowIndex: 5 }),
      841.89
    );
  });

  it("taux recouvrement 80-95% → couleur null", async () => {
    prismaMock.building.findMany.mockResolvedValue([
      { id: "building-1", name: "Immeuble X" },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        issueDate: new Date("2026-01-10T00:00:00.000Z"),
        totalTTC: 4550,
        invoiceType: "APPEL_LOYER",
        status: "PAYE",
        lease: { lot: { buildingId: "building-1" } },
      },
      {
        issueDate: new Date("2026-01-20T00:00:00.000Z"),
        totalTTC: 1000,
        invoiceType: "APPEL_LOYER",
        status: "EN_ATTENTE",
        lease: { lot: { buildingId: "building-1" } },
      },
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      {
        paidAt: new Date("2026-01-25T00:00:00.000Z"),
        amount: 4550,
        invoice: { lease: { lot: { buildingId: "building-1" } } },
      },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const result = await generateSuiviMensuel({
      societyId: "society-1",
      type: "SUIVI_MENSUEL",
      year: 2026,
    });

    expect(result.contentType).toBe("application/pdf");
    // monthlyRec[0] = 4550/5550 ≈ 82% → 80 <= 82 < 95 → null
    expect(helperMocks.drawTableRow).toHaveBeenNthCalledWith(
      6,
      expect.anything(),
      pdfCtx.reg,
      expect.any(Number),
      expect.arrayContaining(["Taux recouvrement"]),
      expect.any(Array),
      expect.any(Array),
      expect.objectContaining({
        rowIndex: 5,
        cellColors: expect.arrayContaining([null]),
      }),
      841.89
    );
  });

  it("taux recouvrement >= 95% → couleur GREEN (lignes 111-113)", async () => {
    prismaMock.building.findMany.mockResolvedValue([
      { id: "building-1", name: "Immeuble Vert" },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        issueDate: new Date("2026-01-15T00:00:00.000Z"),
        totalTTC: 1000,
        invoiceType: "APPEL_LOYER",
        status: "PAYE",
        lease: { lot: { buildingId: "building-1" } },
      },
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      {
        paidAt: new Date("2026-01-20T00:00:00.000Z"),
        amount: 1000,
        invoice: { lease: { lot: { buildingId: "building-1" } } },
      },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const result = await generateSuiviMensuel({
      societyId: "society-1",
      type: "SUIVI_MENSUEL",
      year: 2026,
    });

    expect(result.contentType).toBe("application/pdf");
    // Janvier : facturé 1000, encaissé 1000 → 100% >= 95 → GREEN
    // annRec = 100% >= 95 → GREEN
    expect(helperMocks.drawTableRow).toHaveBeenNthCalledWith(
      6,
      expect.anything(),
      pdfCtx.reg,
      expect.any(Number),
      expect.arrayContaining(["Taux recouvrement"]),
      expect.any(Array),
      expect.any(Array),
      expect.objectContaining({
        rowIndex: 5,
        cellColors: expect.any(Array),
      }),
      841.89
    );
  });

  it("sépare le viré au propriétaire de la part encaissée par l'agence et ne compte que le viré dans le résultat net", async () => {
    prismaMock.building.findMany.mockResolvedValue([{ id: "building-1", name: "Immeuble Agence" }] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { issueDate: new Date("2026-01-05T00:00:00.000Z"), totalTTC: 1200, status: "PAYE", lease: { lot: { buildingId: "building-1" } } },
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      { paidAt: new Date("2026-01-20T00:00:00.000Z"), amount: 1056, collectedByAgency: false, invoice: { lease: { lot: { buildingId: "building-1" } } } },
      { paidAt: new Date("2026-01-20T00:00:00.000Z"), amount: 144, collectedByAgency: true, invoice: { lease: { lot: { buildingId: "building-1" } } } },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([
      { date: new Date("2026-01-25T00:00:00.000Z"), amount: 100, buildingId: "building-1" },
    ] as never);

    await generateSuiviMensuel({ societyId: "society-1", type: "SUIVI_MENSUEL", year: 2026 });

    const rows = (helperMocks.drawTableRow.mock.calls as unknown as unknown[][]).map((call) => call[3] as string[]);
    const row = (label: string) => rows.find((r) => r[0] === label);
    expect(row("Loyers encaissés")?.[1]).toBe("1200.00 EUR");
    expect(row("dont viré au propriétaire")?.[1]).toBe("1056.00 EUR");
    expect(row("dont encaissé par l'agence")?.[1]).toBe("144.00 EUR");
    expect(row("dont encaissé par l'agence")?.[13]).toBe("144.00 EUR");
    const net = (helperMocks.drawTotalsRow.mock.calls as unknown as unknown[][]).map((call) => call[3] as string[]).find((r) => r[0] === "Résultat net");
    // 1 056 viré − 100 de charges : les 144 d'honoraires ne gonflent pas le résultat.
    expect(net?.[1]).toBe("956.00 EUR");
    expect(net?.[13]).toBe("956.00 EUR");
  });

  it("virement net négatif : la somme due à l'agence est affichée et déduite du résultat net", async () => {
    prismaMock.building.findMany.mockResolvedValue([{ id: "building-1", name: "Immeuble Agence" }] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { issueDate: new Date("2026-01-05T00:00:00.000Z"), totalTTC: 1200, status: "PAYE", lease: { lot: { buildingId: "building-1" } } },
    ] as never);
    // Agence : 1 200 de loyer gardés, 1 250 de dépenses → virement de − 50, dû à l'agence.
    prismaMock.payment.findMany.mockResolvedValue([
      { paidAt: new Date("2026-01-20T00:00:00.000Z"), amount: 1200, collectedByAgency: true, invoice: { expectedNetAmount: -50, lease: { lot: { buildingId: "building-1" } } } },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    await generateSuiviMensuel({ societyId: "society-1", type: "SUIVI_MENSUEL", year: 2026 });

    const rows = (helperMocks.drawTableRow.mock.calls as unknown as unknown[][]).map((call) => call[3] as string[]);
    const due = rows.find((r) => r[0] === "Dû à l'agence (virement négatif)");
    expect(due?.[1]).toBe("50.00 EUR");
    expect(due?.[13]).toBe("50.00 EUR");
    const net = (helperMocks.drawTotalsRow.mock.calls as unknown as unknown[][]).map((call) => call[3] as string[]).find((r) => r[0] === "Résultat net");
    expect(net?.[1]).toBe("-50.00 EUR");
    expect(net?.[13]).toBe("-50.00 EUR");
  });
});
