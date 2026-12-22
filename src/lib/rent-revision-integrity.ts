/**
 * Contrôle de cohérence de l'indexation d'un bail (M6) — module PUR.
 *
 * Par rapport à l'ancien `checkRevisionIntegrity` (supprimé de rent-revision-shared.ts) :
 *  - les avenants de loyer (`LeaseAmendment.newRentHT`) font partie de la
 *    chaîne des loyers : un avenant n'est plus signalé comme « loyer
 *    incohérent » ;
 *  - tout l'historique est lu (plus de limite à 30 révisions) ;
 *  - la parution de l'indice utilise la date constatée (`releasedAt`) ;
 *  - l'indice initial figé est comparé à la valeur INSEE ;
 *  - les baux à taux fixe sont contrôlés sur la chaîne des loyers.
 *
 * Utilisé par le suivi de /baux/revisions et par le cron rent-revisions, qui mémorise le
 * résultat dans `Lease.lastRevisionCheckError` (ligne « INTEGRITY: … »).
 */

import { getApplicableIndexYear, parseIndexQuarter } from "@/lib/rent-revision-proposal";
import { toParisDayKey } from "./paris-date";
import { isIndexReleasedAt } from "@/lib/insee-release";

export interface IntegrityRevision {
  indexType?: string | null;
  status: string;
  effectiveDate: Date;
  scheduledDate?: Date | null;
  previousRentHT: number;
  newRentHT: number;
  newIndexValue: number;
  formula: string | null;
  referenceQuarter?: number | null;
  referenceYear?: number | null;
  /** Date de validation (départage deux événements le même jour) */
  validatedAt?: Date | null;
}

export interface IntegrityAmendment {
  amendmentNumber?: number | null;
  amendmentType: string;
  effectiveDate: Date;
  previousRentHT: number | null;
  newRentHT: number | null;
  createdAt?: Date | null;
}

export interface IntegrityRentStep {
  startDate: Date;
  rentHT: number;
}

export interface LeaseIntegrityInput {
  currentRentHT: number;
  indexType: string | null;
  baseIndexValue: number | null;
  baseIndexQuarter: string | null;
  initialIndexValue?: number | null;
  initialIndexQuarter?: string | null;
  revisionFrequency: number | null;
  /** Révisions du bail, tous statuts (seules les VALIDEE sont contrôlées) */
  revisions: IntegrityRevision[];
  amendments?: IntegrityAmendment[];
  rentSteps?: IntegrityRentStep[];
  /** Indices INSEE du type du bail */
  indices: Array<{ quarter: number; year: number; value: number; releasedAt?: Date | null }>;
}

export type LeaseIntegrityIssueCode =
  | "BASE_INDEX_MISSING"
  | "BASE_INDEX_MISMATCH"
  | "INITIAL_INDEX_MISMATCH"
  | "RENT_MISMATCH"
  | "LAST_INDEX_MISMATCH"
  | "CHAIN_BROKEN"
  | "RENT_CALL_MISMATCH"
  | "DUPLICATE_REVISION"
  | "INDEX_NOT_PUBLISHED";

export interface LeaseIntegrityIssue {
  code: LeaseIntegrityIssueCode;
  message: string;
}

const EPS_RENT = 0.011;
const EPS_INDEX = 0.005;
const DAY_MS = 86_400_000;
const fmtDate = (d: Date) => d.toLocaleDateString("fr-FR");
const fmtRent = (n: number) => n.toFixed(2);

interface RentEvent {
  kind: "REVISION" | "AVENANT";
  label: string;
  date: Date;
  order: number;
  previousRentHT: number | null;
  newRentHT: number;
  revision?: IntegrityRevision;
}

function amendmentLabel(a: IntegrityAmendment): string {
  const kind = a.amendmentType === "RENOUVELLEMENT" ? "Renouvellement" : "Avenant";
  return a.amendmentNumber ? `${kind} n° ${a.amendmentNumber} du ${fmtDate(a.effectiveDate)}` : `${kind} du ${fmtDate(a.effectiveDate)}`;
}

/** Chronologie des changements de loyer : révisions validées + avenants de loyer. */
export function buildRentTimeline(input: Pick<LeaseIntegrityInput, "revisions" | "amendments">): RentEvent[] {
  const events: RentEvent[] = [];
  for (const r of input.revisions) {
    if (r.status !== "VALIDEE") continue;
    events.push({
      kind: "REVISION",
      label: `Révision du ${fmtDate(r.effectiveDate)}`,
      date: r.effectiveDate,
      order: r.validatedAt?.getTime() ?? r.effectiveDate.getTime(),
      previousRentHT: r.previousRentHT,
      newRentHT: r.newRentHT,
      revision: r,
    });
  }
  for (const a of input.amendments ?? []) {
    if (a.newRentHT == null) continue;
    events.push({
      kind: "AVENANT",
      label: amendmentLabel(a),
      date: a.effectiveDate,
      order: a.createdAt?.getTime() ?? a.effectiveDate.getTime(),
      previousRentHT: a.previousRentHT,
      newRentHT: a.newRentHT,
    });
  }
  return events.sort((a, b) => a.date.getTime() - b.date.getTime() || a.order - b.order);
}

