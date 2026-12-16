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

vi.mock("@/lib/reports/consolidated", () => ({
  generateConsolidatedReport,
  computeNextRunAt,
  computeReportYear,
  getReportLabel,
  getFrequencyLabel,
}));

vi.mock("@/lib/email", () => ({
  sendConsolidatedReportEmail,
}));
vi.mock("@/lib/env", () => ({ env: process.env }));
const { reportError } = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError, logNonBlocking: vi.fn() }));

const DATAROOMS = { due: 0, sent: 0, skipped: 0, errors: 0, emailsSent: 0, emailsFailed: 0 };
const { sendDueDataroomReports } = vi.hoisted(() => ({ sendDueDataroomReports: vi.fn() }));
vi.mock("@/lib/dataroom-reports", () => ({ sendDueDataroomReports }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-04-26T08:00:00.000Z"));
  process.env.CRON_SECRET = "cron-secret";
  prismaMock.reportSchedule.findMany.mockResolvedValue([]);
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
      },
    ] as never);
    prismaMock.reportSchedule.update.mockResolvedValue({} as never);

    const response = await GET(
      new Request("http://localhost/api/cron/send-reports", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, outcome: "success", total: 1, sent: 1, errors: 0, emailsSent: 1, emailsFailed: 0, datarooms: DATAROOMS });
    expect(computeReportYear).toHaveBeenCalledWith("MONTHLY", new Date("2026-04-26T08:00:00.000Z"));
    expect(generateConsolidatedReport).toHaveBeenCalledWith("soc-1", ["suivi-mensuel"], 2026);
    expect(sendConsolidatedReportEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "gestionnaire@test.com", scheduleName: "Rapport mensuel" })
    );
    expect(prismaMock.reportSchedule.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "sched-1" },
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
      },
    ] as never);
    generateConsolidatedReport.mockRejectedValue(new Error("PDF generation failed"));
    prismaMock.reportSchedule.update.mockResolvedValue({} as never);

    const response = await GET(
      new Request("http://localhost/api/cron/send-reports", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body).toEqual({ success: false, outcome: "failure", total: 1, sent: 0, errors: 1, emailsSent: 0, emailsFailed: 0, datarooms: DATAROOMS });
    expect(prismaMock.reportSchedule.update).not.toHaveBeenCalled();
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

    expect(body).toEqual({ success: false, outcome: "failure", total: 1, sent: 0, errors: 1, emailsSent: 0, emailsFailed: 2, datarooms: DATAROOMS });
    expect(prismaMock.reportSchedule.update).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it("A70 — échec partiel : planification avancée, échec journalisé", async () => {
    prismaMock.reportSchedule.findMany.mockResolvedValue([schedule(["a@test.fr", "b@test.fr"])] as never);
    prismaMock.reportSchedule.update.mockResolvedValue({} as never);
    sendConsolidatedReportEmail
      .mockResolvedValueOnce({ success: false, error: "Refusé" })
      .mockResolvedValueOnce({ success: true, emailId: "re_1" });

    const body = await run();

    expect(body).toMatchObject({ sent: 1, errors: 0, emailsSent: 1, emailsFailed: 1 });
    expect(prismaMock.reportSchedule.update).toHaveBeenCalledOnce();
    expect(reportError).toHaveBeenCalledWith(
      "cron/send-reports.send-failed",
      expect.any(Error),
      expect.objectContaining({ recipient: "a@test.fr" })
    );
  });

  it("A71 — le courriel ne liste que les sections générées et signale celle en échec", async () => {
    prismaMock.reportSchedule.findMany.mockResolvedValue([schedule(["a@test.fr"])] as never);
    prismaMock.reportSchedule.update.mockResolvedValue({} as never);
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
    prismaMock.reportSchedule.update.mockResolvedValue({} as never);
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
      prismaMock.reportSchedule.update.mockResolvedValue({} as never);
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
});
