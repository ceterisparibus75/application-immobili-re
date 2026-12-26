import { describe, it, expect, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({ sendReminderEmail: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/email-copy", () => ({ getAllEmailCopyBcc: vi.fn().mockResolvedValue([]) }));
vi.mock("@/actions/tenant-payment", () => ({
  createInvoicePaymentLink: vi.fn().mockResolvedValue({ success: true, data: { url: "https://example.org/payer", sessionId: "cs_n" } }),
}));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { sendManualReminder, sendBulkReminders } from "./reminder";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const INVOICE_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const LEASE_ID = "clh3x2z4k0002qh8g7z1y2v3v";
const TENANT_ID = "clh3x2z4k0003qh8g7z1y2v3w";
const REMINDER_ID = "clh3x2z4k0004qh8g7z1y2v3x";

function makeInvoice(overrides = {}) {
  return {
    id: INVOICE_ID,
    societyId: SOCIETY_ID,
    leaseId: LEASE_ID,
    invoiceNumber: "FAC-2025-0001",
    invoiceType: "APPEL_LOYER",
    status: "EN_ATTENTE",
    totalHT: 1000,
    totalTTC: 1200,
    dueDate: new Date("2025-01-31"),
    lease: {
      societyId: SOCIETY_ID,
      tenant: {
        id: TENANT_ID,
        email: "locataire@example.com",
        billingEmail: null,
        entityType: "PERSONNE_PHYSIQUE",
        companyName: null,
        firstName: "Jean",
        lastName: "Dupont",
      },
      society: { id: SOCIETY_ID, name: "Ma SCI" },
    },
    payments: [],
    ...overrides,
  };
}

describe("sendManualReminder", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(false);
  });

  it("refuse de relancer un avoir (règle unique des impayés)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ invoiceType: "AVOIR", totalTTC: -1200 }) as never);
    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/pas impayée/);
    expect(prismaMock.reminder.create).not.toHaveBeenCalled();
  });

  it("refuse de relancer une facture soldée par un avoir non lettré", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      status: "EN_RETARD",
      creditNotes: [{ totalTTC: -1200, status: "VALIDEE", invoiceType: "AVOIR" }],
    }) as never);
    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(false);
    expect(prismaMock.reminder.create).not.toHaveBeenCalled();
  });

  it("relance le reste dû net d'un avoir partiel et des paiements", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      status: "EN_RETARD",
      payments: [{ amount: 200 }],
      creditNotes: [{ totalTTC: -300, status: "PAYE", invoiceType: "AVOIR" }],
    }) as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);
    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(true);
    expect(prismaMock.reminder.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ totalAmount: 700 }) })
    );
  });

  it("retourne une erreur si facture introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si facture non liée à un bail", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ leaseId: null }) as never);

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/bail/);
  });

  it("retourne une erreur si locataire non trouvé", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(
      makeInvoice({ lease: { tenant: null, society: { id: SOCIETY_ID, name: "Ma SCI" } } }) as never
    );

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Locataire/);
  });

  it("retourne une erreur si locataire sans email", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(
      makeInvoice({
        lease: {
          tenant: { id: TENANT_ID, email: null, billingEmail: null, entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
          society: { id: SOCIETY_ID, name: "Ma SCI" },
        },
      }) as never
    );

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/email/);
  });

  it("envoie la relance avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice() as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(true);
    expect(result.data?.reminderId).toBe(REMINDER_ID);
    expect(prismaMock.reminder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ level: "RELANCE_1", invoiceIds: [INVOICE_ID] }),
      })
    );
  });

  it("A300 — propose un lien de paiement après un rejet partiel malgré un paiement en ligne antérieur", async () => {
    const { createInvoicePaymentLink } = await import("@/actions/tenant-payment");
    const { sendReminderEmail } = await import("@/lib/email");
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      status: "PARTIELLEMENT_PAYE",
      totalTTC: 1000,
      updatedAt: new Date("2026-12-11"),
      stripePaymentPaidAt: new Date("2026-12-10"),
      payments: [{ amount: 400 }, { amount: 600 }, { amount: -400 }],
      lease: {
        ...makeInvoice().lease,
        society: { id: SOCIETY_ID, name: "Ma SCI", stripeConnectId: "acct", stripeConnectStatus: "active" },
      },
    }) as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(true);
    expect(createInvoicePaymentLink).toHaveBeenCalledWith(SOCIETY_ID, INVOICE_ID);
    // Le lien Stripe modifie updatedAt. Un paiement concomitant change le statut.
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: INVOICE_ID, societyId: SOCIETY_ID, status: "PARTIELLEMENT_PAYE" },
      data: { status: "RELANCEE" },
    });
    expect(JSON.stringify(vi.mocked(sendReminderEmail).mock.calls.at(-1))).toContain("https://example.org/payer");
  });

  it("revue A299 — relance envoyée sans lien quand le lien est refusé (crédit du locataire à imputer)", async () => {
    const { createInvoicePaymentLink } = await import("@/actions/tenant-payment");
    const { sendReminderEmail } = await import("@/lib/email");
    vi.mocked(createInvoicePaymentLink).mockResolvedValueOnce({ success: false, error: "Imputez ce crédit" });
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      status: "EN_RETARD",
      lease: {
        ...makeInvoice().lease,
        society: { id: SOCIETY_ID, name: "Ma SCI", stripeConnectId: "acct", stripeConnectStatus: "active" },
      },
    }) as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(true);
    expect(vi.mocked(sendReminderEmail).mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ paymentUrl: null }));
  });

  it("utilise l'email de facturation du locataire en priorité", async () => {
    const { sendReminderEmail } = await import("@/lib/email");

    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(
      makeInvoice({
        lease: {
          tenant: {
            id: TENANT_ID,
            email: "contact@example.com",
            billingEmail: "factures@example.com",
            entityType: "PERSONNE_PHYSIQUE",
            companyName: null,
            firstName: "Jean",
            lastName: "Dupont",
          },
          society: { id: SOCIETY_ID, name: "Ma SCI" },
        },
      }) as never
    );
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");

    expect(sendReminderEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "factures@example.com" })
    );
  });

  it("met la facture en RELANCEE si l'email est envoyé", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "EN_ATTENTE" }) as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);
    prismaMock.invoice.updateMany.mockResolvedValue({} as never);

    await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "RELANCEE" } })
    );
  });

  it("met aussi une facture validée échue en RELANCEE si l'email est envoyé", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "VALIDEE" }) as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);
    prismaMock.invoice.updateMany.mockResolvedValue({} as never);

    await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "RELANCEE" } })
    );
  });

  it("retourne success avec avertissement si l'email échoue", async () => {
    const { sendReminderEmail } = await import("@/lib/email");
    vi.mocked(sendReminderEmail).mockResolvedValueOnce({ success: false });

    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice() as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_2");
    expect(result.success).toBe(true);
    expect(result.data?.reminderId).toBe(REMINDER_ID);
    expect(result.error).toMatch(/email/);
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("calcule le montant restant en soustrayant les paiements", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(
      makeInvoice({ totalTTC: 1200, payments: [{ amount: 200 }] }) as never
    );
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(prismaMock.reminder.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ totalAmount: 1000 }) })
    );
  });

  it("retourne ForbiddenError si rôle insuffisant pour sendManualReminder (ligne 150)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne une erreur générique si la BDD échoue dans sendManualReminder (lignes 150-152)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("relance");
  });

  it("utilise le nom de société pour le sujet MISE_EN_DEMEURE", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice() as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    await sendManualReminder(SOCIETY_ID, INVOICE_ID, "MISE_EN_DEMEURE");
    expect(prismaMock.reminder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ subject: "Mise en demeure de payer" }),
      })
    );
  });

  it("PERSONNE_MORALE + invoiceNumber null + status EN_RETARD (branches lignes 73,77,80,93,104,121)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      status: "EN_RETARD",
      totalTTC: 800,
      totalHT: 800,
      invoiceNumber: null,
      lease: {
        tenant: {
          id: TENANT_ID,
          email: "sci@example.com",
          billingEmail: null,
          entityType: "PERSONNE_MORALE",
          companyName: "SCI Dupont",
          firstName: null,
          lastName: null,
        },
        society: null,
      },
    }) as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");

    expect(result.success).toBe(true);
    // reste dû = TTC sans paiement ni avoir (800)
    expect(prismaMock.reminder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalAmount: 800,
          body: expect.stringContaining(INVOICE_ID),  // invoiceNumber null → uses invoiceId
        }),
      })
    );
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "RELANCEE" } })
    );
  });

  it("PERSONNE_MORALE companyName null → '' (ligne 77 right branch)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      lease: {
        tenant: {
          id: TENANT_ID,
          email: "sci@example.com",
          billingEmail: null,
          entityType: "PERSONNE_MORALE",
          companyName: null,
          firstName: null,
          lastName: null,
        },
        society: { id: SOCIETY_ID, name: "Ma SCI" },
      },
    }) as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(true);
  });

  it("PERSONNE_PHYSIQUE firstName null + lastName null (ligne 78 right branches)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      lease: {
        tenant: {
          id: TENANT_ID,
          email: "anon@example.com",
          billingEmail: null,
          entityType: "PERSONNE_PHYSIQUE",
          companyName: null,
          firstName: null,
          lastName: null,
        },
        society: { id: SOCIETY_ID, name: "Ma SCI" },
      },
    }) as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1");
    expect(result.success).toBe(true);
  });
});