/** Année/trimestre de l'indice utilisé par une révision (champs structurés, sinon formule « [T3 2025] »). */
function revisionReference(r: IntegrityRevision): { quarter: number; year: number } | null {
  if (r.referenceQuarter && r.referenceYear) return { quarter: r.referenceQuarter, year: r.referenceYear };
  const m = r.formula?.match(/\[T([1-4]) (\d{4})\]/);
  return m ? { quarter: Number(m[1]), year: Number(m[2]) } : null;
}

export function checkLeaseRevisionIntegrity(input: LeaseIntegrityInput): LeaseIntegrityIssue[] {
  const issues: LeaseIntegrityIssue[] = [];
  if (!input.indexType) return issues;
  const isFixed = input.indexType === "POURCENTAGE_FIXE";
  const findIndex = (q: number, y: number) => input.indices.find((i) => i.quarter === q && i.year === y) ?? null;

  // ── Indices de base et initial ──
  if (!isFixed) {
    const base = parseIndexQuarter(input.baseIndexQuarter);
    if (input.baseIndexValue == null || !base) {
      issues.push({ code: "BASE_INDEX_MISSING", message: "Indice ou trimestre de référence non renseigné" });
    } else {
      const official = findIndex(base.quarter, base.year);
      if (official && Math.abs(official.value - input.baseIndexValue) > EPS_INDEX) {
        issues.push({
          code: "BASE_INDEX_MISMATCH",
          message: `Indice de base ${input.baseIndexValue} ≠ valeur INSEE ${input.indexType} T${base.quarter} ${base.year} (${official.value})`,
        });
      }
    }
    const initial = parseIndexQuarter(input.initialIndexQuarter);
    if (initial && input.initialIndexValue != null) {
      const official = findIndex(initial.quarter, initial.year);
      if (official && Math.abs(official.value - input.initialIndexValue) > EPS_INDEX) {
        issues.push({
          code: "INITIAL_INDEX_MISMATCH",
          message: `Indice initial ${input.initialIndexValue} ≠ valeur INSEE ${input.indexType} T${initial.quarter} ${initial.year} (${official.value})`,
        });
      }
    }
  }

  // ── Chaîne des loyers (révisions + avenants) ──
  const timeline = buildRentTimeline(input);
  issues.push(...checkRentChain(input, timeline));

  // ── Indice de la dernière révision ──
  const lastRevisionIdx = timeline.map((e) => e.kind).lastIndexOf("REVISION");
  const lastRevision = lastRevisionIdx >= 0 ? timeline[lastRevisionIdx].revision : undefined;
  const amendmentAfterLastRevision = lastRevisionIdx >= 0 && timeline.slice(lastRevisionIdx + 1).some((e) => e.kind === "AVENANT");
  if (
    !isFixed &&
    lastRevision &&
    !amendmentAfterLastRevision &&
    input.baseIndexValue != null &&
    Math.abs(lastRevision.newIndexValue - input.baseIndexValue) > EPS_INDEX
  ) {
    issues.push({
      code: "LAST_INDEX_MISMATCH",
      message: `Indice de base ${input.baseIndexValue} ≠ indice de la dernière révision (${lastRevision.newIndexValue})`,
    });
  }

  // ── Doublons ──
  const validated = timeline.filter((e) => e.kind === "REVISION").map((e) => e.revision as IntegrityRevision);
  const freq = input.revisionFrequency && input.revisionFrequency > 0 ? input.revisionFrequency : 12;
  const minGapMs = (freq - 2) * 30 * DAY_MS;
  for (let i = 1; i < validated.length; i++) {
    const prev = validated[i - 1];
    const cur = validated[i];
    const sameSchedule =
      prev.scheduledDate && cur.scheduledDate && prev.scheduledDate.getTime() === cur.scheduledDate.getTime();
    if (!sameSchedule && cur.effectiveDate.getTime() - prev.effectiveDate.getTime() < minGapMs) {
      issues.push({
        code: "DUPLICATE_REVISION",
        message: `Révisions rapprochées le ${fmtDate(prev.effectiveDate)} et le ${fmtDate(cur.effectiveDate)}`,
      });
    }
  }

  // ── Indice utilisé avant sa parution ──
  if (!isFixed) {
    for (const r of validated) {
      const ref = revisionReference(r);
      if (!ref) continue;
      const row = findIndex(ref.quarter, ref.year);
      const released = row?.releasedAt
        ? isIndexReleasedAt({ indexType: input.indexType, quarter: ref.quarter, year: ref.year, releasedAt: row.releasedAt }, r.effectiveDate)
        : getApplicableIndexYear(input.indexType, ref.quarter, r.effectiveDate) >= ref.year;
      if (!released) {
        issues.push({
          code: "INDEX_NOT_PUBLISHED",
          message: `Révision du ${fmtDate(r.effectiveDate)} utilise T${ref.quarter} ${ref.year}, non publié à cette date`,
        });
      }
    }
  }

  return issues;
}

