import { PDFDocument } from "pdf-lib";
import { generateReport } from "./index";
import { isPdfCompatibleReportType } from "./format-support";
import { reportError } from "@/lib/non-blocking-log";
import type { ReportResult } from "./types";
import { addMonthsClamped, startOfMonth } from "@/lib/date-months";
import { getParisDateParts } from "@/lib/paris-date";

/** Rapport consolidé : sections réellement incluses et sections en échec (A71, 17/12/2026). */
export type ConsolidatedReportResult = ReportResult & {
  /** Types de rapports dont les pages figurent dans le PDF. */
  includedTypes: string[];
  /** Types de rapports dont la génération a échoué (absents du PDF). */
  failedTypes: string[];
  /** Sections générées mais vides (`ReportResult.isEmpty`, décision du 17/12/2026). */
  emptyTypes: string[];
  /**
   * Rapport vide : toutes les sections générées sont vides ET aucune n'a échoué (une
   * section en échec pourrait porter des informations — le rapport part alors).
   */
  isEmpty: boolean;
};

/** Labels pour les types de rapports */
const REPORT_LABELS: Record<string, string> = {
  SITUATION_LOCATIVE: "Situation locative",
  COMPTE_RENDU_GESTION: "Compte-rendu de gestion",
  RENTABILITE_LOT: "Rentabilité par lot",
  ETAT_IMPAYES: "État des impayés",
  RECAP_CHARGES_LOCATAIRE: "Récapitulatif charges locataire",
  SUIVI_TRAVAUX: "Suivi des travaux",
  BALANCE_AGEE: "Balance âgée & impayés",
  SUIVI_MENSUEL: "Suivi mensuel",
  VACANCE_LOCATIVE: "Vacance locative",
};

export function getReportLabel(type: string): string {
  return REPORT_LABELS[type] ?? type;
}

/** Labels pour les fréquences */
const FREQUENCY_LABELS: Record<string, string> = {
  MENSUEL: "Mensuel",
  TRIMESTRIEL: "Trimestriel",
  SEMESTRIEL: "Semestriel",
  ANNUEL: "Annuel",
};

export function getFrequencyLabel(frequency: string): string {
  return FREQUENCY_LABELS[frequency] ?? frequency;
}

/**
 * Génère un rapport consolidé en fusionnant plusieurs rapports PDF en un seul document.
 * Les rapports XLSX sont ignorés (seuls les PDF sont fusionnables).
 * A563 (16/12/2026) : `periodLabel` (période de l'échéance, ex. « 2026-12 ») nomme le
 * fichier ; sans lui, la date du jour. Une reprise de la même échéance garde ainsi le
 * même nom de fichier, quelle que soit la date du passage.
 */
export async function generateConsolidatedReport(
  societyId: string,
  reportTypes: string[],
  year?: number,
  options?: { periodLabel?: string }
): Promise<ConsolidatedReportResult> {
  const mergedPdf = await PDFDocument.create();
  const includedTypes: string[] = [];
  const failedTypes: string[] = [];
  const emptyTypes: string[] = [];

  for (const type of reportTypes) {
    if (!isPdfCompatibleReportType(type)) {
      continue;
    }

    try {
      const result = await generateReport({
        societyId,
        type,
        year,
        format: "pdf",
      });

      // Fusionner les pages du rapport dans le document consolidé
      const sourcePdf = await PDFDocument.load(result.buffer);
      const pages = await mergedPdf.copyPages(sourcePdf, sourcePdf.getPageIndices());
      for (const page of pages) {
        mergedPdf.addPage(page);
      }
      includedTypes.push(type);
      if (result.isEmpty === true) emptyTypes.push(type);
    } catch (error) {
      // Continue avec les autres rapports ; la section en échec est signalée dans le courriel.
      failedTypes.push(type);
      reportError("reports/consolidated.section-failed", error, { societyId, type, year });
    }
  }

  if (includedTypes.length === 0 || mergedPdf.getPageCount() === 0) {
    throw new Error(
      failedTypes.length > 0
        ? `Aucune section du rapport n'a pu être générée (${failedTypes.map(getReportLabel).join(", ")})`
        : "Aucun rapport n'a pu être généré"
    );
  }

  const ds = options?.periodLabel ?? new Date().toISOString().slice(0, 10);
  const buffer = Buffer.from(await mergedPdf.save());

  return {
    buffer,
    filename: `rapport-consolide-${ds}.pdf`,
    contentType: "application/pdf",
    includedTypes,
    failedTypes,
    emptyTypes,
    isEmpty: failedTypes.length === 0 && includedTypes.length > 0 && emptyTypes.length === includedTypes.length,
  };
}

