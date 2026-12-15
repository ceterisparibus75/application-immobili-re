/**
 * Audit A61 : le rapport de suivi des travaux regroupait les interventions par
 * NOM d'immeuble. Deux immeubles « Résidence » (B1 à 300 €, B2 à 700 €)
 * donnaient une seule ligne à 1 000 €. Le classeur exceljs réel est relu.
 */
import { describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { buildingDisplayLabels, generateSuiviTravaux } from "./suivi-travaux";

function maintenance(id: string, buildingId: string, cost: number, city: string, addressLine1: string) {
  return {
    id,
    buildingId,
    title: `Travaux ${id}`,
    description: null,
    cost,
    isPaid: true,
    scheduledAt: new Date("2026-03-05"),
    completedAt: new Date("2026-03-06"),
    createdAt: new Date("2026-03-01"),
    building: { id: buildingId, name: "Résidence", city, addressLine1 },
  };
}

async function readSummary(buffer: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("Synthèse par immeuble");
  if (!ws) throw new Error("Feuille de synthèse absente");
  const rows: unknown[][] = [];
  ws.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
  return { wb, rows };
}

describe("suivi des travaux — immeubles homonymes (A61)", () => {
  it("garde deux lignes distinctes pour deux immeubles « Résidence » de villes différentes", async () => {
    prismaMock.maintenance.findMany.mockResolvedValue([
      maintenance("m1", "B1", 300, "Lyon", "1 rue A"),
      maintenance("m2", "B2", 700, "Paris", "2 rue B"),
    ] as never);

    const result = await generateSuiviTravaux({ societyId: "s1", type: "SUIVI_TRAVAUX", year: 2026 });
    const { wb, rows } = await readSummary(result.buffer);

    expect(rows).toEqual([
      ["Immeuble", "Coût total", "Nb interventions"],
      ["Résidence (Lyon)", 300, 1],
      ["Résidence (Paris)", 700, 1],
      ["TOTAL", 1000, 2],
    ]);
    // Le détail porte aussi le libellé distinctif.
    const detail = wb.getWorksheet("Suivi travaux");
    expect(detail?.getRow(3).getCell(1).value).toBe("Résidence (Lyon)");
    expect(detail?.getRow(4).getCell(1).value).toBe("Résidence (Paris)");
  });

  it("ajoute l'adresse quand les deux homonymes sont dans la même ville", () => {
    const labels = buildingDisplayLabels([
      { id: "B1", name: "Résidence", city: "Lyon", addressLine1: "1 rue A" },
      { id: "B2", name: "Résidence", city: "Lyon", addressLine1: "2 rue B" },
      { id: "B3", name: "Le Parc", city: "Lyon", addressLine1: "3 rue C" },
    ]);
    expect(labels.get("B1")).toBe("Résidence (1 rue A, Lyon)");
    expect(labels.get("B2")).toBe("Résidence (2 rue B, Lyon)");
    expect(labels.get("B3")).toBe("Le Parc");
  });

  it("regroupe toujours les interventions d'un même immeuble", async () => {
    prismaMock.maintenance.findMany.mockResolvedValue([
      maintenance("m1", "B1", 300, "Lyon", "1 rue A"),
      maintenance("m2", "B1", 200, "Lyon", "1 rue A"),
    ] as never);

    const result = await generateSuiviTravaux({ societyId: "s1", type: "SUIVI_TRAVAUX", year: 2026 });
    const { rows } = await readSummary(result.buffer);
    expect(rows[1]).toEqual(["Résidence", 500, 2]);
  });
});
