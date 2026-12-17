import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";
import { createAuditLog } from "@/lib/audit";
import {
  deleteOverpaymentAdjustments,
  listOverpaymentAdjustments,
} from "@/actions/overpayment-cleanup";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/action-auth", () => ({ requireAuthenticatedActionContext: async () => ({ userId: "u" }) }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "u" }),
  UnauthenticatedActionError: class extends Error {},
}));

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const OTHER_SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3u";
const LABEL = "Avoir — trop-perçu sur virement";

type Row = { id: string; societyId: string; tenantId: string; amount: number; reconciledBankTransactionId: string };

function rows(n: number, societyId = SOCIETY_ID, prefix = ""): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`,
    societyId,
    tenantId: "t",
    amount: -10,
    reconciledBankTransactionId: `r${prefix}${i}`,
  }));
}

/** Base simulée : la suppression brute ne retire que les lignes encore présentes. */
function fixture(initial: Row[]) {
  const table = [...initial];
  prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: SOCIETY_ID }, { societyId: OTHER_SOCIETY_ID }] as never);
  prismaMock.society.findMany.mockResolvedValue([
    { id: SOCIETY_ID, name: "Agence" },
    { id: OTHER_SOCIETY_ID, name: "Autre" },
  ] as never);
  (prismaMock.tenantBalanceAdjustment.groupBy as unknown as Mock).mockImplementation((async () => {
    const bySociety = new Map<string, { count: number; sum: number }>();
    for (const r of table) {
      const g = bySociety.get(r.societyId) ?? { count: 0, sum: 0 };
      g.count += 1;
      g.sum += r.amount;
      bySociety.set(r.societyId, g);
    }
    return [...bySociety.entries()].map(([societyId, g]) => ({
      societyId,
      _count: { _all: g.count },
      _sum: { amount: g.sum },
    }));
  }) as never);
  prismaMock.tenantBalanceAdjustment.findMany.mockImplementation((async ({ take }: { take?: number }) =>
    table.slice(0, take).map((r) => ({
      ...r,
      label: LABEL,
      dueDate: new Date("2025-01-01"),
      notes: null,
      reference: null,
      society: { name: r.societyId === SOCIETY_ID ? "Agence" : "Autre" },
      tenant: { displayName: "Dupont" },
    }))) as never);
  const deleteCalls: unknown[][] = [];
  prismaMock.$queryRaw.mockImplementation((async (query: { sql: string; values: unknown[] }) => {
    expect(query.sql).toContain('DELETE FROM "TenantBalanceAdjustment"');
    expect(query.sql).toContain("RETURNING");
    deleteCalls.push(query.values);
    const ids = query.values.find((v) => Array.isArray(v)) as string[];
    const societyId = query.values.find((v) => v === SOCIETY_ID || v === OTHER_SOCIETY_ID);
    const removed: Row[] = [];
    for (let i = table.length - 1; i >= 0; i--) {
      if (ids.includes(table[i].id) && table[i].societyId === societyId) removed.unshift(...table.splice(i, 1));
    }
    return removed.map(({ id, tenantId, amount, reconciledBankTransactionId }) => ({
      id,
      tenantId,
      amount,
      reconciledBankTransactionId,
    }));
  }) as never);
  return { table, deleteCalls };
}

describe("nettoyage des trop-perçus", () => {
  beforeEach(() => vi.mocked(createAuditLog).mockClear());

  it("A592 : la liste annonce le total réel et « Tout supprimer » ne retire que les lignes affichées et confirmées", async () => {
    const { table } = fixture(rows(5001));
    const list = await listOverpaymentAdjustments();
    expect(list.success).toBe(true);
    const g = list.data![0];
    expect(g.adjustments).toHaveLength(5000);
    expect(g.count).toBe(5000);
    expect(g.totalCredited).toBe(50000);
    expect(g.totalCount).toBe(5001);
    expect(g.totalCreditedAll).toBe(50010);

    const result = await deleteOverpaymentAdjustments(SOCIETY_ID, g.adjustments.map((a) => a.id));
    expect(result.data?.deleted).toBe(5000);
    expect(table).toHaveLength(1);
    expect(table[0].id).toBe("5000");
  });

  it("A592 : la limite d'affichage ne cache pas les lignes d'une autre société dans le total", async () => {
    fixture([...rows(5000, SOCIETY_ID), ...rows(3, OTHER_SOCIETY_ID, "b")]);
    const list = await listOverpaymentAdjustments();
    const other = list.data!.find((x) => x.societyId === OTHER_SOCIETY_ID)!;
    expect(other.societyName).toBe("Autre");
    expect(other.totalCount).toBe(3);
    expect(other.adjustments).toHaveLength(0);
  });

  it("A592 : un appel sans identifiants ne supprime rien (plus de « tout le groupe » implicite)", async () => {
    const { table, deleteCalls } = fixture(rows(2));
    const result = await deleteOverpaymentAdjustments(SOCIETY_ID, undefined as unknown as string[]);
    expect(result.success).toBe(false);
    expect(deleteCalls).toHaveLength(0);
    expect(table).toHaveLength(2);
  });

  it("A593 : une sélection vide supprime zéro ligne", async () => {
    const { table, deleteCalls } = fixture(rows(2));
    const result = await deleteOverpaymentAdjustments(SOCIETY_ID, []);
    expect(result).toEqual({ success: true, data: { deleted: 0, requested: 0 } });
    expect(deleteCalls).toHaveLength(0);
    expect(table).toHaveLength(2);
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("refuse une liste trop longue ou mal formée sans rien supprimer", async () => {
    const { deleteCalls } = fixture(rows(2));
    const tooMany = Array.from({ length: 5001 }, (_, i) => String(i));
    expect((await deleteOverpaymentAdjustments(SOCIETY_ID, tooMany)).success).toBe(false);
    expect((await deleteOverpaymentAdjustments(SOCIETY_ID, [1 as unknown as string])).success).toBe(false);
    expect(deleteCalls).toHaveLength(0);
  });

  it("A594 : le journal ne cite que les lignes réellement supprimées (suppression concurrente)", async () => {
    const { table } = fixture(rows(3));
    // Une autre opération retire la ligne « 2 » entre l'affichage et la suppression.
    table.splice(2, 1);
    const result = await deleteOverpaymentAdjustments(SOCIETY_ID, ["0", "1", "2"]);
    expect(result.data).toEqual({ deleted: 2, requested: 3 });
    const details = vi.mocked(createAuditLog).mock.calls.at(-1)![0].details as Record<string, unknown>;
    expect(details.deleted).toBe(2);
    expect(details.ids).toEqual(["0", "1"]);
    expect(details.totalCreditRemoved).toBe(20);
    expect(details.requested).toBe(3);
  });

  it("ne supprime jamais une ligne d'une autre société, même si son identifiant est fourni", async () => {
    const { table } = fixture([...rows(1, SOCIETY_ID), ...rows(1, OTHER_SOCIETY_ID, "b")]);
    const result = await deleteOverpaymentAdjustments(SOCIETY_ID, ["0", "b0"]);
    expect(result.data?.deleted).toBe(1);
    expect(table.map((r) => r.id)).toEqual(["b0"]);
  });

  it("n'écrit pas de journal quand rien n'a été supprimé", async () => {
    fixture([]);
    const result = await deleteOverpaymentAdjustments(SOCIETY_ID, ["x"]);
    expect(result.data).toEqual({ deleted: 0, requested: 1 });
    expect(createAuditLog).not.toHaveBeenCalled();
  });
});
