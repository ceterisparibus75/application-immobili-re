import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/workflow-engine", () => ({ triggerEventWorkflows: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/email", () => ({ sendReminderEmail: vi.fn() }));
vi.mock("@/lib/email-copy", () => ({ getAllEmailCopyBcc: vi.fn() }));
vi.mock("@/lib/tenant-email-routing", () => ({ getMandataireBccEmails: vi.fn() }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn(), logNonBlocking: vi.fn() }));
vi.mock("@/lib/webhooks/business-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/webhooks/business-events")>()),
  emitInvoiceEvents: vi.fn(async () => undefined),
}));

import { sendReminderEmail } from "@/lib/email";
import { getAllEmailCopyBcc } from "@/lib/email-copy";
import { getMandataireBccEmails } from "@/lib/tenant-email-routing";
import { reportError } from "@/lib/non-blocking-log";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-04-26T10:00:00.000Z"));
  process.env.CRON_SECRET = "cron-secret";
  prismaMock.invoice.updateMany.mockResolvedValue({ count: 0 } as never);
  prismaMock.invoice.updateManyAndReturn.mockResolvedValue(Array.from({ length: 0 }, (_, i) => ({ id: "inv-" + (i + 1) })) as never);
  prismaMock.invoice.findMany.mockResolvedValue([]);
  vi.mocked(sendReminderEmail).mockResolvedValue({ success: true, emailId: "re_123" });
  vi.mocked(getAllEmailCopyBcc).mockResolvedValue(["copie@bailleur.test"]);
  vi.mocked(getMandataireBccEmails).mockResolvedValue([]);
});

import { triggerEventWorkflows } from "@/lib/workflow-engine";
import { GET } from "./route";
import { emitInvoiceEvents } from "@/lib/webhooks/business-events";

describe("webhook invoice.overdue (API publique)", () => {
  it("une émission par société pour les seules factures passées EN_RETARD par ce passage", async () => {
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue([
      { id: "inv-1", societyId: "soc-a" },
      { id: "inv-2", societyId: "soc-b" },
      { id: "inv-3", societyId: "soc-a" },
    ] as never);
    const response = await GET(
      new Request("http://localhost/api/cron/invoice-reminder", { headers: { Authorization: "Bearer cron-secret" } }) as never
    );
    expect(response.status).toBe(200);
    expect(emitInvoiceEvents).toHaveBeenCalledTimes(2);
    expect(emitInvoiceEvents).toHaveBeenCalledWith("soc-a", "invoice.overdue", ["inv-1", "inv-3"]);
    expect(emitInvoiceEvents).toHaveBeenCalledWith("soc-b", "invoice.overdue", ["inv-2"]);
  });

  it("aucune facture nouvellement en retard : aucune émission", async () => {
    await GET(new Request("http://localhost/api/cron/invoice-reminder", { headers: { Authorization: "Bearer cron-secret" } }) as never);
    expect(emitInvoiceEvents).not.toHaveBeenCalled();
  });
});

