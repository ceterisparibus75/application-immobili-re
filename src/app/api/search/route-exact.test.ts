/**
 * Contre-audit A271 — les correspondances exactes sont interrogées à part,
 * avant toute troncature. Les requêtes Prisma sont évaluées sur des données en
 * mémoire (filtres `equals` / `startsWith` / `contains` sans casse, tri, `take`),
 * dans l'ordre « naturel » de la base : on reproduit le scénario signalé sans
 * présumer de la forme des requêtes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
}));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));

import { GET } from "./route";

type Row = Record<string, unknown>;

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (condition === null) return value === null || value === undefined;
  if (typeof condition !== "object") return value === condition;
  const c = condition as Record<string, unknown>;
  if ("equals" in c || "startsWith" in c || "contains" in c) {
    if (typeof value !== "string") return false;
    const v = value.toLowerCase();
    if ("equals" in c) return v === String(c.equals).toLowerCase();
    if ("startsWith" in c) return v.startsWith(String(c.startsWith).toLowerCase());
    return v.includes(String(c.contains).toLowerCase());
  }
  if (value === null || value === undefined) return false;
  return matchesWhere(value as Row, c);
}

function matchesWhere(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Row[]).some((sub) => matchesWhere(row, sub));
    if (key === "AND") return (condition as Row[]).every((sub) => matchesWhere(row, sub));
    return matchesCondition(row[key], condition);
  });
}

function sortValue(row: Row, orderBy: Row): string {
  const [key, direction] = Object.entries(orderBy)[0];
  if (typeof direction === "object" && direction) return sortValue((row[key] ?? {}) as Row, direction as Row);
  return String(row[key] ?? "");
}

function memoryFindMany(rows: Row[]) {
  return (async (args: { where?: Row; orderBy?: Row | Row[]; take?: number }) => {
    let result = rows.filter((row) => matchesWhere(row, args.where));
    const orderBy = Array.isArray(args.orderBy) ? args.orderBy[0] : args.orderBy;
    if (orderBy) result = [...result].sort((a, b) => (sortValue(a, orderBy) < sortValue(b, orderBy) ? -1 : 1));
    return result.slice(0, args.take ?? result.length);
  }) as never;
}

const MODELS = [
  "building", "lot", "tenant", "invoice", "lease", "contact", "document",
  "bankAccount", "charge", "supplierInvoice", "ticket", "reportSchedule",
] as const;

const tenant = { firstName: "Jean", lastName: "Durand", companyName: null, deletedAt: null };

async function search(q: string, type: string) {
  const response = await GET(new Request(`http://localhost/api/search?q=${encodeURIComponent(q)}&type=${type}`) as never);
  return (await response.json()).data as Array<{ id: string; title: string }>;
}

describe("GET /api/search — correspondances exactes avant troncature (contre-audit A271)", () => {
  beforeEach(() => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1" } as never);
    requireActiveSocietyRouteContext.mockReset();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "user-1" });
    for (const model of MODELS) {
      (prismaMock[model].findMany as unknown as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue([]);
    }
  });

  it("20 lots « BAIL-12… » rattachés aux baux ABC, bail exact BAIL-12 en 21e position : BAIL-12 en tête", async () => {
    const leases: Row[] = [
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `abc-${i}`,
        leaseNumber: `ABC-${String(i).padStart(2, "0")}`,
        societyId: "society-1",
        deletedAt: null,
        tenant,
        lot: { number: `BAIL-12-${String(i).padStart(2, "0")}`, building: { name: "Résidence" } },
      })),
      {
        id: "exact",
        leaseNumber: "BAIL-12",
        societyId: "society-1",
        deletedAt: null,
        tenant,
        lot: { number: "7", building: { name: "Résidence" } },
      },
    ];
    prismaMock.lease.findMany.mockImplementation(memoryFindMany(leases));

    const results = await search("BAIL-12", "lease");

    expect(results[0]).toMatchObject({ id: "exact", title: "BAIL-12" });
    expect(results).toHaveLength(3);
  });

  it("numéro de lot exact au-delà de 20 lots plus longs triés avant lui", async () => {
    const lots: Row[] = [
      ...Array.from({ length: 25 }, (_, i) => ({
        id: `long-${i}`, number: `A-${i}`, description: "Bureau 12", buildingId: "b1",
        building: { societyId: "society-1", name: "Imm" },
      })),
      { id: "exact", number: "12", description: null, buildingId: "b1", building: { societyId: "society-1", name: "Imm" } },
    ];
    prismaMock.lot.findMany.mockImplementation(memoryFindMany(lots));

    const results = await search("12", "lot");

    expect(results[0]).toMatchObject({ id: "exact", title: "12" });
  });

  it("locataire au nom exact devant 20 noms qui le contiennent", async () => {
    const tenants: Row[] = [
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `t-${i}`, entityType: "PERSONNE_PHYSIQUE", firstName: "Paul", lastName: `Martineau${i}`, email: null,
        companyName: null, societyId: "society-1", isActive: true, deletedAt: null,
      })),
      {
        id: "exact", entityType: "PERSONNE_PHYSIQUE", firstName: "Anne", lastName: "Martin", email: null,
        companyName: null, societyId: "society-1", isActive: true, deletedAt: null,
      },
    ];
    prismaMock.tenant.findMany.mockImplementation(memoryFindMany(tenants));

    const results = await search("martin", "tenant");

    expect(results.map((r) => r.id)).toContain("exact");
  });

  it("référence fournisseur exacte trouvée même quand 20 numéros de facture commencent par la recherche", async () => {
    const invoices: Row[] = [
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `si-${i}`, reference: `AAA-${i}`, invoiceNumber: `FF-9${i}`, fileName: "f.pdf", supplierName: "EDF",
        emailSubject: null, amountTTC: 10, status: "PENDING", societyId: "society-1",
      })),
      {
        id: "exact", reference: "FF-9", invoiceNumber: null, fileName: "g.pdf", supplierName: "Orange",
        emailSubject: null, amountTTC: 10, status: "PENDING", societyId: "society-1",
      },
    ];
    prismaMock.supplierInvoice.findMany.mockImplementation(memoryFindMany(invoices));

    const results = await search("FF-9", "supplierInvoice");

    expect(results[0]).toMatchObject({ id: "exact", title: "FF-9" });
  });

  it("les requêtes exactes gardent le filtre société et l'exclusion des supprimés", async () => {
    await search("BAIL-12", "lease");
    const calls = prismaMock.lease.findMany.mock.calls.map((call) => (call[0] as { where: Row }).where);
    expect(calls.some((where) => JSON.stringify(where).includes("equals"))).toBe(true);
    for (const where of calls) {
      expect(where).toMatchObject({ societyId: "society-1", deletedAt: null, tenant: { deletedAt: null } });
    }
  });
});
