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
 */
export async function generateConsolidatedReport(
  societyId: string,
  reportTypes: string[],
  year?: number
): Promise<ConsolidatedReportResult> {
  const mergedPdf = await PDFDocument.create();
  const includedTypes: string[] = [];
  const failedTypes: string[] = [];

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

  const ds = new Date().toISOString().slice(0, 10);
  const buffer = Buffer.from(await mergedPdf.save());

  return {
    buffer,
    filename: `rapport-consolide-${ds}.pdf`,
    contentType: "application/pdf",
    includedTypes,
    failedTypes,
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
 * Détermine l'année du rapport à générer selon la fréquence et la date d'exécution.
 * Pour les rapports mensuels/trimestriels, c'est l'année en cours.
 * Pour les annuels, c'est l'année précédente (bilan de l'exercice écoulé).
 */
export function computeReportYear(frequency: string, fromDate?: Date): number {
  const runDate = fromDate ?? new Date();
  if (frequency === "ANNUEL") {
    return runDate.getFullYear() - 1;
  }
  return runDate.getFullYear();
}