describe("GET /api/cron/invoice-reminder", () => {
  it("retourne 500 si CRON_SECRET non configuré", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/invoice-reminder") as never);
    expect(response.status).toBe(500);
    process.env.CRON_SECRET = "cron-secret";
  });

  it("retourne 401 si Authorization manquant", async () => {
    const response = await GET(new Request("http://localhost/api/cron/invoice-reminder") as never);
    expect(response.status).toBe(401);
  });

  it("marque les factures en retard et retourne le compte sans reminders si liste vide", async () => {
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 3 } as never);
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue(Array.from({ length: 3 }, (_, i) => ({ id: "inv-" + (i + 1) })) as never);

    const response = await GET(
      new Request("http://localhost/api/cron/invoice-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      outcome: "success",
      overdueMarked: 3,
      remindersCreated: 0,
      remindersFailed: 0,
      remindersWithoutEmail: 0,
    });
    expect(prismaMock.invoice.updateManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: {
            in: ["VALIDEE", "ENVOYEE", "EN_ATTENTE", "PARTIELLEMENT_PAYE"],
          },
        }),
      })
    );
  });

  it("crée une relance si le scénario s'applique", async () => {
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue(Array.from({ length: 1 }, (_, i) => ({ id: "inv-" + (i + 1) })) as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        id: "inv-1",
        societyId: "soc-1",
        tenantId: "ten-1",
        dueDate: new Date("2026-04-10T00:00:00.000Z"),
        totalTTC: 1000,
        totalHT: 900,
        lease: { id: "lease-1", societyId: "soc-1" },
        tenant: { id: "ten-1", email: "tenant@test.com" },
      },
    ] as never);
    prismaMock.reminderScenario.findFirst.mockResolvedValue({
      id: "scenario-1",
      steps: [
        {
          level: "RELANCE_1",
          daysAfterDue: 7,
          requiresValidation: false,
          channel: "EMAIL",
          subject: "Relance",
          bodyTemplate: "Votre loyer est en retard.",
        },
      ],
    } as never);
    prismaMock.reminder.findMany.mockResolvedValue([]);
    prismaMock.reminder.create.mockResolvedValue({ id: "rem-1" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const response = await GET(
      new Request("http://localhost/api/cron/invoice-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      outcome: "success",
      overdueMarked: 1,
      remindersCreated: 1,
      remindersFailed: 0,
      remindersWithoutEmail: 0,
    });
    expect(triggerEventWorkflows).toHaveBeenCalledWith("invoice.overdue",
      expect.objectContaining({ societyId: "soc-1", entityId: "inv-1" }));
    expect(prismaMock.reminder.create).toHaveBeenCalledOnce();
  });

  it("ne relance pas une facture déjà couverte par un avoir émis non lettré", async () => {
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 0 } as never);
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue(Array.from({ length: 0 }, (_, i) => ({ id: "inv-" + (i + 1) })) as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        id: "inv-2",
        societyId: "soc-1",
        tenantId: "ten-1",
        dueDate: new Date("2026-04-10T00:00:00.000Z"),
        totalTTC: 1000,
        totalHT: 900,
        payments: [{ amount: 400 }],
        creditNotes: [{ totalTTC: -600, status: "VALIDEE", invoiceType: "AVOIR" }],
        lease: { id: "lease-1", societyId: "soc-1" },
        tenant: { id: "ten-1", email: "tenant@test.com" },
      },
    ] as never);
    prismaMock.reminderScenario.findFirst.mockResolvedValue({
      id: "scenario-1",
      steps: [{ level: "RELANCE_1", daysAfterDue: 7, requiresValidation: false, channel: "EMAIL", subject: "Relance", bodyTemplate: "x" }],
    } as never);
    prismaMock.reminder.findMany.mockResolvedValue([]);

    const response = await GET(
      new Request("http://localhost/api/cron/invoice-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.remindersCreated).toBe(0);
    expect(prismaMock.reminder.create).not.toHaveBeenCalled();
  });

  it("saute la relance si le scénario exige une validation manuelle", async () => {
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue(Array.from({ length: 1 }, (_, i) => ({ id: "inv-" + (i + 1) })) as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        id: "inv-2",
        societyId: "soc-1",
        tenantId: "ten-1",
        dueDate: new Date("2026-04-10T00:00:00.000Z"),
        totalTTC: 500,
        totalHT: 500,
        lease: { id: "lease-1", societyId: "soc-1" },
        tenant: { id: "ten-1", email: "tenant@test.com" },
      },
    ] as never);
    prismaMock.reminderScenario.findFirst.mockResolvedValue({
      id: "scenario-1",
      steps: [{ level: "RELANCE_1", daysAfterDue: 7, requiresValidation: true, channel: "email" }],
    } as never);
    prismaMock.reminder.findMany.mockResolvedValue([]);

    const response = await GET(
      new Request("http://localhost/api/cron/invoice-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.remindersCreated).toBe(0);
    expect(prismaMock.reminder.create).not.toHaveBeenCalled();
  });

  it("retourne 500 si la BDD échoue", async () => {
    prismaMock.invoice.updateMany.mockRejectedValue(new Error("DB error"));
    const response = await GET(
      new Request("http://localhost/api/cron/invoice-reminder", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(response.status).toBe(500);
  });

  describe("A25 — la relance automatique part réellement avant d'être marquée envoyée", () => {
    const overdueInvoice = (tenant: Record<string, unknown>) => ({
      id: "inv-1",
      invoiceNumber: "FAC-2026-0042",
      societyId: "soc-1",
      tenantId: "ten-1",
      status: "EN_RETARD",
      dueDate: new Date("2026-04-10T00:00:00.000Z"),
      totalTTC: 1000,
      totalHT: 1000,
      payments: [],
      creditNotes: [],
      society: { name: "SCI Les Tilleuls" },
      lease: { id: "lease-1", societyId: "soc-1" },
      tenant: { id: "ten-1", entityType: "PERSONNE_PHYSIQUE", firstName: "Jeanne", lastName: "Martin", ...tenant },
    });
    const scenario = {
      id: "scenario-1",
      steps: [
        { level: "RELANCE_1", daysAfterDue: 7, requiresValidation: false, channel: "email", subject: "Rappel", bodyTemplate: "x" },
      ],
    };
    const run = async () => {
      const response = await GET(
        new Request("http://localhost/api/cron/invoice-reminder", {
          headers: { Authorization: "Bearer cron-secret" },
        }) as never
      );
      return { status: response.status, body: await response.json() };
    };

    beforeEach(() => {
      prismaMock.reminderScenario.findFirst.mockResolvedValue(scenario as never);
      prismaMock.reminder.findMany.mockResolvedValue([]);
      prismaMock.reminder.create.mockResolvedValue({ id: "rem-1" } as never);
      prismaMock.reminder.update.mockResolvedValue({} as never);
      prismaMock.invoice.update.mockResolvedValue({} as never);
    });

    it("envoie le courriel au locataire, puis marque la relance envoyée et la facture RELANCEE", async () => {
      prismaMock.invoice.findMany.mockResolvedValue([
        overdueInvoice({ email: "jeanne@test.fr", billingEmail: "compta@test.fr" }),
      ] as never);

      const { status, body } = await run();
      expect(status).toBe(200);
      expect(body.remindersCreated).toBe(1);
      expect(sendReminderEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "compta@test.fr",
          tenantName: "Jeanne Martin",
          amount: 1000,
          invoiceRef: "FAC-2026-0042",
          reminderLevel: 1,
          societyName: "SCI Les Tilleuls",
          bcc: ["copie@bailleur.test"],
          proofContext: expect.objectContaining({ entityType: "Reminder", entityId: "rem-1", invoiceId: "inv-1" }),
        })
      );
      // Enregistrée non envoyée, puis envoyée seulement après le succès de Resend.
      expect(prismaMock.reminder.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ isSent: false, sentAt: null }) })
      );
      expect(prismaMock.reminder.update).toHaveBeenCalledWith({
        where: { id: "rem-1" },
        data: { isSent: true, sentAt: expect.any(Date), emailStatus: "sent" },
      });
      expect(prismaMock.invoice.update).toHaveBeenCalledWith({ where: { id: "inv-1" }, data: { status: "RELANCEE" } });
    });

    it("en cas d'échec d'envoi : relance échouée, facture inchangée, erreur signalée", async () => {
      prismaMock.invoice.findMany.mockResolvedValue([overdueInvoice({ email: "jeanne@test.fr" })] as never);
      vi.mocked(sendReminderEmail).mockResolvedValue({ success: false, error: "Resend indisponible" });

      const { status, body } = await run();
      // Seule relance du passage, en échec : échec total (A248).
      expect(status).toBe(500);
      expect(body).toMatchObject({ outcome: "failure", remindersCreated: 0, remindersFailed: 1 });
      expect(prismaMock.reminder.update).toHaveBeenCalledWith({
        where: { id: "rem-1" },
        data: { isSent: false, sentAt: null, emailStatus: "failed" },
      });
      expect(prismaMock.reminder.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ isSent: true }) })
      );
      expect(prismaMock.invoice.update).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledWith(
        "cron/invoice-reminder.send-failed",
        expect.any(Error),
        expect.objectContaining({ invoiceId: "inv-1", reminderId: "rem-1" })
      );
    });

    it("locataire sans adresse : rien n'est marqué envoyé et le cas est signalé", async () => {
      prismaMock.invoice.findMany.mockResolvedValue([overdueInvoice({ email: null, billingEmail: null })] as never);

      const { body } = await run();
      expect(body).toMatchObject({ remindersCreated: 0, remindersWithoutEmail: 1 });
      expect(sendReminderEmail).not.toHaveBeenCalled();
      expect(prismaMock.reminder.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ isSent: false, sentAt: null, emailStatus: "no_email" }) })
      );
      expect(prismaMock.invoice.update).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledWith("cron/invoice-reminder.no-email", expect.any(Error), expect.any(Object));
    });

    it("locataire sans adresse déjà signalé : aucune nouvelle ligne au passage suivant", async () => {
      prismaMock.invoice.findMany.mockResolvedValue([overdueInvoice({ email: null, billingEmail: null })] as never);
      prismaMock.reminder.findMany.mockResolvedValue([
        { level: "RELANCE_1", invoiceIds: ["inv-1"], isSent: false, emailStatus: "no_email" },
      ] as never);

      const { body } = await run();
      expect(body.remindersWithoutEmail).toBe(1);
      expect(prismaMock.reminder.create).not.toHaveBeenCalled();
    });

    it("A26 — une 1re relance échouée ne fait pas passer au niveau 2", async () => {
      // Échéance au 10/04, passage le 26/04 (J+16) : les deux étapes sont échues.
      prismaMock.invoice.findMany.mockResolvedValue([overdueInvoice({ email: "jeanne@test.fr" })] as never);
      prismaMock.reminderScenario.findFirst.mockResolvedValue({
        id: "scenario-1",
        steps: [
          { level: "RELANCE_1", daysAfterDue: 7, requiresValidation: false, channel: "email", subject: "Rappel", bodyTemplate: "x" },
          { level: "RELANCE_2", daysAfterDue: 15, requiresValidation: false, channel: "email", subject: "Relance", bodyTemplate: "y" },
        ],
      } as never);
      // 1re relance manuelle enregistrée mais dont l'envoi a échoué.
      prismaMock.reminder.findMany.mockResolvedValue([
        { level: "RELANCE_1", invoiceIds: ["inv-1"], isSent: false, emailStatus: "failed" },
      ] as never);

      await run();
      expect(prismaMock.reminder.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ level: "RELANCE_1" }) })
      );
      expect(sendReminderEmail).toHaveBeenCalledWith(expect.objectContaining({ reminderLevel: 1 }));
    });
  });
});

