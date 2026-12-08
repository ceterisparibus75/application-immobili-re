import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { createAuditLog } from "@/lib/audit";
import { acceptInseeAnomaly, getLastInseeSyncAnomalies, syncInseeIndices } from "./insee-index";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";

const SDMX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<message:StructureSpecificData>
  <message:DataSet>
    <Series IDBANK="001515333" LAST_UPDATE="2025-04-15">
    <Obs TIME_PERIOD="2025-Q1" OBS_VALUE="145.78" STATUS="A" />
    <Obs TIME_PERIOD="2024-Q4" OBS_VALUE="143.20" STATUS="A" />
    </Series>
  </message:DataSet>
</message:StructureSpecificData>`;

function mockFetch(ok: boolean, text: string = SDMX_XML, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok,
    status,
    text: vi.fn().mockResolvedValue(text),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  prismaMock.inseeIndex.findMany.mockResolvedValue([] as never);
  prismaMock.inseeIndex.createMany.mockImplementation((async (args: { data: unknown[] }) => ({
    count: args.data.length,
  })) as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("syncInseeIndices", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await syncInseeIndices(SOCIETY_ID);
    expect(result.success).toBe(false);
  });

  it("retourne ForbiddenError si rôle insuffisant", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await syncInseeIndices(SOCIETY_ID, ["IRL"]);
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("synchronise tous les indices avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    mockFetch(true);

    const result = await syncInseeIndices(SOCIETY_ID);
    expect(result.success).toBe(true);
    // 4 séries × 2 observations chacune
    expect(prismaMock.inseeIndex.createMany).toHaveBeenCalledTimes(4);
    expect(result.data?.synced).toEqual({ IRL: 2, ILC: 2, ILAT: 2, ICC: 2 });
    expect(result.data?.errors).toHaveLength(0);
    expect(result.data?.anomalies).toHaveLength(0);
  });

  it("synchronise uniquement les séries demandées, en incrémental par défaut", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const fetchMock = mockFetch(true);

    const result = await syncInseeIndices(SOCIETY_ID, ["IRL"]);
    expect(result.data?.synced).toEqual({ IRL: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain("lastNObservations=12");
  });

  it("option full : historique complet", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const fetchMock = mockFetch(true);

    await syncInseeIndices(SOCIETY_ID, ["IRL"], { full: true });
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.insee.fr/series/BDM/data/SERIES_BDM/001515333");
  });

  it("enregistre une erreur si l'API INSEE répond avec un code d'erreur HTTP", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    mockFetch(false, "", 503);

    const result = await syncInseeIndices(SOCIETY_ID, ["IRL"]);
    expect(result.success).toBe(true);
    expect(result.data?.errors).toHaveLength(1);
    expect(result.data?.errors[0]).toMatch(/erreur INSEE/);
    expect(result.data?.synced["IRL"]).toBeUndefined();
  });

  it("enregistre une erreur si l'écriture BDD échoue", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    mockFetch(true);
    prismaMock.inseeIndex.createMany.mockRejectedValue(new Error("DB error"));

    const result = await syncInseeIndices(SOCIETY_ID, ["IRL"]);
    expect(result.success).toBe(true);
    expect(result.data?.errors).toEqual(["IRL : DB error"]);
  });

  it("ne remplace pas une valeur existante modifiée : anomalie remontée et auditée", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    mockFetch(true);
    prismaMock.inseeIndex.findMany.mockResolvedValue([
      { id: "a", year: 2024, quarter: 4, value: 143.2 },
      { id: "b", year: 2025, quarter: 1, value: 145.5 },
    ] as never);

    const result = await syncInseeIndices(SOCIETY_ID, ["IRL"]);
    expect(result.success).toBe(true);
    expect(result.data?.synced).toEqual({ IRL: 0 });
    expect(result.data?.anomalies).toEqual([
      expect.objectContaining({ indexType: "IRL", year: 2025, quarter: 1, kind: "REVISED_VALUE" }),
    ]);
    expect(prismaMock.inseeIndex.update).not.toHaveBeenCalled();
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: "InseeIndex",
        details: expect.objectContaining({
          anomalyCount: 1,
          anomalies: ["IRL T1 2025 REVISED_VALUE"],
          anomalyDetails: [expect.objectContaining({ storedValue: 145.5, receivedValue: 145.78 })],
        }),
      })
    );
  });

  it("retourne une erreur générique si createAuditLog échoue", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    mockFetch(true);
    vi.mocked(createAuditLog).mockRejectedValueOnce(new Error("audit KO"));

    const result = await syncInseeIndices(SOCIETY_ID, ["IRL"]);
    expect(result.success).toBe(false);
    expect(result.error).toContain("synchronisation");
  });
});

const ANOMALY = {
  indexType: "IRL",
  year: 2025,
  quarter: 1,
  kind: "REVISED_VALUE",
  storedValue: 145.5,
  receivedValue: 145.78,
  message: "valeur modifiée a posteriori par l'INSEE (145.5 → 145.78), non appliquée",
};

describe("getLastInseeSyncAnomalies", () => {
  it("réservé aux administrateurs", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await getLastInseeSyncAnomalies(SOCIETY_ID);
    expect(result.success).toBe(false);
    expect(prismaMock.auditLog.findFirst).not.toHaveBeenCalled();
  });

  it("aucune synchronisation manuelle → null", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.auditLog.findFirst.mockResolvedValue(null);
    expect(await getLastInseeSyncAnomalies(SOCIETY_ID)).toEqual({ success: true, data: null });
  });

  it("ne garde que les anomalies non résolues de la dernière synchro", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    const syncedAt = new Date(2026, 11, 7);
    const jump = { ...ANOMALY, quarter: 2, kind: "QUARTERLY_JUMP", storedValue: null, receivedValue: 14.6 };
    const resolved = { ...ANOMALY, indexType: "ILC", receivedValue: 135 };
    prismaMock.auditLog.findFirst.mockResolvedValue({
      createdAt: syncedAt,
      details: { anomalyDetails: [ANOMALY, jump, resolved, { bogus: true }] },
    } as never);
    prismaMock.inseeIndex.findMany.mockResolvedValue([
      { indexType: "IRL", year: 2025, quarter: 1, value: 145.5 },
      { indexType: "ILC", year: 2025, quarter: 1, value: 135 },
    ] as never);

    const result = await getLastInseeSyncAnomalies(SOCIETY_ID);
    expect(result.success).toBe(true);
    expect(result.data?.syncedAt).toEqual(syncedAt);
    expect(result.data?.anomalies).toEqual([ANOMALY, jump]);
    expect(prismaMock.auditLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societyId: SOCIETY_ID, entity: "InseeIndex", entityId: "sync" } }),
    );
  });
});

describe("acceptInseeAnomaly", () => {
  const input = { indexType: "IRL" as const, year: 2025, quarter: 1, receivedValue: 145.78, confirmed: true as const };

  const asSuperAdmin = () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValue([{ role: "SUPER_ADMIN" }] as never);
  };

  it("refuse un administrateur de société qui n'est pas super-administrateur", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValue([{ role: "ADMIN_SOCIETE" }] as never);
    const result = await acceptInseeAnomaly(SOCIETY_ID, input);
    expect(result.success).toBe(false);
    expect(prismaMock.inseeIndex.update).not.toHaveBeenCalled();
  });

  it("réservé aux administrateurs", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await acceptInseeAnomaly(SOCIETY_ID, input);
    expect(result.success).toBe(false);
    expect(prismaMock.inseeIndex.update).not.toHaveBeenCalled();
  });

  it("exige une confirmation explicite", async () => {
    asSuperAdmin();
    const result = await acceptInseeAnomaly(SOCIETY_ID, { ...input, confirmed: false as unknown as true });
    expect(result).toEqual({ success: false, error: "Confirmation explicite requise" });
  });

  it("applique la valeur confirmée, uniquement pour ce trimestre, et l'audite", async () => {
    asSuperAdmin();
    mockFetch(true);
    prismaMock.inseeIndex.findFirst
      .mockResolvedValueOnce({ value: 145.5 } as never)
      .mockResolvedValueOnce({ value: 145.78 } as never);
    prismaMock.inseeIndex.findMany.mockResolvedValue([
      { id: "a", year: 2024, quarter: 4, value: 143.2 },
      { id: "b", year: 2025, quarter: 1, value: 145.5 },
    ] as never);

    const result = await acceptInseeAnomaly(SOCIETY_ID, input);
    expect(result).toEqual({ success: true, data: { previousValue: 145.5, acceptedValue: 145.78 } });
    expect(prismaMock.inseeIndex.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "b" }, data: expect.objectContaining({ value: 145.78 }) }),
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: SOCIETY_ID,
        entity: "InseeIndex",
        entityId: "IRL-2025-T1",
        details: expect.objectContaining({
          event: "FORCE_ACCEPT_INSEE_VALUE",
          previousValue: 145.5,
          acceptedValue: 145.78,
          confirmed: true,
        }),
      }),
    );
  });

  it("refuse si l'INSEE ne renvoie plus la valeur confirmée", async () => {
    vi.mocked(createAuditLog).mockClear();
    asSuperAdmin();
    mockFetch(true);
    prismaMock.inseeIndex.findFirst
      .mockResolvedValueOnce({ value: 145.5 } as never)
      .mockResolvedValueOnce({ value: 145.5 } as never);
    prismaMock.inseeIndex.findMany.mockResolvedValue([{ id: "b", year: 2025, quarter: 1, value: 145.5 }] as never);

    const result = await acceptInseeAnomaly(SOCIETY_ID, { ...input, receivedValue: 146 });
    expect(result.success).toBe(false);
    expect(result.error).toContain("ne renvoie plus");
    expect(prismaMock.inseeIndex.update).not.toHaveBeenCalled();
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("valeur déjà enregistrée → erreur sans appel INSEE", async () => {
    asSuperAdmin();
    const fetchMock = mockFetch(true);
    prismaMock.inseeIndex.findFirst.mockResolvedValueOnce({ value: 145.78 } as never);
    const result = await acceptInseeAnomaly(SOCIETY_ID, input);
    expect(result).toEqual({ success: false, error: "Cette valeur est déjà enregistrée" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
