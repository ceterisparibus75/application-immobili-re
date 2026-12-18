import { describe, it, expect } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";
import { createInternalNotification, notifyRecipientsOnce } from "./notifications-internal";
import { installNotificationStore } from "@/test/mocks/notification-store";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const USER_ID = "clh3x2z4k0001qh8g7z1y2v3u";

const validInput = {
  userId: USER_ID,
  societyId: SOCIETY_ID,
  type: "PAYMENT_RECEIVED" as const,
  title: "Paiement reçu",
  message: "Le locataire a payé la facture #INV-001",
};

describe("createInternalNotification", () => {
  it("crée une notification avec les données fournies", async () => {
    const created = { id: "notif-1", ...validInput, link: null, read: false, createdAt: new Date() };
    prismaMock.notification.create.mockResolvedValue(created as never);

    const result = await createInternalNotification(validInput);

    expect(prismaMock.notification.create).toHaveBeenCalledWith({
      data: {
        userId: USER_ID,
        societyId: SOCIETY_ID,
        type: "PAYMENT_RECEIVED",
        title: "Paiement reçu",
        message: "Le locataire a payé la facture #INV-001",
        link: undefined,
      },
    });
    expect(result).toEqual(created);
  });

  it("inclut le link optionnel si fourni", async () => {
    prismaMock.notification.create.mockResolvedValue({} as never);

    await createInternalNotification({ ...validInput, link: "/facturation/INV-001" });

    expect(prismaMock.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ link: "/facturation/INV-001" }),
    });
  });

  it("retourne la notification créée", async () => {
    const expected = { id: "notif-2", ...validInput };
    prismaMock.notification.create.mockResolvedValue(expected as never);

    const result = await createInternalNotification(validInput);
    expect(result?.id).toBe("notif-2");
  });
});

