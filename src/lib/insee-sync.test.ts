import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import {
  applyInseeSeries,
  computeReleasedAt,
  isPlausibleQuarterlyVariation,
  parseInseeDate,
  parsePeriod,
  parseSDMXSeries,
  syncInseeIndexSeries,
} from "./insee-sync";

// Extrait réel de l'API BDM (IRL, 08/12/2026)
const IRL_XML = `<?xml version='1.0' encoding='UTF-8'?><message:StructureSpecificData><message:DataSet>
<Series IDBANK="001515333" FREQ="T" TITLE_FR="Indice de référence des loyers (IRL)" LAST_UPDATE="2026-10-15" DECIMALS="2">
<Obs TIME_PERIOD="2026-Q3" OBS_VALUE="148.06" OBS_STATUS="A" OBS_QUAL="DEF" OBS_TYPE="A" DATE_JO="2026-10-16"/>
<Obs TIME_PERIOD="2026-Q2" OBS_VALUE="148.37" OBS_STATUS="A" OBS_QUAL="DEF" OBS_TYPE="A" DATE_JO="2026-07-12"/>
<Obs TIME_PERIOD="2026-Q1" OBS_VALUE="146.6" OBS_STATUS="A" OBS_QUAL="DEF" OBS_TYPE="A" DATE_JO="2026-04-16"/>
</Series></message:DataSet></message:StructureSpecificData>`;

const NOW = new Date("2026-10-16T06:45:00.000Z");

