// Suivi de l'indexation dans le digest quotidien — module pur.
//
// Le cron rent-revisions réécrit chaque jour `Lease.lastRevisionCheckError`
// sans horodater les changements : pour ne pas renvoyer tous les matins les
// mêmes blocages / anomalies, le digest mémorise ce qu'il a signalé (empreinte
// par bail) dans le journal d'audit (entité « DailyDigest », sans migration)
// et ne signale que les nouveaux motifs ou ceux qui ont changé. Le lundi
// (Europe/Paris), tous les motifs encore présents sont rappelés.

import { createHash } from "node:crypto";
import { parseRevisionCheckError } from "@/lib/rent-revision-integrity";

/** Entité et événement du journal d'audit portant l'instantané. */
export const DIGEST_SNAPSHOT_ENTITY = "DailyDigest";
export const DIGEST_SNAPSHOT_EVENT = "DIGEST_INDEXATION_SNAPSHOT";

/** Empreintes par bail des motifs signalés. */
export interface IndexationCheckSnapshot {
  blocked: Record<string, string>;
  integrity: Record<string, string>;
}

export interface IndexationCheckDigest {
  /** Baux à signaler (nouveaux / modifiés, ou tous le jour du rappel) */
  blocked: number;
  integrityIssues: number;
  /** Baux concernés au total (signalés ou non) */
  blockedTotal: number;
  integrityTotal: number;
  /** Rappel hebdomadaire : tous les motifs persistants sont signalés */
  weeklyReminder: boolean;
}

export const EMPTY_SNAPSHOT: IndexationCheckSnapshot = { blocked: {}, integrity: {} };

function fingerprint(text: string): string {
  return createHash("sha256").update(text.trim()).digest("hex").slice(0, 16);
}

/**
 * Instantané des motifs de contrôle mémorisés sur les baux. Un bail est
 * « bloqué » si le dernier contrôle a un motif autre que l'attente INSEE ;
 * il a des « anomalies » si la ligne INTEGRITY: est présente.
 */
export function buildIndexationCheckSnapshot(
  leases: Array<{ id: string; lastRevisionCheckError: string | null }>,
): IndexationCheckSnapshot {
  const snapshot: IndexationCheckSnapshot = { blocked: {}, integrity: {} };
  for (const lease of leases) {
    const parsed = parseRevisionCheckError(lease.lastRevisionCheckError);
    if (parsed.checkError && parsed.checkErrorCode !== "INDEX_NOT_PUBLISHED") {
      snapshot.blocked[lease.id] = fingerprint(parsed.checkError);
    }
    if (parsed.integrityMessages.length > 0) {
      snapshot.integrity[lease.id] = fingerprint(parsed.integrityMessages.join("\n"));
    }
  }
  return snapshot;
}

function countReported(current: Record<string, string>, previous: Record<string, string>, all: boolean): number {
  return Object.entries(current).filter(([leaseId, fp]) => all || previous[leaseId] !== fp).length;
}

/** Compare l'instantané courant au dernier signalé. */
export function diffIndexationChecks(
  current: IndexationCheckSnapshot,
  previous: IndexationCheckSnapshot,
  weeklyReminder: boolean,
): IndexationCheckDigest {
  return {
    blocked: countReported(current.blocked, previous.blocked, weeklyReminder),
    integrityIssues: countReported(current.integrity, previous.integrity, weeklyReminder),
    blockedTotal: Object.keys(current.blocked).length,
    integrityTotal: Object.keys(current.integrity).length,
    weeklyReminder,
  };
}

function sameRecord(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

export function snapshotsEqual(a: IndexationCheckSnapshot, b: IndexationCheckSnapshot): boolean {
  return sameRecord(a.blocked, b.blocked) && sameRecord(a.integrity, b.integrity);
}

function asRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
}

/** Lit l'instantané depuis les `details` d'une entrée du journal d'audit. */
export function parseIndexationSnapshot(details: unknown): IndexationCheckSnapshot {
  if (!details || typeof details !== "object") return EMPTY_SNAPSHOT;
  const d = details as Record<string, unknown>;
  return { blocked: asRecord(d.blocked), integrity: asRecord(d.integrity) };
}

/** Lundi à Paris : jour du rappel hebdomadaire des motifs persistants. */
export function isWeeklyReminderDay(now: Date): boolean {
  return new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "Europe/Paris" }).format(now) === "Mon";
}
