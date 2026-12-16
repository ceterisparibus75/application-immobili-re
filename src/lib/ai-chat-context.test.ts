import { beforeEach, describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { buildChatContext, CHAT_CONTEXT_MAX_BUILDINGS, CHAT_CONTEXT_MAX_UNPAID_TENANTS } from "@/lib/ai-chat-context";

const now = new Date("2026-12-16T10:00:00Z");
const tenant = (id: string, firstName: string) => ({
  id, entityType: "PERSONNE_PHYSIQUE", firstName, lastName: "Martin", companyName: null, displayName: null,
});

describe("buildChatContext (audit A261)", () => {
  beforeEach(() => {
    prismaMock.society.findUnique.mockResolvedValue({ name: "SCI Soleil" } as never);
    prismaMock.user.findUnique.mockResolvedValue({ name: "Max" } as never);
    prismaMock.building.findMany.mockResolvedValue([
      { name: "Résidence A", city: "Lyon", postalCode: "69001", _count: { lots: 12 } },
    ] as never);
    prismaMock.building.count.mockResolvedValue(1);
    prismaMock.lot.count.mockResolvedValue(12);
    prismaMock.tenant.count.mockResolvedValue(9);
    prismaMock.lease.count.mockResolvedValue(8);
    prismaMock.invoice.findMany.mockResolvedValue([
      // 900 € dont 10 € réglés → 890 € dus
      { totalTTC: 900, status: "PARTIELLEMENT_PAYE", invoiceType: "APPEL_LOYER", dueDate: new Date("2026-11-05"), isThirdPartyManaged: false, expectedNetAmount: null, payments: [{ amount: 10 }], creditNotes: [], tenant: tenant("t1", "Paul") },
      // entièrement compensée par un avoir → 0 €
      { totalTTC: 500, status: "EN_ATTENTE", invoiceType: "APPEL_LOYER", dueDate: new Date("2026-11-05"), isThirdPartyManaged: false, expectedNetAmount: null, payments: [], creditNotes: [{ totalTTC: -500, status: "VALIDEE", invoiceType: "AVOIR" }], tenant: tenant("t2", "Anne") },
      { totalTTC: 100.1, status: "EN_RETARD", invoiceType: "APPEL_LOYER", dueDate: new Date("2026-12-01"), isThirdPartyManaged: false, expectedNetAmount: null, payments: [], creditNotes: [], tenant: tenant("t1", "Paul") },
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      { amount: 750, paidAt: new Date("2026-12-10"), invoice: { tenant: tenant("t3", "Lina") } },
    ] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      { startDate: new Date("2026-12-01"), tenant: tenant("t4", "Hugo"), lot: { number: "B2", description: null } },
    ] as never);
  });

  it("transmet les immeubles avec leur vrai nombre de lots, les totaux et les impayés échus au reste dû commun", async () => {
    const ctx = await buildChatContext({ societyId: "soc-1", userId: "u-1" }, now);
    expect(ctx.societyName).toBe("SCI Soleil");
    expect(ctx.scope?.buildings).toEqual([{ name: "Résidence A", address: "69001 Lyon", lotsCount: 12 }]);
    expect(ctx.scope?.totals).toMatchObject({ buildings: 1, lots: 12, tenants: 9, activeLeases: 8, overdueAmount: 990.1, overdueInvoices: 2, tenantsWithOverdue: 1 });
    expect(ctx.scope?.tenants).toEqual([{ name: "Paul Martin", unpaidAmount: 990.1 }]);
    expect(ctx.scope?.recentActivity?.length).toBe(2);
    expect(ctx.scope?.recentActivity?.join(" ")).toContain("Lina Martin");
    expect(ctx.scope?.recentActivity?.join(" ")).toContain("B2");
  });

  it("borne et limite chaque requête à la société active, sans éléments supprimés ni données sensibles", async () => {
    await buildChatContext({ societyId: "soc-1", userId: "u-1" }, now);
    const buildingArgs = prismaMock.building.findMany.mock.calls[0][0]!;
    expect(buildingArgs.where).toMatchObject({ societyId: "soc-1" });
    expect(buildingArgs.take).toBe(CHAT_CONTEXT_MAX_BUILDINGS);
    expect(prismaMock.tenant.count.mock.calls[0][0]?.where).toMatchObject({ societyId: "soc-1", deletedAt: null });
    expect(prismaMock.lease.count.mock.calls[0][0]?.where).toMatchObject({ societyId: "soc-1", deletedAt: null, status: "EN_COURS" });
    const invoiceArgs = prismaMock.invoice.findMany.mock.calls[0][0]!;
    expect(invoiceArgs.where).toMatchObject({ societyId: "soc-1", dueDate: { lt: now } });
    expect(typeof invoiceArgs.take).toBe("number");
    expect(prismaMock.payment.findMany.mock.calls[0][0]?.where).toMatchObject({ invoice: { societyId: "soc-1" } });
    const serialized = JSON.stringify([
      buildingArgs, invoiceArgs, prismaMock.payment.findMany.mock.calls[0][0], prismaMock.lease.findMany.mock.calls[0][0],
    ]);
    for (const sensitive of ["iban", "email", "phone", "address\"", "birthDate"]) {
      expect(serialized.toLowerCase()).not.toContain(sensitive.toLowerCase());
    }
    expect(CHAT_CONTEXT_MAX_UNPAID_TENANTS).toBeLessThanOrEqual(20);
  });
});
