import { prisma } from "@/lib/prisma";
import { deliverEmail } from "@/lib/email-delivery";
import { sendDataroomReportEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { reportError } from "@/lib/non-blocking-log";
import { getParisDateParts, PARIS_TIME_ZONE, toParisDayKey } from "@/lib/paris-date";
import { DATAROOM_ACTIVE_DOCUMENT_WHERE } from "@/lib/dataroom-documents";
import { getDataroomAccessStats } from "@/lib/dataroom-stats";

/**
 * Rapports de consultation programmés d'une dataroom (A267, audit du 16/12/2026).
 *
 * Réglages dans `Dataroom.reportSettings` (JSON) : `enabled`, `frequency`, `recipients`
 * (saisis par `updateDataroomReportSettings`), `lastSentAt`, `lastSentPeriod` (posés par la
 * tâche `send-reports` seulement si au moins un destinataire a été accepté par la messagerie).
 * Un envoi par période : jour (Paris), semaine ISO ou mois civil.
 */

export const DATAROOM_REPORT_FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY"] as const;
export type DataroomReportFrequency = (typeof DATAROOM_REPORT_FREQUENCIES)[number];

export const DATAROOM_REPORT_FREQUENCY_LABELS: Record<DataroomReportFrequency, string> = {
  DAILY: "Quotidien",
  WEEKLY: "Hebdomadaire",
  MONTHLY: "Mensuel",
};

const WINDOW_DAYS: Record<DataroomReportFrequency, number> = { DAILY: 1, WEEKLY: 7, MONTHLY: 30 };
const PERIOD_LABELS: Record<DataroomReportFrequency, string> = {
  DAILY: "dernières 24 heures",
  WEEKLY: "7 derniers jours",
  MONTHLY: "30 derniers jours",
};

export const MAX_DATAROOM_REPORT_RECIPIENTS = 10;

export type DataroomReportSettings = {
  enabled: boolean;
  frequency: DataroomReportFrequency;
  recipients: string;
  lastSentAt?: string;
  lastSentPeriod?: string;
};

export function readDataroomReportSettings(value: unknown): DataroomReportSettings {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const frequency = DATAROOM_REPORT_FREQUENCIES.includes(raw.frequency as DataroomReportFrequency)
    ? raw.frequency as DataroomReportFrequency
    : "WEEKLY";
  return {
    enabled: raw.enabled === true,
    frequency,
    recipients: typeof raw.recipients === "string" ? raw.recipients : "",
    ...(typeof raw.lastSentAt === "string" ? { lastSentAt: raw.lastSentAt } : {}),
    ...(typeof raw.lastSentPeriod === "string" ? { lastSentPeriod: raw.lastSentPeriod } : {}),
  };
}

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Destinataires séparés par virgule, point-virgule ou espace ; doublons retirés (sans casse). */
export function parseReportRecipients(raw: string): { emails: string[]; invalid: string[] } {
  const emails: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[\s,;]+/)) {
    const value = part.trim();
    if (!value) continue;
    if (!EMAIL_RE.test(value) || value.length > 254) {
      invalid.push(value);
      continue;
    }
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    emails.push(value);
  }
  return { emails, invalid };
}

/** Clé de la période en cours : `D:2026-12-16`, `W:2026-W51`, `M:2026-12` (calendrier de Paris). */
export function reportPeriodKey(frequency: DataroomReportFrequency, now: Date): string {
  if (frequency === "DAILY") return `D:${toParisDayKey(now)}`;
  const { year, month, day } = getParisDateParts(now);
  if (frequency === "MONTHLY") return `M:${year}-${String(month).padStart(2, "0")}`;
  // Semaine ISO 8601 : le jeudi de la semaine donne l'année.
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const isoYear = date.getUTCFullYear();
  const week = Math.ceil(((date.getTime() - Date.UTC(isoYear, 0, 1)) / 86_400_000 + 1) / 7);
  return `W:${isoYear}-W${String(week).padStart(2, "0")}`;
}

function formatDateTime(date: Date): string {
  return date.toLocaleString("fr-FR", { timeZone: PARIS_TIME_ZONE, dateStyle: "short", timeStyle: "short" });
}

function countOpenQuestions(qna: unknown): number {
  return Array.isArray(qna) ? qna.filter((q) => (q as { status?: string })?.status === "OUVERTE").length : 0;
}

