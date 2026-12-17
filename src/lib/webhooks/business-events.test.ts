// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const delivery = vi.hoisted(() => ({
  built: [] as Array<{ societyId: string; event: string; items: Array<Record<string, unknown>> }>,
}));
vi.mock("./delivery", () => ({
  emitWebhookEvents: vi.fn(async (societyId: string, event: string, build: () => Promise<Array<Record<string, unknown>>>) => {
    delivery.built.push({ societyId, event, items: await build() });
  }),
}));

import { prismaMock } from "@/test/mocks/prisma";
import { emitWebhookEvents } from "./delivery";
import {
  becamePaid,
  emitInvoiceEvents,
  emitLeasesTerminated,
  emitPaymentOutcome,
  emitPaymentsReceived,
  groupIdsBySociety,
} from "./business-events";

const invoiceRow = {
  id: "i-1",
  invoiceNumber: "FAC-2026-0001",
  invoiceType: "APPEL_LOYER",
  status: "PAYE",
  totalHT: 1000,
  totalVAT: 0,
  totalTTC: 1000,
  issueDate: new Date("2026-12-01T00:00:00Z"),
  dueDate: new Date("2026-12-05T00:00:00Z"),
  tenantId: "t-1",
  leaseId: "l-1",
  createdAt: new Date("2026-12-01T00:00:00Z"),
};

beforeEach(() => {
  delivery.built.length = 0;
  vi.mocked(emitWebhookEvents).mockClear();
});

describe("emitInvoiceEvents", () => {
  it("relit les factures de la société seulement, sérialisées au format de l'API", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([invoiceRow] as never);
    await emitInvoiceEvents("soc-a", "invoice.paid", ["i-1", "i-1", null]);
    const args = vi.mocked(prismaMock.invoice.findMany).mock.calls[0][0] as { where: Record<string, unknown> };
    expect(args.where).toEqual({ id: { in: ["i-1"] }, societyId: "soc-a", invoiceType: { notIn: ["QUITTANCE", "AVOIR"] } });
    expect(delivery.built[0]).toEqual({
      societyId: "soc-a",
      event: "invoice.paid",
      items: [expect.objectContaining({ id: "i-1", number: "FAC-2026-0001", type: "APPEL_LOYER", status: "PAYE", dueDate: "2026-12-05T00:00:00.000Z" })],
    });
    expect(delivery.built[0].items[0]).not.toHaveProperty("societyId");
  });

  it("invoice.created : seules les quittances sont exclues (un avoir émis est annoncé)", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    await emitInvoiceEvents("soc-a", "invoice.created", ["i-1"]);
    const args = vi.mocked(prismaMock.invoice.findMany).mock.calls[0][0] as { where: { invoiceType: unknown } };
    expect(args.where.invoiceType).toEqual({ notIn: ["QUITTANCE"] });
  });

  it("aucun identifiant : aucune émission", async () => {
    await emitInvoiceEvents("soc-a", "invoice.overdue", []);
    expect(emitWebhookEvents).not.toHaveBeenCalled();
  });
});

describe("emitPaymentsReceived", () => {
  it("règlements positifs de la société, sans référence bancaire ni note, avec leur facture", async () => {
    prismaMock.payment.findMany.mockResolvedValue([
      { id: "p-1", invoiceId: "i-1", amount: 400, paidAt: new Date("2026-12-10T00:00:00Z"), method: "virement", createdAt: new Date("2026-12-10T08:00:00Z"), invoice: invoiceRow },
    ] as never);
    await emitPaymentsReceived("soc-a", ["p-1"]);
    const args = vi.mocked(prismaMock.payment.findMany).mock.calls[0][0] as { where: Record<string, unknown>; select: Record<string, unknown> };
    expect(args.where).toEqual({ id: { in: ["p-1"] }, amount: { gt: 0 }, collectedByAgency: false, invoice: { societyId: "soc-a" } });
    expect(args.select).not.toHaveProperty("reference");
    expect(args.select).not.toHaveProperty("notes");
    expect(delivery.built[0].items[0]).toEqual({
      id: "p-1",
      invoiceId: "i-1",
      tenantId: "t-1",
      amount: 400,
      paidAt: "2026-12-10T00:00:00.000Z",
      method: "virement",
      createdAt: "2026-12-10T08:00:00.000Z",
      invoice: expect.objectContaining({ id: "i-1" }),
    });
  });
});

describe("emitLeasesTerminated", () => {
  it("baux résiliés de la société, avec la date de sortie", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "l-1", leaseNumber: "BAIL-1", leaseType: "COMMERCIAL", status: "RESILIE", startDate: new Date("2020-01-01T00:00:00Z"),
        endDate: new Date("2029-12-31T00:00:00Z"), currentRentHT: 1000, paymentFrequency: "MENSUEL", tenantId: "t-1", lotId: "lot-1",
        createdAt: new Date("2020-01-01T00:00:00Z"), exitDate: new Date("2026-12-15T00:00:00Z"),
      },
    ] as never);
    await emitLeasesTerminated("soc-a", ["l-1"]);
    const args = vi.mocked(prismaMock.lease.findMany).mock.calls[0][0] as { where: Record<string, unknown> };
    expect(args.where).toEqual({ id: { in: ["l-1"] }, societyId: "soc-a", status: "RESILIE" });
    expect(delivery.built[0]).toEqual({
      societyId: "soc-a",
      event: "lease.terminated",
      items: [expect.objectContaining({ id: "l-1", status: "RESILIE", exitDate: "2026-12-15T00:00:00.000Z" })],
    });
  });
});

describe("emitPaymentOutcome et règles communes", () => {
  it("payment.received puis invoice.paid, dans cet ordre", async () => {
    prismaMock.payment.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    await emitPaymentOutcome("soc-a", { paymentIds: ["p-1"], paidInvoiceIds: ["i-1"] });
    expect(vi.mocked(emitWebhookEvents).mock.calls.map((c) => c[1])).toEqual(["payment.received", "invoice.paid"]);
  });

  it("facture non soldée : seulement payment.received", async () => {
    prismaMock.payment.findMany.mockResolvedValue([] as never);
    await emitPaymentOutcome("soc-a", { paymentIds: ["p-1"], paidInvoiceIds: [] });
    expect(vi.mocked(emitWebhookEvents).mock.calls.map((c) => c[1])).toEqual(["payment.received"]);
  });

  it("becamePaid : vraie seulement pour une transition vers PAYE", () => {
    expect(becamePaid("ENVOYEE", "PAYE")).toBe(true);
    expect(becamePaid("PARTIELLEMENT_PAYE", "PAYE")).toBe(true);
    expect(becamePaid("PAYE", "PAYE")).toBe(false);
    expect(becamePaid("ENVOYEE", "PARTIELLEMENT_PAYE")).toBe(false);
    expect(becamePaid(undefined, undefined)).toBe(false);
  });

  it("groupIdsBySociety : identifiants regroupés par société", () => {
    const grouped = groupIdsBySociety([
      { id: "a", societyId: "s1" },
      { id: "b", societyId: "s2" },
      { id: "c", societyId: "s1" },
    ]);
    expect([...grouped.entries()]).toEqual([["s1", ["a", "c"]], ["s2", ["b"]]]);
  });
});
