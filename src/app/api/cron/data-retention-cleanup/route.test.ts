import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: process.env }));
const anonymizeTenant = vi.hoisted(() => vi.fn());
const retryPendingStorageDeletions = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rgpd-storage-deletion", () => ({ retryPendingStorageDeletions }));
vi.mock("@/lib/rgpd-anonymize", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rgpd-anonymize")>()),
  anonymizeTenant,
}));

import { GET } from "./route";

const CRON_SECRET = "cron-secret-test";

function makeRequest(auth?: string) {
  return new Request("http://localhost/api/cron/data-retention-cleanup", {
    headers: auth ? { Authorization: auth } : {},
  }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = CRON_SECRET;
  prismaMock.auditLog.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.gdprRequest.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.consent.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.notification.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.tenant.findMany.mockResolvedValue([]);
  prismaMock.emailDeliveryEvent.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.emailDeliveryProof.deleteMany.mockResolvedValue({ count: 0 });
  retryPendingStorageDeletions.mockResolvedValue({ attempted: 0, filesDeleted: 0, stillPending: 0, requestsCompleted: 0 });
});

describe("GET /api/cron/data-retention-cleanup", () => {
  it("retourne 401 sans Authorization header", async () => {
    const res = await GET(makeRequest());
    expect(res.status).toBe(401);
  });

  it("retourne 401 avec un secret incorrect", async () => {
    const res = await GET(makeRequest("Bearer mauvais-secret"));
    expect(res.status).toBe(401);
  });

  it("retourne 200 avec le rapport de purge RGPD", async () => {
    prismaMock.auditLog.deleteMany.mockResolvedValue({ count: 42 });
    prismaMock.gdprRequest.deleteMany.mockResolvedValue({ count: 3 });
    prismaMock.consent.deleteMany.mockResolvedValue({ count: 7 });
    prismaMock.notification.deleteMany.mockResolvedValue({ count: 150 });

    const res = await GET(makeRequest(`Bearer ${CRON_SECRET}`));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.auditDeleted).toBe(42);
    expect(body.gdprDeleted).toBe(3);
    expect(body.consentDeleted).toBe(7);
    expect(body.notificationsDeleted).toBe(150);
    expect(prismaMock.notification.deleteMany).toHaveBeenCalledWith({
      where: { type: { not: "WORK_ITEM_ASSIGNED" }, isRead: true, createdAt: { lt: expect.any(Date) } },
    });
    expect(body.anonymized).toBe(0);
  });

  it("A252 — reprend les fichiers restant à supprimer après une anonymisation", async () => {
    retryPendingStorageDeletions.mockResolvedValue({ attempted: 3, filesDeleted: 2, stillPending: 1, requestsCompleted: 1 });

    const res = await GET(makeRequest(`Bearer ${CRON_SECRET}`));
    const body = await res.json();

    expect(res.status).toBe(207);
    expect(retryPendingStorageDeletions).toHaveBeenCalledTimes(1);
    expect(body.storageDeletions).toEqual({ attempted: 3, filesDeleted: 2, stillPending: 1, requestsCompleted: 1 });
  });

  it("A252 — un échec de la reprise des fichiers n'interrompt pas la purge", async () => {
    retryPendingStorageDeletions.mockRejectedValue(new Error("base indisponible"));
    const res = await GET(makeRequest(`Bearer ${CRON_SECRET}`));
    const body = await res.json();
    expect(res.status).toBe(207);
    expect(body.storageDeletions).toEqual({ error: "Reprise des suppressions de fichiers échouée" });
  });

  it("anonymise les locataires archives eligibles (sortie effective > 5 ans)", async () => {
    const longAgo = new Date(Date.now() - 5 * 365 * 24 * 60 * 60 * 1000 - 1000);
    prismaMock.tenant.findMany.mockResolvedValue([
      {
        id: "tenant-old",
        societyId: "soc-1",
        leases: [{ status: "RESILIE", exitDate: longAgo }],
      } as never,
    ]);
    anonymizeTenant.mockResolvedValue({ tenantId: "tenant-old", alreadyAnonymized: false, documentsDeleted: 0, filesDeleted: 0 });

    const res = await GET(makeRequest(`Bearer ${CRON_SECRET}`));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.anonymized).toBe(1);
    // Même anonymisation que la route des demandes RGPD (préfixe unique, données liées)
    expect(anonymizeTenant).toHaveBeenCalledWith("soc-1", "tenant-old", [], { onlyIfStillArchived: { deletedAt: null } });
  });

  describe("A63 — date de référence = dernière sortie effective", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-15T03:00:00Z"));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("n'anonymise pas un locataire resté dans les lieux après la fin contractuelle (fin 30/06/2020, sortie 01/03/2026)", async () => {
      prismaMock.tenant.findMany.mockResolvedValue([
        {
          id: "tenant-reste",
          societyId: "soc-1",
          leases: [
            { status: "RESILIE", endDate: new Date("2020-06-30"), exitDate: new Date("2026-03-01") },
          ],
        } as never,
      ]);

      const res = await GET(makeRequest(`Bearer ${CRON_SECRET}`));
      const body = await res.json();

      expect(body.anonymized).toBe(0);
      expect(anonymizeTenant).not.toHaveBeenCalled();
    });

    it("n'anonymise pas un bail en tacite reconduction (actif, fin passée, sans sortie)", async () => {
      prismaMock.tenant.findMany.mockResolvedValue([
        {
          id: "tenant-tacite",
          societyId: "soc-1",
          leases: [{ status: "EN_COURS", endDate: new Date("2020-06-30"), exitDate: null }],
        } as never,
      ]);

      const body = await (await GET(makeRequest(`Bearer ${CRON_SECRET}`))).json();

      expect(body.anonymized).toBe(0);
      expect(anonymizeTenant).not.toHaveBeenCalled();
    });

    it("filtre en base sur la sortie effective, les procédures, les impayés et l'activité récente", async () => {
      await GET(makeRequest(`Bearer ${CRON_SECRET}`));

      const cutoff = new Date(new Date("2026-12-15T03:00:00Z").getTime() - 5 * 365 * 24 * 60 * 60 * 1000);
      const where = prismaMock.tenant.findMany.mock.calls[0][0]!.where as Record<string, unknown>;
      expect(where.isActive).toBe(false);
      expect(where.leases).toMatchObject({
        every: {
          status: "RESILIE",
          exitDate: { not: null, lt: cutoff },
          legalEvents: { none: { status: { in: ["OUVERT", "EN_COURS"] } } },
        },
      });
      expect(JSON.stringify(where.leases)).not.toContain("endDate");
      expect(where.invoices).toBeDefined();
      expect(where.balanceAdjustments).toBeDefined();
      expect(where.documents).toEqual({ none: { createdAt: { gte: cutoff } } });
    });
  });

  it("exclut les locataires déjà anonymisés (nouveau et ancien préfixe)", async () => {
    await GET(makeRequest(`Bearer ${CRON_SECRET}`));

    expect(prismaMock.tenant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          NOT: [{ email: { startsWith: "anonymized_" } }, { email: { startsWith: "anonymise-" } }],
        }),
      })
    );
  });

  it("ne traite pas les locataires sans bail", async () => {
    prismaMock.tenant.findMany.mockResolvedValue([
      { id: "tenant-no-lease", societyId: "soc-1", leases: [] } as never,
    ]);

    const res = await GET(makeRequest(`Bearer ${CRON_SECRET}`));
    const body = await res.json();

    expect(body.anonymized).toBe(0);
    expect(anonymizeTenant).not.toHaveBeenCalled();
  });

  it("A73 — filtre l'éligibilité en base (au moins un bail), trie par id et limite après filtrage", async () => {
    // 100 locataires archivés sans bail + 1 éligible : la base ne renvoie que l'éligible.
    const longAgo = new Date(Date.now() - 6 * 365 * 24 * 60 * 60 * 1000);
    prismaMock.tenant.findMany.mockResolvedValue([
      { id: "tenant-eligible", societyId: "soc-1", leases: [{ status: "RESILIE", exitDate: longAgo }] } as never,
    ]);
    anonymizeTenant.mockResolvedValue({ tenantId: "tenant-eligible", alreadyAnonymized: false, documentsDeleted: 0, filesDeleted: 0 });

    const body = await (await GET(makeRequest(`Bearer ${CRON_SECRET}`))).json();

    expect(body.anonymized).toBe(1);
    const args = prismaMock.tenant.findMany.mock.calls[0][0]!;
    expect((args.where as { leases: { some?: unknown } }).leases.some).toEqual({});
    expect(args.orderBy).toEqual([{ retentionAttemptAt: { sort: "asc", nulls: "first" } }, { id: "asc" }]);
    expect(args.take).toBe(100);
  });

  it("relecture adverse — transmet l'état d'archivage lu et compte à part une fiche restaurée entre-temps", async () => {
    const longAgo = new Date(Date.now() - 6 * 365 * 24 * 60 * 60 * 1000);
    const archivedAt = new Date("2020-03-01T00:00:00Z");
    prismaMock.tenant.findMany.mockResolvedValue([
      { id: "tenant-restaure", societyId: "soc-1", deletedAt: archivedAt, leases: [{ status: "RESILIE", exitDate: longAgo }] } as never,
    ]);
    anonymizeTenant.mockResolvedValue({ tenantId: "tenant-restaure", alreadyAnonymized: false, documentsDeleted: 0, filesDeleted: 0, skipped: "restored" });

    const body = await (await GET(makeRequest(`Bearer ${CRON_SECRET}`))).json();

    expect(anonymizeTenant).toHaveBeenCalledWith("soc-1", "tenant-restaure", [], { onlyIfStillArchived: { deletedAt: archivedAt } });
    expect(prismaMock.tenant.findMany.mock.calls[0][0]!.select).toEqual(expect.objectContaining({ deletedAt: true }));
    expect(body.anonymized).toBe(0);
    expect(body.anonymizationSkipped).toBe(1);
  });

  it("purge les consentements revoques", async () => {
    prismaMock.consent.deleteMany.mockResolvedValue({ count: 5 });

    const res = await GET(makeRequest(`Bearer ${CRON_SECRET}`));
    const body = await res.json();

    expect(body.consentDeleted).toBe(5);
    expect(prismaMock.consent.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isGranted: false }),
      })
    );
  });

  it("revue adverse 16/12/2026 — purge les fiches d'attente d'événements Resend (resend_unmatched) de plus de 30 jours et leurs événements", async () => {
    prismaMock.emailDeliveryEvent.deleteMany.mockResolvedValue({ count: 4 });
    prismaMock.emailDeliveryProof.deleteMany.mockResolvedValue({ count: 2 });
    const before = Date.now();

    const body = await (await GET(makeRequest(`Bearer ${CRON_SECRET}`))).json();

    expect(body.unmatchedResendHoldersDeleted).toBe(2);
    const proofWhere = prismaMock.emailDeliveryProof.deleteMany.mock.calls[0][0]!.where as {
      provider: string;
      createdAt: { lt: Date };
    };
    expect(proofWhere.provider).toBe("resend_unmatched");
    const ageDays = (before - proofWhere.createdAt.lt.getTime()) / (24 * 60 * 60 * 1000);
    expect(Math.round(ageDays)).toBe(30);
    expect(prismaMock.emailDeliveryEvent.deleteMany).toHaveBeenCalledWith({
      where: { proof: { provider: "resend_unmatched", createdAt: { lt: proofWhere.createdAt.lt } } },
    });
  });

  it("revue adverse 16/12/2026 — un échec de la purge des fiches d'attente n'interrompt pas la purge", async () => {
    prismaMock.emailDeliveryEvent.deleteMany.mockRejectedValue(new Error("base indisponible"));
    const res = await GET(makeRequest(`Bearer ${CRON_SECRET}`));
    const body = await res.json();
    expect(res.status).toBe(207);
    expect(body.unmatchedResendHoldersDeleted).toEqual({ error: "Purge des événements Resend en attente échouée" });
  });
});

it("T04 signale une anonymisation échouée", async () => {
  prismaMock.tenant.findMany.mockResolvedValue([
    { id: "a", societyId: "s", leases: [{ status: "RESILIE", exitDate: new Date("2000-01-01") }] },
  ] as never);
  prismaMock.emailDeliveryProof.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.emailDeliveryEvent.deleteMany.mockResolvedValue({ count: 0 });
  anonymizeTenant.mockRejectedValue(new Error("incident simulé"));
  const response = await GET(makeRequest("Bearer " + CRON_SECRET));
  expect(anonymizeTenant).toHaveBeenCalledTimes(1);
  const body = await response.json();
  expect(response.status).toBe(207);
  expect(body).toMatchObject({ success: false, anonymized: 0, anonymizationSkipped: 0 });
  expect(body.anonymizationFailed).toBe(1);
  expect(prismaMock.tenant.updateMany).toHaveBeenCalled();
});
