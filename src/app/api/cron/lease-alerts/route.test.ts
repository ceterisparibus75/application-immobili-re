import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { installNotificationStore } from "@/test/mocks/notification-store";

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
import { retryPendingSignatureWork } from "@/lib/signature-archive";

describe("GET /api/cron/lease-alerts", () => {
  it("le budget de la reprise des signatures part du début de la route (relecture R21)", async () => {
    const routeStart = Date.now();
    prismaMock.lease.findMany.mockImplementation((async () => {
      vi.advanceTimersByTime(90_000); // tâches précédentes longues
      return [];
    }) as never);
    const response = await GET(
      new Request("http://localhost/api/cron/lease-alerts", { headers: { Authorization: "Bearer cron-secret" } }) as never
    );
    expect(response.status).toBe(200);
    const [, , options] = vi.mocked(retryPendingSignatureWork).mock.calls[0] as unknown as [Date, number | undefined, { startedAt: number }];
    expect(options.startedAt).toBe(routeStart);
    expect(Date.now() - options.startedAt).toBeGreaterThanOrEqual(90_000);
  });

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
      outcome: "success",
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
        where: { deletedAt: null, exitDate: null, status: { not: "RESILIE" }, society: { isDemo: false } },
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
    const store = installNotificationStore();

    const response = await GET(authorized());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.expiringLeases).toBe(1);
    expect(body.notificationsCreated).toBe(1);
    expect(store).toHaveLength(2);
    const data = store[0];
    // Lien de la fiche, avec l'échéance annoncée (décision du 17/12/2026 : clé de l'occurrence).
    expect(data).toMatchObject({ type: "BAIL_EXPIRING", societyId: "soc-1", userId: "user-1", link: "/baux/lease-1?echeance=2026-10-25" });
    expect(data.title).toBe("Échéance du bail dans 182 jours");
    expect(data.message).toContain("25/10/2026");
    expect(data.message).toContain("au plus tard le 25/04/2026 (date dépassée)");
    expect(data.message).toContain("L145-9");
    // Anti-doublon (décision du 17/12/2026) : seule compte une notification qui annonce la
    // même échéance — lien portant l'échéance (fiche ou case « Logement meublé »), ou
    // notification antérieure (lien sans échéance) dont le message cite la date. Fenêtre :
    // la plus longue possible avant le terme (19 mois), pour l'étape de la première alerte.
    expect(prismaMock.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          type: "BAIL_EXPIRING",
          OR: [
            { link: { in: ["/baux/lease-1?echeance=2026-10-25", "/baux/lease-1/modifier?echeance=2026-10-25"] } },
            {
              link: { in: ["/baux/lease-1", "/baux/lease-1/modifier"] },
              message: { contains: "arrive à échéance le 25/10/2026." },
            },
          ],
          userId: { in: ["user-1", "user-2"] },
          createdAt: { gte: new Date("2025-03-25T00:00:00.000Z") },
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
    installNotificationStore([
      {
        userId: "user-1", societyId: "soc-1", type: "BAIL_EXPIRING", title: "Échéance du bail dans 183 jours",
        // Notification antérieure à la décision du 17/12/2026 : lien sans échéance, date dans le message.
        message: "Le bail de Jean Dupont (lot A1, Résidence des Lilas) arrive à échéance le 25/10/2026. …",
        link: "/baux/lease-1", createdAt: new Date("2026-04-25T09:30:00.000Z"),
      },
    ]);

    const body = await (await GET(authorized())).json();
    expect(body.expiringLeases).toBe(1);
    expect(body.notificationsCreated).toBe(0);
    expect(prismaMock.notification.createMany).not.toHaveBeenCalled();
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
        society: { naturalPersonLessor: true },
        tenant,
        lot,
      },
    ] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    const store = installNotificationStore();

    const body = await (await GET(authorized())).json();
    expect(body.notificationsCreated).toBe(1);
    const data = store[0];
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
    expect(prismaMock.notification.findMany).not.toHaveBeenCalled();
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
    const store = installNotificationStore();

    const response = await GET(
      new Request("http://localhost/api/cron/lease-alerts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.expiringDiagnostics).toBe(1);
    expect(body.notificationsCreated).toBe(1);
    expect(store).toEqual([
      expect.objectContaining({
        type: "DIAGNOSTIC_EXPIRING",
        userId: "user-1",
        link: "/patrimoine/immeubles/building-1?diagnostic=diag-1",
      }),
    ]);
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

describe("GET /api/cron/lease-alerts — déduplication par objet et par destinataire (A173, A174)", () => {
  const authorizedRequest = () =>
    new Request("http://localhost/api/cron/lease-alerts", {
      headers: { Authorization: "Bearer cron-secret" },
    }) as never;
  const building = { id: "building-1", name: "Le Grand Immeuble", societyId: "soc-1" };
  const commercialLease = {
    id: "lease-1",
    societyId: "soc-1",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    startDate: new Date("2017-10-26T00:00:00.000Z"),
    endDate: new Date("2026-10-25T00:00:00.000Z"),
    durationMonths: 108,
    exitDate: null,
    tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
    lot: { number: "A1", building: { name: "Résidence des Lilas" } },
  };

  it("A173 — deux diagnostics du même immeuble : chacun a son alerte, même un passage plus tard", async () => {
    const store = installNotificationStore();
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    // 1er passage : seul le DPE entre dans la fenêtre des 30 jours.
    prismaMock.diagnostic.findMany.mockResolvedValue([
      { id: "diag-dpe", type: "DPE", expiresAt: new Date("2026-05-16T00:00:00.000Z"), building },
    ] as never);
    await GET(authorizedRequest());
    // 2e passage, même mois : l'amiante y entre à son tour.
    prismaMock.diagnostic.findMany.mockResolvedValue([
      { id: "diag-dpe", type: "DPE", expiresAt: new Date("2026-05-16T00:00:00.000Z"), building },
      { id: "diag-amiante", type: "Amiante", expiresAt: new Date("2026-05-20T00:00:00.000Z"), building },
    ] as never);
    const body = await (await GET(authorizedRequest())).json();

    const diagnostics = store.filter((n) => n.type === "DIAGNOSTIC_EXPIRING");
    expect(diagnostics.map((n) => n.title)).toEqual([
      "Diagnostic DPE expire dans 20 jours",
      "Diagnostic Amiante expire dans 24 jours",
    ]);
    expect(body.notificationsCreated).toBe(1);
    // Le lien reste celui de la fiche de l'immeuble.
    expect(diagnostics.every((n) => n.link?.startsWith("/patrimoine/immeubles/building-1"))).toBe(true);
  });

  it("A174 — diagnostic : une reprise après interruption complète les destinataires manquants, sans doublon", async () => {
    prismaMock.diagnostic.findMany.mockResolvedValue([
      { id: "diag-dpe", type: "DPE", expiresAt: new Date("2026-05-16T00:00:00.000Z"), building },
    ] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }, { userId: "user-2" }] as never);
    const store = installNotificationStore();
    await GET(authorizedRequest());
    // Simule l'interruption du passage précédent : user-2 n'a rien reçu.
    const kept = store.filter((n) => n.userId === "user-1");
    store.length = 0;
    store.push(...kept);

    await GET(authorizedRequest());
    expect(store.filter((n) => n.type === "DIAGNOSTIC_EXPIRING").map((n) => n.userId).sort()).toEqual(["user-1", "user-2"]);
  });

  it("A174 — bail : une reprise après interruption complète les destinataires manquants, sans doublon", async () => {
    prismaMock.lease.findMany.mockResolvedValue([commercialLease] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }, { userId: "user-2" }] as never);
    const store = installNotificationStore([
      {
        userId: "user-1",
        societyId: "soc-1",
        type: "BAIL_EXPIRING",
        title: "Échéance du bail dans 182 jours",
        message: "Le bail de Jean Dupont (lot A1, Résidence des Lilas) arrive à échéance le 25/10/2026. …",
        link: "/baux/lease-1",
        createdAt: new Date("2026-04-25T09:30:00.000Z"),
      },
    ]);

    const body = await (await GET(authorizedRequest())).json();
    expect(store.filter((n) => n.type === "BAIL_EXPIRING").map((n) => n.userId).sort()).toEqual(["user-1", "user-2"]);
    expect(body.notificationsCreated).toBe(1);

    // Passage suivant : plus rien à créer.
    const again = await (await GET(authorizedRequest())).json();
    expect(again.notificationsCreated).toBe(0);
    expect(store.filter((n) => n.type === "BAIL_EXPIRING")).toHaveLength(2);
  });

  // Relecture R14 (17/12/2026) : le lien affiché d'une colocation sans case « Logement
  // meublé » mène à la case ; la clé de déduplication reste la fiche du bail.
  const colocation = {
    id: "lease-c",
    societyId: "soc-1",
    leaseType: "COLOCATION",
    status: "EN_COURS",
    startDate: new Date("2025-09-01T00:00:00.000Z"),
    endDate: new Date("2026-09-01T00:00:00.000Z"),
    durationMonths: 12,
    exitDate: null,
    isFurnished: null as boolean | null,
    society: { naturalPersonLessor: true },
    tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
    lot: { number: "A1", building: { name: "Résidence des Lilas" } },
  };

  const LEGACY_MESSAGE_0109 =
    "Le bail de Jean Dupont (lot A1, Résidence des Lilas) arrive à échéance le 01/09/2026. Logement meublé non renseigné : terme à vérifier.";

  it("R14 — case renseignée après l'alerte : pas de seconde notification", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }, { userId: "user-2" }] as never);
    const store = installNotificationStore();
    prismaMock.lease.findMany.mockResolvedValue([colocation] as never);
    const first = await (await GET(authorizedRequest())).json();
    expect(first.notificationsCreated).toBe(1);
    const sent = store.filter((n) => n.type === "BAIL_EXPIRING");
    expect(sent).toHaveLength(2);
    expect(sent.every((n) => n.link === "/baux/lease-c/modifier?echeance=2026-09-01")).toBe(true);
    expect(sent[0].message).toContain("Logement meublé non renseigné : terme à vérifier");

    // La case est cochée : même échéance (01/09/2026), même étape → rien de nouveau, y
    // compris une fois ouverte la fenêtre plus courte du meublé (terme − 4 mois, art. 25-8).
    vi.setSystemTime(new Date("2026-05-05T10:00:00.000Z"));
    prismaMock.lease.findMany.mockResolvedValue([{ ...colocation, isFurnished: true }] as never);
    const second = await (await GET(authorizedRequest())).json();
    expect(second.notificationsCreated).toBe(0);
    expect(store.filter((n) => n.type === "BAIL_EXPIRING")).toHaveLength(2);
  });

  it("R14 — alerte déjà envoyée sous /baux/<id> : pas de doublon quand la case manque", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    const store = installNotificationStore([
      { userId: "user-1", societyId: "soc-1", type: "BAIL_EXPIRING", title: "Échéance du bail", message: LEGACY_MESSAGE_0109,
        link: "/baux/lease-c", createdAt: new Date("2026-04-20T09:30:00.000Z") },
    ]);
    prismaMock.lease.findMany.mockResolvedValue([colocation] as never);
    const body = await (await GET(authorizedRequest())).json();
    expect(body.notificationsCreated).toBe(0);
    expect(store.filter((n) => n.type === "BAIL_EXPIRING")).toHaveLength(1);
  });

  it("R14 — alerte déjà envoyée sous /baux/<id>/modifier (forme du lien affiché) : pas de doublon une fois la case cochée", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    const store = installNotificationStore([
      { userId: "user-1", societyId: "soc-1", type: "BAIL_EXPIRING", title: "Échéance du bail", message: LEGACY_MESSAGE_0109,
        link: "/baux/lease-c/modifier", createdAt: new Date("2026-04-20T09:30:00.000Z") },
    ]);
    vi.setSystemTime(new Date("2026-05-05T10:00:00.000Z")); // fenêtre du meublé ouverte
    prismaMock.lease.findMany.mockResolvedValue([{ ...colocation, isFurnished: true }] as never);
    const body = await (await GET(authorizedRequest())).json();
    expect(body.notificationsCreated).toBe(0);
    expect(store.filter((n) => n.type === "BAIL_EXPIRING")).toHaveLength(1);
  });

  // Relecture R15 et décision du 17/12/2026 (« Nouvelle alerte si date change ») : une
  // alerte déjà envoyée ne compte que si elle annonce la même échéance.
  const colocation18 = {
    ...colocation,
    startDate: new Date("2024-07-01T00:00:00.000Z"),
    endDate: new Date("2026-01-01T00:00:00.000Z"),
    durationMonths: 18,
  };

  it("R15 — case « meublé » cochée après l'alerte « terme à vérifier » : nouvelle alerte pour le vrai terme", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    const store = installNotificationStore();
    // 02/12/2026 : case non renseignée → ancienne règle, reconduction de 18 mois, terme 01/07/2027.
    vi.setSystemTime(new Date("2026-12-02T10:00:00.000Z"));
    prismaMock.lease.findMany.mockResolvedValue([colocation18] as never);
    const first = await (await GET(authorizedRequest())).json();
    expect(first.notificationsCreated).toBe(1);
    expect(store[0].message).toContain("arrive à échéance le 01/07/2027");
    expect(store[0].message).toContain("terme à vérifier");

    // 17/12/2026 : case cochée → meublé, reconduction d'un an, terme 01/01/2027.
    vi.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
    prismaMock.lease.findMany.mockResolvedValue([{ ...colocation18, isFurnished: true }] as never);
    const second = await (await GET(authorizedRequest())).json();
    expect(second.notificationsCreated).toBe(1);
    expect(store).toHaveLength(2);
    expect(store[1].message).toContain("arrive à échéance le 01/01/2027");
    expect(store[1].message).toContain("art. 25-8");
    expect(store[1].message).not.toContain("terme à vérifier");
    expect(store[1].link).toBe("/baux/lease-c?echeance=2027-01-01");

    // Passage suivant : même échéance, plus de doublon.
    const third = await (await GET(authorizedRequest())).json();
    expect(third.notificationsCreated).toBe(0);
    expect(store).toHaveLength(2);
  });

  it("R15 — alerte antérieure (lien sans échéance) annonçant une autre date : nouvelle alerte", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    const store = installNotificationStore([
      { userId: "user-1", societyId: "soc-1", type: "BAIL_EXPIRING", title: "Échéance du bail dans 211 jours",
        message: "Le bail de Jean Dupont (lot A1, Résidence des Lilas) arrive à échéance le 01/07/2027. Logement meublé non renseigné : terme à vérifier.",
        link: "/baux/lease-c/modifier", createdAt: new Date("2026-12-02T09:30:00.000Z") },
    ]);
    vi.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
    prismaMock.lease.findMany.mockResolvedValue([{ ...colocation18, isFurnished: true }] as never);
    const body = await (await GET(authorizedRequest())).json();
    expect(body.notificationsCreated).toBe(1);
    expect(store[1].message).toContain("arrive à échéance le 01/01/2027");
  });

  it("R15 — alerte antérieure annonçant la même date : pas de doublon (cas R14)", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
    const store = installNotificationStore([
      { userId: "user-1", societyId: "soc-1", type: "BAIL_EXPIRING", title: "Échéance du bail dans 30 jours",
        message: "Le bail de Jean Dupont (lot A1, Résidence des Lilas) arrive à échéance le 01/01/2027. …",
        link: "/baux/lease-c", createdAt: new Date("2026-12-02T09:30:00.000Z") },
    ]);
    vi.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
    prismaMock.lease.findMany.mockResolvedValue([{ ...colocation18, isFurnished: true }] as never);
    const body = await (await GET(authorizedRequest())).json();
    expect(body.notificationsCreated).toBe(0);
    expect(store).toHaveLength(1);
  });
});
