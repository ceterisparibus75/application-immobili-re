// Société de démonstration dédiée (audit A264, A265 — décision du 17/12/2026).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/onboarding-demo", () => {
  class DemoAlreadyExistsError extends Error {}
  return { createDemoData: vi.fn(), DemoAlreadyExistsError };
});
vi.mock("@/lib/auth-session", () => ({ getFullSession: vi.fn() }));

import { createDemoData, DemoAlreadyExistsError } from "@/lib/onboarding-demo";
import { getFullSession } from "@/lib/auth-session";
import { deleteDemoSociety, DemoSocietyNotFoundError, openDemoSociety } from "./demo-society-service";
import { DELETE, POST } from "@/app/api/onboarding/demo/route";
import { NextRequest } from "next/server";

const USER = "user-1";
const DEMO_ID = "demo-soc";

const DEMO_DATA = {
  buildingId: "b", lotIds: ["l1", "l2"], tenantId: "t", leaseId: "le", invoiceId: "i", bankAccountId: "ba",
};

beforeEach(() => {
  vi.mocked(createDemoData).mockReset();
  vi.mocked(createDemoData).mockResolvedValue(DEMO_DATA);
  prismaMock.user.findUnique.mockResolvedValue({ name: "Jeanne Martin" } as never);
  prismaMock.society.create.mockResolvedValue({ id: DEMO_ID } as never);
  prismaMock.userSociety.create.mockResolvedValue({} as never);
  prismaMock.building.count.mockResolvedValue(0 as never);
});

describe("openDemoSociety — « Explorer une démo »", () => {
  it("crée une société séparée marquée démo, avec l'utilisateur administrateur, sans abonnement, puis y charge les données", async () => {
    prismaMock.society.findFirst.mockResolvedValue(null);

    const result = await openDemoSociety(USER);

    expect(result).toEqual({ societyId: DEMO_ID, status: "creee", data: DEMO_DATA });
    expect(prismaMock.society.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: "Démo — Jeanne Martin", isDemo: true, ownerId: USER }),
      })
    );
    expect(prismaMock.userSociety.create).toHaveBeenCalledWith({
      data: { userId: USER, societyId: DEMO_ID, role: "ADMIN_SOCIETE" },
    });
    expect(prismaMock.subscription.create).not.toHaveBeenCalled();
    // Les données vont dans la société de démonstration, jamais ailleurs.
    expect(createDemoData).toHaveBeenCalledWith(DEMO_ID, USER);
  });

  it("une seule démo par utilisateur : si elle existe et est chargée, on y bascule sans rien créer", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: DEMO_ID } as never);
    prismaMock.building.count.mockResolvedValue(1 as never);

    const result = await openDemoSociety(USER);

    expect(result).toEqual({ societyId: DEMO_ID, status: "existante" });
    expect(prismaMock.society.create).not.toHaveBeenCalled();
    expect(createDemoData).not.toHaveBeenCalled();
  });

  it("démo vide (chargement interrompu) : les données sont rechargées, sans « déjà existantes »", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: DEMO_ID } as never);
    prismaMock.building.count.mockResolvedValue(0 as never);

    const result = await openDemoSociety(USER);

    expect(result.status).toBe("creee");
    expect(createDemoData).toHaveBeenCalledWith(DEMO_ID, USER);
  });

  it("deux onglets : la démo chargée entre-temps est rendue « existante »", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: DEMO_ID } as never);
    vi.mocked(createDemoData).mockRejectedValue(new DemoAlreadyExistsError());
    expect(await openDemoSociety(USER)).toEqual({ societyId: DEMO_ID, status: "existante" });
  });

  it("création simultanée (index unique) : la démo de l'autre requête est reprise", async () => {
    prismaMock.society.findFirst
      .mockResolvedValueOnce(null) // première lecture
      .mockResolvedValueOnce({ id: DEMO_ID } as never); // relecture après P2002
    prismaMock.$transaction.mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }) as never);

    const result = await openDemoSociety(USER);
    expect(result.societyId).toBe(DEMO_ID);
  });

  it("échec du chargement : l'erreur remonte (rien de partiel, la transaction de createDemoData est annulée)", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: DEMO_ID } as never);
    vi.mocked(createDemoData).mockRejectedValue(new Error("connexion perdue"));
    await expect(openDemoSociety(USER)).rejects.toThrow("connexion perdue");
  });
});

