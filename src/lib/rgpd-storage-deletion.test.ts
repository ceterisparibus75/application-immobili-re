// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { remove, list, createClient } = vi.hoisted(() => {
  const remove = vi.fn();
  const list = vi.fn();
  return { remove, list, createClient: vi.fn(() => ({ storage: { from: vi.fn(() => ({ remove, list })) } })) };
});
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" },
}));

import {
  enqueueStorageDeletions,
  flushStorageDeletions,
  isInsuranceFolderEntry,
  retryPendingStorageDeletions,
} from "./rgpd-storage-deletion";

beforeEach(() => {
  remove.mockReset();
  list.mockReset();
  remove.mockResolvedValue({ data: [{}], error: null });
  list.mockResolvedValue({ data: [], error: null });
  prismaMock.rgpdStorageDeletion.deleteMany.mockResolvedValue({ count: 0 } as never);
  prismaMock.rgpdStorageDeletion.updateMany.mockResolvedValue({ count: 0 } as never);
  prismaMock.gdprRequest.findMany.mockResolvedValue([] as never);
});

describe("enqueueStorageDeletions", () => {
  it("n'inscrit que des chemins sûrs ou un dossier d'attestations, sans doublon", async () => {
    await enqueueStorageDeletions(prismaMock, [
      { storagePath: "documents/soc-1/a.pdf", tenantId: "t-1", gdprRequestId: "req-1" },
      { storagePath: "insurance/t-1/" },
      { storagePath: "../etc/passwd" },
      { storagePath: "insurance/" },
    ]);
    const call = prismaMock.rgpdStorageDeletion.createMany.mock.calls[0][0]!;
    expect(call.skipDuplicates).toBe(true);
    expect((call.data as Array<{ storagePath: string }>).map((d) => d.storagePath)).toEqual([
      "documents/soc-1/a.pdf",
      "insurance/t-1/",
    ]);
  });

  it("reconnaît strictement un dossier d'attestations", () => {
    expect(isInsuranceFolderEntry("insurance/t-1/")).toBe(true);
    expect(isInsuranceFolderEntry("insurance/")).toBe(false);
    expect(isInsuranceFolderEntry("insurance/t-1/a.pdf")).toBe(false);
    expect(isInsuranceFolderEntry("documents/soc-1/")).toBe(false);
  });
});

describe("flushStorageDeletions", () => {
  it("retire de la file les fichiers supprimés et vide le dossier d'attestations", async () => {
    list.mockResolvedValueOnce({ data: [{ name: "v1.pdf" }, { name: "v2.pdf" }], error: null });
    remove.mockResolvedValueOnce({ data: [{}], error: null }).mockResolvedValueOnce({ data: [{}, {}], error: null });

    const outcome = await flushStorageDeletions(["documents/soc-1/a.pdf", "insurance/t-1/"]);

    expect(outcome).toEqual({ filesDeleted: 3, pending: 0 });
    expect(remove).toHaveBeenNthCalledWith(2, ["insurance/t-1/v1.pdf", "insurance/t-1/v2.pdf"]);
    expect(prismaMock.rgpdStorageDeletion.deleteMany).toHaveBeenCalledWith({
      where: { storagePath: { in: ["documents/soc-1/a.pdf", "insurance/t-1/"] } },
    });
  });

  it("garde dans la file ce qui a échoué et note l'erreur", async () => {
    remove.mockResolvedValue({ data: null, error: { message: "Timeout" } });
    const outcome = await flushStorageDeletions(["documents/soc-1/a.pdf"]);
    expect(outcome).toEqual({ filesDeleted: 0, pending: 1 });
    expect(prismaMock.rgpdStorageDeletion.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.rgpdStorageDeletion.updateMany).toHaveBeenCalledWith({
      where: { storagePath: { in: ["documents/soc-1/a.pdf"] } },
      data: expect.objectContaining({ attempts: { increment: 1 }, lastError: "Timeout" }),
    });
  });
});

describe("retryPendingStorageDeletions", () => {
  it("reprend les fichiers en attente puis clôture les demandes dont tous les fichiers sont supprimés", async () => {
    prismaMock.rgpdStorageDeletion.findMany.mockResolvedValue([{ storagePath: "documents/soc-1/a.pdf" }] as never);
    prismaMock.gdprRequest.findMany.mockResolvedValue([{ id: "req-1" }, { id: "req-2" }] as never);
    prismaMock.rgpdStorageDeletion.count.mockResolvedValueOnce(0).mockResolvedValueOnce(2);
    prismaMock.gdprRequest.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await retryPendingStorageDeletions();

    expect(result).toEqual({ attempted: 1, filesDeleted: 1, stillPending: 0, requestsCompleted: 1 });
    expect(prismaMock.gdprRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: "files_pending" } })
    );
    expect(prismaMock.gdprRequest.updateMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.gdprRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req-1", status: "files_pending" },
      data: { status: "completed" },
    });
  });
});
