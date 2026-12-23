/**
 * Revue adverse du 16/12/2026 — recherche globale :
 * - charge sur le pool pg (5 connexions par instance, attente 5 s) : jamais plus de
 *   4 requêtes à la fois, et moins de requêtes par frappe ;
 * - jokers d'ILIKE : Prisma 7.6 traduit `equals` / `startsWith` / `contains` sans casse
 *   en `ILIKE $1`, `ILIKE ($1 || '%')`, `ILIKE ('%' || $1 || '%')` SANS échapper `%` et
 *   `_` (SQL relevé le 16/12/2026). La base simulée applique cette sémantique.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
}));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));

import { GET } from "./route";

type Row = Record<string, unknown>;

const MODELS = [
  "building", "lot", "tenant", "invoice", "lease", "contact", "document",
  "bankAccount", "charge", "supplierInvoice", "ticket", "reportSchedule",
] as const;

/** Motif ILIKE (barre oblique inverse = échappement par défaut de PostgreSQL) → expression régulière. */
function ilike(value: string, pattern: string): boolean {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\" && i + 1 < pattern.length) source += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (c === "%") source += ".*";
    else if (c === "_") source += ".";
    else source += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "is").test(value);
}

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (condition === null) return value === null || value === undefined;
  if (typeof condition !== "object") return value === condition;
  const c = condition as Record<string, unknown>;
  if ("equals" in c || "startsWith" in c || "contains" in c) {
    if (typeof value !== "string") return false;
    if ("equals" in c) return ilike(value, String(c.equals));
    if ("startsWith" in c) return ilike(value, `${String(c.startsWith)}%`);
    return ilike(value, `%${String(c.contains)}%`);
  }
  if (value === null || value === undefined) return false;
  return matchesWhere(value as Row, c);
}

function matchesWhere(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Row[]).some((sub) => matchesWhere(row, sub));
    return matchesCondition(row[key], condition);
  });
}

function sortValue(row: Row, orderBy: Row): string {
  const [key, direction] = Object.entries(orderBy)[0];
  if (typeof direction === "object" && direction) return sortValue((row[key] ?? {}) as Row, direction as Row);
  return String(row[key] ?? "");
}

function memoryFindMany(rows: Row[]) {
  return (async (args: { where?: Row; orderBy?: Row; take?: number }) => {
    let result = rows.filter((row) => matchesWhere(row, args.where));
    if (args.orderBy) result = [...result].sort((a, b) => (sortValue(a, args.orderBy!) < sortValue(b, args.orderBy!) ? -1 : 1));
    return result.slice(0, args.take ?? result.length);
  }) as never;
}

beforeEach(() => {
  prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1" } as never);
  requireActiveSocietyRouteContext.mockReset();
  requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "user-1" });
  for (const model of MODELS) {
    (prismaMock[model].findMany as unknown as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue([]);
  }
});

describe("GET /api/search — revue adverse du 16/12/2026", () => {
  it("une frappe sans filtre : au plus 4 requêtes simultanées (pool de 5 connexions) et moins de 31 requêtes", async () => {
    let active = 0;
    let peak = 0;
    let total = 0;
    for (const model of MODELS) {
      (prismaMock[model].findMany as unknown as { mockImplementation: (fn: unknown) => void }).mockImplementation(async () => {
        total++;
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active--;
        return [];
      });
    }

    const response = await GET(new Request("http://localhost/api/search?q=dupont") as never);

    expect(response.status).toBe(200);
    expect(peak).toBeLessThanOrEqual(4);
    expect(total).toBeLessThan(31);
  });

  it("« LOT_1 » : le `_` n'est pas un joker — le lot LOT_1 est trouvé malgré LOT-1, LOTA1, LOTB1 et 25 « LOTZ1 »", async () => {
    const lot = (id: string, number: string, description: string | null = null): Row => ({
      id, number, description, buildingId: "b1", building: { societyId: "society-1", name: "Imm" },
    });
    prismaMock.lot.findMany.mockImplementation(memoryFindMany([
      lot("faux-1", "LOT-1"),
      lot("faux-2", "LOTA1"),
      lot("faux-3", "LOTB1"),
      ...Array.from({ length: 25 }, (_, i) => lot(`parking-${i}`, `P-${i}`, "LOTZ1 parking")),
      lot("exact", "LOT_1"),
    ]));

    const response = await GET(new Request("http://localhost/api/search?q=LOT_1&type=lot") as never);
    const results = (await response.json()).data as Array<{ id: string }>;

    expect(results[0]).toMatchObject({ id: "exact" });
    const exactCall = prismaMock.lot.findMany.mock.calls.find((call) =>
      JSON.stringify((call[0] as { where: Row }).where).includes("equals"));
    expect(JSON.stringify(exactCall)).toContain("LOT\\\\_1");
  });

  it("« 100% » ne ramène pas tout : le `%` est échappé dans toutes les requêtes", async () => {
    await GET(new Request("http://localhost/api/search?q=100%25&type=document") as never);
    for (const call of prismaMock.document.findMany.mock.calls) {
      const where = JSON.stringify((call[0] as { where: Row }).where);
      expect(where).not.toMatch(/"(equals|startsWith|contains)":"100%"/);
      expect(where).toContain("100\\\\%");
    }
  });
});
