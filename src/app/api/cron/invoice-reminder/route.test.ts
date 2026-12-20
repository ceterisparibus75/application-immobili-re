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
  prismaMock.invoice.findFirst.mockImplementation((async () =>
    (await prismaMock.invoice.findMany.mock.results.at(-1)?.value)?.[0] ?? null) as never);
  vi.mocked(sendReminderEmail).mockResolvedValue({ success: true, emailId: "re_123" });
  vi.mocked(getAllEmailCopyBcc).mockResolvedValue(["copie@bailleur.test"]);
  vi.mocked(getMandataireBccEmails).mockResolvedValue([]);
  // Journal d'audit en mémoire : porte la transition « passée en retard » et son traitement (A291).
  auditRows.length = 0;
  let auditSeq = 0;
  prismaMock.auditLog.createMany.mockImplementation((async ({ data }: { data: Array<Record<string, unknown>> }) => {
    for (const row of data) auditRows.push({ ...row, id: "audit-" + ++auditSeq, createdAt: new Date() } as AuditRow);
    return { count: data.length };
  }) as never);
  prismaMock.auditLog.findMany.mockImplementation((async ({ where }: { where: { societyId?: string; entity?: string | { in: string[] }; entityId?: { in: string[] } } }) =>
    auditRows.filter((row) =>
      (!where.societyId || row.societyId === where.societyId) &&
      (!where.entity || (typeof where.entity === "string" ? row.entity === where.entity : where.entity.in.includes(row.entity))) &&
      (!where.entityId || where.entityId.in.includes(row.entityId))
    )) as never);
  vi.mocked(triggerEventWorkflows).mockResolvedValue({ ok: true, matched: 0, started: 0, alreadyStarted: 0, failed: 0 } as never);
  prismaMock.society.findMany.mockResolvedValue([] as never);
  prismaMock.society.findFirst.mockResolvedValue({ id: "soc-1" } as never);
  prismaMock.reminder.findFirst.mockResolvedValue(null);
});

type AuditRow = { id: string; societyId: string; entity: string; entityId: string; details: Record<string, unknown>; createdAt: Date };
const auditRows: AuditRow[] = [];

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
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue([{ id: "inv-1", societyId: "soc-1" }] as never);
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
      overdueEventsTriggered: 1,
      overdueEventsFailed: 0,
    });
    expect(triggerEventWorkflows).toHaveBeenCalledWith("invoice.overdue",
      expect.objectContaining({ societyId: "soc-1", entityId: "inv-1" }), { idempotencyKey: expect.any(String) });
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

    it("T01 — un second passage retrouve la réservation sous verrou", async () => {
      prismaMock.invoice.findMany.mockResolvedValue([overdueInvoice({ email: "a@example.invalid" })] as never);
      prismaMock.reminder.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: "rem-1", isSent: false, createdAt: new Date(),
      } as never);
      prismaMock.emailDeliveryProof.findFirst.mockResolvedValue(null);
      await Promise.all([run(), run()]);
      expect(prismaMock.reminder.create).toHaveBeenCalledTimes(1);
      expect(sendReminderEmail).toHaveBeenCalledTimes(1);
      expect(sendReminderEmail).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: "auto-reminder-rem-1" }));
    });

    it("T01 — rapproche la preuve après interruption sans renvoyer le courriel", async () => {
      prismaMock.invoice.findMany.mockResolvedValue([overdueInvoice({ email: "a@example.invalid" })] as never);
      prismaMock.reminder.findFirst.mockResolvedValue({ id: "rem-1", isSent: false } as never);
      prismaMock.emailDeliveryProof.findFirst.mockResolvedValue({ sentAt: new Date() } as never);
      await run();
      expect(sendReminderEmail).not.toHaveBeenCalled();
      expect(prismaMock.reminder.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ isSent: true }),
      }));
      expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({ id: "inv-1", status: "EN_RETARD" }), data: { status: "RELANCEE" },
      });
    });

    it("T01 — paiement reçu avant réservation, aucune relance", async () => {
      const row = overdueInvoice({ email: "a@example.invalid" });
      prismaMock.invoice.findMany.mockResolvedValue([row] as never);
      prismaMock.invoice.findFirst.mockResolvedValueOnce({ ...row, payments: [{ amount: 1000 }] } as never);
      await run();
      expect(prismaMock.reminder.create).not.toHaveBeenCalled();
      expect(sendReminderEmail).not.toHaveBeenCalled();
    });

    it("T01 — changement de destinataire après réservation, aucun envoi", async () => {
      const row = overdueInvoice({ email: "a@example.invalid" });
      prismaMock.invoice.findMany.mockResolvedValue([row] as never);
      prismaMock.invoice.findFirst.mockResolvedValueOnce(row as never)
        .mockResolvedValueOnce(overdueInvoice({ email: "b@example.invalid" }) as never);
      await run();
      expect(prismaMock.reminder.create).toHaveBeenCalledTimes(1);
      expect(sendReminderEmail).not.toHaveBeenCalled();
    });

    it("T02 — une désactivation juste avant envoi empêche la relance", async () => {
      prismaMock.invoice.findMany.mockResolvedValue([overdueInvoice({ email: "a@example.invalid" })] as never);
      prismaMock.society.findFirst.mockResolvedValue(null);
      await run();
      expect(sendReminderEmail).not.toHaveBeenCalled();
      expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ society: { isDemo: false, isActive: true } }),
      }));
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
      expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({ id: "inv-1", societyId: "soc-1", status: "EN_RETARD" }),
        data: { status: "RELANCEE" },
      });
      expect(prismaMock.invoice.update).not.toHaveBeenCalled();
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
    }, { idempotencyKey: expect.any(String) });
  });
});