// ── Mémorisation dans Lease.lastRevisionCheckError ─────────────────────────

/** Préfixe de la ligne du contrôle de cohérence dans `lastRevisionCheckError`. */
export const INTEGRITY_PREFIX = "INTEGRITY:";

export interface ParsedRevisionCheck {
  /** Motif du dernier contrôle de révision (ligne du cron de détection) */
  checkError: string | null;
  /** Code du motif (« INDEX_NOT_PUBLISHED », « ERROR »…) si présent */
  checkErrorCode: string | null;
  /** Anomalies de cohérence mémorisées par le cron */
  integrityMessages: string[];
}

/** Sépare le motif de blocage et les anomalies de cohérence mémorisés sur le bail. */
export function parseRevisionCheckError(value: string | null | undefined): ParsedRevisionCheck {
  const lines = (value ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const integrityLine = lines.find((l) => l.startsWith(INTEGRITY_PREFIX));
  const other = lines.filter((l) => !l.startsWith(INTEGRITY_PREFIX)).join("\n") || null;
  const code = other?.match(/^([A-Z_]+):/)?.[1] ?? null;
  const integrityMessages = integrityLine
    ? integrityLine
        .slice(INTEGRITY_PREFIX.length)
        .split(" ; ")
        .map((m) => m.trim())
        .filter(Boolean)
    : [];
  return { checkError: other, checkErrorCode: code, integrityMessages };
}

/**
 * Remplace la ligne « INTEGRITY: … » de `lastRevisionCheckError` par le
 * résultat du contrôle (supprimée s'il n'y a pas d'anomalie). Idempotent.
 */
export function mergeIntegrityIntoCheckError(
  existing: string | null | undefined,
  issues: Array<{ message: string }>,
): string | null {
  const { checkError } = parseRevisionCheckError(existing);
  const lines: string[] = [];
  if (checkError) lines.push(checkError);
  if (issues.length > 0) {
    lines.push(`${INTEGRITY_PREFIX} ${issues.map((i) => i.message.replace(/\s*\n\s*/g, " ").replace(/ ; /g, ", ")).join(" ; ")}`);
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

export function checkRentChain(
  input: Pick<LeaseIntegrityInput, "currentRentHT" | "rentSteps" | "revisions" | "amendments">,
  timeline = buildRentTimeline(input),
): LeaseIntegrityIssue[] {
  const issues: LeaseIntegrityIssue[] = [];
  const used = new Set<string>();
  for (const event of timeline) {
    const r = event.revision;
    if (!r) continue;
    const keys: string[] = [];
    if (r.scheduledDate) keys.push("échéance " + toParisDayKey(r.scheduledDate));
    if (r.indexType && r.indexType !== "POURCENTAGE_FIXE" && r.referenceYear && r.referenceQuarter) {
      keys.push(r.indexType + " T" + r.referenceQuarter + " " + r.referenceYear);
    }
    const duplicate = keys.find(k => used.has(k));
    if (duplicate) issues.push({code: "DUPLICATE_REVISION", message: "Révision déjà appliquée pour " + duplicate});
    for (const key of keys) used.add(key);
  }
  const last = timeline[timeline.length - 1];
  if (last && Math.abs(last.newRentHT - input.currentRentHT) > EPS_RENT) {
    // Un palier de loyer postérieur au dernier événement explique l'écart.
    const explainedByStep = (input.rentSteps ?? []).some(
      (s) => s.startDate.getTime() >= last.date.getTime() && Math.abs(s.rentHT - input.currentRentHT) <= EPS_RENT,
    );
    if (!explainedByStep) {
      issues.push({
        code: "RENT_MISMATCH",
        message: `Loyer actuel ${fmtRent(input.currentRentHT)} ≠ ${last.kind === "AVENANT" ? "dernier avenant" : "dernière révision"} (${last.label} : ${fmtRent(last.newRentHT)})`,
      });
    }
  }
  for (let i = 1; i < timeline.length; i++) {
    const prev = timeline[i - 1];
    const cur = timeline[i];
    if (cur.previousRentHT != null && Math.abs(cur.previousRentHT - prev.newRentHT) > EPS_RENT) {
      issues.push({
        code: "CHAIN_BROKEN",
        message: `${cur.label} part de ${fmtRent(cur.previousRentHT)} au lieu de ${fmtRent(prev.newRentHT)} (${prev.label})`,
      });
    }
  }

  return issues;
}
