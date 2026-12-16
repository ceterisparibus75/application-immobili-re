import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: process.env }));

const SDMX_XML = `<?xml version="1.0"?>
<message:StructureSpecificData>
  <message:DataSet>
    <Series LAST_UPDATE="2026-01-15">
    <Obs TIME_PERIOD="2025-Q4" OBS_VALUE="145.78" STATUS="A" />
    <Obs TIME_PERIOD="2025-Q3" OBS_VALUE="144.20" STATUS="A" />
    </Series>
  </message:DataSet>
</message:StructureSpecificData>`;

function mockFetchOk(xml = SDMX_XML) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: vi.fn().mockResolvedValue(xml) });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function cronRequest(url = "http://localhost/api/cron/sync-indices") {
  return new Request(url, { headers: { Authorization: "Bearer cron-secret" } }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  process.env.CRON_SECRET = "cron-secret";
  prismaMock.inseeIndex.findMany.mockResolvedValue([] as never);
  prismaMock.inseeIndex.createMany.mockImplementation((async (args: { data: unknown[] }) => ({
    count: args.data.length,
  })) as never);
  mockFetchOk();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CRON_SECRET;
});

import { GET } from "./route";

describe("GET /api/cron/sync-indices", () => {
  it("retourne 401 si CRON_SECRET non configuré ou header manquant", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/sync-indices") as never);
    expect(response.status).toBe(401);
    process.env.CRON_SECRET = "cron-secret";
  });

  it("retourne 401 si Authorization incorrect", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/sync-indices", {
        headers: { Authorization: "Bearer wrong" },
      }) as never
    );
    expect(response.status).toBe(401);
  });

  it("synchronise les 4 séries INSEE en incrémental", async () => {
    const fetchMock = mockFetchOk();
    const response = await GET(cronRequest());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, full: false, anomalyCount: 0, errors: [] });
    expect(prismaMock.inseeIndex.createMany).toHaveBeenCalledTimes(4);
    expect(body.results.IRL).toEqual({ synced: 2, anomalies: 0 });
    expect(body.results.ICC.synced).toBe(2);
    expect(fetchMock.mock.calls[0][0]).toContain("lastNObservations=12");
  });

  it("?full=1 : import de l'historique complet", async () => {
    const fetchMock = mockFetchOk();
    const response = await GET(cronRequest("http://localhost/api/cron/sync-indices?full=1"));
    const body = await response.json();
    expect(body.full).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.insee.fr/series/BDM/data/SERIES_BDM/001515333");
  });

  it("remonte les anomalies sans écraser les valeurs", async () => {
    prismaMock.inseeIndex.findMany.mockResolvedValue([
      { id: "a", year: 2025, quarter: 3, value: 144.2 },
      { id: "b", year: 2025, quarter: 4, value: 145.0 },
    ] as never);

    const response = await GET(cronRequest());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.anomalyCount).toBe(4);
    expect(body.results.IRL).toEqual({ synced: 0, anomalies: 1 });
    expect(body.anomalies[0]).toMatchObject({ indexType: "IRL", year: 2025, quarter: 4, kind: "REVISED_VALUE" });
    expect(prismaMock.inseeIndex.update).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it("enregistre une erreur dans results si l'API INSEE échoue pour une série", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 503, text: vi.fn().mockResolvedValue("") })
    );

    const response = await GET(cronRequest());
    const body = await response.json();
    // Les quatre séries en échec : échec total (A248).
    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.outcome).toBe("failure");
    expect(body.results.IRL.synced).toBe(0);
    expect(body.results.IRL.error).toBeTruthy();
    expect(body.errors).toHaveLength(4);
    expect(prismaMock.inseeIndex.createMany).not.toHaveBeenCalled();
  });
});