describe("notifyRecipientsOnce (A173, A174)", () => {
  const key = {
    societyId: SOCIETY_ID,
    type: "DIAGNOSTIC_EXPIRING" as const,
    title: "Diagnostic DPE expire dans 20 jours",
    message: "…",
    link: "/patrimoine/immeubles/b-1?diagnostic=d-1",
    since: new Date("2026-04-01T00:00:00.000Z"),
  };

  it("ne crée que pour les destinataires sans notification de cet objet, sous verrou consultatif", async () => {
    const store = installNotificationStore([
      { userId: "u-1", societyId: SOCIETY_ID, type: "DIAGNOSTIC_EXPIRING", title: "t", message: "m", link: key.link, createdAt: new Date("2026-04-20T00:00:00.000Z") },
      // Autre diagnostic du même immeuble : ne compte pas.
      { userId: "u-2", societyId: SOCIETY_ID, type: "DIAGNOSTIC_EXPIRING", title: "t", message: "m", link: "/patrimoine/immeubles/b-1?diagnostic=d-2", createdAt: new Date("2026-04-20T00:00:00.000Z") },
      // Échéance précédente (avant la fenêtre) : ne compte pas.
      { userId: "u-3", societyId: SOCIETY_ID, type: "DIAGNOSTIC_EXPIRING", title: "t", message: "m", link: key.link, createdAt: new Date("2025-04-20T00:00:00.000Z") },
    ]);
    prismaMock.$executeRaw.mockResolvedValue(1 as never);

    const created = await notifyRecipientsOnce({ ...key, userIds: ["u-1", "u-2", "u-3", "u-2"] });

    expect(created).toBe(2);
    expect(store.slice(3).map((n) => n.userId)).toEqual(["u-2", "u-3"]);
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    const sql = (prismaMock.$executeRaw.mock.calls[0][0] as unknown as string[]).join("?");
    expect(sql).toContain("pg_advisory_xact_lock");
  });

  it("R14 — clé de déduplication distincte du lien affiché, autres formes comptées", async () => {
    const store = installNotificationStore([
      { userId: "u-1", societyId: SOCIETY_ID, type: "BAIL_EXPIRING", title: "t", message: "m", link: "/baux/b-1", createdAt: new Date("2026-04-20T00:00:00.000Z") },
      { userId: "u-2", societyId: SOCIETY_ID, type: "BAIL_EXPIRING", title: "t", message: "m", link: "/baux/b-1/modifier", createdAt: new Date("2026-04-20T00:00:00.000Z") },
    ]);
    prismaMock.$executeRaw.mockResolvedValue(1 as never);

    const created = await notifyRecipientsOnce({
      ...key,
      type: "BAIL_EXPIRING",
      link: "/baux/b-1/modifier",
      dedupeLink: "/baux/b-1",
      dedupeAlsoLinks: ["/baux/b-1/modifier"],
      userIds: ["u-1", "u-2", "u-3"],
    });

    expect(created).toBe(1);
    expect(store.slice(2)).toEqual([expect.objectContaining({ userId: "u-3", link: "/baux/b-1/modifier" })]);
    const lockKey = (prismaMock.$executeRaw.mock.calls[0] as unknown[])[1];
    expect(lockKey).toBe("notification:BAIL_EXPIRING:/baux/b-1");
  });

  it("décision du 17/12/2026 — filtre d'occurrence : seule compte une notification annonçant la même échéance", async () => {
    const at = new Date("2026-04-20T00:00:00.000Z");
    const store = installNotificationStore([
      // Nouvelle forme, même échéance (lien affiché différent) : compte.
      { userId: "u-1", societyId: SOCIETY_ID, type: "BAIL_EXPIRING", title: "t", message: "m", link: "/baux/b-1/modifier?echeance=2027-01-01", createdAt: at },
      // Nouvelle forme, autre échéance : ne compte pas.
      { userId: "u-2", societyId: SOCIETY_ID, type: "BAIL_EXPIRING", title: "t", message: "m", link: "/baux/b-1?echeance=2027-07-01", createdAt: at },
      // Forme antérieure (lien sans échéance), date citée dans le message : compte.
      { userId: "u-3", societyId: SOCIETY_ID, type: "BAIL_EXPIRING", title: "t", message: "Le bail arrive à échéance le 01/01/2027. …", link: "/baux/b-1", createdAt: at },
      // Forme antérieure, autre date : ne compte pas.
      { userId: "u-4", societyId: SOCIETY_ID, type: "BAIL_EXPIRING", title: "t", message: "Le bail arrive à échéance le 01/07/2027. …", link: "/baux/b-1/modifier", createdAt: at },
    ]);
    prismaMock.$executeRaw.mockResolvedValue(1 as never);

    const created = await notifyRecipientsOnce({
      ...key,
      type: "BAIL_EXPIRING",
      link: "/baux/b-1?echeance=2027-01-01",
      dedupeLink: "/baux/b-1",
      dedupeAlsoLinks: ["/baux/b-1/modifier"],
      occurrence: {
        links: ["/baux/b-1?echeance=2027-01-01", "/baux/b-1/modifier?echeance=2027-01-01"],
        legacyMessageContains: "arrive à échéance le 01/01/2027.",
      },
      userIds: ["u-1", "u-2", "u-3", "u-4"],
    });

    expect(created).toBe(2);
    expect(store.slice(4).map((n) => n.userId)).toEqual(["u-2", "u-4"]);
    // Verrou inchangé : la fiche du bail, quelle que soit l'échéance.
    expect((prismaMock.$executeRaw.mock.calls[0] as unknown[])[1]).toBe("notification:BAIL_EXPIRING:/baux/b-1");
  });

  it("sans filtre d'occurrence : comportement inchangé pour les autres appelants", async () => {
    installNotificationStore([
      { userId: "u-1", societyId: SOCIETY_ID, type: "BAIL_EXPIRING", title: "t", message: "autre date", link: "/baux/b-1", createdAt: new Date("2026-04-20T00:00:00.000Z") },
    ]);
    prismaMock.$executeRaw.mockResolvedValue(1 as never);
    const created = await notifyRecipientsOnce({ ...key, type: "BAIL_EXPIRING", link: "/baux/b-1", userIds: ["u-1"] });
    expect(created).toBe(0);
    const where = (prismaMock.notification.findMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where.OR).toBeUndefined();
    expect(where.link).toEqual({ in: ["/baux/b-1"] });
  });

  it("aucun destinataire : aucune requête", async () => {
    expect(await notifyRecipientsOnce({ ...key, userIds: [] })).toBe(0);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});