export type DataroomReportsSummary = {
  due: number;
  sent: number;
  skipped: number;
  errors: number;
  emailsSent: number;
  emailsFailed: number;
};

/**
 * Envoie les rapports dus. Chaque dataroom est traitée sous verrou de ligne
 * (`FOR UPDATE SKIP LOCKED`) : deux passages simultanés n'envoient pas deux fois, et la
 * période est relue sous verrou avant l'envoi. `lastSentAt` / `lastSentPeriod` sont fusionnés
 * dans le JSON (`||`) après acceptation d'au moins un courriel ; sinon le rapport reste dû et
 * sera retenté au prochain passage.
 */
export async function sendDueDataroomReports(now: Date = new Date()): Promise<DataroomReportsSummary> {
  const summary: DataroomReportsSummary = { due: 0, sent: 0, skipped: 0, errors: 0, emailsSent: 0, emailsFailed: 0 };
  const candidates = await prisma.dataroom.findMany({
    where: {
      status: "ACTIF",
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      reportSettings: { path: ["enabled"], equals: true },
    },
    select: { id: true },
  });

  for (const { id } of candidates) {
    try {
      const outcome = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Dataroom"
          WHERE id = ${id} FOR UPDATE SKIP LOCKED`;
        if (locked.length === 0) return null;
        const room = await tx.dataroom.findUnique({
          where: { id },
          select: {
            id: true, name: true, societyId: true, status: true, expiresAt: true,
            reportSettings: true, lastAccessedAt: true, qna: true,
            society: { select: { name: true } },
            _count: { select: { documents: { where: DATAROOM_ACTIVE_DOCUMENT_WHERE } } },
          },
        });
        if (!room || room.status !== "ACTIF" || (room.expiresAt && room.expiresAt <= now)) return null;
        const settings = readDataroomReportSettings(room.reportSettings);
        const period = reportPeriodKey(settings.frequency, now);
        const { emails } = parseReportRecipients(settings.recipients);
        if (!settings.enabled || settings.lastSentPeriod === period || emails.length === 0) return null;

        const since = new Date(now.getTime() - WINDOW_DAYS[settings.frequency] * 86_400_000);
        const [stats, recent] = await Promise.all([
          getDataroomAccessStats(tx, id, since),
          tx.dataroomAccess.findMany({
            where: { dataroomId: id, createdAt: { gte: since } },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: { createdAt: true, viewerName: true, viewerEmail: true },
          }),
        ]);

        let delivered = 0;
        let failed = 0;
        for (const to of emails) {
          const result = await deliverEmail(
            "cron/send-reports.dataroom-send-failed",
            () => sendDataroomReportEmail({
              to,
              societyId: room.societyId,
              societyName: room.society.name,
              dataroomName: room.name,
              frequencyLabel: DATAROOM_REPORT_FREQUENCY_LABELS[settings.frequency],
              periodLabel: PERIOD_LABELS[settings.frequency],
              stats,
              documentCount: room._count.documents,
              openQuestions: countOpenQuestions(room.qna),
              lastAccessedAt: room.lastAccessedAt ? formatDateTime(room.lastAccessedAt) : null,
              recentAccesses: recent.map((a) => ({
                date: formatDateTime(a.createdAt),
                visitor: [a.viewerName, a.viewerEmail].filter(Boolean).join(" — ") || "Visiteur anonyme",
              })),
              dataroomUrl: `${env.AUTH_URL ?? ""}/dataroom/${room.id}`,
            }),
            { dataroomId: id, societyId: room.societyId, recipient: to },
          );
          if (result.ok) delivered++;
          else failed++;
        }
        if (delivered > 0) {
          await tx.$executeRaw`UPDATE "Dataroom"
            SET "reportSettings" = COALESCE("reportSettings", '{}'::jsonb)
              || jsonb_build_object('lastSentAt', ${now.toISOString()}::text, 'lastSentPeriod', ${period}::text)
            WHERE id = ${id}`;
        }
        return { delivered, failed };
      }, { maxWait: 10_000, timeout: 120_000 });

      if (!outcome) {
        summary.skipped++;
        continue;
      }
      summary.due++;
      summary.emailsSent += outcome.delivered;
      summary.emailsFailed += outcome.failed;
      if (outcome.delivered > 0) summary.sent++;
      else summary.errors++;
    } catch (error) {
      summary.errors++;
      reportError("cron/send-reports.dataroom-failed", error, { dataroomId: id });
    }
  }
  return summary;
}
