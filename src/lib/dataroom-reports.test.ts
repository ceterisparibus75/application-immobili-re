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

    expect(summary).toEqual({ due: 1, sent: 1, skipped: 0, errors: 0, emailsSent: 2, emailsFailed: 0 });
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
