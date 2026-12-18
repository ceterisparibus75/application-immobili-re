import type { Mock } from "vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { sendDataroomReportEmail } = vi.hoisted(() => ({ sendDataroomReportEmail: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendDataroomReportEmail }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.example.com" } }));
const { reportError } = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError, logNonBlocking: vi.fn() }));

import {
  parseReportRecipients,
  readDataroomReportSettings,
  reportPeriodKey,
  sendDueDataroomReports,
} from "./dataroom-reports";

const NOW = new Date("2026-12-16T08:00:00.000Z");

const room = (settings: Record<string, unknown>) => ({
  id: "dr-1", name: "Vente A", societyId: "soc-1", status: "ACTIF", expiresAt: null,
  reportSettings: { enabled: true, frequency: "WEEKLY", recipients: "a@x.fr, b@y.fr", ...settings },
  lastAccessedAt: new Date("2026-12-15T10:00:00.000Z"),
  qna: [{ status: "OUVERTE" }, { status: "REPONDUE" }],
  society: { name: "SCI Test" },
  _count: { documents: 4 },
});

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.dataroom.findMany.mockResolvedValue([{ id: "dr-1" }] as never);
  prismaMock.$queryRaw.mockResolvedValue([{ id: "dr-1" }] as never);
  prismaMock.dataroom.findUnique.mockResolvedValue(room({}) as never);
  prismaMock.dataroomAccess.count.mockResolvedValue(3 as never);
  (prismaMock.dataroomAccess.groupBy as unknown as Mock).mockResolvedValue([{ viewerEmail: "v@z.fr", ipAddress: null }] as never);
  prismaMock.dataroomAccess.findMany.mockResolvedValue([
    { createdAt: new Date("2026-12-15T10:00:00.000Z"), viewerName: "Banque", viewerEmail: "v@z.fr" },
  ] as never);
  prismaMock.$executeRaw.mockResolvedValue(1 as never);
  prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never);
  sendDataroomReportEmail.mockResolvedValue({ success: true });
});

describe("réglages et périodes", () => {
  it("lit les réglages, fréquence par défaut hebdomadaire", () => {
    expect(readDataroomReportSettings(null)).toEqual({ enabled: false, frequency: "WEEKLY", recipients: "" });
    expect(readDataroomReportSettings({ enabled: true, frequency: "DAILY", recipients: "a@x.fr", lastSentPeriod: "D:2026-12-16" }))
      .toMatchObject({ enabled: true, frequency: "DAILY", lastSentPeriod: "D:2026-12-16" });
  });

  it("sépare et contrôle les destinataires", () => {
    expect(parseReportRecipients("a@x.fr; A@x.fr  b@y.fr,mauvais")).toEqual({
      emails: ["a@x.fr", "b@y.fr"], invalid: ["mauvais"],
    });
  });

  it("clé de période au calendrier de Paris", () => {
    expect(reportPeriodKey("DAILY", new Date("2026-12-31T23:30:00.000Z"))).toBe("D:2027-01-01");
    expect(reportPeriodKey("WEEKLY", NOW)).toBe("W:2026-W51");
    expect(reportPeriodKey("WEEKLY", new Date("2027-01-01T12:00:00.000Z"))).toBe("W:2026-W53");
    expect(reportPeriodKey("MONTHLY", NOW)).toBe("M:2026-12");
  });
});

describe("sendDueDataroomReports", () => {
  it("envoie les statistiques à chaque destinataire puis pose la date du dernier envoi", async () => {
    const summary = await sendDueDataroomReports(NOW);

    expect(summary).toEqual({
      due: 1, sent: 1, skipped: 0, errors: 0, partial: 0,
      emailsSent: 2, emailsFailed: 0, emailsAlreadySent: 0, emailsRejected: 0,
    });
    expect(prismaMock.dataroom.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: "ACTIF", reportSettings: { path: ["enabled"], equals: true } }),
    }));
    expect(sendDataroomReportEmail).toHaveBeenCalledTimes(2);
    expect(sendDataroomReportEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: "a@x.fr",
      dataroomName: "Vente A",
      documentCount: 4,
      openQuestions: 1,
      stats: { totalAccesses: 3, accessesSince: 3, uniqueVisitors: 1, visitorsSince: 1 },
    }));
    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prismaMock.$queryRaw).toHaveBeenCalledBefore(prismaMock.dataroom.findUnique);
  });

  it("tous les envois refusés : aucune date posée, rapport retenté au prochain passage", async () => {
    sendDataroomReportEmail.mockResolvedValue({ success: false, error: "refus" });
    const summary = await sendDueDataroomReports(NOW);
    expect(summary).toMatchObject({ sent: 0, errors: 1, emailsFailed: 2 });
    expect(prismaMock.$executeRaw).not.toHaveBeenCalled();
  });

  it("une seule fois par période", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue(room({ lastSentPeriod: "W:2026-W51" }) as never);
    const summary = await sendDueDataroomReports(NOW);
    expect(summary).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendDataroomReportEmail).not.toHaveBeenCalled();
  });

  it("dataroom déjà traitée par un passage simultané (verrou pris) : rien n'est envoyé", async () => {
    prismaMock.$queryRaw.mockResolvedValue([] as never);
    const summary = await sendDueDataroomReports(NOW);
    expect(summary.skipped).toBe(1);
    expect(sendDataroomReportEmail).not.toHaveBeenCalled();
  });

  it("une erreur sur une dataroom est signalée sans arrêter la tâche", async () => {
    prismaMock.dataroom.findUnique.mockRejectedValue(new Error("db"));
    const summary = await sendDueDataroomReports(NOW);
    expect(summary.errors).toBe(1);
    expect(reportError).toHaveBeenCalled();
  });
});

