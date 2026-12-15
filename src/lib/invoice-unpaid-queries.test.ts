import { describe, it, expect } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { countUnpaidInvoices } from "./invoice-unpaid-queries";

describe("countUnpaidInvoices", () => {
  it("compte les candidates encore dues et écarte celles couvertes par un avoir", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      { invoiceType: "APPEL_LOYER", status: "EN_RETARD", totalTTC: 100, payments: [], creditNotes: [] },
      { invoiceType: "APPEL_LOYER", status: "ENVOYEE", totalTTC: 100, payments: [], creditNotes: [{ totalTTC: -100, status: "VALIDEE", invoiceType: "AVOIR" }] },
      { invoiceType: "APPEL_LOYER", status: "LITIGIEUX", totalTTC: 100, payments: [{ amount: 40 }], creditNotes: [] },
    ] as never);
    const now = new Date("2026-12-15T00:00:00Z");
    await expect(countUnpaidInvoices({ societyId: "soc-1", overdueAt: now })).resolves.toBe(2);
    const where = (prismaMock.invoice.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }).where;
    expect(where.societyId).toBe("soc-1");
    expect(where.dueDate).toEqual({ lt: now });
  });
});
