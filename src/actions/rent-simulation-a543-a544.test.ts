import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prismaMock as db } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { RentSimulator } from "@/components/revisions/rent-simulator";
import { annualIndexVariationStats, simulateRentIndexation } from "@/lib/rent-simulation";
import { getLeaseRentSimulation } from "./rent-simulation";

// Audit du 16/12/2026 (A543, A544) : projection arrêtée à la sortie programmée du
// locataire ; hypothèse « moyenne » libellée selon le nombre réel de variations.
// Action, chargeur et moteur réels ; Prisma simulé en respectant la sélection.

const id = "clh3x2z4k0001qh8g7z1y2v3t";
const societyId = "society-1";
const now = new Date("2026-12-16T10:00:00Z");
const utc = (s: string) => new Date(`${s}T00:00:00Z`);

const base = {
  id, societyId, status: "EN_COURS", leaseType: "COMMERCIAL_369", indexationRegime: "ECHELLE_MOBILE",
  startDate: utc("2026-01-01"), endDate: utc("2035-01-01"), durationMonths: 108, entryDate: null,
  exitDate: null as Date | null, indexType: "POURCENTAGE_FIXE", revisionFrequency: 12,
  revisionDateBasis: "DATE_SIGNATURE", currentRentHT: 1000, baseRentHT: 1000, fixedAnnualIndexationRate: 3,
  fixedRateMode: "PAR_REVISION", baseIndexQuarter: null as string | null, baseIndexValue: null as number | null,
  lot: { dpeClass: "B", building: { postalCode: "69003", diagnostics: [] } },
  rentRevisions: [], amendments: [], society: { naturalPersonLessor: true }, isFurnished: null,
};

/** Ne rend que les champs sélectionnés : un champ non chargé reste absent. */
function load(lease: Record<string, unknown>) {
  db.lease.findFirst.mockImplementation((async ({ select }: { select: Record<string, unknown> }) =>
    Object.fromEntries(Object.keys(select).map((k) => [k, lease[k]]))) as never);
}

async function simulate(years = 3) {
  const result = await getLeaseRentSimulation(societyId, { leaseId: id, years });
  expect(result.success, result.error).toBe(true);
  return result.data!;
}

beforeEach(() => {
  mockAuthSession("LECTURE", societyId);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  db.inseeIndex.findMany.mockResolvedValue([]);
});
afterEach(() => vi.useRealTimers());

describe("A543 — projection arrêtée à la sortie programmée", () => {
  it("sortie le 31/12/2026 : aucune hausse projetée en 2027, 2028, 2029 ; sortie signalée", async () => {
    load({ ...base, exitDate: utc("2026-12-31") });
    const data = await simulate();
    expect(data.result.steps).toEqual([]);
    expect(data.result.finalRentHT).toBe(1000);
    expect(data.exitDate).toBe(utc("2026-12-31").toISOString());
    expect(data.result.stoppedAtExit).toEqual(utc("2026-12-31"));
  });

  it("sortie le 15/06/2028 : seules les échéances de 2027 et 2028 (avant la sortie) sont projetées", async () => {
    load({ ...base, exitDate: utc("2028-06-15") });
    const data = await simulate();
    expect(data.result.steps.map((s) => s.rentAfter)).toEqual([1030, 1060.9]);
    expect(data.result.finalRentHT).toBe(1060.9);
  });

  it("sans sortie : trois hausses, comme avant", async () => {
    load(base);
    const data = await simulate();
    expect(data.result.finalRentHT).toBe(1092.73);
    expect(data.exitDate).toBeNull();
    expect(data.result.stoppedAtExit).toBeNull();
  });

  it("moteur pur : une échéance le jour de la sortie est encore projetée, pas celles d'après", () => {
    const r = simulateRentIndexation({
      regime: "ECHELLE_MOBILE", indexType: "POURCENTAGE_FIXE", startRentHT: 1000, lastFixationRentHT: 1000,
      schedule: { startDate: utc("2026-01-01"), frequencyMonths: 12, revisionDateBasis: "DATE_SIGNATURE" } as never,
      firstScheduleIndex: 0, frequencyMonths: 12, baseQuarter: null, tenantIsSme: false, territory: "METROPOLE" as never,
      annualVariationPct: 3, years: 3, now, exitDate: new Date(2027, 0, 1),
    });
    expect(r.steps).toHaveLength(1);
  });
});

describe("A544 — hypothèse par défaut et historique de l'indice", () => {
  const ilc = { ...base, indexType: "ILC", baseIndexQuarter: "T2 2025", baseIndexValue: 100, fixedAnnualIndexationRate: null };
  const indices = (values: Record<number, number>) =>
    Object.entries(values).map(([year, value]) => ({
      year: Number(year), indexType: "ILC", quarter: 2, value, releasedAt: utc(`${year}-09-22`),
    }));

  it("nombre réel de variations : 1 avec deux observations, 3 avec quatre", () => {
    expect(annualIndexVariationStats(indices({ 2025: 100, 2026: 106 }), 2)).toEqual({ pct: 6, count: 1 });
    expect(annualIndexVariationStats(indices({ 2023: 100, 2024: 102, 2025: 104.04, 2026: 106.12 }), 2)?.count).toBe(3);
  });

  it("une seule variation : jamais présentée comme une moyenne sur trois ans", async () => {
    load(ilc);
    db.inseeIndex.findMany.mockResolvedValue(indices({ 2025: 100, 2026: 106 }) as never);
    const data = await simulate();
    expect(data.defaultVariationPct).toBe(6);
    expect(data.defaultVariationCount).toBe(1);
    const html = renderToStaticMarkup(createElement(RentSimulator, { societyId, leaseId: id, initial: data }))
      .replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'");
    expect(html).not.toMatch(/moyenne des 3 dernières années/);
    expect(html).toContain("dernière variation annuelle de l'ILC (une seule disponible)");
  });

  it("trois variations : « moyenne des 3 dernières variations annuelles »", async () => {
    load(ilc);
    db.inseeIndex.findMany.mockResolvedValue(indices({ 2023: 100, 2024: 102, 2025: 104.04, 2026: 106.12 }) as never);
    const data = await simulate();
    expect(data.defaultVariationCount).toBe(3);
    const html = renderToStaticMarkup(createElement(RentSimulator, { societyId, leaseId: id, initial: data }))
      .replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'");
    expect(html).toContain("moyenne des 3 dernières variations annuelles de l'ILC");
  });
});
