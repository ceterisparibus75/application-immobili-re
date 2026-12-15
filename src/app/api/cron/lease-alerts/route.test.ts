import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: process.env }));
const SIGNATURES_SUMMARY = { archived: 0, archiveErrors: 0, reattached: 0, markedFailed: 0 };
vi.mock("@/lib/signature-archive", () => ({
  retryPendingSignatureWork: vi.fn(async () => SIGNATURES_SUMMARY),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-04-26T10:00:00.000Z"));
  process.env.CRON_SECRET = "cron-secret";
  prismaMock.lease.findMany.mockResolvedValue([]);
  prismaMock.diagnostic.findMany.mockResolvedValue([]);
});

import { GET } from "./route";

describe("GET /api/cron/lease-alerts", () => {
  it("retourne 500 si CRON_SECRET non configuré", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/lease-alerts") as never);
    expect(response.status).toBe(500);
    process.env.CRON_SECRET = "cron-secret";
  });

  it("retourne 401 si Authorization manquant", async () => {
    const response = await GET(new Request("http://localhost/api/cron/lease-alerts") as never);
    expect(response.status).toBe(401);
  });

  it("retourne 200 sans notifications si aucun bail ni diagnostic n'expire", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/lease-alerts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      scheduledExitsFinalized: 0,
      expiringLeases: 0,
      expiringDiagnostics: 0,
      notificationsCreated: 0,
      tenantTransfersApplied: 0,
      signatures: SIGNATURES_SUMMARY,
    });
  });

  const tenant = { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null };
  const lot = { number: "A1", building: { name: "Résidence des Lilas" } };
  const authorized = () =>
    new Request("http://localhost/api/cron/lease-alerts", {
      headers: { Authorization: "Bearer cron-secret" },
    }) as never;

  it("ne lit que les baux en cours, non sortis et non supprimés", async () => {
    await GET(authorized());
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null, exitDate: null, status: { not: "RESILIE" } },
      })
    );
  });

  it("alerte un bail commercial six mois (plus un mois de marge) avant son terme", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-1",
        societyId: "soc-1",
        leaseType: "COMMERCIAL_369",
        status: "EN_COURS",
        startDate: new Date("2017-10-26T00:00:00.000Z"),
        endDate: new Date("2026-10-25T00:00:00.000Z"),
        durationMonths: 108,
        exitDate: null,
        tenant,
        lot,
      },
    ] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }, { userId: "user-2" }] as never);
    prismaMock.notification.findFirst.mockResolvedValue(null);
    prismaMock.notification.create.mockResolvedValue({} as never);

    const response = await GET(authorized());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.expiringLeases).toBe(1);
    expect(body.notificationsCreated).toBe(1);
    expect(prismaMock.notification.create).toHaveBeenCalledTimes(2);
    const data = prismaMock.notification.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ type: "BAIL_EXPIRING", societyId: "soc-1", userId: "user-1", link: "/baux/lease-1" });
    expect(data.title).toBe("Échéance du bail dans 182 jours");
    expect(data.message).toContain("25/10/2026");
    expect(data.message).toContain("au plus tard le 25/04/2026 (date dépassée)");
    expect(data.message).toContain("L145-9");
    // Anti-doublon : recherche depuis l'ouverture de la fenêtre d'alerte (terme − 7 mois).
    expect(prismaMock.notification.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          type: "BAIL_EXPIRING",
          link: "/baux/lease-1",
          createdAt: { gte: new Date("2026-03-25T00:00:00.000Z") },
        }),
      })
    );
  });

  it("n'envoie pas de doublon le lendemain (notification déjà créée pour cette échéance)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-1",
        societyId: "soc-1",
        leaseType: "COMMERCIAL_369",
        status: "EN_COURS",
        startDate: new Date("2017-10-26T00:00:00.000Z"),
        endDate: new Date("2026-10-25T00:00:00.000Z"),
        durationMonths: 108,
        exitDate: null,
        tenant,
        lot,
      },
    ] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    prismaMock.notification.findFirst.mockResolvedValue({ id: "notif-existing" } as never);

    const body = await (await GET(authorized())).json();
    expect(body.expiringLeases).toBe(1);
    expect(body.notificationsCreated).toBe(0);
    expect(prismaMock.notification.create).not.toHaveBeenCalled();
  });

  it("alerte un bail d'habitation reconduit tacitement, sur le terme de la période en cours", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-2",
        societyId: "soc-1",
        leaseType: "HABITATION",
        status: "EN_COURS",
        startDate: new Date("2020-10-15T00:00:00.000Z"),
        endDate: new Date("2023-10-15T00:00:00.000Z"),
        durationMonths: 36,
        exitDate: null,
        tenant,
        lot,
      },
    ] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    prismaMock.notification.findFirst.mockResolvedValue(null);
    prismaMock.notification.create.mockResolvedValue({} as never);

    const body = await (await GET(authorized())).json();
    expect(body.notificationsCreated).toBe(1);
    const data = prismaMock.notification.create.mock.calls[0][0].data;
    expect(data.message).toContain("15/10/2026");
    expect(data.message).toContain("Congé du bailleur : 6 mois");
    expect(data.message).toContain("Préavis du locataire : 3 mois");
    expect(data.message).toContain("reconduit tacitement");
  });

  it("n'alerte ni un bail d'habitation encore loin du terme ni un bail commercial en tacite prolongation", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-3",
        societyId: "soc-1",
        leaseType: "HABITATION",
        status: "EN_COURS",
        startDate: new Date("2024-01-01T00:00:00.000Z"),
        endDate: new Date("2026-12-31T00:00:00.000Z"),
        durationMonths: 36,
        exitDate: null,
        tenant,
        lot,
      },
      {
        id: "lease-4",
        societyId: "soc-1",
        leaseType: "COMMERCIAL_369",
        status: "EN_COURS",
        startDate: new Date("2015-01-01T00:00:00.000Z"),
        endDate: new Date("2024-01-01T00:00:00.000Z"),
        durationMonths: 108,
        exitDate: null,
        tenant,
        lot,
      },
    ] as never);

    const body = await (await GET(authorized())).json();
    expect(body.expiringLeases).toBe(0);
    expect(body.notificationsCreated).toBe(0);
    expect(prismaMock.notification.findFirst).not.toHaveBeenCalled();
  });

  it("crée une notification pour un diagnostic expirant dans 20 jours", async () => {
    prismaMock.diagnostic.findMany.mockResolvedValue([
      {
        id: "diag-1",
        type: "DPE",
        expiresAt: new Date("2026-05-16T00:00:00.000Z"),
        building: { id: "building-1", name: "Le Grand Immeuble", societyId: "soc-1" },
      },
    ] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    prismaMock.notification.findFirst.mockResolvedValue(null);
    prismaMock.notification.create.mockResolvedValue({} as never);

    const response = await GET(
      new Request("http://localhost/api/cron/lease-alerts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.expiringDiagnostics).toBe(1);
    expect(body.notificationsCreated).toBe(1);
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: "DIAGNOSTIC_EXPIRING" }),
      })
    );
  });

  it("retourne 500 si la BDD échoue", async () => {
    prismaMock.lease.findMany.mockRejectedValue(new Error("DB error"));
    const response = await GET(
      new Request("http://localhost/api/cron/lease-alerts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(response.status).toBe(500);
  });
});