function stored(year: number, quarter: number, value: number) {
  return { id: `id-${year}-${quarter}`, year, quarter, value };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  prismaMock.inseeIndex.findMany.mockResolvedValue([] as never);
  prismaMock.inseeIndex.createMany.mockImplementation((async (args: { data: unknown[] }) => ({
    count: args.data.length,
  })) as never);
  prismaMock.inseeIndex.update.mockResolvedValue({} as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("parseSDMXSeries", () => {
  it("lit LAST_UPDATE, les observations et DATE_JO du format StructureSpecific", () => {
    const data = parseSDMXSeries(IRL_XML);
    expect(data.lastUpdate).toBe("2026-10-15");
    expect(data.observations).toEqual([
      { period: "2026-Q3", value: "148.06", dateJo: "2026-10-16" },
      { period: "2026-Q2", value: "148.37", dateJo: "2026-07-12" },
      { period: "2026-Q1", value: "146.6", dateJo: "2026-04-16" },
    ]);
  });

  it("accepte les attributs dans n'importe quel ordre et sans DATE_JO", () => {
    const data = parseSDMXSeries(`<Obs OBS_VALUE="106.17" TIME_PERIOD="2003-Q1" OBS_STATUS="A" />`);
    expect(data.lastUpdate).toBeUndefined();
    expect(data.observations).toEqual([{ period: "2003-Q1", value: "106.17" }]);
  });

  it("supporte le format Generic", () => {
    const data = parseSDMXSeries(`<generic:Obs>
      <generic:ObsKey><generic:Value id="TIME_PERIOD" value="2025-T1" /></generic:ObsKey>
      <generic:ObsValue value="145.78" />
    </generic:Obs><generic:Obs><generic:ObsKey><generic:Value id="TIME_PERIOD" value="2025-T2" /></generic:ObsKey></generic:Obs>`);
    expect(data.observations).toEqual([{ period: "2025-T1", value: "145.78" }]);
  });

  it("retourne une liste vide sans observation", () => {
    expect(parseSDMXSeries("<data></data>").observations).toEqual([]);
  });
});

describe("parsePeriod / parseInseeDate", () => {
  it("parse les formats trimestriels INSEE", () => {
    expect(parsePeriod("2025-Q4")).toEqual({ year: 2025, quarter: 4 });
    expect(parsePeriod("2024-T3")).toEqual({ year: 2024, quarter: 3 });
    expect(parsePeriod("2024-2")).toEqual({ year: 2024, quarter: 2 });
    expect(parsePeriod("2024-Q5")).toBeNull();
    expect(parsePeriod("2024-M01")).toBeNull();
  });

  it("parse une date AAAA-MM-JJ en minuit UTC", () => {
    expect(parseInseeDate("2026-10-15")?.toISOString()).toBe("2026-10-15T00:00:00.000Z");
    expect(parseInseeDate("15/10/2026")).toBeNull();
    expect(parseInseeDate(undefined)).toBeNull();
  });
});

describe("computeReleasedAt", () => {
  const lastUpdate = new Date("2026-10-15T00:00:00.000Z");

  it("dernière observation : date LAST_UPDATE de l'INSEE", () => {
    expect(
      computeReleasedAt({ indexType: "IRL", year: 2026, quarter: 3, isLatest: true, lastUpdate, dateJo: new Date("2026-10-16T00:00:00Z"), now: NOW })
    ).toEqual(lastUpdate);
  });

  it("observation récente sans LAST_UPDATE exploitable : date du constat, bornée par DATE_JO", () => {
    expect(computeReleasedAt({ indexType: "IRL", year: 2026, quarter: 3, isLatest: false, now: NOW })).toEqual(NOW);
    const dateJo = new Date("2026-10-14T00:00:00Z");
    expect(computeReleasedAt({ indexType: "IRL", year: 2026, quarter: 3, isLatest: false, dateJo, now: NOW })).toEqual(dateJo);
  });

  it("LAST_UPDATE antérieure à la fin du trimestre : ignorée", () => {
    expect(
      computeReleasedAt({ indexType: "IRL", year: 2026, quarter: 3, isLatest: true, lastUpdate: new Date("2026-09-01T00:00:00Z"), now: NOW })
    ).toEqual(NOW);
  });

  it("observation historique (import complet) : null → délai forfaitaire", () => {
    expect(computeReleasedAt({ indexType: "IRL", year: 2019, quarter: 1, isLatest: false, now: NOW })).toBeNull();
    expect(computeReleasedAt({ indexType: "ILC", year: 2026, quarter: 1, isLatest: false, now: NOW })).toBeNull();
  });
});

describe("isPlausibleQuarterlyVariation", () => {
  it("rejette une variation trimestrielle > 10 %", () => {
    expect(isPlausibleQuarterlyVariation(100, 109.9)).toBe(true);
    expect(isPlausibleQuarterlyVariation(100, 90)).toBe(true);
    expect(isPlausibleQuarterlyVariation(100, 111)).toBe(false);
    expect(isPlausibleQuarterlyVariation(148.06, 14.806)).toBe(false);
    expect(isPlausibleQuarterlyVariation(0, 1)).toBe(false);
  });
});

describe("applyInseeSeries", () => {
  it("crée les nouvelles observations avec releasedAt (LAST_UPDATE pour la dernière)", async () => {
    prismaMock.inseeIndex.findMany.mockResolvedValue([stored(2026, 1, 146.6)] as never);

    const res = await applyInseeSeries("IRL", parseSDMXSeries(IRL_XML), { now: NOW });

    expect(res).toMatchObject({ fetched: 3, created: 2, unchanged: 1, updated: 0, anomalies: [] });
    expect(prismaMock.inseeIndex.createMany).toHaveBeenCalledWith({
      skipDuplicates: true,
      data: [
        // T2 2026 : historique pour la synchro du 16/10 (plus de 60 j après la parution forfaitaire)
        { indexType: "IRL", year: 2026, quarter: 2, value: 148.37, publishedAt: NOW, releasedAt: null },
        { indexType: "IRL", year: 2026, quarter: 3, value: 148.06, publishedAt: NOW, releasedAt: new Date("2026-10-15T00:00:00Z") },
      ],
    });
    expect(prismaMock.inseeIndex.update).not.toHaveBeenCalled();
  });

  it("n'écrase jamais releasedAt : une observation déjà connue n'est ni recréée ni mise à jour", async () => {
    prismaMock.inseeIndex.findMany.mockResolvedValue([
      stored(2026, 1, 146.6),
      stored(2026, 2, 148.37),
      stored(2026, 3, 148.06),
    ] as never);

    const res = await applyInseeSeries("IRL", parseSDMXSeries(IRL_XML), { now: NOW });

    expect(res).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
    expect(prismaMock.inseeIndex.createMany).not.toHaveBeenCalled();
    expect(prismaMock.inseeIndex.update).not.toHaveBeenCalled();
  });

  it("valeur modifiée a posteriori : anomalie journalisée, rien n'est écrit", async () => {
    prismaMock.inseeIndex.findMany.mockResolvedValue([stored(2026, 1, 146.6), stored(2026, 2, 148.0), stored(2026, 3, 148.06)] as never);

    const res = await applyInseeSeries("IRL", parseSDMXSeries(IRL_XML), { now: NOW });

    expect(res.updated).toBe(0);
    expect(res.anomalies).toEqual([
      expect.objectContaining({ indexType: "IRL", year: 2026, quarter: 2, kind: "REVISED_VALUE", storedValue: 148.0, receivedValue: 148.37 }),
    ]);
    expect(prismaMock.inseeIndex.update).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it("acceptAnomalies : met à jour la valeur et valueChangedAt sans toucher releasedAt", async () => {
    prismaMock.inseeIndex.findMany.mockResolvedValue([stored(2026, 1, 146.6), stored(2026, 2, 148.0), stored(2026, 3, 148.06)] as never);

    const res = await applyInseeSeries("IRL", parseSDMXSeries(IRL_XML), { now: NOW, acceptAnomalies: true });

    expect(res).toMatchObject({ updated: 1, anomalies: [] });
    expect(prismaMock.inseeIndex.update).toHaveBeenCalledWith({
      where: { id: "id-2026-2" },
      data: { value: 148.37, valueChangedAt: NOW },
    });
  });

  it("acceptPeriods : n'accepte que la période et la valeur confirmées", async () => {
    prismaMock.inseeIndex.findMany.mockResolvedValue([stored(2026, 1, 146.6), stored(2026, 2, 148.0), stored(2026, 3, 148.06)] as never);

    // Valeur confirmée différente de la valeur reçue (148.37) : refus.
    const refused = await applyInseeSeries("IRL", parseSDMXSeries(IRL_XML), {
      now: NOW,
      acceptPeriods: [{ year: 2026, quarter: 2, value: 148.5 }],
    });
    expect(refused.updated).toBe(0);
    expect(refused.anomalies).toEqual([expect.objectContaining({ kind: "REVISED_VALUE", year: 2026, quarter: 2 })]);
    expect(prismaMock.inseeIndex.update).not.toHaveBeenCalled();

    const accepted = await applyInseeSeries("IRL", parseSDMXSeries(IRL_XML), {
      now: NOW,
      acceptPeriods: [{ year: 2026, quarter: 2, value: 148.37 }],
    });
    expect(accepted).toMatchObject({ updated: 1, anomalies: [] });
    expect(prismaMock.inseeIndex.update).toHaveBeenCalledWith({
      where: { id: "id-2026-2" },
      data: { value: 148.37, valueChangedAt: NOW },
    });
  });

  it("variation trimestrielle > 10 % : la nouvelle valeur n'est pas enregistrée", async () => {
    prismaMock.inseeIndex.findMany.mockResolvedValue([stored(2026, 2, 148.37)] as never);
    const xml = `<Series LAST_UPDATE="2026-10-15"><Obs TIME_PERIOD="2026-Q3" OBS_VALUE="14.806"/></Series>`;

    const res = await applyInseeSeries("IRL", parseSDMXSeries(xml), { now: NOW });

    expect(res.created).toBe(0);
    expect(res.anomalies).toEqual([expect.objectContaining({ kind: "QUARTERLY_JUMP", year: 2026, quarter: 3, receivedValue: 14.806 })]);
    expect(prismaMock.inseeIndex.createMany).not.toHaveBeenCalled();
  });

  it("contrôle aussi la variation entre deux nouvelles observations", async () => {
    const xml = `<Obs TIME_PERIOD="2026-Q1" OBS_VALUE="146.6"/><Obs TIME_PERIOD="2026-Q2" OBS_VALUE="1483.7"/>`;
    const res = await applyInseeSeries("IRL", parseSDMXSeries(xml), { now: NOW });
    expect(res.created).toBe(1);
    expect(res.anomalies).toHaveLength(1);
  });

  it("ignore les valeurs non numériques, nulles et les périodes invalides", async () => {
    const xml = `<Obs TIME_PERIOD="2026-Q1" OBS_VALUE="N/A"/><Obs TIME_PERIOD="bad" OBS_VALUE="1"/><Obs TIME_PERIOD="2026-Q2" OBS_VALUE="0"/><Obs TIME_PERIOD="2026-Q3" OBS_VALUE="148.06"/>`;
    const res = await applyInseeSeries("IRL", parseSDMXSeries(xml), { now: NOW });
    expect(res).toMatchObject({ fetched: 1, skipped: 3, created: 1 });
  });

  it("ne lit pas la base sans observation exploitable", async () => {
    const res = await applyInseeSeries("ICC", parseSDMXSeries("<data/>"), { now: NOW });
    expect(res.fetched).toBe(0);
    expect(prismaMock.inseeIndex.findMany).not.toHaveBeenCalled();
  });
});

describe("syncInseeIndexSeries", () => {
  function stubFetch(response: { ok: boolean; status?: number; text?: string }) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: response.ok,
      status: response.status ?? 200,
      text: vi.fn().mockResolvedValue(response.text ?? IRL_XML),
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("incrémental : 12 dernières observations ; full : historique complet", async () => {
    const fetchMock = stubFetch({ ok: true });
    await syncInseeIndexSeries({ indexTypes: ["IRL"], now: NOW });
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.insee.fr/series/BDM/data/SERIES_BDM/001515333?lastNObservations=12");

    await syncInseeIndexSeries({ indexTypes: ["ILC"], full: true, now: NOW });
    expect(fetchMock.mock.calls[1][0]).toBe("https://api.insee.fr/series/BDM/data/SERIES_BDM/001532540");
  });

  it("synchronise les 4 séries et agrège les compteurs", async () => {
    stubFetch({ ok: true });
    const res = await syncInseeIndexSeries({ now: NOW });
    expect(Object.keys(res.results)).toEqual(["IRL", "ILC", "ILAT", "ICC"]);
    expect(res.totalWritten).toBe(12);
    expect(res.anomalyCount).toBe(0);
    expect(res.errors).toEqual([]);
  });

  it("isole les erreurs HTTP par série", async () => {
    stubFetch({ ok: false, status: 503, text: "" });
    const res = await syncInseeIndexSeries({ indexTypes: ["IRL"], now: NOW });
    expect(res.errors).toEqual(["IRL : erreur INSEE (HTTP 503) pour la série 001515333"]);
    expect(res.results.IRL?.error).toMatch(/HTTP 503/);
  });

  it("erreur non-Error : message générique", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue("boom"));
    const res = await syncInseeIndexSeries({ indexTypes: ["IRL"], now: NOW });
    expect(res.errors).toEqual(["IRL : Erreur inconnue"]);
  });
});