describe("Audit A444, A445, A447 — preuves d'envoi par dataroom, période et destinataire", () => {
  type Proof = { entityType: string; entityId: string; recipientEmail: string; status: string };
  let proofs: Proof[];

  beforeEach(() => {
    proofs = [];
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async ({ where }: { where: { entityType: string; entityId: string } }) =>
      proofs.filter((p) => p.entityType === where.entityType && p.entityId === where.entityId)) as never);
    // sendMail crée la preuve hors transaction, avant l'appel à la messagerie : simulée ici.
    sendDataroomReportEmail.mockImplementation(async (params: { to: string; proofContext?: { entityType: string; entityId: string } }) => {
      if (params.proofContext) proofs.push({ ...params.proofContext, recipientEmail: params.to, status: "SENT" });
      return { success: true };
    });
  });

  it("A447 — panne d'écriture après acceptation des courriels : la reprise du lendemain ne renvoie pas", async () => {
    prismaMock.$executeRaw.mockRejectedValueOnce(new Error("panne de persistance simulée"));
    const first = await sendDueDataroomReports(NOW);
    const second = await sendDueDataroomReports(new Date("2026-12-17T08:00:00Z"));
    expect(first.errors).toBe(1);
    expect(sendDataroomReportEmail.mock.calls.map(([r]) => r.to)).toEqual(["a@x.fr", "b@y.fr"]);
    // Reprise : période soldée sans nouvel envoi.
    expect(second).toMatchObject({ sent: 1, emailsSent: 0, emailsAlreadySent: 2 });
    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it("A447 — chaque envoi porte une preuve et une clé d'idempotence stables pour la période", async () => {
    await sendDueDataroomReports(NOW);
    await sendDueDataroomReports(NOW);
    const [first] = sendDataroomReportEmail.mock.calls;
    expect(first[0]).toMatchObject({
      proofContext: { societyId: "soc-1", entityType: "DATAROOM_REPORT", entityId: "dr-1:W:2026-W51" },
      idempotencyKey: expect.stringMatching(/^dataroom-report:dr-1:W:2026-W51:[0-9a-f]{32}$/),
    });
    const keys = sendDataroomReportEmail.mock.calls.map(([r]) => r.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  it("A447 — envoi incertain (réponse perdue) : compté comme remis, signalé, non renvoyé", async () => {
    sendDataroomReportEmail.mockImplementationOnce(async (params: { to: string; proofContext?: { entityType: string; entityId: string } }) => {
      proofs.push({ ...params.proofContext!, recipientEmail: params.to, status: "SENDING" });
      return { success: false, error: "Unable to fetch data", uncertain: true };
    });
    const summary = await sendDueDataroomReports(NOW);
    expect(summary).toMatchObject({ sent: 1, emailsSent: 1, emailsAlreadySent: 1, emailsFailed: 0 });
    expect(reportError).toHaveBeenCalledWith("cron/send-reports.dataroom-uncertain-delivery", expect.any(Error), expect.objectContaining({ recipients: ["a@x.fr"] }));
  });

  it("A444 — seul un rejet connu : ni envoyé ni daté, période soldée, rejet compté et signalé", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue(room({ recipients: "a@x.fr" }) as never);
    proofs.push({ entityType: "DATAROOM_REPORT", entityId: "dr-1:W:2026-W51", recipientEmail: "a@x.fr", status: "BOUNCED" });
    const summary = await sendDueDataroomReports(NOW);
    expect(sendDataroomReportEmail).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ sent: 0, errors: 1, emailsRejected: 1, emailsAlreadySent: 0 });
    const sql = (prismaMock.$executeRaw.mock.calls[0][0] as unknown as string[]).join("?");
    expect(sql).toContain("'lastSentPeriod'");
    expect(sql).not.toContain("'lastSentAt'");
    expect(reportError).toHaveBeenCalledWith("cron/send-reports.dataroom-rejected-recipients", expect.any(Error), expect.objectContaining({ recipients: ["a@x.fr"] }));
  });

  it("A445 — un destinataire refusé sur deux : dataroom envoyée et partielle", async () => {
    sendDataroomReportEmail.mockResolvedValueOnce({ success: false, error: "refus" });
    const summary = await sendDueDataroomReports(NOW);
    expect(summary).toMatchObject({ sent: 1, partial: 1, emailsSent: 1, emailsFailed: 1 });
  });
});

describe("Audit A448 — rapport mensuel sur le mois civil précédent", () => {
  it("une consultation du 1er janvier à midi figure dans le rapport du 1er février", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue(room({ frequency: "MONTHLY", recipients: "a@x.fr" }) as never);
    const access = new Date("2026-01-01T12:00:00Z");
    for (const day of ["2026-01-01", "2026-02-01"]) {
      const now = new Date(`${day}T08:00:00Z`);
      prismaMock.dataroomAccess.count.mockImplementation((async ({ where }: { where: { createdAt?: { gte: Date; lt?: Date } } }) =>
        Number(access <= now && (!where.createdAt || (access >= where.createdAt.gte && (!where.createdAt.lt || access < where.createdAt.lt))))) as never);
      await sendDueDataroomReports(now);
    }
    const sent = sendDataroomReportEmail.mock.calls.map(([x]) => [x.stats.totalAccesses, x.stats.accessesSince, x.periodLabel]);
    expect(sent).toEqual([
      [0, 0, "le mois de décembre 2025 (du 1er au 31)"],
      [1, 1, "le mois de janvier 2026 (du 1er au 31)"],
    ]);
    expect(prismaMock.dataroomAccess.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { dataroomId: "dr-1", createdAt: { gte: new Date("2025-12-31T23:00:00.000Z"), lt: new Date("2026-01-31T23:00:00.000Z") } },
    }));
  });
});
