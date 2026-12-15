// Cohérence des rapports avec les moteurs communs (audit Codex du 16/12/2026, A197 à A199).
// Même bail, même date : même loyer en vigueur (`rentInForce`) et même occupation
// (`isLeaseOccupyingAt` + lots secondaires) dans la situation locative, la vacance et la
// rentabilité par lot (classeur relu avec exceljs).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { prismaMock } from "@/test/mocks/prisma";
import { rentInForce } from "@/lib/rent-in-force";

const pdfCtx = vi.hoisted(() => ({
  save: vi.fn(),
  np: vi.fn(() => ({ id: "page-1" })),
  reg: {},
  bold: {},
  serifBold: {},
}));

const pdf = vi.hoisted(() => ({
  initPdf: vi.fn(),
  drawCoverPage: vi.fn(),
  drawSectionHeader: vi.fn((_p: unknown, _f: unknown, y: number) => y - 20),
  drawTableHeader: vi.fn((_p: unknown, _f: unknown, y: number) => y - 20),
  drawTableRow: vi.fn((_p: unknown, _f: unknown, y: number) => y - 16),
  drawTotalsRow: vi.fn((_p: unknown, _f: unknown, y: number) => y - 16),
  drawMoyennesRow: vi.fn((_p: unknown, _f: unknown, y: number) => y - 16),
  drawSubText: vi.fn((_p: unknown, _f: unknown, y: number) => y - 12),
  drawEmptyMessage: vi.fn(),
  drawKpiRow: vi.fn((_p: unknown, _b: unknown, _r: unknown, y: number) => y - 14),
  drawPieChart: vi.fn((_p: unknown, _x: unknown, y: number) => y - 120),
  drawBarChart: vi.fn((_p: unknown, _x: unknown, y: number) => y - 140),
  pdfCur: vi.fn((amount: number) => `${amount.toFixed(2)} EUR`),
  contentStartY: vi.fn(() => 700),
  minY: vi.fn(() => 100),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("./pdf-core", () => ({
  initPdf: pdf.initPdf,
  drawCoverPage: pdf.drawCoverPage,
  pdfCur: pdf.pdfCur,
  contentStartY: pdf.contentStartY,
  minY: pdf.minY,
}));
vi.mock("./pdf-helpers", () => ({
  drawSectionHeader: pdf.drawSectionHeader,
  drawTableHeader: pdf.drawTableHeader,
  drawTableRow: pdf.drawTableRow,
  drawTotalsRow: pdf.drawTotalsRow,
  drawMoyennesRow: pdf.drawMoyennesRow,
  drawSubText: pdf.drawSubText,
  drawEmptyMessage: pdf.drawEmptyMessage,
  drawKpiRow: pdf.drawKpiRow,
}));
vi.mock("./pdf-charts", () => ({ drawPieChart: pdf.drawPieChart, drawBarChart: pdf.drawBarChart }));

import { generateSituationLocative } from "./generators/situation-locative";
import { generateVacanceLocative } from "./generators/vacance-locative";
import { generateRentabiliteLot } from "./generators/rentabilite-lot";

const TODAY = new Date("2026-12-16T10:00:00+01:00");

const tenant = { entityType: "PERSONNE_PHYSIQUE", firstName: "Alice", lastName: "Durand", companyName: null };

/**
 * Bail A : lot principal A1 + lot secondaire A2, 1 000 € par mois ; avenant enregistré
 * le 10/12/2026 qui porte le loyer à 1 200 € au 01/01/2027 (déjà reporté sur
 * `currentRentHT`). Bail B : en contentieux, sans sortie, sur le lot A3, 500 € par mois.
 */
function leaseA() {
  return {
    id: "lease-A",
    lotId: "lot-A1",
    status: "EN_COURS",
    startDate: new Date("2024-01-01T00:00:00Z"),
    endDate: new Date("2033-01-01T00:00:00Z"),
    exitDate: null,
    deletedAt: null,
    leaseLots: [
      { lotId: "lot-A1", lot: { number: "A1" } },
      { lotId: "lot-A2", lot: { number: "A2" } },
    ],
    lot: { number: "A1" },
    amendments: [
      {
        effectiveDate: new Date("2027-01-01T00:00:00+01:00"),
        previousRentHT: 1000,
        newRentHT: 1200,
        amendmentType: "AVENANT_LOYER",
        otherChanges: null,
        createdAt: new Date("2026-12-10T00:00:00Z"),
      },
    ],
    tenant,
    currentRentHT: 1200,
    baseRentHT: 1000,
    paymentFrequency: "MENSUEL",
    rentRevisions: [],
    chargeProvisions: [],
  };
}

function leaseContentieux() {
  return {
    id: "lease-B",
    lotId: "lot-A3",
    status: "CONTENTIEUX",
    startDate: new Date("2020-01-01T00:00:00Z"),
    endDate: new Date("2023-01-01T00:00:00Z"), // tacite reconduction, aucune sortie
    exitDate: null,
    deletedAt: null,
    leaseLots: [{ lotId: "lot-A3", lot: { number: "A3" } }],
    lot: { number: "A3" },
    amendments: [],
    tenant: { ...tenant, firstName: "Bruno" },
    currentRentHT: 500,
    baseRentHT: 500,
    paymentFrequency: "MENSUEL",
    rentRevisions: [],
    chargeProvisions: [],
  };
}

const lotRow = (id: string, number: string) => ({
  id,
  number,
  lotType: "APPARTEMENT",
  area: 50,
  floor: "1",
  marketRentValue: null,
  status: "OCCUPE",
  building: { name: "Immeuble A" },
  leases: [],
});

function mockData(leases = [leaseA(), leaseContentieux()]) {
  const lots = [lotRow("lot-A1", "A1"), lotRow("lot-A2", "A2"), lotRow("lot-A3", "A3")];
  prismaMock.building.findMany.mockResolvedValue([{ id: "b-1", name: "Immeuble A", lots }] as never);
  prismaMock.lot.findMany.mockResolvedValue(lots as never);
  prismaMock.lease.findMany.mockResolvedValue(leases as never);
}

async function readWorkbook(buffer: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const rows: unknown[][] = [];
  wb.getWorksheet("Rentabilité par lot")!.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
  return rows;
}

function kpi(label: string): unknown {
  const call = pdf.drawKpiRow.mock.calls.find((c) => (c as unknown[])[4] === label) as unknown[] | undefined;
  return call?.[5];
}

describe("rapports — loyer en vigueur et occupation communs (A197 à A199)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(TODAY);
    pdf.initPdf.mockResolvedValue(pdfCtx);
    pdfCtx.save.mockResolvedValue(Buffer.from("pdf"));
    pdfCtx.np.mockReturnValue({ id: "page-1" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("moteur commun : 1 000 € en vigueur au 16/12/2026 malgré l'avenant à 1 200 € au 01/01/2027", () => {
    expect(rentInForce(leaseA(), TODAY)).toBe(1000);
    expect(rentInForce(leaseA(), new Date("2027-01-01T12:00:00+01:00"))).toBe(1200);
  });

  it("A199 + A197 — situation locative : 12 000 € + 6 000 € annualisés (et non 14 400 €), lot secondaire sans loyer", async () => {
    mockData();
    await generateSituationLocative({ societyId: "s-1", type: "SITUATION_LOCATIVE" });

    const sub = pdf.drawSubText.mock.calls.map((c) => (c as unknown[])[3]);
    expect(sub).toContain("Occupation : 3/3 | Loyers annuels HC : 18000.00 EUR");

    const rows = pdf.drawTableRow.mock.calls.map((c) => (c as unknown[])[3] as string[]);
    const a1 = rows.find((r) => r[1] === "A1")!;
    const a2 = rows.find((r) => r[1] === "A2")!;
    const a3 = rows.find((r) => r[1] === "A3")!;
    expect(a1[6]).toBe(`${(rentInForce(leaseA(), TODAY) * 12).toFixed(2)} EUR`);
    expect(a1[6]).toBe("12000.00 EUR");
    expect(a2[4]).toBe("Alice Durand"); // occupé, pas « Vacant »
    expect(a2[6]).toBe("inclus lot A1"); // loyer jamais compté deux fois
    expect(a3[4]).toBe("Bruno Durand"); // contentieux : occupe le lot (A198)
    expect(a3[6]).toBe("6000.00 EUR");

    const totals = pdf.drawTotalsRow.mock.calls.map((c) => (c as unknown[])[3] as string[]);
    expect(totals[0]![6]).toBe("18000.00 EUR");
  });

  it("A197 + A198 — vacance : 0 % pour le bail sur deux lots et le bail en contentieux (et non 50 %)", async () => {
    mockData();
    await generateVacanceLocative({ societyId: "s-1", type: "VACANCE_LOCATIVE" });

    expect(kpi("Total lots")).toBe("3");
    expect(kpi("Lots occupés")).toBe("3");
    expect(kpi("Lots vacants")).toBe("0");
    expect(kpi("Taux de vacance")).toBe("0.0%");
  });

  it("A197 — un lot retiré par avenant avant la date du rapport redevient vacant ; ajouté après, il ne l'est pas encore", async () => {
    const removed = leaseA();
    removed.leaseLots = [{ lotId: "lot-A1", lot: { number: "A1" } }];
    removed.amendments.push({
      effectiveDate: new Date("2026-12-01T00:00:00+01:00"),
      previousRentHT: null as never,
      newRentHT: null as never,
      amendmentType: "AVENANT_LOT",
      otherChanges: { lotsRemoved: ["lot-A2"] } as never,
      createdAt: new Date("2026-11-20T00:00:00Z"),
    });
    mockData([removed, leaseContentieux()]);
    await generateVacanceLocative({ societyId: "s-1", type: "VACANCE_LOCATIVE" });
    expect(kpi("Lots vacants")).toBe("1");

    vi.clearAllMocks();
    pdf.initPdf.mockResolvedValue(pdfCtx);
    pdfCtx.save.mockResolvedValue(Buffer.from("pdf"));
    const futureAdd = leaseA();
    futureAdd.amendments.push({
      effectiveDate: new Date("2027-02-01T00:00:00+01:00"),
      previousRentHT: null as never,
      newRentHT: null as never,
      amendmentType: "AVENANT_LOT",
      otherChanges: { lotsAdded: ["lot-A2"] } as never,
      createdAt: new Date("2026-12-12T00:00:00Z"),
    });
    mockData([futureAdd, leaseContentieux()]);
    await generateVacanceLocative({ societyId: "s-1", type: "VACANCE_LOCATIVE" });
    expect(kpi("Lots vacants")).toBe("1");
  });

  it("A199 + A197 + A198 — rentabilité par lot (classeur relu) : 1 000 € au 16/12/2026, lot secondaire occupé sans loyer", async () => {
    mockData();
    const result = await generateRentabiliteLot({ societyId: "s-1", type: "RENTABILITE_LOT", year: 2026 });
    const rows = await readWorkbook(result.buffer);

    const a1 = rows.find((r) => r[1] === "A1")!;
    const a2 = rows.find((r) => r[1] === "A2")!;
    const a3 = rows.find((r) => r[1] === "A3")!;
    expect(a1[3]).toBe("Occupé");
    expect(a1[4]).toBe(rentInForce(leaseA(), TODAY));
    expect(a1[4]).toBe(1000); // et non 1 200 €
    expect(a2[3]).toBe("Occupé (avec le lot A1)");
    expect(a2[4]).toBe(0);
    expect(a3[3]).toBe("Occupé");
    expect(a3[4]).toBe(500);
    expect(a3[7]).toBe("OCCUPE"); // statut cohérent, rien à vérifier
  });

  it("les trois rapports lisent les baux avec la même règle d'occupation et les avenants de loyer", async () => {
    mockData();
    await generateSituationLocative({ societyId: "s-1", type: "SITUATION_LOCATIVE" });
    await generateVacanceLocative({ societyId: "s-1", type: "VACANCE_LOCATIVE" });
    await generateRentabiliteLot({ societyId: "s-1", type: "RENTABILITE_LOT", year: 2026 });

    const calls = prismaMock.lease.findMany.mock.calls.map((c) => c[0] as { where: Record<string, unknown>; select: Record<string, unknown> });
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(JSON.stringify(call.where)).toContain("CONTENTIEUX");
      expect(call.select.leaseLots).toBeDefined();
      expect(call.select.amendments).toBeDefined();
    }
    // Situation et rentabilité : loyer en vigueur → révisions ET avenants de loyer.
    for (const call of [calls[0]!, calls[2]!]) {
      expect(call.select.rentRevisions).toBeDefined();
      const amendments = call.select.amendments as { select: Record<string, boolean> };
      expect(amendments.select.previousRentHT).toBe(true);
      expect(amendments.select.newRentHT).toBe(true);
    }
  });
});
