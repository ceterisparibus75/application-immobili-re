import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { generateConsolidatedReport, computeNextRunAt, computeReportYear, getReportLabel, getFrequencyLabel } =
  vi.hoisted(() => ({
    generateConsolidatedReport: vi.fn(),
    computeNextRunAt: vi.fn(),
    computeReportYear: vi.fn(),
    getReportLabel: vi.fn(),
    getFrequencyLabel: vi.fn(),
  }));

const { sendConsolidatedReportEmail } = vi.hoisted(() => ({
  sendConsolidatedReportEmail: vi.fn(),
}));

vi.mock("@/lib/reports/consolidated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reports/consolidated")>();
  return {
    generateConsolidatedReport,
    computeNextRunAt,
    computeReportYear,
    getReportLabel,
    getFrequencyLabel,
    reportSchedulePeriodKey: actual.reportSchedulePeriodKey,
    reportPeriodLabel: actual.reportPeriodLabel,
    reportScheduleFileLabel: actual.reportScheduleFileLabel,
    nextRunAfterSend: actual.nextRunAfterSend,
    REPORT_SCHEDULE_PROOF_ENTITY: actual.REPORT_SCHEDULE_PROOF_ENTITY,
  };
});

vi.mock("@/lib/email", () => ({
  sendConsolidatedReportEmail,
}));
vi.mock("@/lib/env", () => ({ env: process.env }));
const { reportError } = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError, logNonBlocking: vi.fn() }));

const DATAROOMS = { due: 0, sent: 0, skipped: 0, errors: 0, partial: 0, emailsSent: 0, emailsFailed: 0, emailsAlreadySent: 0, emailsRejected: 0 };
const { sendDueDataroomReports } = vi.hoisted(() => ({ sendDueDataroomReports: vi.fn() }));
vi.mock("@/lib/dataroom-reports", () => ({ sendDueDataroomReports }));

import { GET } from "./route";

/** Relecture R17 : échéance suivante réelle (période qui suit l'échéance du 01/04/2026). */
const { nextRunAfterSend: realNextRunAfterSend } =
  await vi.importActual<typeof import("@/lib/reports/consolidated")>("@/lib/reports/consolidated");
const nextAfterApril = () => realNextRunAfterSend("MENSUEL", new Date("2026-04-01T08:00:00.000Z"), new Date());

/** Entrées « rien à signaler » du journal (hors notes techniques de réservation, R18). */
const nothingToReportLogs = () =>
  prismaMock.auditLog.create.mock.calls.filter(([args]) => (args as { data: { entity: string } }).data.entity === "ReportSchedule");

/** Mises à jour qui avancent la planification (dernier envoi enregistré). */
const lastSentUpdates = () =>
  prismaMock.reportSchedule.updateMany.mock.calls.filter(([args]) => args && "lastSentAt" in (args.data as object));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-04-26T08:00:00.000Z"));
  process.env.CRON_SECRET = "cron-secret";
  prismaMock.dataroomInvitation.findMany.mockResolvedValue([]);
  prismaMock.dataroom.findMany.mockResolvedValue([]);
  prismaMock.reportSchedule.findMany.mockResolvedValue([]);
  prismaMock.reportSchedule.updateMany.mockResolvedValue({ count: 1 } as never);
  prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never);
  computeReportYear.mockReturnValue(2026);
  computeNextRunAt.mockReturnValue(new Date("2026-05-26T08:00:00.000Z"));
  getReportLabel.mockReturnValue("Suivi mensuel");
  getFrequencyLabel.mockReturnValue("Mensuel");
  generateConsolidatedReport.mockResolvedValue({
    filename: "rapport.pdf",
    buffer: Buffer.from("pdf"),
    includedTypes: ["suivi-mensuel"],
    failedTypes: [],
  });
  sendConsolidatedReportEmail.mockResolvedValue({ success: true });
  sendDueDataroomReports.mockResolvedValue(DATAROOMS);
  // A564 : la société est relue avant la génération et avant chaque envoi.
  prismaMock.society.findUnique.mockResolvedValue({ isActive: true, isDemo: false } as never);
});

