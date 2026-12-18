/**
 * Contenu du courrier de révision de loyer (M8) — module PUR, partagé par le
 * PDF (src/lib/revision-letter-pdf.tsx) et l'email de notification
 * (sendRevisionNotificationEmail, src/lib/email.ts).
 *
 * La base légale dépend du régime d'indexation du bail :
 *  - LOI_1989 : art. 17-1 de la loi n° 89-462 du 6 juillet 1989 ;
 *  - ECHELLE_MOBILE : clause d'indexation du bail (+ L. 145-39 si le loyer
 *    indexé dépasse de plus de 25 % le loyer de la dernière fixation) ;
 *  - REVISION_TRIENNALE : art. L. 145-37 et L. 145-38 du Code de commerce,
 *    demande par LRAR ou acte de commissaire de justice ;
 *  - CONTRACTUEL : clause de révision du bail.
 */

import type { IndexationRegime } from "@/generated/prisma/client";
import {
  computeValidatedEffectiveDate,
  exceedsL145_39Threshold,
  formatIndexQuarter,
  startOfDay,
} from "@/lib/rent-revision-proposal";

export const REGIME_LABELS: Record<IndexationRegime, string> = {
  LOI_1989: "Bail d'habitation (loi du 6 juillet 1989)",
  ECHELLE_MOBILE: "Clause d'échelle mobile",
  REVISION_TRIENNALE: "Révision triennale légale",
  CONTRACTUEL: "Indexation contractuelle",
};

export interface RevisionLetterParty {
  name: string;
  addressLines: string[];
}

export interface RevisionLetterData {
  /** Date du courrier */
  letterDate: Date;
  society: RevisionLetterParty & {
    email?: string | null;
    phone?: string | null;
    siret?: string | null;
    signatoryName?: string | null;
    /** Logo de la société (data URL PNG/JPEG), en tête du courrier */
    logoDataUrl?: string | null;
  };
  tenant: RevisionLetterParty;
  /** Bien loué, ex. "Résidence Les Pins — Lot A1" */
  propertyLabel: string;
  propertyAddress: string | null;
  regime: IndexationRegime;
  leaseStartDate: Date;
  indexType: string;
  /** Taux du bail à taux fixe, appliqué à chaque échéance de révision */
  fixedRatePct: number | null;
  /** Fréquence de révision effective du bail, en mois (null si inconnue) */
  revisionFrequencyMonths?: number | null;
  /** Mode du taux fixe du bail (A194) : « à chaque révision » (défaut) ou « par année écoulée ». */
  fixedRateMode?: "PAR_REVISION" | "PAR_AN" | null;
  base: { value: number; quarter: string | null } | null;
  reference: { value: number; quarter: string | null } | null;
  previousRentHT: number;
  newRentHT: number;
  /** Date d'effet retenue dans le courrier */
  effectiveDate: Date;
  /** Échéance contractuelle couverte */
  scheduledDate: Date | null;
  formula: string | null;
  /** Loyer de la dernière fixation (L. 145-39) */
  lastFixationRentHT: number | null;
  /** Révision encore en attente de validation (le courrier vaut demande) */
  isProposal: boolean;
  /**
   * Révision triennale AVANT la demande formelle (décision « Formule sans date » du
   * 16/12/2026) : courrier d'information, sans date d'effet chiffrée. La version remise par
   * lettre recommandée ou par acte, qui vaut demande, garde le titre « Demande » et sa date.
   */
  triennialInformation?: boolean;
  /**
   * Habitation : révision validée dont l'effet est passé sans demande enregistrée
   * (décision B « Nouvelle demande datée » du 17/12/2026). Le courrier vaut demande, datée
   * du jour du courrier, et la révision prend effet à cette date (`effectiveDate` = jour du
   * courrier) : aucune date passée ni régularisation annoncée (art. 17-1, I de la loi du
   * 6 juillet 1989).
   */
  datedDemand?: boolean;
  /**
   * Triennale, version « Demande » produite à la date d'effet ou après, sans demande
   * enregistrée : l'effet est la date de la demande, encore inconnue (relecture R14,
   * art. L. 145-38 et R. 145-20 du Code de commerce) — jamais une date antérieure.
   */
  effectOnDemandDate?: boolean;
}