/** Nombre de mois jusqu'au prochain début de période, depuis le mois `month` (0-11). */
function monthsToNextPeriod(frequency: string, month: number): number {
  switch (frequency) {
    case "TRIMESTRIEL":
      return 3 - (month % 3); // prochain début de trimestre (jan, avr, jul, oct)
    case "SEMESTRIEL":
      return 6 - (month % 6); // prochain début de semestre (jan, jul)
    case "ANNUEL":
      return 12 - month; // 1er janvier suivant
    case "MENSUEL":
    default:
      return 1;
  }
}

/**
 * Calcule la prochaine date d'exécution selon la fréquence : 1er jour de la période suivante, 8 h.
 * A72 (17/12/2026) : calcul depuis le 1er du mois avec un ajout de mois borné
 * (`addMonthsClamped`) — `setMonth(+1)` sur un 31/01 débordait au 03/03 puis donnait le 01/03.
 */
export function computeNextRunAt(frequency: string, fromDate?: Date): Date {
  const now = fromDate ?? new Date();
  const next = addMonthsClamped(startOfMonth(now), monthsToNextPeriod(frequency, now.getMonth()));
  // Envoi à 8h00 (heure du serveur, UTC en production)
  next.setHours(8, 0, 0, 0);
  return next;
}

/** Mois écoulés depuis le début de la période en cours (mois `month`, 0-11). */
function monthsSincePeriodStart(frequency: string, month: number): number {
  switch (frequency) {
    case "TRIMESTRIEL":
      return month % 3;
    case "SEMESTRIEL":
      return month % 6;
    case "ANNUEL":
      return month;
    case "MENSUEL":
    default:
      return 0;
  }
}

/**
 * Échéance de la période en cours : 1er jour de la période, 8 h UTC (heure du passage de
 * la tâche en production). Relecture R17 (17/12/2026) : période lue en heure de PARIS
 * (`getParisDateParts`, comme `reportSchedulePeriodKey`) — le 30/11 à 23 h 30 UTC est déjà
 * décembre à Paris ; avant, le calcul en heure du serveur rendait l'échéance du 01/11.
 */
export function currentPeriodRunAt(frequency: string, fromDate?: Date): Date {
  const { year, month } = getParisDateParts(fromDate ?? new Date());
  const startMonthIndex = month - 1 - monthsSincePeriodStart(frequency, month - 1);
  return new Date(Date.UTC(year, startMonthIndex, 1, 8, 0, 0, 0));
}

/**
 * Échéance suivante après le traitement de l'échéance `dueDate` (envoi, rapport vide,
 * rejets seuls). Relecture R17, décision de l'utilisateur du 17/12/2026 « Les deux
 * périodes » : la période qui suit celle de l'échéance traitée, mais jamais avant la
 * période en cours (`currentPeriodRunAt(now)`). Un rattrapage envoyé à la période
 * suivante (mensuel réactivé le 31/12 à 15 h : décembre envoyé le 01/01) laisse
 * l'échéance de la période en cours DUE — janvier part au passage suivant au lieu d'être
 * perdu ; aucune période n'est envoyée deux fois (clés de période et preuves d'envoi).
 * Échéance très ancienne : les périodes intermédiaires sont sautées.
 */
export function nextRunAfterSend(frequency: string, dueDate: Date, now: Date = new Date()): Date {
  const afterDue = computeNextRunAt(frequency, dueDate);
  const current = currentPeriodRunAt(frequency, now);
  return afterDue.getTime() >= current.getTime() ? afterDue : current;
}

