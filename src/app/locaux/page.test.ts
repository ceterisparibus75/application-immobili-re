// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  building: { findMany: vi.fn() },
  lot: { findMany: vi.fn() },
}));
const mockExempt = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/plan-limits", () => ({ readSocietyBillingExemption: mockExempt }));

import LocauxPage, { dynamic } from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.lot.findMany.mockResolvedValue([]);
});

describe("/locaux — page publique", () => {
  it("ne publie que les lots des sociétés du groupe (exemptées de facturation)", async () => {
    mockPrisma.building.findMany.mockResolvedValue([{ societyId: "groupe" }, { societyId: "client" }]);
    mockExempt.mockImplementation(async (id: string) => id === "groupe");

    await LocauxPage();

    const args = mockPrisma.lot.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ status: "VACANT", building: { societyId: { in: ["groupe"] } } });
  });

  it("ne lit ni la description interne ni la valeur locative de marché", async () => {
    mockPrisma.building.findMany.mockResolvedValue([{ societyId: "groupe" }]);
    mockExempt.mockResolvedValue(true);

    await LocauxPage();

    const { select } = mockPrisma.lot.findMany.mock.calls[0][0];
    expect(select).toBeDefined();
    expect(select.description).toBeUndefined();
    expect(select.marketRentValue).toBeUndefined();
    expect(select.building.select).toEqual({ city: true, postalCode: true });
  });

  it("ne publie rien si aucune société du groupe n'est identifiée", async () => {
    mockPrisma.building.findMany.mockResolvedValue([{ societyId: "client" }]);
    mockExempt.mockResolvedValue(false);

    await LocauxPage();

    expect(mockPrisma.lot.findMany).not.toHaveBeenCalled();
  });
});

it("relit les disponibilités à chaque demande sans figer la panne de compilation", async () => {
  expect(dynamic).toBe("force-dynamic");
  mockPrisma.building.findMany.mockRejectedValueOnce(new Error("base indisponible"));
  function pageText(node: unknown): string {
    if (typeof node === "string") return node;
    if (Array.isArray(node)) return node.map(pageText).join("");
    if (node && typeof node === "object" && "props" in node) {
      return pageText((node.props as { children?: unknown }).children);
    }
    return "";
  }
  const failure = pageText(await LocauxPage());
  expect(failure).toContain("Nous ne pouvons pas vérifier");
  expect(failure).not.toContain("Aucun local disponible");
  expect(mockPrisma.lot.findMany).not.toHaveBeenCalled();
  mockPrisma.building.findMany.mockResolvedValueOnce([]);
  const empty = pageText(await LocauxPage());
  expect(empty).toContain("Aucun local disponible");
  expect(empty).not.toContain("Nous ne pouvons pas vérifier");
});

it("suspend toute liste si la vérification d’une société échoue", async () => {
  mockPrisma.building.findMany.mockResolvedValueOnce([{ societyId: "A" }, { societyId: "B" }]);
  mockExempt.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("lecture impossible"));
  await LocauxPage();
  expect(mockPrisma.lot.findMany).not.toHaveBeenCalled();
});