/** Titre et phrase d'effet du courrier triennal d'information (décision du 16/12/2026). */
export const TRIENNIAL_INFORMATION_TITLE = "Information de révision triennale";
export const TRIENNIAL_INFORMATION_EFFECT =
  "Le nouveau loyer sera dû à compter de la demande formée par lettre recommandée avec demande d'avis de réception ou par acte extrajudiciaire (art. R. 145-20 du Code de commerce).";
export const TRIENNIAL_INFORMATION_EFFECT_ROW = "À compter de la demande formelle";

export const DATED_DEMAND_TITLE = "Demande de révision de votre loyer";

/** Habitation, nouvelle demande datée (décision B du 17/12/2026) : effet à la date de la présente demande. */
export function datedDemandEffectRow(effectiveDate: Date): string {
  return `${fmtDateFr(effectiveDate)} (date de la présente demande)`;
}
export function datedDemandEffectSentence(effectiveDate: Date): string {
  return `En application de l'article 17-1, I de la loi du 6 juillet 1989, la révision prend effet à compter de la présente demande, soit le ${fmtDateFr(effectiveDate)}. Le nouveau loyer sera repris sur les appels de loyer correspondants.`;
}

/** Triennale, demande produite à la date d'effet ou après (relecture R14). */
export const TRIENNIAL_DEMAND_EFFECT_ROW =
  "À compter de la date de la demande (date de l'acte ou de la réception de la lettre recommandée)";
export const TRIENNIAL_DEMAND_EFFECT =
  "Le loyer révisé sera dû à compter de la date de la demande (date de l'acte ou de la réception de la lettre recommandée), en application de l'article L. 145-38 du Code de commerce.";

/** Ligne « Date d'effet » et phrase d'effet du courrier, selon sa situation (source unique PDF et courriel). */
export function revisionLetterEffect(data: RevisionLetterData): { row: string; sentence: string } {
  if (data.regime === "REVISION_TRIENNALE" && data.triennialInformation) {
    return { row: TRIENNIAL_INFORMATION_EFFECT_ROW, sentence: TRIENNIAL_INFORMATION_EFFECT };
  }
  if (data.regime === "REVISION_TRIENNALE" && data.effectOnDemandDate) {
    return { row: TRIENNIAL_DEMAND_EFFECT_ROW, sentence: TRIENNIAL_DEMAND_EFFECT };
  }
  if (data.regime === "LOI_1989" && data.datedDemand) {
    return { row: datedDemandEffectRow(data.effectiveDate), sentence: datedDemandEffectSentence(data.effectiveDate) };
  }
  return { row: fmtDateFr(data.effectiveDate), sentence: revisionEffectSentence(data.effectiveDate, data.letterDate) };
}

export interface RevisionLetterContent {
  title: string;
  subject: string;
  greeting: string;
  intro: string;
  /** Lignes du tableau récapitulatif */
  rows: Array<{ label: string; value: string; bold?: boolean }>;
  effectSentence: string;
  legalBasis: string[];
  /** Mention sur le mode d'envoi requis (triennale : LRAR / acte) */
  deliveryNotice: string | null;
  closing: string;
  variationPct: number;
  l145_39Alert: boolean;
}

const sanitizeSpaces = (str: string) => str.replace(/[\u00A0\u2000-\u200B\u2028\u2029\u202F\u205F\u3000]/g, " ");
export const fmtEuro = (v: number) =>
  sanitizeSpaces(new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(v));
export const fmtDateFr = (d: Date) =>
  d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
