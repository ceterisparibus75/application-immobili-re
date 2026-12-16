import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { prismaMock } from "@/test/mocks/prisma";

import { leasesFromLots } from "@/test/report-leases";

/** Lots (baux imbriqués, pour les revenus) → mocks `lot.findMany` et `lease.findMany` (occupation). */
function mockLots(lots: Array<Record<string, unknown>>) {
  lots.forEach((lot, i) => { if (!lot.id) lot.id = `lot-auto-${i + 1}`; });
  prismaMock.lot.findMany.mockResolvedValue(lots as never);
  prismaMock.lease.findMany.mockResolvedValue(leasesFromLots(lots as never) as never);
}

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

import { generateRentabiliteLot } from "./rentabilite-lot";

/** Relit le classeur généré (vrai exceljs, sans simulation). */
async function readWorkbook(buffer: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("Rentabilité par lot")!;
  const rows: unknown[][] = [];
  ws.eachRow((row) => {
    rows.push((row.values as unknown[]).slice(1));
  });
  return rows;
}

const lotResilie = (status: string) => ({
  building: { name: "Immeuble A" },
  number: "A1",
  lotType: "APPARTEMENT",
  status,
  marketRentValue: null,
  leases: [
    {
      status: "RESILIE",
      startDate: new Date("2023-01-01"),
      endDate: new Date("2032-01-01"),
      exitDate: new Date("2026-03-31"),
      deletedAt: null,
      currentRentHT: 1000,
      paymentFrequency: "MENSUEL",
      rentRevisions: [],
      invoices: [
        { invoiceType: "APPEL_LOYER", status: "PAYE", totalTTC: 3000, issueDate: new Date("2026-01-01"), periodStart: new Date("2026-01-01"), creditNoteFor: null },
        { invoiceType: "AVOIR", status: "VALIDEE", totalTTC: -600, issueDate: new Date("2026-04-10"), periodStart: new Date("2026-01-01"), creditNoteFor: { invoiceType: "APPEL_LOYER", status: "PAYE" } },
      ],
    },
  ],
});

describe("generateRentabiliteLot — classeur relu (A50)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T10:00:00"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("bail résilié en mars, lot vacant, facture 3 000 € et avoir 600 € : « Vacant », statut cohérent, 2 400 € nets", async () => {
    mockLots([lotResilie("VACANT")] as never);

    const result = await generateRentabiliteLot({ societyId: "society-1", type: "RENTABILITE_LOT", year: 2026 });
    const rows = await readWorkbook(result.buffer);

    // En-têtes : date de référence explicite.
    expect(rows[1]).toContain("Occupation au 15/12/2026");
    expect(rows[1]).toContain("Statut du lot au 15/12/2026");
    expect(rows[1]).toContain("Revenus nets 2026");

    const lotRow = rows.find((r) => r[1] === "A1")!;
    expect(lotRow[3]).toBe("Vacant"); // et non « Occupé »
    expect(lotRow[4]).toBe(0); // plus de loyer en vigueur
    expect(lotRow[5]).toBe(2400); // 3 000 € − 600 € d'avoir
    expect(lotRow[7]).toBe("VACANT");

    const total = rows.find((r) => r[0] === "TOTAL")!;
    expect(total[5]).toBe(2400);

    // Mention de la date de référence et du périmètre des revenus.
    const note = rows.find((r) => typeof r[0] === "string" && r[0].startsWith("Occupation et loyer évalués au 15/12/2026"));
    expect(note).toBeDefined();
  });

  it("rapport d'un exercice passé : occupation évaluée au 31 décembre", async () => {
    const lot = lotResilie("VACANT");
    lot.leases[0]!.exitDate = new Date("2026-03-31");
    mockLots([lot] as never);

    const result = await generateRentabiliteLot({ societyId: "society-1", type: "RENTABILITE_LOT", year: 2025 });
    const rows = await readWorkbook(result.buffer);

    expect(rows[1]).toContain("Occupation au 31/12/2025");
    const lotRow = rows.find((r) => r[1] === "A1")!;
    expect(lotRow[3]).toBe("Occupé"); // le bail courait encore au 31/12/2025
    expect(lotRow[4]).toBe(1000);
  });

  it("statut du lot contredit par les baux à la date d'édition : signalé à vérifier", async () => {
    mockLots([lotResilie("OCCUPE")] as never);

    const result = await generateRentabiliteLot({ societyId: "society-1", type: "RENTABILITE_LOT", year: 2026 });
    const rows = await readWorkbook(result.buffer);

    const lotRow = rows.find((r) => r[1] === "A1")!;
    expect(lotRow[3]).toBe("Vacant");
    expect(lotRow[7]).toBe("OCCUPE (à vérifier : aucun bail en cours)");
  });

  it("le filtre des factures suit le périmètre revenu (émises, avoirs compris, période bornée)", async () => {
    mockLots([] as never);

    await generateRentabiliteLot({ societyId: "society-1", type: "RENTABILITE_LOT", year: 2026 });

    const args = prismaMock.lot.findMany.mock.calls[0]![0] as unknown as {
      include: { leases: { include: { invoices: { where: Record<string, unknown> } } } };
    };
    const where = args.include.leases.include.invoices.where;
    expect(where.societyId).toBe("society-1");
    expect(where.status).toEqual({ notIn: ["BROUILLON", "ANNULEE"] });
    expect(JSON.stringify(where)).toContain('"AVOIR"');
    expect(JSON.stringify(where)).toContain('"lte"');
  });
});