describe("A148 — événement métier « facture passée en retard »", () => {
  it("A148 — le moteur d'automatisation reçoit invoice.overdue une seule fois, pour la seule facture nouvellement en retard", async () => {
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue([{ id: "inv-new", societyId: "soc-1" }] as never);
    const row = (id: string) => ({
      id, societyId: "soc-1", tenantId: "ten-1", dueDate: new Date("2026-04-10T00:00:00.000Z"),
      totalTTC: 1000, totalHT: 900, payments: [], creditNotes: [],
      lease: { id: "lease-1", societyId: "soc-1" }, tenant: { id: "ten-1", email: "tenant@test.com" },
    });
    prismaMock.invoice.findMany.mockResolvedValue([row("inv-new"), row("inv-deja-en-retard")] as never);
    prismaMock.reminderScenario.findFirst.mockResolvedValue(null);

    await GET(new Request("http://localhost/api/cron/invoice-reminder", { headers: { Authorization: "Bearer cron-secret" } }) as never);

    expect(triggerEventWorkflows).toHaveBeenCalledTimes(1);
    expect(triggerEventWorkflows).toHaveBeenCalledWith("invoice.overdue", {
      societyId: "soc-1", entityType: "Invoice", entityId: "inv-new", entityData: { amount: 1000 },
    });
  });
});
