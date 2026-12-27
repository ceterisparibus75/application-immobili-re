import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { sendInvoiceReminderEmail } from "@/lib/email";
import { consumeEmailQuota } from "@/lib/email-quota";
import { sendRefacturationReminder } from "./refacturation-reminder";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendInvoiceReminderEmail: vi.fn() }));
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: vi.fn() }));
vi.mock("@/lib/email-copy", () => ({ getAllEmailCopyBcc: async () => [] }));
vi.mock("@/lib/tenant-email-routing", () => ({ getMandataireBccEmails: async () => [] }));
vi.mock("@/lib/refacturation-reminder", () => ({
  reserveRefacturationReminder: async () => ({
    context: { entityType: "RefacturationReminder" }, proofId: "proof", invoiceNumber: "TEST-0055",
    address: "client@example.org", bill: { tenantId: "tenant", tenant: { lastName: "Test" },
      society: { name: "SCI Test" }, dueDate: new Date("2020-07-21"), status: "EN_RETARD" },
  }),
}));

const societyId = "clh3x2z4k0000qh8g7z1y2v3t";
const run = () => sendRefacturationReminder(societyId, "i", {
  tenantId: "tenant", email: "client@example.org", cents: 120000, lastId: null,
});
beforeEach(() => {
  vi.clearAllMocks();
  mockAuthSession("GESTIONNAIRE", societyId);
  vi.mocked(consumeEmailQuota).mockResolvedValue(null);
  vi.mocked(sendInvoiceReminderEmail).mockResolvedValue({ success: true });
  prismaMock.invoice.findFirst.mockResolvedValue({ id: "i" } as never);
  prismaMock.emailDeliveryProof.findFirst.mockResolvedValue({ id: "proof" } as never);
});

it("envoie le montant en euros et préserve tout paiement concurrent", async () => {
  expect((await run()).success).toBe(true);
  expect(sendInvoiceReminderEmail).toHaveBeenCalledWith(expect.objectContaining({
    to: "client@example.org", amount: 1200, invoiceNumber: "TEST-0055",
  }));
  expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith({
    where: { id: "i", societyId, status: "EN_RETARD", leaseId: null, tenantId: "tenant" },
    data: { status: "RELANCEE" },
  });
});

it.each(["session", "quota", "changement", "incertain", "rejet"])("ne classe pas en cas de problème (%s)", async reason => {
  if (reason === "session") mockUnauthenticated();
  if (reason === "quota") vi.mocked(consumeEmailQuota).mockResolvedValue("Plafond atteint");
  if (reason === "changement") prismaMock.invoice.findFirst.mockResolvedValue(null);
  if (reason === "incertain") vi.mocked(sendInvoiceReminderEmail).mockResolvedValue({ success: false, uncertain: true });
  if (reason === "rejet") prismaMock.emailDeliveryProof.findFirst.mockResolvedValue(null);
  expect((await run()).success).toBe(false);
  if (!["incertain", "rejet"].includes(reason)) expect(sendInvoiceReminderEmail).not.toHaveBeenCalled();
  expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
});