describe("sendBulkReminders", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await sendBulkReminders(SOCIETY_ID, [INVOICE_ID], "RELANCE_1");
    expect(result.success).toBe(false);
  });

  it("retourne { sent: 0, failed: 0 } si liste vide", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);

    const result = await sendBulkReminders(SOCIETY_ID, [], "RELANCE_1");
    expect(result.success).toBe(true);
    expect(result.data?.sent).toBe(0);
    expect(result.data?.failed).toBe(0);
  });

  it("retourne ForbiddenError si rôle insuffisant pour sendBulkReminders (ligne 180)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await sendBulkReminders(SOCIETY_ID, [INVOICE_ID], "RELANCE_1");
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne une erreur générique si requireSocietyActionContext échoue (lignes 180-182)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.society.findUnique.mockRejectedValue(new Error("DB error"));
    const result = await sendBulkReminders(SOCIETY_ID, [INVOICE_ID], "RELANCE_1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("relances");
  });

  it("compte les succès et les échecs", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);

    // 1er appel : facture trouvée → succès
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makeInvoice() as never)
      // 2ème appel : facture introuvable → échec
      .mockResolvedValueOnce(null);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    const ID2 = "clh3x2z4k0010qh8g7z1y2v3z";
    const result = await sendBulkReminders(SOCIETY_ID, [INVOICE_ID, ID2], "RELANCE_1");
    expect(result.success).toBe(true);
    expect(result.data?.sent).toBe(1);
    expect(result.data?.failed).toBe(1);
  });

  it("compte l'échec d'email comme un échec en masse", async () => {
    const { sendReminderEmail } = await import("@/lib/email");
    vi.mocked(sendReminderEmail).mockResolvedValueOnce({ success: false });

    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice() as never);
    prismaMock.reminder.create.mockResolvedValue({ id: REMINDER_ID } as never);
    prismaMock.reminder.update.mockResolvedValue({} as never);

    const result = await sendBulkReminders(SOCIETY_ID, [INVOICE_ID], "RELANCE_1");
    expect(result.success).toBe(true);
    expect(result.data?.sent).toBe(0);
    expect(result.data?.failed).toBe(1);
  });
});

it.each(["email", "cents", "lastId"])("refuse un envoi depuis la file après changement de %s", async key => {
  mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
  prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ tenantId: TENANT_ID }) as never);
  prismaMock.reminder.findFirst.mockResolvedValue(null);
  prismaMock.$transaction.mockImplementation(async (run: (tx: typeof prismaMock) => Promise<unknown>) => run(prismaMock));
  const expected = { email: "locataire@example.com", cents: 120000, lastId: null as string | null };
  if (key === "email") expected.email = "autre@example.com";
  if (key === "cents") expected.cents -= 1;
  if (key === "lastId") expected.lastId = "autre";
  const result = await sendManualReminder(SOCIETY_ID, INVOICE_ID, "RELANCE_1", expected);
  expect(result.error).toContain("ont changé");
  expect(prismaMock.reminder.create).not.toHaveBeenCalled();
});