describe("deleteDemoSociety — « Supprimer la démo »", () => {
  it("refuse une société qui n'est pas la société de démonstration de l'utilisateur", async () => {
    prismaMock.society.findFirst.mockResolvedValue(null);
    await expect(deleteDemoSociety(USER, "societe-reelle")).rejects.toBeInstanceOf(DemoSocietyNotFoundError);
    expect(prismaMock.society.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "societe-reelle", ownerId: USER, isDemo: true } })
    );
    expect(prismaMock.society.delete).not.toHaveBeenCalled();
  });

  it("supprime toutes les données dans l'ordre des clés RESTRICT, la société en dernier, et rend la société réelle", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: DEMO_ID } as never);
    prismaMock.userSociety.findFirst.mockResolvedValue({ societyId: "societe-reelle" } as never);
    const order: string[] = [];
    const track = (name: string) => (async () => { order.push(name); return { count: 1 }; }) as never;
    prismaMock.fixedAsset.deleteMany.mockImplementation(track("fixedAsset"));
    prismaMock.journalEntry.deleteMany.mockImplementation(track("journalEntry"));
    prismaMock.charge.deleteMany.mockImplementation(track("charge"));
    prismaMock.invoice.deleteMany.mockImplementation(track("invoice"));
    prismaMock.leaseTenantHistory.deleteMany.mockImplementation(track("leaseTenantHistory"));
    prismaMock.lease.deleteMany.mockImplementation(track("lease"));
    prismaMock.lot.deleteMany.mockImplementation(track("lot"));
    prismaMock.building.deleteMany.mockImplementation(track("building"));
    prismaMock.tenant.deleteMany.mockImplementation(track("tenant"));
    prismaMock.contact.deleteMany.mockImplementation(track("contact"));
    prismaMock.message.deleteMany.mockImplementation(track("message"));
    prismaMock.society.delete.mockImplementation(track("society"));

    const result = await deleteDemoSociety(USER, DEMO_ID);

    expect(result).toEqual({ nextSocietyId: "societe-reelle" });
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    const before = (a: string, b: string) => expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));
    before("lease", "lot");
    before("lot", "building");
    before("fixedAsset", "building");
    before("invoice", "tenant");
    before("lease", "tenant");
    before("leaseTenantHistory", "tenant");
    expect(order.at(-1)).toBe("society");
    expect(prismaMock.society.delete).toHaveBeenCalledWith({ where: { id: DEMO_ID } });
  });
});

describe("route /api/onboarding/demo", () => {
  beforeEach(() => {
    vi.mocked(getFullSession).mockResolvedValue({ user: { id: USER } } as never);
  });

  it("POST : ouvre la démo et la sélectionne comme société active (cookie)", async () => {
    prismaMock.society.findFirst.mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({ status: "creee", societyId: DEMO_ID });
    expect(res.cookies.get("active-society-id")?.value).toBe(DEMO_ID);
  });

  it("POST : démo déjà prête → statut « existante », distinct d'un échec", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: DEMO_ID } as never);
    prismaMock.building.count.mockResolvedValue(1 as never);
    const res = await POST();
    expect(res.status).toBe(200);
    expect((await res.json()).data.status).toBe("existante");
  });

  it("POST : échec → statut d'erreur et message, aucun cookie", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: DEMO_ID } as never);
    vi.mocked(createDemoData).mockRejectedValue(new Error("connexion perdue"));
    const res = await POST();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("Aucune donnée partielle");
    expect(res.cookies.get("active-society-id")).toBeUndefined();
  });

  it("POST : non connecté → 401", async () => {
    vi.mocked(getFullSession).mockResolvedValue(null);
    expect((await POST()).status).toBe(401);
  });

  it("DELETE : société qui n'est pas la démo de l'utilisateur → 404", async () => {
    prismaMock.society.findFirst.mockResolvedValue(null);
    const res = await DELETE(new NextRequest("http://localhost/api/onboarding/demo?societyId=autre"));
    expect(res.status).toBe(404);
  });

  it("DELETE : supprime la démo et resélectionne la société réelle", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: DEMO_ID } as never);
    prismaMock.userSociety.findFirst.mockResolvedValue({ societyId: "societe-reelle" } as never);
    const res = await DELETE(new NextRequest(`http://localhost/api/onboarding/demo?societyId=${DEMO_ID}`));
    expect(res.status).toBe(200);
    expect(res.cookies.get("active-society-id")?.value).toBe("societe-reelle");
  });
});
