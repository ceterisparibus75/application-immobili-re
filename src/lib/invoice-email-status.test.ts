import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, updateMany, transaction } = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoice: { findMany, updateMany },
    $transaction: transaction,
  },
}));

import { resendLastEventLookup, resolveInvoiceEmailStatuses } from "./invoice-email-status";

const SENT_AT = new Date("2026-12-01T10:00:00Z");

function invoice(id: string, resendEmailId: string | null, emailDeliveryStatus: string | null = null) {
  return { id, resendEmailId, sentAt: resendEmailId ? SENT_AT : null, emailDeliveryStatus };
}

describe("resolveInvoiceEmailStatuses", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateMany.mockImplementation((args) => args);
    transaction.mockResolvedValue([]);
  });

  it("une page de 50 factures : une seule lecture et une écriture par statut changé", async () => {
    const invoices = Array.from({ length: 50 }, (_, i) => invoice(`inv-${i}`, `re-${i}`, i < 10 ? "delivered" : "sent"));
    findMany.mockResolvedValue(invoices);
    const lookup = vi.fn(async (id: string) => (Number(id.slice(3)) % 2 === 0 ? "delivered" : "opened"));

    const result = await resolveInvoiceEmailStatuses({
      societyId: "soc-1",
      invoiceIds: invoices.map((i) => i.id),
      lookup,
    });

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where).toEqual({ societyId: "soc-1", id: { in: invoices.map((i) => i.id) } });
    // Les 10 statuts définitifs mémorisés ne sont pas redemandés à Resend.
    expect(lookup).toHaveBeenCalledTimes(40);
    // Deux nouveaux statuts (delivered, opened) : deux updateMany dans une seule transaction.
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledTimes(2);
    for (const [args] of updateMany.mock.calls) {
      expect(args.where.societyId).toBe("soc-1");
    }
    const delivered = updateMany.mock.calls.find(([a]) => a.data.emailDeliveryStatus === "delivered")![0];
    expect(delivered.where.id.in).toHaveLength(20);
    expect(result["inv-0"]).toEqual({ status: "delivered", label: "Livré", sentAt: SENT_AT });
    expect(result["inv-11"]).toEqual({ status: "opened", label: "Ouvert", sentAt: SENT_AT });
    expect(Object.keys(result)).toHaveLength(50);
  });

  it("n'écrit rien quand aucun statut ne change", async () => {
    findMany.mockResolvedValue([invoice("a", "re-a", "opened")]);
    const result = await resolveInvoiceEmailStatuses({
      societyId: "soc-1",
      invoiceIds: ["a"],
      lookup: async () => "opened",
    });
    expect(result.a.status).toBe("opened");
    expect(transaction).not.toHaveBeenCalled();
  });

  it("Resend indisponible : « Envoyé » affiché, rien mémorisé", async () => {
    findMany.mockResolvedValue([invoice("a", "re-a"), invoice("b", "re-b")]);
    const result = await resolveInvoiceEmailStatuses({
      societyId: "soc-1",
      invoiceIds: ["a", "b"],
      lookup: async (id) => (id === "re-a" ? null : Promise.reject(new Error("429"))),
    });
    expect(result.a).toEqual({ status: "sent", label: "Envoyé", sentAt: SENT_AT });
    expect(result.b).toEqual({ status: "sent", label: "Envoyé", sentAt: SENT_AT });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("sans clé Resend ou sans courriel : statut vide, facture d'une autre société absente", async () => {
    findMany.mockResolvedValue([invoice("a", null), invoice("b", "re-b")]);
    const result = await resolveInvoiceEmailStatuses({
      societyId: "soc-1",
      invoiceIds: ["a", "b", "autre-societe"],
      lookup: null,
    });
    expect(result).toEqual({ a: { status: null, label: null }, b: { status: null, label: null } });
  });

  it("liste vide : aucune requête", async () => {
    expect(await resolveInvoiceEmailStatuses({ societyId: "soc-1", invoiceIds: [], lookup: null })).toEqual({});
    expect(findMany).not.toHaveBeenCalled();
  });

  it("limite les appels Resend simultanés", async () => {
    findMany.mockResolvedValue(Array.from({ length: 12 }, (_, i) => invoice(`i${i}`, `r${i}`)));
    let enCours = 0;
    let maximum = 0;
    await resolveInvoiceEmailStatuses({
      societyId: "soc-1",
      invoiceIds: Array.from({ length: 12 }, (_, i) => `i${i}`),
      lookup: async () => {
        enCours++;
        maximum = Math.max(maximum, enCours);
        await new Promise((resolve) => setTimeout(resolve, 1));
        enCours--;
        return "sent";
      },
    });
    expect(maximum).toBeLessThanOrEqual(4);
  });
});

describe("resendLastEventLookup", () => {
  it("rend le dernier événement, ou null en cas d'erreur", async () => {
    const get = vi.fn()
      .mockResolvedValueOnce({ data: { last_event: "clicked" }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "introuvable" } })
      .mockResolvedValueOnce({ data: {}, error: null });
    const lookup = resendLastEventLookup({ emails: { get } });
    expect(await lookup("x")).toBe("clicked");
    expect(await lookup("y")).toBeNull();
    expect(await lookup("z")).toBe("sent");
  });
});