describe("A291 — l'événement interne « facture passée en retard » survit à une panne", () => {
  const unpaid900 = {
    id: "inv-900", societyId: "soc-1", tenantId: "ten-1", status: "EN_RETARD",
    dueDate: new Date("2026-04-10T00:00:00.000Z"), totalTTC: 900, totalHT: 900, payments: [], creditNotes: [],
    lease: { id: "lease-1", societyId: "soc-1" }, tenant: { id: "ten-1", email: "tenant@test.com" },
  };
  const pass = async (iso: string) => {
    vi.setSystemTime(new Date(iso));
    const response = await GET(new Request("http://localhost/api/cron/invoice-reminder", { headers: { Authorization: "Bearer cron-secret" } }) as never);
    return response.status;
  };

  beforeEach(() => {
    prismaMock.reminderScenario.findFirst.mockResolvedValue(null);
  });

  it("A291 — panne après le passage en retard, reprise au passage suivant, second rejeu sans doublon", async () => {
    // Passage 1 : la facture passe EN_RETARD, puis la lecture des factures échoue.
    prismaMock.invoice.updateManyAndReturn.mockResolvedValueOnce([{ id: "inv-900", societyId: "soc-1" }] as never);
    prismaMock.invoice.findMany.mockRejectedValueOnce(new Error("Lecture impossible"));
    expect(await pass("2026-04-20T08:00:00.000Z")).toBe(500);
    expect(triggerEventWorkflows).not.toHaveBeenCalled();
    // La transition est enregistrée dans la même transaction que le changement de statut.
    expect(prismaMock.$transaction).toHaveBeenCalled();
    expect(auditRows.filter((r) => r.details.etape === "transition")).toHaveLength(1);

    // Passage 2 : la facture est déjà EN_RETARD (aucune transition), l'événement est quand même émis.
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([unpaid900] as never);
    expect(await pass("2026-04-27T08:00:00.000Z")).toBe(200);
    expect(triggerEventWorkflows).toHaveBeenCalledTimes(1);
    expect(triggerEventWorkflows).toHaveBeenCalledWith("invoice.overdue", {
      societyId: "soc-1", entityType: "Invoice", entityId: "inv-900", entityData: { amount: 900 },
    }, { idempotencyKey: auditRows[0].id });

    // Passage 3 : l'événement est consommé, aucun nouveau déclenchement.
    expect(await pass("2026-05-04T08:00:00.000Z")).toBe(200);
    expect(triggerEventWorkflows).toHaveBeenCalledTimes(1);
  });

  it("A291 — déclenchement réussi mais traitement non enregistré : le rejeu réutilise la même clé (pas de doublon côté moteur)", async () => {
    prismaMock.invoice.updateManyAndReturn.mockResolvedValueOnce([{ id: "inv-900", societyId: "soc-1" }] as never);
    prismaMock.invoice.findMany.mockResolvedValue([unpaid900] as never);
    const createMany = prismaMock.auditLog.createMany.getMockImplementation()!;
    prismaMock.auditLog.createMany.mockImplementation((async (args: { data: Array<{ details: { etape: string } }> }) => {
      if (args.data.some((row) => row.details.etape === "traitement")) throw new Error("Écriture du journal impossible");
      return createMany(args as never);
    }) as never);
    const first = await pass("2026-04-20T08:00:00.000Z");
    expect(first).toBe(500);
    prismaMock.auditLog.createMany.mockImplementation(createMany as never);
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue([] as never);
    expect(await pass("2026-04-27T08:00:00.000Z")).toBe(200);
    expect(triggerEventWorkflows).toHaveBeenCalledTimes(2);
    const keys = vi.mocked(triggerEventWorkflows).mock.calls.map((c) => (c[2] as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(1);
    expect(await pass("2026-05-04T08:00:00.000Z")).toBe(200);
    expect(triggerEventWorkflows).toHaveBeenCalledTimes(2);
  });

  it("A291 — échec du moteur (lecture des workflows impossible) : l'événement reste en attente et le passage est signalé", async () => {
    prismaMock.invoice.updateManyAndReturn.mockResolvedValueOnce([{ id: "inv-900", societyId: "soc-1" }] as never);
    prismaMock.invoice.findMany.mockResolvedValue([unpaid900] as never);
    vi.mocked(triggerEventWorkflows).mockResolvedValueOnce({ ok: false, matched: 0, started: 0, alreadyStarted: 0, failed: 1 } as never);
    expect(await pass("2026-04-20T08:00:00.000Z")).toBe(500);
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue([] as never);
    expect(await pass("2026-04-27T08:00:00.000Z")).toBe(200);
    expect(triggerEventWorkflows).toHaveBeenCalledTimes(2);
    expect(await pass("2026-05-04T08:00:00.000Z")).toBe(200);
    expect(triggerEventWorkflows).toHaveBeenCalledTimes(2);
  });
});

describe("Revue de A291 — transaction, journal technique, transitions sans objet", () => {
  const pass = async (iso: string) => {
    vi.setSystemTime(new Date(iso));
    const response = await GET(new Request("http://localhost/api/cron/invoice-reminder", { headers: { Authorization: "Bearer cron-secret" } }) as never);
    return response.status;
  };
  const row = (over: Record<string, unknown>) => ({
    id: "inv-1", societyId: "soc-1", tenantId: "ten-1", status: "EN_RETARD",
    dueDate: new Date("2026-04-10T00:00:00.000Z"), totalTTC: 900, totalHT: 900, payments: [], creditNotes: [],
    lease: { id: "lease-1", societyId: "soc-1" }, tenant: { id: "ten-1", email: "tenant@test.com" }, ...over,
  });
  beforeEach(() => {
    prismaMock.reminderScenario.findFirst.mockResolvedValue(null);
  });

  it("A291 — la transaction du passage en retard a un délai adapté au volume (60 s, attente 10 s)", async () => {
    await pass("2026-04-20T08:00:00.000Z");
    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 60_000, maxWait: 10_000 });
  });

  it("A291 — le traitement est écrit sous une entité technique masquée du journal des sociétés", async () => {
    prismaMock.invoice.updateManyAndReturn.mockResolvedValueOnce([{ id: "inv-1", societyId: "soc-1" }] as never);
    prismaMock.invoice.findMany.mockResolvedValue([row({})] as never);
    await pass("2026-04-20T08:00:00.000Z");
    const handled = auditRows.filter((r) => r.details.etape === "traitement");
    expect(handled).toHaveLength(1);
    expect(handled[0].entity).toBe("InvoiceOverdueEventHandled");
    const { TECHNICAL_AUDIT_ENTITIES } = await import("@/lib/audit");
    expect(TECHNICAL_AUDIT_ENTITIES).toContain("InvoiceOverdueEventHandled");
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue([] as never);
    await pass("2026-04-27T08:00:00.000Z");
    expect(triggerEventWorkflows).toHaveBeenCalledTimes(1);
  });

  it("A291 — facture sans bail ou déjà couverte : transition marquée « sans objet » au premier passage, jamais déclenchée plus tard", async () => {
    prismaMock.invoice.updateManyAndReturn.mockResolvedValueOnce([
      { id: "inv-sans-bail", societyId: "soc-1" }, { id: "inv-couverte", societyId: "soc-1" },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      row({ id: "inv-sans-bail", lease: null }),
      row({ id: "inv-couverte", payments: [{ amount: 900 }] }),
    ] as never);
    await pass("2026-04-20T08:00:00.000Z");
    const handled = auditRows.filter((r) => r.details.etape === "traitement");
    expect(handled.map((r) => [r.entityId, r.details.sansObjet])).toEqual([["inv-sans-bail", true], ["inv-couverte", true]]);
    expect(triggerEventWorkflows).not.toHaveBeenCalled();

    // Des mois plus tard, la facture couverte redevient due : l'ancienne transition ne déclenche rien.
    prismaMock.invoice.updateManyAndReturn.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([row({ id: "inv-couverte" })] as never);
    await pass("2026-09-07T08:00:00.000Z");
    expect(triggerEventWorkflows).not.toHaveBeenCalled();
  });

  it("A291 — société de démonstration : aucune transition écrite", async () => {
    prismaMock.invoice.updateManyAndReturn.mockResolvedValueOnce([
      { id: "inv-demo", societyId: "soc-demo" }, { id: "inv-reel", societyId: "soc-1" },
    ] as never);
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-demo" }] as never);
    await pass("2026-04-20T08:00:00.000Z");
    expect(auditRows.map((r) => r.entityId)).toEqual(["inv-reel"]);
  });
});