const fmtPctSigned = (pct: number) => `${pct >= 0 ? "+" : ""}${pct.toFixed(2).replace(".", ",")} %`;

/** Trimestre structuré → "T3 2025" (null si inconnu). */
export function quarterLabel(quarter: number | null | undefined, year: number | null | undefined): string | null {
  return quarter && year ? formatIndexQuarter(quarter, year) : null;
}

/**
 * Libellé de l'indice ("IRL", "taux fixe de 2 % à chaque révision").
 *
 * Taux fixe : le moteur applique le taux une fois par échéance de révision
 * (`indexation-tracking.ts`), quelle que soit la fréquence — d'où « à chaque
 * révision », jamais « par an » d'office (faux pour une révision triennale).
 * La fréquence effective est indiquée quand elle est connue. Mode `PAR_AN` du
 * bail (`Lease.fixedRateMode`, A194) : « par année écoulée », taux capitalisé
 * sur la durée entre deux révisions (`fixedRateFactor`).
 */
export function indexLabel(
  indexType: string,
  fixedRatePct: number | null,
  revisionFrequencyMonths?: number | null,
  fixedRateMode?: "PAR_REVISION" | "PAR_AN" | null,
): string {
  if (indexType === "POURCENTAGE_FIXE") {
    if (fixedRatePct == null) return "Taux fixe contractuel";
    const mode = fixedRateMode === "PAR_AN" ? "par année écoulée (capitalisé)" : "à chaque révision";
    const rate = `Taux fixe contractuel de ${String(fixedRatePct).replace(".", ",")} % ${mode}`;
    if (!revisionFrequencyMonths || revisionFrequencyMonths <= 0) return rate;
    return revisionFrequencyMonths === 12
      ? `${rate} (révision annuelle)`
      : `${rate} (révision tous les ${revisionFrequencyMonths} mois)`;
  }
  const names: Record<string, string> = {
    IRL: "Indice de référence des loyers (IRL)",
    ILC: "Indice des loyers commerciaux (ILC)",
    ILAT: "Indice des loyers des activités tertiaires (ILAT)",
    ICC: "Indice du coût de la construction (ICC)",
  };
  return names[indexType] ?? `Indice ${indexType}`;
}

/** L. 145-39 : loyer indexé > +25 % du loyer de la dernière fixation (échelle mobile). */
export function isL145_39Exceeded(regime: IndexationRegime, newRentHT: number, lastFixationRentHT: number | null): boolean {
  // Règle unique du seuil, en centimes (A443), partagée avec le moteur et le simulateur.
  return regime === "ECHELLE_MOBILE" && exceedsL145_39Threshold(newRentHT, lastFixationRentHT);
}

/**
 * Date d'effet à annoncer. Révision validée : sa date d'effet. Proposition
 * en habitation / triennale : le courrier vaut demande, l'effet ne peut pas
 * précéder sa date (même règle que computeValidatedEffectiveDate).
 */
export function resolveLetterEffectiveDate(input: {
  regime: IndexationRegime;
  status: string;
  scheduledDate: Date | null;
  effectiveDate: Date;
  notifiedAt: Date | null;
  letterDate: Date;
}): Date {
  if (input.status !== "PROPOSEE") return input.effectiveDate;
  const demand = input.notifiedAt ?? input.letterDate;
  return computeValidatedEffectiveDate({
    regime: input.regime,
    scheduledDate: input.scheduledDate,
    proposedEffectiveDate: input.effectiveDate,
    notifiedAt: demand,
    validationDate: demand,
  });
}