describe("GET /api/cron/send-reports", () => {
  it("retourne 500 si CRON_SECRET non configuré", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/send-reports") as never);
    expect(response.status).toBe(500);
    process.env.CRON_SECRET = "cron-secret";
  });

  it("retourne 401 si Authorization manquant", async () => {
    const response = await GET(new Request("http://localhost/api/cron/send-reports") as never);
    expect(response.status).toBe(401);
  });

  it("retourne un message si aucune planification n'est due", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/send-reports", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, sent: 0, message: "Aucune planification à exécuter" });
  });

  it("génère et envoie le rapport pour chaque planification due", async () => {
    prismaMock.reportSchedule.findMany.mockResolvedValue([
      {
        id: "sched-1",
        name: "Rapport mensuel",
        societyId: "soc-1",
        frequency: "MONTHLY",
        reportTypes: ["suivi-mensuel"],
        recipients: ["gestionnaire@test.com"],
        society: { name: "SCI Test" },
        nextRunAt: new Date("2026-04-01T08:00:00.000Z"),
      },
    ] as never);

    const response = await GET(
      new Request("http://localhost/api/cron/send-reports", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, outcome: "success", total: 1, sent: 1, errors: 0, skipped: 0, partial: 0, changedDuringSend: 0, emailsSent: 1, emailsFailed: 0, emailsAlreadySent: 0, emailsRejected: 0, incompleteReports: 0, sectionsFailed: 0, societyInactive: 0, nothingToReport: 0, datarooms: DATAROOMS });
    // A563 : exercice tiré de l'échéance lue, pas de la date du passage.
    expect(computeReportYear).toHaveBeenCalledWith("MONTHLY", new Date("2026-04-01T08:00:00.000Z"));
    expect(generateConsolidatedReport).toHaveBeenCalledWith("soc-1", ["suivi-mensuel"], 2026, { periodLabel: "2026-04" });
    expect(sendConsolidatedReportEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "gestionnaire@test.com", scheduleName: "Rapport mensuel" })
    );
    expect(prismaMock.reportSchedule.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: "sched-1", nextRunAt: expect.any(Date), isActive: true },
        data: expect.objectContaining({ lastSentAt: expect.any(Date), nextRunAt: expect.any(Date) }),
      })
    );
  });

  it("n'avance pas nextRunAt si la génération échoue : retentée au prochain passage", async () => {
    prismaMock.reportSchedule.findMany.mockResolvedValue([
      {
        id: "sched-fail",
        name: "Rapport raté",
        societyId: "soc-1",
        frequency: "MONTHLY",
        reportTypes: ["suivi-mensuel"],
        recipients: ["a@b.com"],
        society: { name: "SCI" },
        nextRunAt: new Date("2026-04-01T08:00:00.000Z"),
      },
    ] as never);
    generateConsolidatedReport.mockRejectedValue(new Error("PDF generation failed"));

    const response = await GET(
      new Request("http://localhost/api/cron/send-reports", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body).toEqual({ success: false, outcome: "failure", total: 1, sent: 0, errors: 1, skipped: 0, partial: 0, changedDuringSend: 0, emailsSent: 0, emailsFailed: 0, emailsAlreadySent: 0, emailsRejected: 0, incompleteReports: 0, sectionsFailed: 0, societyInactive: 0, nothingToReport: 0, datarooms: DATAROOMS });
    expect(lastSentUpdates()).toHaveLength(0);
    expect(reportError).toHaveBeenCalledWith("cron/send-reports.schedule-failed", expect.any(Error), expect.any(Object));
  });

  const schedule = (recipients: string[]) => ({
    id: "sched-1",
    name: "Rapport mensuel",
    societyId: "soc-1",
    frequency: "MENSUEL",
    reportTypes: ["SUIVI_MENSUEL", "ETAT_IMPAYES"],
    recipients,
    society: { name: "SCI Test" },
    nextRunAt: new Date("2026-04-01T08:00:00.000Z"),
  });
  const run = async () =>
    (await GET(
      new Request("http://localhost/api/cron/send-reports", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    )).json();

  it("A70 — tous les destinataires en échec : lastSentAt et nextRunAt inchangés", async () => {
    prismaMock.reportSchedule.findMany.mockResolvedValue([schedule(["a@test.fr", "b@test.fr"])] as never);
    sendConsolidatedReportEmail.mockResolvedValue({ success: false, error: "Refusé" });

    const body = await run();

    expect(body).toEqual({ success: false, outcome: "failure", total: 1, sent: 0, errors: 1, skipped: 0, partial: 0, changedDuringSend: 0, emailsSent: 0, emailsFailed: 2, emailsAlreadySent: 0, emailsRejected: 0, incompleteReports: 0, sectionsFailed: 0, societyInactive: 0, nothingToReport: 0, datarooms: DATAROOMS });
    expect(lastSentUpdates()).toHaveLength(0);
    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it("A70 — échec partiel : planification avancée, échec journalisé", async () => {
    prismaMock.reportSchedule.findMany.mockResolvedValue([schedule(["a@test.fr", "b@test.fr"])] as never);
    sendConsolidatedReportEmail
      .mockResolvedValueOnce({ success: false, error: "Refusé" })
      .mockResolvedValueOnce({ success: true, emailId: "re_1" });

    const body = await run();

    // A445 : planification avancée (A70) mais bilan partiel transmis à la supervision.
    expect(body).toMatchObject({ sent: 1, errors: 0, partial: 1, emailsSent: 1, emailsFailed: 1, outcome: "partial", success: false });
    expect(lastSentUpdates()).toHaveLength(1);
    expect(reportError).toHaveBeenCalledWith(
      "cron/send-reports.send-failed",
      expect.any(Error),
      expect.objectContaining({ recipient: "a@test.fr" })
    );
  });

  it("A71 — le courriel ne liste que les sections générées et signale celle en échec", async () => {
    prismaMock.reportSchedule.findMany.mockResolvedValue([schedule(["a@test.fr"])] as never);
    getReportLabel.mockImplementation((t: string) => ({ SUIVI_MENSUEL: "Suivi mensuel", ETAT_IMPAYES: "État des impayés" })[t] ?? t);
    generateConsolidatedReport.mockResolvedValue({
      filename: "rapport.pdf",
      buffer: Buffer.from("pdf"),
      includedTypes: ["SUIVI_MENSUEL"],
      failedTypes: ["ETAT_IMPAYES"],
    });

    await run();

    expect(sendConsolidatedReportEmail).toHaveBeenCalledWith(
      expect.objectContaining({ reportLabels: ["Suivi mensuel"], failedReportLabels: ["État des impayés"] })
    );
  });

  it("retourne 500 si la BDD échoue", async () => {
    prismaMock.reportSchedule.findMany.mockRejectedValue(new Error("DB error"));
    const response = await GET(
      new Request("http://localhost/api/cron/send-reports", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(response.status).toBe(500);
  });

  it("A267 — envoie aussi les rapports de consultation des datarooms, même sans planification due", async () => {
    sendDueDataroomReports.mockResolvedValue({ ...DATAROOMS, due: 1, sent: 1, emailsSent: 2 });
    const response = await GET(
      new Request("http://localhost/api/cron/send-reports", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(sendDueDataroomReports).toHaveBeenCalledWith(new Date("2026-04-26T08:00:00.000Z"));
    expect(body.datarooms).toMatchObject({ sent: 1, emailsSent: 2 });
  });

  it("A267 — un échec des rapports de dataroom n'empêche pas les rapports consolidés", async () => {
    sendDueDataroomReports.mockRejectedValue(new Error("db"));
    prismaMock.reportSchedule.findMany.mockResolvedValue([schedule(["a@test.fr"])] as never);
    const response = await GET(
      new Request("http://localhost/api/cron/send-reports", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    // A282 : rapport consolidé envoyé, datarooms en panne → issue partielle.
    expect(response.status).toBe(207);
    expect(body).toMatchObject({ outcome: "partial", success: false, sent: 1, datarooms: null });
    expect(reportError).toHaveBeenCalledWith("cron/send-reports.datarooms-failed", expect.any(Error));
  });

  describe("A282 — le résultat des datarooms décide aussi de l'issue", () => {
    const request = () =>
      GET(new Request("http://localhost/api/cron/send-reports", { headers: { Authorization: "Bearer cron-secret" } }) as never);

    it("une dataroom due, deux envois en échec, aucun rapport consolidé : échec (HTTP 500)", async () => {
      sendDueDataroomReports.mockResolvedValue({ ...DATAROOMS, due: 1, errors: 1, emailsFailed: 2 });
      const response = await request();
      const body = await response.json();
      expect(response.status).toBe(500);
      expect(body).toMatchObject({ success: false, outcome: "failure", datarooms: { errors: 1, emailsFailed: 2 } });
    });

    it("panne de l'envoi des datarooms sans rapport consolidé : échec", async () => {
      sendDueDataroomReports.mockRejectedValue(new Error("db"));
      const response = await request();
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ outcome: "failure", datarooms: null });
    });

    it("une dataroom envoyée et une en échec : issue partielle (HTTP 207)", async () => {
      sendDueDataroomReports.mockResolvedValue({ ...DATAROOMS, due: 2, sent: 1, errors: 1, emailsSent: 1, emailsFailed: 1 });
      const response = await request();
      expect(response.status).toBe(207);
      expect(await response.json()).toMatchObject({ outcome: "partial", message: "Aucune planification à exécuter" });
    });

    it("rapport consolidé envoyé mais dataroom en échec : issue partielle", async () => {
      sendDueDataroomReports.mockResolvedValue({ ...DATAROOMS, due: 1, errors: 1, emailsFailed: 2 });
      prismaMock.reportSchedule.findMany.mockResolvedValue([schedule(["a@test.fr"])] as never);
        const response = await request();
      expect(response.status).toBe(207);
      expect(await response.json()).toMatchObject({ outcome: "partial", sent: 1, errors: 0 });
    });

    it("panne de la base après l'envoi des datarooms : le bilan des datarooms figure dans la réponse", async () => {
      sendDueDataroomReports.mockResolvedValue({ ...DATAROOMS, due: 1, sent: 1, emailsSent: 1 });
      prismaMock.reportSchedule.findMany.mockRejectedValue(new Error("DB error"));
      const response = await request();
      expect(response.status).toBe(207);
      expect(await response.json()).toMatchObject({ outcome: "partial", error: "DB error", datarooms: { sent: 1 } });
    });
  });
  describe("A362 — une échéance programmée ne part qu'une fois par destinataire", () => {
    type Proof = { evidence?: { missingSections: string[] }; entityType: string; entityId: string; recipientEmail: string; status: string; provider: string };
    let state: { id: string; isActive: boolean; nextRunAt: Date; lastSentAt: Date | null };
    let proofs: Proof[];
    const base = {
      name: "Suivi",
      societyId: "soc-1",
      frequency: "MENSUEL",
      reportTypes: ["SUIVI_MENSUEL"],
      recipients: ["a@test.fr"],
      society: { name: "SCI Test" },
    };
    const sameDate = (a: Date | undefined, b: Date) => a === undefined || a.getTime() === b.getTime();

    beforeEach(() => {
      state = { id: "sched-1", isActive: true, nextRunAt: new Date("2026-04-01T08:00:00.000Z"), lastSentAt: null };
      proofs = [];
      prismaMock.reportSchedule.findMany.mockImplementation((async () =>
        state.isActive && state.nextRunAt <= new Date() ? [{ ...base, ...state }] : []) as never);
      prismaMock.reportSchedule.updateMany.mockImplementation((async ({ where, data }: {
        where: { id: string; isActive?: boolean; nextRunAt?: Date };
        data: { nextRunAt?: Date; lastSentAt?: Date };
      }) => {
        if (where.id !== state.id || (where.isActive !== undefined && where.isActive !== state.isActive)) return { count: 0 };
        if (!sameDate(where.nextRunAt, state.nextRunAt)) return { count: 0 };
        Object.assign(state, data);
        return { count: 1 };
      }) as never);
      prismaMock.emailDeliveryProof.findMany.mockImplementation((async ({ where }: { where: { entityType: string; entityId: string } }) =>
        proofs.filter((p) => p.entityType === where.entityType && p.entityId === where.entityId)) as never);
      // La messagerie réelle crée la preuve avant l'appel (sendMail) : simulée ici.
      sendConsolidatedReportEmail.mockImplementation(async (params: { to: string; proofContext?: { entityType: string; entityId: string } }) => {
        if (params.proofContext) {
          proofs.push({ ...params.proofContext, recipientEmail: params.to, status: "SENT", provider: "resend" });
        }
        return { success: true, emailId: "re_1" };
      });
    });

    it("A565 — la preuve conserve le PDF incomplet après une panne d’avancement", async () => {
      proofs.push({
        entityType: "REPORT_SCHEDULE", entityId: "sched-1:M:2026-04", recipientEmail: "a@test.fr",
        provider: "resend", status: "SENT", evidence: { missingSections: ["VACANCE_LOCATIVE"] },
      });
      expect(await run()).toMatchObject({ sent: 1, partial: 1, incompleteReports: 1, sectionsFailed: 1 });
      expect(sendConsolidatedReportEmail).not.toHaveBeenCalled();
    });

    it("deux passages successifs : un seul envoi", async () => {
      await run();
      await run();
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
      expect(state.nextRunAt).toEqual(nextAfterApril());
    });

    it("deux passages simultanés : un seul envoi, le second est écarté", async () => {
      const [first, second] = await Promise.all([run(), run()]);
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
      expect([first.skipped, second.skipped].sort()).toEqual([0, 1]);
    });

    it("panne d'enregistrement après acceptation du courriel : la reprise ne renvoie pas", async () => {
      prismaMock.reportSchedule.updateMany.mockImplementationOnce((async () => ({ count: 1 })) as never) // réservation
        .mockImplementationOnce((async () => { throw new Error("panne après envoi"); }) as never); // avancement
      const response = await GET(
        new Request("http://localhost/api/cron/send-reports", { headers: { Authorization: "Bearer cron-secret" } }) as never
      );
      expect(response.status).toBe(500);
      // Réservation levée : l'échéance est de nouveau due, la reprise la solde sans renvoi.
      state.nextRunAt = new Date("2026-04-01T08:00:00.000Z");
      const body = await run();
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
      expect(body).toMatchObject({ sent: 1, emailsSent: 0, emailsAlreadySent: 1 });
      expect(generateConsolidatedReport).toHaveBeenCalledTimes(1);
      expect(state.nextRunAt).toEqual(nextAfterApril());
    });

    it("panne au milieu (réservation non levée) : reprise après l'échéance de réservation, sans renvoi", async () => {
      prismaMock.reportSchedule.updateMany
        .mockImplementationOnce((async ({ data }: { data: { nextRunAt: Date } }) => { Object.assign(state, data); return { count: 1 }; }) as never)
        .mockImplementationOnce((async () => { throw new Error("panne"); }) as never) // avancement
        .mockImplementationOnce((async () => { throw new Error("panne"); }) as never); // levée
      await run();
      expect(state.nextRunAt.getTime()).toBeGreaterThan(Date.now());
      expect(await run()).toMatchObject({ message: "Aucune planification à exécuter" });
      vi.setSystemTime(new Date("2026-04-27T08:00:00.000Z"));
      await run();
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
      expect(state.lastSentAt).toEqual(new Date("2026-04-27T08:00:00.000Z"));
    });

    it("envoi incertain (preuve restée « en cours d'envoi ») : non renvoyé, signalé", async () => {
      proofs.push({ entityType: "REPORT_SCHEDULE", entityId: "sched-1:M:2026-04", recipientEmail: "A@test.fr", status: "SENDING", provider: "resend" });
      const body = await run();
      expect(sendConsolidatedReportEmail).not.toHaveBeenCalled();
      expect(body).toMatchObject({ sent: 1, emailsAlreadySent: 1 });
      expect(reportError).toHaveBeenCalledWith(
        "cron/send-reports.uncertain-delivery",
        expect.any(Error),
        expect.objectContaining({ periodKey: "M:2026-04", recipients: ["a@test.fr"] })
      );
    });

    it("envoi refusé lors d'un passage précédent : renvoyé au passage suivant", async () => {
      proofs.push({ entityType: "REPORT_SCHEDULE", entityId: "sched-1:M:2026-04", recipientEmail: "a@test.fr", status: "FAILED", provider: "resend" });
      await run();
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
      expect(sendConsolidatedReportEmail).toHaveBeenCalledWith(expect.objectContaining({
        proofContext: { societyId: "soc-1", entityType: "REPORT_SCHEDULE", entityId: "sched-1:M:2026-04" },
      }));
    });

    it("clé d'idempotence stable par planification, période (échéance lue) et destinataire", async () => {
      state.nextRunAt = new Date("2026-03-01T08:00:00.000Z"); // échéance de mars, passage le 26 avril
      base.recipients = [" A@Test.fr "];
      await run();
      base.recipients = ["a@test.fr"];
      expect(sendConsolidatedReportEmail).toHaveBeenCalledWith(expect.objectContaining({
        idempotencyKey: "report:sched-1:M:2026-03:a@test.fr",
        proofContext: expect.objectContaining({ entityId: "sched-1:M:2026-03" }),
      }));
    });

    it("réponse perdue de la messagerie : comptée comme remise, signalée, jamais renvoyée", async () => {
      sendConsolidatedReportEmail.mockImplementationOnce(async (params: { to: string; proofContext?: { entityType: string; entityId: string } }) => {
        proofs.push({ ...params.proofContext!, recipientEmail: params.to, status: "SENDING", provider: "resend" });
        return { success: false, error: "Unable to fetch data", uncertain: true };
      });
      const body = await run();
      expect(body).toMatchObject({ sent: 1, emailsSent: 0, emailsFailed: 0, emailsAlreadySent: 1 });
      expect(state.nextRunAt).toEqual(nextAfterApril());
      expect(reportError).toHaveBeenCalledWith("cron/send-reports.uncertain-delivery", expect.any(Error), expect.objectContaining({ recipients: ["a@test.fr"] }));
      // Même échéance reprise : pas de renvoi.
      state.nextRunAt = new Date("2026-04-01T08:00:00.000Z");
      await run();
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
    });

    it("panne le dernier jour de la période, reprise le mois suivant : même clé, pas de renvoi", async () => {
      vi.setSystemTime(new Date("2026-04-30T08:00:00.000Z"));
      prismaMock.reportSchedule.updateMany
        .mockImplementationOnce((async ({ data }: { data: { nextRunAt: Date } }) => { Object.assign(state, data); return { count: 1 }; }) as never)
        .mockImplementationOnce((async () => { throw new Error("panne"); }) as never)
        .mockImplementationOnce((async () => { throw new Error("panne"); }) as never);
      await run();
      state.nextRunAt = new Date("2026-04-01T08:00:00.000Z"); // réservation levée à la main
      vi.setSystemTime(new Date("2026-05-01T09:00:00.000Z"));
      await run();
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
    });

    it("aucun destinataire servi : la réservation est levée, l'échéance reste due", async () => {
      sendConsolidatedReportEmail.mockResolvedValue({ success: false, error: "Refusé" });
      await run();
      expect(state.nextRunAt).toEqual(new Date("2026-04-01T08:00:00.000Z"));
      expect(state.lastSentAt).toBeNull();
    });
  });

  describe("Audit A444 à A446 — scénarios de l'audit, résultat inversé", () => {
    const addr = "a@example.invalid";

    it("A444 — une preuve BOUNCED isolée : ni annoncée comme envoyée, ni datée, ni renvoyée ; rejet compté et signalé", async () => {
      prismaMock.reportSchedule.findMany.mockResolvedValue([schedule([addr])] as never);
      prismaMock.emailDeliveryProof.findMany.mockResolvedValue([{ recipientEmail: addr, status: "BOUNCED" }] as never);
      const response = await GET(new Request("http://localhost/api/cron/send-reports", { headers: { Authorization: "Bearer cron-secret" } }) as never);
      const body = await response.json();
      expect(response.status).toBe(500);
      expect(body).toMatchObject({ outcome: "failure", sent: 0, errors: 1, emailsSent: 0, emailsAlreadySent: 0, emailsRejected: 1 });
      expect(sendConsolidatedReportEmail).not.toHaveBeenCalled();
      expect(generateConsolidatedReport).not.toHaveBeenCalled();
      expect(lastSentUpdates()).toHaveLength(0);
      expect(reportError).toHaveBeenCalledWith(
        "cron/send-reports.rejected-recipients",
        expect.any(Error),
        expect.objectContaining({ recipients: [addr], periodKey: "M:2026-04" })
      );
      // Rien à retenter dans la période : l'échéance passe à la suivante (pas de boucle d'erreurs).
      expect(prismaMock.reportSchedule.updateMany).toHaveBeenLastCalledWith({
        where: { id: "sched-1", nextRunAt: expect.any(Date) },
        data: { nextRunAt: nextAfterApril() },
      });
    });

    it("A444 — un rejet connu et un nouveau destinataire servi : envoyé, rejet compté à part, bilan partiel", async () => {
      prismaMock.reportSchedule.findMany.mockResolvedValue([schedule([addr, "b@test.fr"])] as never);
      prismaMock.emailDeliveryProof.findMany.mockResolvedValue([{ recipientEmail: addr, status: "BOUNCED" }] as never);
      const body = await run();
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
      expect(sendConsolidatedReportEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "b@test.fr" }));
      expect(body).toMatchObject({ outcome: "partial", sent: 1, partial: 1, emailsSent: 1, emailsRejected: 1, emailsAlreadySent: 0 });
      expect(lastSentUpdates()).toHaveLength(1);
    });

    it("A444 — preuve BOUNCED puis preuve DELIVERED du même destinataire : remis, pas de rejet", async () => {
      prismaMock.reportSchedule.findMany.mockResolvedValue([schedule([addr])] as never);
      prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
        { recipientEmail: addr, status: "BOUNCED" },
        { recipientEmail: addr.toUpperCase(), status: "DELIVERED" },
      ] as never);
      const body = await run();
      expect(body).toMatchObject({ outcome: "success", sent: 1, emailsAlreadySent: 1, emailsRejected: 0 });
    });

    it("A445 — un refus sur deux : bilan partiel (HTTP 207), planification avancée", async () => {
      prismaMock.reportSchedule.findMany.mockResolvedValue([schedule([addr, "b@example.invalid"])] as never);
      sendConsolidatedReportEmail.mockResolvedValueOnce({ success: false, error: "refus" });
      const response = await GET(new Request("http://localhost/api/cron/send-reports", { headers: { Authorization: "Bearer cron-secret" } }) as never);
      const body = await response.json();
      expect(response.status).toBe(207);
      expect(body).toMatchObject({ outcome: "partial", success: false, emailsFailed: 1, emailsSent: 1, partial: 1 });
      expect(lastSentUpdates()).toHaveLength(1);
    });

    it("A445 — dataroom envoyée avec un destinataire refusé : bilan partiel", async () => {
      sendDueDataroomReports.mockResolvedValue({ ...DATAROOMS, due: 1, sent: 1, partial: 1, emailsSent: 1, emailsFailed: 1 });
      const response = await GET(new Request("http://localhost/api/cron/send-reports", { headers: { Authorization: "Bearer cron-secret" } }) as never);
      expect(response.status).toBe(207);
      expect(await response.json()).toMatchObject({ outcome: "partial" });
    });

    it("A446 — suppression pendant la génération : rapport parti (option à trancher), rien n'est daté, fait signalé", async () => {
      const s = { ...schedule([addr]), isActive: true };
      let exists = true;
      prismaMock.reportSchedule.findMany.mockImplementation((async () => (exists ? [s] : [])) as never);
      prismaMock.reportSchedule.updateMany.mockImplementation((async () => ({ count: exists ? 1 : 0 })) as never);
      generateConsolidatedReport.mockImplementationOnce(async () => {
        exists = false;
        return { filename: "rapport.pdf", buffer: Buffer.from("pdf"), includedTypes: ["SUIVI_MENSUEL"], failedTypes: [] };
      });
      const body = await run();
      expect(body).toMatchObject({ sent: 1, emailsSent: 1, changedDuringSend: 1 });
      expect(reportError).toHaveBeenCalledWith("cron/send-reports.schedule-changed", expect.any(Error), expect.anything());
    });

    it("A446 — désactivation pendant la génération : dernier envoi daté (rapport parti) mais signalé", async () => {
      const data = { ...schedule([addr]), isActive: true, lastSentAt: null as Date | null };
      prismaMock.reportSchedule.findMany.mockImplementation((async () => (data.isActive ? [{ ...data }] : [])) as never);
      prismaMock.reportSchedule.updateMany.mockImplementation((async ({ where, data: patch }: { where: { isActive?: boolean; nextRunAt: Date }; data: object }) => {
        if ((where.isActive !== undefined && where.isActive !== data.isActive) || where.nextRunAt.getTime() !== data.nextRunAt.getTime()) return { count: 0 };
        Object.assign(data, patch);
        return { count: 1 };
      }) as never);
      generateConsolidatedReport.mockImplementationOnce(async () => {
        data.isActive = false;
        return { filename: "rapport.pdf", buffer: Buffer.from("pdf"), includedTypes: ["SUIVI_MENSUEL"], failedTypes: [] };
      });
      const body = await run();
      expect(data).toMatchObject({ isActive: false, lastSentAt: expect.any(Date) });
      expect(body).toMatchObject({ sent: 1, emailsSent: 1, changedDuringSend: 1 });
      expect(reportError).toHaveBeenCalledWith("cron/send-reports.schedule-paused-during-send", expect.any(Error), expect.anything());
    });
  });
  describe("A563 à A565 — exercice de l'échéance, société supprimée, sections manquantes", () => {
    type State = { id: string; isActive: boolean; nextRunAt: Date; lastSentAt: Date | null };
    let state: State;
    let proofs: { recipientEmail: string; status: string }[];
    const base = {
      name: "Investisseurs",
      societyId: "soc-1",
      frequency: "MENSUEL",
      reportTypes: ["SUIVI_MENSUEL"],
      society: { name: "SCI Test" },
    };
    let recipients: string[];

    beforeEach(async () => {
      const actual = await vi.importActual<typeof import("@/lib/reports/consolidated")>("@/lib/reports/consolidated");
      computeReportYear.mockImplementation(actual.computeReportYear);
      computeNextRunAt.mockImplementation(actual.computeNextRunAt);
      recipients = ["a@test.fr"];
      state = { id: "sched-1", isActive: true, nextRunAt: new Date("2026-12-01T08:00:00.000Z"), lastSentAt: null };
      proofs = [];
      prismaMock.reportSchedule.findMany.mockImplementation((async () =>
        state.isActive && state.nextRunAt <= new Date() ? [{ ...base, recipients, ...state }] : []) as never);
      prismaMock.reportSchedule.updateMany.mockImplementation((async ({ where, data }: {
        where: { id: string; isActive?: boolean; nextRunAt?: Date };
        data: Partial<State>;
      }) => {
        if (where.isActive !== undefined && where.isActive !== state.isActive) return { count: 0 };
        if (where.nextRunAt && where.nextRunAt.getTime() !== state.nextRunAt.getTime()) return { count: 0 };
        Object.assign(state, data);
        return { count: 1 };
      }) as never);
      prismaMock.emailDeliveryProof.findMany.mockImplementation((async () => proofs) as never);
    });

    it("A563 — la reprise d'une échéance de décembre en 2027 envoie le même exercice et le même fichier", async () => {
      recipients = ["a@test.fr", "b@test.fr"];
      vi.setSystemTime(new Date("2026-12-31T08:00:00.000Z"));
      sendConsolidatedReportEmail
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValueOnce({ success: false, error: "Refus certain simulé" });
      // Réservation acceptée, puis panne de l'avancement : réservation levée, échéance rétablie.
      const realUpdate = prismaMock.reportSchedule.updateMany.getMockImplementation()!;
      prismaMock.reportSchedule.updateMany
        .mockImplementationOnce(realUpdate)
        .mockRejectedValueOnce(new Error("Panne avant avancement"));
      await run();
      expect(state.nextRunAt.toISOString()).toBe("2026-12-01T08:00:00.000Z");

      proofs = [
        { recipientEmail: "a@test.fr", status: "SENT" },
        { recipientEmail: "b@test.fr", status: "FAILED" },
      ];
      vi.setSystemTime(new Date("2027-01-01T08:00:00.000Z"));
      await run();

      const calls = sendConsolidatedReportEmail.mock.calls.map(([p]) => p as { to: string; proofContext: { entityId: string } });
      expect(calls.map((c) => c.to)).toEqual(["a@test.fr", "b@test.fr", "b@test.fr"]);
      expect(calls[2].proofContext.entityId).toBe(calls[0].proofContext.entityId);
      expect(generateConsolidatedReport).toHaveBeenCalledTimes(2);
      expect(generateConsolidatedReport.mock.calls[0]).toEqual(["soc-1", ["SUIVI_MENSUEL"], 2026, { periodLabel: "2026-12" }]);
      expect(generateConsolidatedReport.mock.calls[1]).toEqual(generateConsolidatedReport.mock.calls[0]);
    });

    it("relecture A563 — échéance annuelle du 01/01/2027 : exercice 2026 et fichier « 2026 »", async () => {
      base.frequency = "ANNUEL";
      try {
        state.nextRunAt = new Date("2027-01-01T08:00:00.000Z");
        vi.setSystemTime(new Date("2027-01-01T08:00:00.000Z"));
        await run();
        expect(generateConsolidatedReport.mock.calls[0]).toEqual(["soc-1", ["SUIVI_MENSUEL"], 2026, { periodLabel: "2026" }]);
      } finally {
        base.frequency = "MENSUEL";
      }
    });

    it("décision du 17/12/2026 — rapport vide : non envoyé, échéance suivante, « rien à signaler » noté", async () => {
      recipients = ["a@test.fr", "b@test.fr"];
      vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
      generateConsolidatedReport.mockResolvedValue({
        filename: "rapport.pdf",
        buffer: Buffer.from("pdf"),
        includedTypes: ["SUIVI_MENSUEL"],
        failedTypes: [],
        emptyTypes: ["SUIVI_MENSUEL"],
        isEmpty: true,
      });
      const response = await GET(
        new Request("http://localhost/api/cron/send-reports", { headers: { Authorization: "Bearer cron-secret" } }) as never
      );
      const body = await response.json();
      expect(sendConsolidatedReportEmail).not.toHaveBeenCalled();
      expect(state.lastSentAt).toBeNull();
      expect([state.nextRunAt.getFullYear(), state.nextRunAt.getMonth(), state.nextRunAt.getDate()]).toEqual([2027, 0, 1]);
      expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          societyId: "soc-1",
          action: "UPDATE",
          entity: "ReportSchedule",
          entityId: "sched-1",
          details: { event: "RIEN_A_SIGNALER", periodKey: "M:2026-12", emptySections: ["SUIVI_MENSUEL"] },
        }),
      });
      expect(response.status).toBe(200);
      expect(body).toMatchObject({ outcome: "success", sent: 0, errors: 0, nothingToReport: 1, emailsSent: 0 });
    });

    it("R15 — rapport vide, planification mise en pause pendant la génération : échéance avancée, puis « rien à signaler »", async () => {
      vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
      generateConsolidatedReport.mockImplementationOnce(async () => {
        state.isActive = false;
        return { filename: "r.pdf", buffer: Buffer.from("pdf"), includedTypes: ["SUIVI_MENSUEL"], failedTypes: [], emptyTypes: ["SUIVI_MENSUEL"], isEmpty: true };
      });
      prismaMock.auditLog.create.mockImplementation((async ({ data }: { data: { entity: string } }) => {
        // « Rien à signaler » journalisé seulement APRÈS l'avancement de l'échéance (la note
        // technique de réservation, R18, est écrite avant la réservation).
        if (data.entity === "ReportSchedule") {
          expect([state.nextRunAt.getFullYear(), state.nextRunAt.getMonth(), state.nextRunAt.getDate()]).toEqual([2027, 0, 1]);
        }
        return {};
      }) as never);
      const body = await run();
      expect(state).toMatchObject({ isActive: false, lastSentAt: null });
      expect([state.nextRunAt.getFullYear(), state.nextRunAt.getMonth(), state.nextRunAt.getDate()]).toEqual([2027, 0, 1]);
      expect(nothingToReportLogs()).toHaveLength(1);
      expect(body).toMatchObject({ nothingToReport: 1, changedDuringSend: 1 });
      expect(reportError).toHaveBeenCalledWith("cron/send-reports.schedule-paused-during-send", expect.any(Error), expect.anything());
    });

    it("R15 — rapport vide, planification supprimée pendant la génération : rien n'est noté", async () => {
      vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
      generateConsolidatedReport.mockImplementationOnce(async () => {
        state.id = "supprimée";
        return { filename: "r.pdf", buffer: Buffer.from("pdf"), includedTypes: ["SUIVI_MENSUEL"], failedTypes: [], emptyTypes: ["SUIVI_MENSUEL"], isEmpty: true };
      });
      const realUpdate = prismaMock.reportSchedule.updateMany.getMockImplementation()!;
      prismaMock.reportSchedule.updateMany.mockImplementation((async (args: { where: { id: string } }) =>
        args.where.id === state.id ? realUpdate(args as never) : { count: 0 }) as never);
      const body = await run();
      expect(nothingToReportLogs()).toHaveLength(0);
      expect(body).toMatchObject({ nothingToReport: 0, changedDuringSend: 1 });
      expect(reportError).toHaveBeenCalledWith("cron/send-reports.schedule-changed", expect.any(Error), expect.anything());
    });

    it("décision du 17/12/2026 — reprise d'une échéance déjà envoyée à un destinataire : le rapport part aux restants même vide", async () => {
      recipients = ["a@test.fr", "b@test.fr"];
      proofs = [{ recipientEmail: "a@test.fr", status: "SENT" }];
      vi.setSystemTime(new Date("2026-12-02T08:00:00.000Z"));
      generateConsolidatedReport.mockResolvedValue({
        filename: "rapport.pdf",
        buffer: Buffer.from("pdf"),
        includedTypes: ["SUIVI_MENSUEL"],
        failedTypes: [],
        emptyTypes: ["SUIVI_MENSUEL"],
        isEmpty: true,
      });
      const body = await run();
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
      expect(sendConsolidatedReportEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "b@test.fr" }));
      expect(body).toMatchObject({ sent: 1, nothingToReport: 0 });
    });

    it("A564 — une société inactive est écartée dès la sélection", async () => {
      vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
      await run();
      expect(prismaMock.reportSchedule.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ society: { isDemo: false, isActive: true } }) })
      );
    });

    it("A564 — société supprimée entre la sélection et la génération : rien ne part, planification désactivée", async () => {
      vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
      prismaMock.society.findUnique.mockResolvedValue({ isActive: false, isDemo: false } as never);
      const response = await GET(
        new Request("http://localhost/api/cron/send-reports", { headers: { Authorization: "Bearer cron-secret" } }) as never
      );
      const body = await response.json();
      expect(generateConsolidatedReport).not.toHaveBeenCalled();
      expect(sendConsolidatedReportEmail).not.toHaveBeenCalled();
      expect(state).toMatchObject({ isActive: false, lastSentAt: null });
      // Relecture A563 : échéance future, jamais l'ancienne (une réactivation enverrait l'exercice passé).
      expect([state.nextRunAt.getFullYear(), state.nextRunAt.getMonth(), state.nextRunAt.getDate()]).toEqual([2027, 0, 1]);
      expect(body).toMatchObject({ sent: 0, errors: 0, societyInactive: 1, emailsSent: 0 });
      expect(response.status).toBe(200);
      expect(reportError).toHaveBeenCalledWith("cron/send-reports.society-inactive", expect.any(Error), expect.anything());
    });

    it("A564 — société supprimée pendant l'envoi : les destinataires restants ne reçoivent rien", async () => {
      recipients = ["a@test.fr", "b@test.fr"];
      vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
      prismaMock.society.findUnique
        .mockResolvedValueOnce({ isActive: true, isDemo: false } as never) // avant la génération
        .mockResolvedValueOnce({ isActive: true, isDemo: false } as never) // avant a@
        .mockResolvedValue({ isActive: false, isDemo: false } as never); // avant b@
      const body = await run();
      expect(sendConsolidatedReportEmail).toHaveBeenCalledTimes(1);
      expect(sendConsolidatedReportEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "a@test.fr" }));
      expect(state).toMatchObject({ isActive: false, lastSentAt: expect.any(Date) });
      expect(body).toMatchObject({ sent: 1, emailsSent: 1, societyInactive: 1 });
    });

    it("A565 — une section absente du PDF rend le passage partiel (207) sans relancer l'envoi", async () => {
      vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
      generateConsolidatedReport.mockResolvedValue({
        filename: "rapport.pdf",
        buffer: Buffer.from("pdf"),
        includedTypes: ["SUIVI_MENSUEL"],
        failedTypes: ["VACANCE_LOCATIVE"],
      });
      const response = await GET(
        new Request("http://localhost/api/cron/send-reports", { headers: { Authorization: "Bearer cron-secret" } }) as never
      );
      const body = await response.json();
      expect(response.status).toBe(207);
      expect(body).toMatchObject({
        success: false,
        outcome: "partial",
        sent: 1,
        partial: 1,
        errors: 0,
        incompleteReports: 1,
        sectionsFailed: 1,
      });
      expect(sendConsolidatedReportEmail).toHaveBeenCalledWith(expect.objectContaining({
        proofContext: expect.objectContaining({ evidence: { missingSections: ["VACANCE_LOCATIVE"] } }),
      }));
      // L'envoi réussi avance la planification : pas de renvoi au passage suivant.
      expect(state.lastSentAt).toEqual(expect.any(Date));
      expect([state.nextRunAt.getFullYear(), state.nextRunAt.getMonth(), state.nextRunAt.getDate()]).toEqual([2027, 0, 1]);
      expect(reportError).toHaveBeenCalledWith(
        "cron/send-reports.sections-missing",
        expect.any(Error),
        expect.objectContaining({ missingSections: ["VACANCE_LOCATIVE"] })
      );
    });
  });
  describe("relecture R17 — « Les deux périodes » : le rattrapage n'efface pas la période en cours", () => {
    type Proof = { entityId: string; recipientEmail: string; status: string };
    let state: { id: string; isActive: boolean; nextRunAt: Date; lastSentAt: Date | null };
    let proofs: Proof[];
    let frequency: string;

    beforeEach(async () => {
      const actual = await vi.importActual<typeof import("@/lib/reports/consolidated")>("@/lib/reports/consolidated");
      computeReportYear.mockImplementation(actual.computeReportYear);
      computeNextRunAt.mockImplementation(actual.computeNextRunAt);
      proofs = [];
      prismaMock.reportSchedule.findMany.mockImplementation((async () =>
        state.isActive && state.nextRunAt <= new Date()
          ? [{ name: "Suivi", societyId: "soc-1", frequency, reportTypes: ["SUIVI_MENSUEL"], recipients: ["a@test.fr"], society: { name: "SCI" }, ...state }]
          : []) as never);
      prismaMock.reportSchedule.updateMany.mockImplementation((async ({ where, data }: {
        where: { id: string; isActive?: boolean; nextRunAt?: Date };
        data: Partial<typeof state>;
      }) => {
        if (where.isActive !== undefined && where.isActive !== state.isActive) return { count: 0 };
        if (where.nextRunAt && where.nextRunAt.getTime() !== state.nextRunAt.getTime()) return { count: 0 };
        Object.assign(state, data);
        return { count: 1 };
      }) as never);
      prismaMock.emailDeliveryProof.findMany.mockImplementation((async ({ where }: { where: { entityId: string } }) =>
        proofs.filter((p) => p.entityId === where.entityId)) as never);
      sendConsolidatedReportEmail.mockImplementation(async (params: { to: string; proofContext: { entityId: string } }) => {
        proofs.push({ entityId: params.proofContext.entityId, recipientEmail: params.to, status: "SENT" });
        return { success: true };
      });
    });

    const cases: Array<[string, string, string, string, number, number]> = [
      // fréquence, échéance gardée à la réactivation du 31/12 à 15 h, période rattrapée, période en cours, exercices
      ["MENSUEL", "2026-12-01T08:00:00Z", "M:2026-12", "M:2027-01", 2026, 2027],
      ["TRIMESTRIEL", "2026-10-01T08:00:00Z", "T:2026-T4", "T:2027-T1", 2026, 2027],
      ["SEMESTRIEL", "2026-07-01T08:00:00Z", "S:2026-S2", "S:2027-S1", 2026, 2027],
      ["ANNUEL", "2026-01-01T08:00:00Z", "A:2026", "A:2027", 2025, 2026],
    ];
    for (const [freq, kept, caughtUp, current, yearCaughtUp, yearCurrent] of cases) {
      it(`${freq} — réactivé le 31/12 à 15 h : ${caughtUp} part le 01/01, puis ${current} au passage suivant, chacune une seule fois`, async () => {
        frequency = freq;
        state = { id: "sched-1", isActive: true, nextRunAt: new Date(kept), lastSentAt: null };

        for (const day of ["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"]) {
          vi.setSystemTime(new Date(`${day}T08:00:05Z`));
          await run();
        }

        const periods = sendConsolidatedReportEmail.mock.calls.map(([p]) => (p as { proofContext: { entityId: string } }).proofContext.entityId);
        expect(periods).toEqual([`sched-1:${caughtUp}`, `sched-1:${current}`]);
        expect(generateConsolidatedReport.mock.calls.map((c) => c[2])).toEqual([yearCaughtUp, yearCurrent]);
        expect(state.nextRunAt.getTime()).toBeGreaterThan(new Date("2027-01-04T08:00:05Z").getTime());
      });
    }
  });
  describe("relecture R18 — arrêt de la tâche juste après la réservation d'un rattrapage", () => {
    type Proof = { entityId: string; recipientEmail: string; status: string };
    type Log = { entity: string; entityId: string; details: Record<string, unknown> };
    let state: { id: string; isActive: boolean; nextRunAt: Date; lastSentAt: Date | null };
    let proofs: Proof[];
    let logs: Log[];
    let crash: boolean;

    beforeEach(async () => {
      const actual = await vi.importActual<typeof import("@/lib/reports/consolidated")>("@/lib/reports/consolidated");
      computeReportYear.mockImplementation(actual.computeReportYear);
      computeNextRunAt.mockImplementation(actual.computeNextRunAt);
      proofs = [];
      logs = [];
      crash = false;
      prismaMock.reportSchedule.findMany.mockImplementation((async () =>
        state.isActive && state.nextRunAt <= new Date()
          ? [{ name: "Suivi", societyId: "soc-1", frequency: "MENSUEL", reportTypes: ["SUIVI_MENSUEL"], recipients: ["a@test.fr"], society: { name: "SCI" }, ...state }]
          : []) as never);
      prismaMock.reportSchedule.updateMany.mockImplementation((async ({ where, data }: {
        where: { id: string; isActive?: boolean; nextRunAt?: Date };
        data: Partial<typeof state>;
      }) => {
        if (crash && data.nextRunAt && where.nextRunAt && where.nextRunAt.getTime() > Date.now()) {
          // Fonction arrêtée après la réservation : plus aucune écriture (ni levée ni avance).
          throw new Error("Fonction arrêtée");
        }
        if (where.isActive !== undefined && where.isActive !== state.isActive) return { count: 0 };
        if (where.nextRunAt && where.nextRunAt.getTime() !== state.nextRunAt.getTime()) return { count: 0 };
        Object.assign(state, data);
        return { count: 1 };
      }) as never);
      prismaMock.auditLog.create.mockImplementation((async ({ data }: { data: Log }) => {
        logs.push(data);
        return data;
      }) as never);
      prismaMock.auditLog.findMany.mockImplementation((async ({ where }: {
        where: { entity: string; entityId: string; details: { path: string[]; equals: string } };
      }) =>
        logs
          .filter((l) => l.entity === where.entity && l.entityId === where.entityId && l.details[where.details.path[0]] === where.details.equals)
          .reverse()) as never);
      prismaMock.emailDeliveryProof.findMany.mockImplementation((async ({ where }: { where: { entityId: string } }) => {
        if (crash) throw new Error("Fonction arrêtée");
        return proofs.filter((p) => p.entityId === where.entityId);
      }) as never);
      sendConsolidatedReportEmail.mockImplementation(async (params: { to: string; proofContext: { entityId: string } }) => {
        proofs.push({ entityId: params.proofContext.entityId, recipientEmail: params.to, status: "SENT" });
        return { success: true };
      });
    });

    it("réactivé le 31/12, arrêt le 01/01 après la réservation : décembre part quand même, puis janvier, une fois chacun", async () => {
      state = { id: "sched-1", isActive: true, nextRunAt: new Date("2026-12-01T08:00:00Z"), lastSentAt: null };

      vi.setSystemTime(new Date("2027-01-01T08:00:05Z"));
      crash = true;
      await run();
      crash = false;
      // La réservation a basculé l'échéance dans janvier (heure du passage + 6 h)…
      expect(state.nextRunAt.getTime()).toBeGreaterThan(new Date("2027-01-01T08:00:05Z").getTime());

      for (const day of ["2027-01-02", "2027-01-03", "2027-01-04"]) {
        vi.setSystemTime(new Date(`${day}T08:00:05Z`));
        await run();
      }

      // … mais la reprise retrouve l'échéance d'origine : décembre n'est pas perdu.
      const periods = sendConsolidatedReportEmail.mock.calls.map(([p]) => (p as { proofContext: { entityId: string } }).proofContext.entityId);
      expect(periods).toEqual(["sched-1:M:2026-12", "sched-1:M:2027-01"]);
      expect(generateConsolidatedReport.mock.calls.map((c) => c[2])).toEqual([2026, 2027]);
      // Trace technique, masquée du journal des sociétés.
      expect(logs.every((l) => l.entity === "ReportScheduleClaim")).toBe(true);
    });
  });
});