/**
 * Échéance à écrire quand une planification en pause est réactivée — décision de
 * l'utilisateur du 17/12/2026 « Rattraper la période » :
 * - échéance encore à venir, ou échéance manquée de la PÉRIODE EN COURS (même clé
 *   `reportSchedulePeriodKey`) : gardée (`null`) — le rapport part au passage suivant
 *   (pause le 30/11, réactivation le 01/12 à 9 h : rapport de décembre envoyé) ;
 * - échéance d'une période ANTÉRIEURE : périodes antérieures sautées, échéance de la
 *   période en cours (`currentPeriodRunAt`), rattrapée au passage suivant — jamais
 *   l'exercice d'une ancienne échéance (relecture A563).
 * Pas de double envoi : la tâche réserve l'échéance atomiquement (A362) et les preuves
 * d'envoi de la période écartent les destinataires déjà servis.
 */
export function reactivationRunAt(frequency: string, storedNextRunAt: Date, now: Date = new Date()): Date | null {
  if (storedNextRunAt.getTime() > now.getTime()) return null;
  if (reportSchedulePeriodKey(frequency, storedNextRunAt) === reportSchedulePeriodKey(frequency, now)) return null;
  return currentPeriodRunAt(frequency, now);
}

/** Type d'entité des preuves d'envoi des rapports programmés (suivi par destinataire, A362). */
export { REPORT_SCHEDULE_PROOF_ENTITY } from "@/lib/report-delivery-proofs";

/**
 * Clé stable de la période d'envoi d'une planification (A362, 16/12/2026) :
 * mois, trimestre, semestre ou année civile de Paris de la date d'exécution.
 * Une reprise dans la même période retrouve les destinataires déjà servis.
 */
export function reportSchedulePeriodKey(frequency: string, runDate: Date): string {
  const { year, month } = getParisDateParts(runDate);
  switch (frequency) {
    case "TRIMESTRIEL":
      return `T:${year}-T${Math.ceil(month / 3)}`;
    case "SEMESTRIEL":
      return `S:${year}-S${month <= 6 ? 1 : 2}`;
    case "ANNUEL":
      return `A:${year}`;
    case "MENSUEL":
    default:
      return `M:${year}-${String(month).padStart(2, "0")}`;
  }
}

/**
 * Libellé de période d'une clé `reportSchedulePeriodKey` (« M:2026-12 » → « 2026-12 »,
 * « T:2026-T4 » → « 2026-T4 », « A:2026 » → « 2026 ») : nom du fichier consolidé (A563).
 */
export function reportPeriodLabel(periodKey: string): string {
  const index = periodKey.indexOf(":");
  return index >= 0 ? periodKey.slice(index + 1) : periodKey;
}

/**
 * Libellé du fichier consolidé d'une échéance (relecture A563, 17/12/2026) : la période
 * pour un rapport mensuel, trimestriel ou semestriel (« 2026-12 », « 2026-T4 »,
 * « 2026-S2 ») ; pour un rapport ANNUEL, l'exercice couvert (« 2026 » pour l'échéance
 * du 01/01/2027, et non la clé « A:2027 »).
 */
export function reportScheduleFileLabel(frequency: string, dueDate: Date): string {
  if (frequency === "ANNUEL") return String(computeReportYear(frequency, dueDate));
  return reportPeriodLabel(reportSchedulePeriodKey(frequency, dueDate));
}

/**
 * Détermine l'exercice du rapport selon la fréquence et la date de l'ÉCHÉANCE.
 * Pour les rapports mensuels, trimestriels et semestriels, c'est l'année de l'échéance.
 * Pour les annuels, c'est l'année précédente (bilan de l'exercice écoulé).
 * A563 (16/12/2026) : la tâche passe l'échéance lue (`schedule.nextRunAt`), jamais la
 * date du passage — une reprise tardive de l'échéance de décembre 2026, faite en 2027,
 * envoyait « Exercice 2027 » aux destinataires restants alors que les premiers avaient
 * reçu « Exercice 2026 ». Année civile de Paris, comme la clé de période.
 */
export function computeReportYear(frequency: string, fromDate?: Date): number {
  const { year } = getParisDateParts(fromDate ?? new Date());
  if (frequency === "ANNUEL") {
    return year - 1;
  }
  return year;
}