/** Phrase sur l'application du nouveau loyer, selon que l'effet est passé ou non. */
export function revisionEffectSentence(effectiveDate: Date, now: Date): string {
  const effect = startOfDay(effectiveDate).getTime();
  const today = startOfDay(now).getTime();
  const date = fmtDateFr(effectiveDate);
  if (effect < today) {
    return `Ce nouveau loyer est applicable depuis le ${date}. Les appels de loyer déjà émis pour la période postérieure à cette date feront l'objet d'une régularisation, qui vous sera adressée séparément.`;
  }
  if (effect === today) {
    return `Ce nouveau loyer est applicable à compter d'aujourd'hui, ${date}, et sera repris sur les appels de loyer correspondants.`;
  }
  return `Ce nouveau loyer sera applicable à compter du ${date} et sera repris sur les appels de loyer correspondants.`;
}

/** Base légale du courrier selon le régime. */
export function revisionLegalBasis(regime: IndexationRegime, opts: { indexType: string; l145_39Alert: boolean }): string[] {
  switch (regime) {
    case "LOI_1989":
      return [
        "Article 17-1 de la loi n° 89-462 du 6 juillet 1989 : le loyer peut être révisé une fois par an, à la date convenue au bail, dans la limite de la variation annuelle de l'indice de référence des loyers (IRL) publié par l'INSEE.",
        "La révision prend effet à compter de sa demande, sans effet rétroactif ; à défaut de demande dans l'année suivant sa date de prise d'effet, le bailleur est réputé y avoir renoncé pour cette année.",
      ];
    case "ECHELLE_MOBILE": {
      const lines = [
        `Clause d'indexation (échelle mobile) stipulée à votre bail : le loyer est indexé de plein droit à chaque échéance selon la variation de l'indice ${opts.indexType === "POURCENTAGE_FIXE" ? "contractuel" : opts.indexType} retenu au contrat.`,
      ];
      if (opts.l145_39Alert) {
        lines.push(
          "Article L. 145-39 du Code de commerce : le loyer ainsi indexé dépasse de plus de 25 % le loyer fixé contractuellement ou par décision judiciaire ; chacune des parties peut demander la révision du loyer, dans les conditions prévues par cet article.",
        );
      }
      return lines;
    }
    case "REVISION_TRIENNALE":
      // Textes vérifiés sur Légifrance le 17/12/2026 (relecture R14) : L. 145-37 (révision à la
      // demande de l'une ou l'autre partie, sous les réserves des art. L. 145-38 et L. 145-39) ;
      // L. 145-38 (délai de trois ans, effet à la date de la demande, plafond de l'indice sauf
      // modification matérielle des facteurs locaux de commercialité de plus de 10 %).
      return [
        "Article L. 145-37 du Code de commerce : le loyer peut être révisé à la demande de l'une ou de l'autre des parties, sous les réserves prévues aux articles L. 145-38 et L. 145-39.",
        "Article L. 145-38 du Code de commerce : la demande ne peut être formée que trois ans au moins après la date d'entrée en jouissance du locataire ou après le point de départ du bail renouvelé, puis tous les trois ans à compter du jour où le nouveau prix est applicable ; la révision prend effet à compter de la date de la demande.",
        "Sauf preuve d'une modification matérielle des facteurs locaux de commercialité ayant entraîné par elle-même une variation de plus de 10 % de la valeur locative, la majoration ou la diminution ne peut excéder la variation de l'indice trimestriel (ILC ou ILAT) intervenue depuis la dernière fixation amiable ou judiciaire du loyer (art. L. 145-38).",
      ];
    case "CONTRACTUEL":
    default:
      return ["Clause de révision du loyer stipulée à votre bail."];
  }
}

