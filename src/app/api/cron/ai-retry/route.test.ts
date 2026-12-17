import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: process.env }));

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "cron-secret";
  vi.stubGlobal(
    "setTimeout",
    (fn: () => void) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; }
  );
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CRON_SECRET;
});

import { GET } from "./route";

describe("GET /api/cron/ai-retry", () => {
  it("retourne 500 si CRON_SECRET non configuré", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/ai-retry") as never);
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe("CRON_NOT_CONFIGURED");
  });

  it("retourne 401 si Authorization manquant", async () => {
    const response = await GET(new Request("http://localhost/api/cron/ai-retry") as never);
    expect(response.status).toBe(401);
  });

  it("retourne 401 si Authorization incorrect", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/ai-retry", {
        headers: { Authorization: "Bearer wrong-secret" },
      }) as never
    );
    expect(response.status).toBe(401);
  });

  it("retourne 0 documents à retraiter si la liste est vide", async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    const response = await GET(
      new Request("http://localhost/api/cron/ai-retry", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, retried: 0, message: "Aucun document à retraiter" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retente les documents en erreur et compte les succès et échecs", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ id: "doc-1" }, { id: "doc-2" }] as never);
    vi.mocked(fetch)
      .mockResolvedValueOnce({ ok: true, status: 200 } as never)
      .mockResolvedValueOnce({ ok: false, status: 422 } as never);

    const response = await GET(
      new Request("http://localhost/api/cron/ai-retry", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(207);
    expect(body).toEqual({ success: false, outcome: "partial", total: 2, retried: 1, failed: 1, skipped: 0 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("sélection par la requête de la reprise (dernière version seule, décision du 17/12/2026)", async () => {
    prismaMock.$queryRaw.mockResolvedValue([] as never);
    await GET(
      new Request("http://localhost/api/cron/ai-retry", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const sql = (prismaMock.$queryRaw.mock.calls[0][0] as unknown as { text: string }).text;
    expect(sql).toContain('n."versionNumber" > d."versionNumber"');
    expect(prismaMock.document.findMany).not.toHaveBeenCalled();
  });

  it("revue R17 — version remplacée ou déjà lue entre la sélection et l'appel : ni échec, ni essai compté, pas de 500", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ id: "doc-1" }, { id: "doc-2" }] as never);
    vi.mocked(fetch)
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ code: "SUPERSEDED" }) } as never)
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ code: "ALREADY_READ" }) } as never);
    const response = await GET(
      new Request("http://localhost/api/cron/ai-retry", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ total: 2, retried: 0, failed: 0, skipped: 2, success: true });
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("compte un échec si fetch rejette", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ id: "doc-1" }] as never);
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network error"));

    const response = await GET(
      new Request("http://localhost/api/cron/ai-retry", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, outcome: "failure", total: 1, retried: 0, failed: 1, skipped: 0 });
  });

  it("retourne 500 si la BDD échoue", async () => {
    prismaMock.$queryRaw.mockRejectedValue(new Error("DB error"));
    const response = await GET(
      new Request("http://localhost/api/cron/ai-retry", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(response.status).toBe(500);
  });

  describe("issue du passage (A248) et échecs de transport (A249)", () => {
    const req = () =>
      new Request("http://localhost/api/cron/ai-retry", { headers: { Authorization: "Bearer cron-secret" } }) as never;

    it("toutes les relances en échec → HTTP 500, success false, outcome failure", async () => {
      prismaMock.$queryRaw.mockResolvedValue([{ id: "doc-1" }, { id: "doc-2" }] as never);
      vi.mocked(fetch).mockResolvedValue({ ok: false, status: 500 } as never);

      const response = await GET(req());
      const body = await response.json();
      expect(response.status).toBe(500);
      expect(body).toMatchObject({ success: false, outcome: "failure", total: 2, retried: 0, failed: 2 });
    });

    it("compte un essai quand l'appel n'atteint pas la route d'analyse (transport), sauf si la route a déjà enregistré l'issue", async () => {
      prismaMock.$queryRaw.mockResolvedValue([{ id: "doc-1" }] as never);
      vi.mocked(fetch).mockRejectedValueOnce(new Error("fetch failed"));

      await GET(req());

      expect(prismaMock.document.updateMany).toHaveBeenCalledTimes(1);
      const args = prismaMock.document.updateMany.mock.calls[0][0] as {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      };
      expect(args.where).toMatchObject({ id: "doc-1", aiStatus: { in: ["error", "pending"] } });
      // Condition : aucune issue datée depuis le début de l'appel (quota → pas d'essai, A66).
      expect(JSON.stringify(args.where.OR)).toContain("aiLastErrorAt");
      expect(args.data).toMatchObject({ aiStatus: "error", aiRetryCount: { increment: 1 } });
    });

    it("la file avance : 20 documents en échec de transport consomment chacun un essai", async () => {
      const docs = Array.from({ length: 20 }, (_, i) => ({ id: `doc-${i + 1}` }));
      prismaMock.$queryRaw.mockResolvedValue(docs as never);
      vi.mocked(fetch).mockRejectedValue(new Error("ECONNRESET"));

      await GET(req());

      expect(prismaMock.document.updateMany).toHaveBeenCalledTimes(20);
    });
  });
});
