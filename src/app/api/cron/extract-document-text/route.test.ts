import { beforeEach, describe, expect, it, vi } from "vitest";

const { runTextBackfill } = vi.hoisted(() => ({ runTextBackfill: vi.fn() }));
vi.mock("@/lib/document-text-backfill", () => ({ runTextBackfill }));
vi.mock("@/lib/env", () => ({ env: { CRON_SECRET: "cron-secret" } }));

import { GET } from "./route";

const call = (auth = "Bearer cron-secret") =>
  GET(new Request("http://localhost/api/cron/extract-document-text", { headers: { Authorization: auth } }) as never);
const report = (r: Record<string, unknown>) => ({ total: 0, batches: 0, extracted: 0, empty: 0, unreadable: 0, missing: 0, tooLarge: 0, unavailable: 0, refused: 0, skipped: 0, stoppedReason: null, ...r });

describe("GET /api/cron/extract-document-text", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuse sans le secret", async () => {
    expect((await call("Bearer x")).status).toBe(401);
    expect(runTextBackfill).not.toHaveBeenCalled();
  });

  it("rien à extraire", async () => {
    runTextBackfill.mockResolvedValue(report({}));
    expect(await (await call()).json()).toEqual({ success: true, total: 0, message: "Aucun document à extraire" });
  });

  it("passage réussi : 200", async () => {
    runTextBackfill.mockResolvedValue(report({ total: 3, extracted: 2, empty: 1 }));
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, extracted: 2, empty: 1 });
  });

  it("stockage indisponible : échec (500), pour la supervision", async () => {
    runTextBackfill.mockResolvedValue(report({ total: 3, unavailable: 3, stoppedReason: "storage-unavailable" }));
    expect((await call()).status).toBe(500);
  });

  it("stockage non configuré, rien tenté : échec (500), pas « rien à extraire »", async () => {
    runTextBackfill.mockResolvedValue(report({ stoppedReason: "storage-misconfigured" }));
    expect((await call()).status).toBe(500);
  });

  it("analyse impossible avant tout document : échec (500)", async () => {
    runTextBackfill.mockResolvedValue(report({ stoppedReason: "parser-unavailable" }));
    expect((await call()).status).toBe(500);
  });

  it("configuration en cause après des réussites : partiel (207)", async () => {
    runTextBackfill.mockResolvedValue(report({ total: 2, extracted: 2, stoppedReason: "storage-misconfigured" }));
    expect((await call()).status).toBe(207);
  });

  it("fichiers absents, illisibles ou trop gros seulement : pas un échec (200)", async () => {
    runTextBackfill.mockResolvedValue(report({ total: 4, missing: 2, unreadable: 1, tooLarge: 1 }));
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, outcome: "success" });
  });

  it("refus du stockage écarté après des réussites : partiel (207)", async () => {
    runTextBackfill.mockResolvedValue(report({ total: 3, extracted: 2, refused: 1 }));
    expect((await call()).status).toBe(207);
  });

  it("limite de temps atteinte : pas un échec (200)", async () => {
    runTextBackfill.mockResolvedValue(report({ total: 3, extracted: 3, stoppedReason: "time-limit" }));
    expect((await call()).status).toBe(200);
  });

  it("échec passager isolé parmi des réussites : partiel (207)", async () => {
    runTextBackfill.mockResolvedValue(report({ total: 5, extracted: 4, unavailable: 1 }));
    expect((await call()).status).toBe(207);
  });
});