/** Construit le texte du courrier (PDF et email). */
export function buildRevisionLetterContent(data: RevisionLetterData): RevisionLetterContent {
  const variationPct = data.previousRentHT > 0 ? ((data.newRentHT - data.previousRentHT) / data.previousRentHT) * 100 : 0;
  const l145_39Alert = isL145_39Exceeded(data.regime, data.newRentHT, data.lastFixationRentHT);
  const isTriennial = data.regime === "REVISION_TRIENNALE";
  const isInformation = isTriennial && data.triennialInformation === true;
  const isFixed = data.indexType === "POURCENTAGE_FIXE";
  const effect = revisionLetterEffect(data);

  const title = isInformation
    ? TRIENNIAL_INFORMATION_TITLE
    : isTriennial
      ? "Demande de révision triennale du loyer"
      : data.regime === "LOI_1989" && data.datedDemand
        ? DATED_DEMAND_TITLE
        : "Révision de votre loyer";
  const subject = `${title} — ${data.propertyLabel}`;

  const intro = isInformation
    ? `Nous vous informons de la révision du loyer que nous entendons demander pour le local situé ${data.propertyLabel}, en application des articles L. 145-37 et L. 145-38 du Code de commerce.`
    : isTriennial
    ? `Par la présente, nous vous notifions notre demande de révision du loyer du bail portant sur le local situé ${data.propertyLabel}, en application des articles L. 145-37 et L. 145-38 du Code de commerce.`
    : data.regime === "LOI_1989" && data.datedDemand
      ? `Par la présente, nous vous demandons la révision annuelle du loyer du logement situé ${data.propertyLabel}${data.scheduledDate ? `, prévue par votre bail à l'échéance du ${fmtDateFr(data.scheduledDate)}` : ""}, en application de votre bail et de l'article 17-1 de la loi du 6 juillet 1989.`
    : data.regime === "LOI_1989"
      ? `Conformément à votre bail et à l'article 17-1 de la loi du 6 juillet 1989, nous vous informons de la révision annuelle du loyer du logement situé ${data.propertyLabel}.`
      : `Conformément à la clause d'indexation de votre bail, nous vous informons de la révision du loyer du local situé ${data.propertyLabel}.`;

  const rows: RevisionLetterContent["rows"] = [{ label: "Mode d'indexation", value: indexLabel(data.indexType, data.fixedRatePct, data.revisionFrequencyMonths, data.fixedRateMode) }];
  if (!isFixed) {
    if (data.base) {
      rows.push({
        label: "Indice de base",
        value: `${data.base.value}${data.base.quarter ? ` (${data.base.quarter})` : ""}`,
      });
    }
    if (data.reference) {
      rows.push({
        label: "Nouvel indice",
        value: `${data.reference.value}${data.reference.quarter ? ` (${data.reference.quarter})` : ""}`,
      });
    }
  }
  if (data.scheduledDate) rows.push({ label: "Échéance contractuelle", value: fmtDateFr(data.scheduledDate) });
  rows.push(
    { label: "Date d'effet", value: effect.row },
    { label: "Loyer actuel (HT)", value: fmtEuro(data.previousRentHT) },
    { label: "Nouveau loyer (HT)", value: fmtEuro(data.newRentHT), bold: true },
    {
      label: "Variation",
      value: `${data.newRentHT - data.previousRentHT >= 0 ? "+" : ""}${fmtEuro(data.newRentHT - data.previousRentHT)} (${fmtPctSigned(variationPct)})`,
    },
  );

  const deliveryNotice = isInformation
    ? "Ce courrier vous est adressé à titre d'information : il ne vaut pas demande de révision. La demande sera formée par lettre recommandée avec demande d'avis de réception ou par acte extrajudiciaire (art. R. 145-20 du Code de commerce)."
    : isTriennial
    ? "La demande de révision triennale doit être notifiée par lettre recommandée avec demande d'avis de réception ou par acte de commissaire de justice (art. L. 145-37 et R. 145-20 du Code de commerce). Un envoi par simple courrier électronique ne vaut pas demande."
    : null;

  return {
    title,
    subject,
    greeting: "Madame, Monsieur,",
    intro,
    rows,
    effectSentence: effect.sentence,
    legalBasis: revisionLegalBasis(data.regime, { indexType: data.indexType, l145_39Alert }),
    deliveryNotice,
    closing: "Nous vous prions d'agréer, Madame, Monsieur, l'expression de nos salutations distinguées.",
    variationPct,
    l145_39Alert,
  };
}
