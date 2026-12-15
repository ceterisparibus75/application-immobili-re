import { beforeEach, it, expect, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { createInvoicePaymentLink } from "./tenant-payment";
import { invoiceRemainingDue } from "@/lib/invoice-unpaid";

const sessions = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ getStripe: () => ({ checkout: { sessions } }) }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "test" }), UnauthenticatedActionError: Error,
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const invoice = {
  id: "i", invoiceType: "APPEL_LOYER", status: "PARTIELLEMENT_PAYE", totalTTC: 1000,
  payments: [{ amount: 300 }], creditNotes: [{ status: "PAYE", invoiceType: "AVOIR", totalTTC: -200 }],
};
const openSession = {
  metadata: { mygestia_invoice_id: "i" }, currency: "eur", status: "open",
  url: "https://example.org/ancien", amount_total: 50000,
};

beforeEach(() => {
  vi.clearAllMocks();
  sessions.create.mockResolvedValue({ id: "test", url: "https://example.org/nouveau" });
  prismaMock.society.findUnique.mockResolvedValue({ stripeConnectId: "acct", stripeConnectStatus: "active" } as never);
  prismaMock.invoice.findFirst.mockResolvedValue({ ...invoice, stripeCheckoutSessionId: "cs" } as never);
  prismaMock.invoice.update.mockResolvedValue({} as never);
});

it("demande le montant de la relance après avoir", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue(invoice as never);
  expect((await createInvoicePaymentLink("s", "i")).success).toBe(true);
  expect(sessions.create.mock.calls[0][0].line_items[0].price_data.unit_amount)
    .toBe(invoiceRemainingDue(invoice, { basis: "locataire" }) * 100);
});

it("expire le lien obsolète avant de créer le lien à 500 euros", async () => {
  sessions.retrieve.mockResolvedValue({ ...openSession, amount_total: 70000 });
  expect((await createInvoicePaymentLink("s", "i")).success).toBe(true);
  expect(sessions.expire).toHaveBeenCalledWith("cs", {}, { stripeAccount: "acct" });
  expect(sessions.expire.mock.invocationCallOrder[0]).toBeLessThan(sessions.create.mock.invocationCallOrder[0]);
  expect(sessions.create.mock.calls[0][0].line_items[0].price_data.unit_amount).toBe(50000);
});

it("réutilise une session ouverte au bon montant", async () => {
  sessions.retrieve.mockResolvedValue(openSession);
  expect((await createInvoicePaymentLink("s", "i")).data?.url).toBe(openSession.url);
  expect(sessions.create).not.toHaveBeenCalled();
  expect(sessions.expire).not.toHaveBeenCalled();
});
