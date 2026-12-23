import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
}));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));

import { GET } from "./route";

type Where = { OR?: Record<string, unknown>[] };

/** Vrai si la requête Prisma cherche un début de texte (requête « exacte / début » dédiée). */
function isPrefixQuery(args: unknown): boolean {
  return JSON.stringify((args as { where?: Where }).where ?? {}).includes("startsWith");
}

const MODELS = [
  "building", "lot", "tenant", "invoice", "lease", "contact", "document",
  "bankAccount", "charge", "supplierInvoice", "ticket", "reportSchedule",
] as const;

describe("GET /api/search — pertinence (A271) et parallélisme (A272)", () => {
  beforeEach(() => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1" } as never);
    requireActiveSocietyRouteContext.mockReset();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "user-1" });
    for (const model of MODELS) {
      (prismaMock[model].findMany as unknown as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue([]);
    }
  });

  it("« 201 » renvoie le lot 201 en premier, puis les lots qui commencent par 201", async () => {
    // Ordre de la base pour un « contient » : 201A, 201B, 201C, 1201, puis 201.
    const lots = ["201A", "201B", "201C", "1201", "2010", "201"].map((number, i) => ({
      id: `lot-${i}`, number, buildingId: "b1", building: { name: "Les Tilleuls" },
    }));
    prismaMock.lot.findMany.mockImplementation((async (args: unknown) => {
      const take = (args as { take?: number }).take ?? lots.length;
      const rows = isPrefixQuery(args)
        ? lots.filter((l) => l.number.startsWith("201")).sort((a, b) => a.number.localeCompare(b.number))
        : lots;
      return rows.slice(0, take);
    }) as never);

    const response = await GET(new Request("http://localhost/api/search?q=201&type=lot") as never);
    const body = await response.json();

    expect(body.data.map((r: { title: string }) => r.title)).toEqual(["201", "201A", "201B"]);
    // Le lot ne sort que de la société active.
    for (const call of prismaMock.lot.findMany.mock.calls) {
      expect((call[0] as { where: unknown }).where).toMatchObject({ building: { societyId: "society-1" } });
    }
  });

  it("une référence de facture exacte passe devant les références plus longues", async () => {
    const invoices = ["FAC-2026-0201", "FAC-2026-02010", "FAC-2026-02011"].map((invoiceNumber, i) => ({
      id: `inv-${i}`, invoiceNumber, totalTTC: 100, tenant: { firstName: "A", lastName: "B", companyName: null },
    }));
    prismaMock.invoice.findMany.mockImplementation((async (args: unknown) => {
      if (isPrefixQuery(args)) return [invoices[0], invoices[1], invoices[2]];
      return [invoices[2], invoices[1], invoices[0]];
    }) as never);

    const body = await (await GET(new Request("http://localhost/api/search?q=fac-2026-0201&type=invoice") as never)).json();
    expect(body.data[0].title).toBe("FAC-2026-0201");
    expect(body.data).toHaveLength(3);
  });

  it("un numéro de bail exact est trouvé même au-delà des résultats « contient »", async () => {
    const lease = (id: string, leaseNumber: string) => ({
      id, leaseNumber, tenant: { firstName: "A", lastName: "B", companyName: null },
      lot: { number: "1", building: { name: "Imm" } },
    });
    prismaMock.lease.findMany.mockImplementation((async (args: unknown) =>
      isPrefixQuery(args)
        ? [lease("l-exact", "BAIL-12")]
        : Array.from({ length: 20 }, (_, i) => lease(`l-${i}`, `BAIL-${i}12`))) as never);

    const body = await (await GET(new Request("http://localhost/api/search?q=bail-12&type=lease") as never)).json();
    expect(body.data[0]).toMatchObject({ id: "l-exact", title: "BAIL-12" });
    for (const call of prismaMock.lease.findMany.mock.calls) {
      expect((call[0] as { where: unknown }).where).toMatchObject({ societyId: "society-1", deletedAt: null });
    }
  });

  it("interroge toutes les catégories, au plus 4 requêtes à la fois (revue adverse du 16/12/2026 : pool de 5 connexions)", async () => {
    const pending: Array<() => void> = [];
    for (const model of MODELS) {
      (prismaMock[model].findMany as unknown as { mockImplementation: (f: () => unknown) => void })
        .mockImplementation(() => new Promise((resolve) => pending.push(() => resolve([]))));
    }
    let settled = false;
    const responsePromise = GET(new Request("http://localhost/api/search?q=dupont") as never).then((response) => {
      settled = true;
      return response;
    });
    let peak = 0;
    while (!settled) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      peak = Math.max(peak, pending.length);
      pending.splice(0).forEach((resolve) => resolve());
    }

    expect(peak).toBeGreaterThan(1); // en parallèle…
    expect(peak).toBeLessThanOrEqual(4); // …mais jamais plus de 4 à la fois
    for (const model of MODELS) {
      expect(prismaMock[model].findMany, model).toHaveBeenCalled();
    }
    const body = await (await responsePromise).json();
    expect(body.data).toEqual([]);
  });

  it("garde le filtre société et l'exclusion des supprimés sur toutes les requêtes", async () => {
    await GET(new Request("http://localhost/api/search?q=dupont") as never);
    for (const model of ["tenant", "lease", "document"] as const) {
      const calls = (prismaMock[model].findMany as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect((call[0] as { where: unknown }).where).toMatchObject({ societyId: "society-1", deletedAt: null });
      }
    }
  });
});
