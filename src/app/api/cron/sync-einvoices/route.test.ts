import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: { CRON_SECRET: "cron-secret" } }));

const { isEInvoicingConfigured } = vi.hoisted(() => ({
  isEInvoicingConfigured: vi.fn().mockReturnValue(true),
}));
const { syncReceivedInvoicesForSociety } = vi.hoisted(() => ({
  syncReceivedInvoicesForSociety: vi.fn(),
}));

vi.mock("@/lib/pa-client", () => ({ isEInvoicingConfigured }));
vi.mock("@/lib/einvoicing-sync", () => ({ syncReceivedInvoicesForSociety, SYNC_TIME_BUDGET_MS: 200_000 }));
vi.mock("@/lib/einvoicing-payment-report", () => ({
  reportCollectedInvoices: vi.fn().mockResolvedValue({ reported: 0, refused: 0, failed: 0 }),
}));

import { GET, maxDuration } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  isEInvoicingConfigured.mockReturnValue(true);
  syncReceivedInvoicesForSociety.mockResolvedValue({ success: true, data: { created: 0, updated: 0 } });
  prismaMock.society.findMany.mockResolvedValue([]);
});

describe("GET /api/cron/sync-einvoices", () => {
  it("retourne 401 si Authorization manquant ou incorrect", async () => {
    const responseNoHeader = await GET(new Request("http://localhost/api/cron/sync-einvoices") as never);
    expect(responseNoHeader.status).toBe(401);

    const responseWrong = await GET(
      new Request("http://localhost/api/cron/sync-einvoices", {
        headers: { Authorization: "Bearer wrong" },
      }) as never
    );
    expect(responseWrong.status).toBe(401);
  });

  it("retourne 200 avec message si la facturation électronique n'est pas configurée", async () => {
    isEInvoicingConfigured.mockReturnValue(false);

    const response = await GET(
      new Request("http://localhost/api/cron/sync-einvoices", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.message).toContain("non configurée");
    expect(prismaMock.society.findMany).not.toHaveBeenCalled();
  });

  it("retourne 0 sociétés si aucune n'est inscrite à l'annuaire PPF", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/sync-einvoices", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ societies: 0, created: 0, updated: 0, errors: 0 });
  });

  it("synchronise les factures reçues pour chaque société inscrite", async () => {
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI Dupont", siret: "12345678901234" },
      { id: "soc-2", name: "SARL Martin", siret: "98765432109876" },
    ] as never);
    syncReceivedInvoicesForSociety
      .mockResolvedValueOnce({ success: true, data: { created: 3, updated: 1 } })
      .mockResolvedValueOnce({ success: true, data: { created: 0, updated: 2 } });

    const response = await GET(
      new Request("http://localhost/api/cron/sync-einvoices", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.societies).toBe(2);
    expect(body.created).toBe(3);
    expect(body.updated).toBe(3);
    expect(body.errors).toBe(0);
    expect(syncReceivedInvoicesForSociety).toHaveBeenCalledWith("soc-1", "12345678901234", "system", expect.anything());
    expect(syncReceivedInvoicesForSociety).toHaveBeenCalledWith("soc-2", "98765432109876", "system", expect.anything());
  });

  it("enregistre une erreur dans le résumé si syncReceivedInvoicesForSociety échoue pour une société", async () => {
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-err", name: "SCI Erreur", siret: "11111111111111" },
    ] as never);
    syncReceivedInvoicesForSociety.mockResolvedValue({ success: false, error: "PA timeout" });

    const response = await GET(
      new Request("http://localhost/api/cron/sync-einvoices", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.errors).toBe(1);
    expect(body.summary[0].error).toBe("PA timeout");
  });

  it("capture les exceptions et les ajoute au résumé", async () => {
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-ex", name: "SCI Exception", siret: "22222222222222" },
    ] as never);
    syncReceivedInvoicesForSociety.mockRejectedValue(new Error("Network error"));

    const response = await GET(
      new Request("http://localhost/api/cron/sync-einvoices", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.errors).toBe(1);
    expect(body.summary[0].error).toBe("Network error");
  });

  it("revue adverse — durée maximale déclarée et échéance commune à toutes les sociétés : les suivantes sont reportées au passage suivant", async () => {
    expect(maxDuration).toBe(300);
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI Un", siret: "11111111111111" },
      { id: "soc-2", name: "SCI Deux", siret: "22222222222222" },
      { id: "soc-3", name: "SCI Trois", siret: "33333333333333" },
    ] as never);
    let clock = 3 * 3_600_000; // heure n° 3 : départ à la société d'indice 3 % 3 = 0
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    syncReceivedInvoicesForSociety.mockImplementation(async () => {
      clock += 150_000; // chaque société consomme 150 s
      return { success: true, data: { created: 1, updated: 0 } };
    });
    try {
      const response = await GET(
        new Request("http://localhost/api/cron/sync-einvoices", { headers: { Authorization: "Bearer cron-secret" } }) as never
      );
      const body = await response.json();
      expect(response.status).toBe(200);
      expect(syncReceivedInvoicesForSociety).toHaveBeenCalledTimes(2);
      expect(syncReceivedInvoicesForSociety).toHaveBeenCalledWith("soc-1", "11111111111111", "system", { deadline: 3 * 3_600_000 + 200_000 });
      expect(syncReceivedInvoicesForSociety).toHaveBeenCalledWith("soc-2", "22222222222222", "system", { deadline: 3 * 3_600_000 + 200_000 });
      expect(body.deferred).toBe(1);
      expect(body.summary.at(-1)).toMatchObject({ societyId: "soc-3", deferred: true });
      expect(body.errors).toBe(0);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("revue adverse — le point de départ tourne d'une société à chaque heure (pas de privation durable)", async () => {
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-1", name: "SCI Un", siret: "11111111111111" },
      { id: "soc-2", name: "SCI Deux", siret: "22222222222222" },
      { id: "soc-3", name: "SCI Trois", siret: "33333333333333" },
    ] as never);
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(4 * 3_600_000); // heure n° 4 → indice 1
    try {
      await GET(new Request("http://localhost/api/cron/sync-einvoices", { headers: { Authorization: "Bearer cron-secret" } }) as never);
      expect(syncReceivedInvoicesForSociety.mock.calls.map((call) => call[0])).toEqual(["soc-2", "soc-3", "soc-1"]);
      expect(prismaMock.society.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: "asc" } }));
    } finally {
      nowSpy.mockRestore();
    }
  });
});
