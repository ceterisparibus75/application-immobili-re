/**
 * Service unique de calcul des révisions de loyer — module PUR (aucun accès
 * base, aucune dépendance serveur). Il est la seule source de vérité pour :
 *   - le cron (`detectPendingRevisions`, src/lib/rent-revision-detection.ts),
 *   - la préparation manuelle (`createManualRevision`),
 *   - l'aperçu de la fiche bail (`getLeaseIndexationOverview`),
 *   - et, à terme, /baux/revisions et /baux (aucun calcul côté navigateur).
 *
 * Point d'entrée : `computeRevisionProposal(lease, ctx)`. Les données sont
 * chargées par `loadRevisionProposalContext` (src/lib/rent-revision-loader.ts).
 *
 * Règles métier (établies) :
 *  - révision à la date anniversaire (calendrier contractuel, `scheduledDate`) ;
 *  - indice = trimestre de référence du bail, année publiée à l'échéance
 *    (option M12 : même trimestre N+1 attendu jusqu'à parution) ;
 *  - LOI_1989 : variation annuelle uniquement (pas de cumul des années
 *    manquées, renonciation au-delà d'un an), pas d'effet antérieur à la
 *    demande, gel des logements DPE F/G depuis le 24/08/2022 ;
 *  - ECHELLE_MOBILE / CONTRACTUEL : variation depuis l'indice de base du bail
 *    (cumul des échéances manquées), effet à l'échéance ; taux fixe →
 *    `fixedRateFactor` (règle unique, partagée avec le simulateur) ;
 *  - REVISION_TRIENNALE : tous les 3 ans au moins, effet à la date de la demande ;
 *  - plafonds légaux (bouclier loyers 2022-2024) appliqués au calcul ;
 *  - variation > ±50 % : bloquée (saisie manuelle), jamais plafonnée en silence ;
 *  - clauses particulières du bail : hausse uniquement, plancher et plafond
 *    contractuels de variation par révision, combinés aux plafonds légaux
 *    (le plus restrictif l'emporte) ;
 *  - toutes les dates sont des jours calendaires Europe/Paris (M3, paris-date).
 */

import { FIXED_RATE_MODES, type FixedRateMode } from "@/lib/fixed-rate-mode";
import { getEstimatedReleaseDayKey, isIndexReleasedAt } from "@/lib/insee-release";
import { addParisDays, formatDateFr, getParisDateParts, toParisDay, toParisDayKey } from "@/lib/paris-date";
import { tacitRenewalPeriodMonths } from "@/lib/lease-term";
import type {
  IndexationRegime,
  IndexType,
  LeaseStatus,
  LeaseType,
  RevisionDateBasis,
  RevisionStatus,
} from "@/generated/prisma/client";

// ── Constantes ────────────────────────────────────────────────────────────

/** Types de bail relevant par défaut de la loi du 6 juillet 1989. */
export const LOI_1989_LEASE_TYPES: ReadonlySet<LeaseType> = new Set<LeaseType>([
  "HABITATION",
  "MEUBLE",
  "ETUDIANT",
  "MOBILITE",
  "COLOCATION",
  "ANAH",
  "GLISSANT",
  "MIXTE",
]);

export const COMPARISON_INDEX_MODES = ["PUBLIE_A_ECHEANCE", "MEME_TRIMESTRE_A_PARUTION"] as const;
export type ComparisonIndexMode = (typeof COMPARISON_INDEX_MODES)[number];

/**
 * Gel des loyers des logements classés F ou G (vérifié sur Légifrance le
 * 16/12/2026 ; Légifrance seul fait foi) :
 * - loi n° 89-462 du 6 juillet 1989, art. 17-1, III
 *   (https://www.legifrance.gouv.fr/loda/article_lc/LEGIARTI000043977085) :
 *   « La révision et la majoration de loyer prévues aux I et II du présent
 *   article ne peuvent pas être appliquées dans les logements de la classe F ou
 *   de la classe G […] » ;
 * - même loi, art. 25-9 (https://www.legifrance.gouv.fr/loda/article_lc/LEGIARTI000043977076) :
 *   le III de l'art. 17-1 s'applique à la révision du loyer des meublés
 *   (résidence principale) ;
 * - loi n° 2021-1104 du 22 août 2021, art. 159, IV
 *   (https://www.legifrance.gouv.fr/loda/article_lc/LEGIARTI000043957920) :
 *   applicable aux contrats « conclus, renouvelés ou tacitement reconduits un
 *   an après la publication de la présente loi » (publiée le 24/08/2021 →
 *   24/08/2022) et, en Guadeloupe, Martinique, Guyane, à La Réunion et à
 *   Mayotte, à ceux « conclus, renouvelés ou tacitement reconduits après le
 *   1er juillet 2024 » (→ à partir du 02/07/2024).
 */
export const DPE_FREEZE_START = new Date(2022, 7, 24);
/** Outre-mer (art. 159, IV, 2e phrase) : contrats conclus, renouvelés ou reconduits APRÈS le 01/07/2024. */
export const DPE_FREEZE_START_OVERSEAS = new Date(2024, 6, 2);
export const DPE_FROZEN_CLASSES: ReadonlySet<string> = new Set(["F", "G"]);

/** Refus d'une hausse sur un logement au loyer gelé (formulation du 16/12/2026). */
export const DPE_FREEZE_REFUSAL_MESSAGE =
  "Hausse non applicable : logement classé F ou G (art. 17-1, III, loi du 6 juillet 1989)";

/** Variation maximale acceptée sans saisie manuelle (M1). */
export const MAX_AUTOMATIC_VARIATION = 0.5;

/** Seuil d'alerte L145-39 : +25 % depuis la dernière fixation. */
export const L145_39_THRESHOLD = 0.25;

/**
 * Règle UNIQUE du seuil L145-39 (audit A443), lue par le moteur, le courrier de
 * révision et le simulateur : le loyer dépasse-t-il de plus de 25 % celui de la
 * dernière fixation ? Comparaison en centimes entiers, sans arrondir le seuil :
 * loyer (centimes) × 100 > fixation (centimes) × 125. Fixation 1 000,03 € → seuil
 * exact 1 250,0375 € : 1 250,04 € le dépasse (l'ancien simulateur arrondissait le
 * seuil à 1 250,04 € puis ne déclenchait rien). Sans fixation connue : jamais.
 */
export function exceedsL145_39Threshold(rentHT: number, lastFixationRentHT: number | null | undefined): boolean {
  if (lastFixationRentHT == null || !(lastFixationRentHT > 0) || !Number.isFinite(rentHT)) return false;
  const rentCents = Math.round(Number((rentHT * 100).toFixed(6)));
  const fixationCents = Math.round(Number((lastFixationRentHT * 100).toFixed(6)));
  return rentCents * 100 > fixationCents * Math.round((1 + L145_39_THRESHOLD) * 100);
}

/** Données du bail lues par la règle du gel DPE. */
export interface DpeFreezeInput {
  regime: IndexationRegime;
  leaseType: LeaseType | string;
  dpeClass: string | null | undefined;
  /** Prise d'effet du bail (tient lieu de date de conclusion : aucune date de signature n'est enregistrée). */
  startDate: Date;
  /** Fin de la période contractuelle en cours (renouvellements compris) ; absente → contrat non déterminable. */
  endDate?: Date | null;
  durationMonths?: number | null;
  /** Dates d'effet des renouvellements (avenants RENOUVELLEMENT). */
  renewalDates?: Date[] | null;
  /** Code postal de l'immeuble (département d'outre-mer ou non). */
  postalCode?: string | null;
  /**
   * Bailleur personne physique ou défini à l'article 13 (`Society.naturalPersonLessor`) :
   * durée de la reconduction tacite d'un bail vide, 3 ou 6 ans (art. 10). Inconnu alors
   * que la durée en dépend → reconduction non calculable (voir ci-dessous).
   */
  naturalPersonLessor?: boolean | null;
  /**
   * Colocation, sous-location : logement meublé (`Lease.isFurnished`, décision du
   * 16/12/2026) ; inconnu → règle antérieure (durée du bail, au moins un an), comme
   * le terme du bail (`lease-term.ts`).
   */
  isFurnished?: boolean | null;
}

/** Guadeloupe (971), Martinique (972), Guyane (973), La Réunion (974), Mayotte (976). */
export function isDpeFreezeOverseas(postalCode: string | null | undefined): boolean {
  return /^97[12346]/.test((postalCode ?? "").replace(/\s/g, ""));
}

/**
 * Date à partir de laquelle le gel DPE s'applique au bail, ou null s'il ne
 * s'applique jamais (hors loi de 1989, classe autre que F ou G, contrat en
 * cours conclu avant l'entrée en vigueur et non reconduit depuis).
 *
 * Le gel vise le contrat en cours à la date de la révision (art. 159, IV) :
 * il s'applique si ce contrat a été conclu, renouvelé ou tacitement reconduit
 * à partir du 24/08/2022 (après le 01/07/2024 dans les cinq départements
 * d'outre-mer, `isDpeFreezeOverseas`). Débuts de contrat retenus :
 * - `startDate` (conclusion) ;
 * - chaque renouvellement enregistré (`renewalDates`) ;
 * - chaque reconduction tacite : la première commence à `endDate` (fin de la
 *   période contractuelle, renouvellements compris), les suivantes tous les
 *   `tacitRenewalPeriodMonths(leaseType, durationMonths, naturalPersonLessor)`
 *   mois — fonction unique de `lease-term.ts` (décision du 16/12/2026) :
 *   habitation vide 3 ans (bailleur personne physique ou défini à l'article 13)
 *   ou 6 ans (bailleur personne morale), quelle que soit la durée initiale
 *   (art. 10) ; meublé 1 an ; aucune reconduction pour un bail étudiant ou
 *   mobilité. Exemple : bail vide de 3 ans d'un bailleur personne physique du
 *   01/01/2018 (fin 01/01/2021), reconduit le 01/01/2021 puis le 01/01/2024 →
 *   gel à partir du 01/01/2024 ; même bail d'une SCI non familiale, reconduit
 *   pour 6 ans le 01/01/2021 → prochaine reconduction le 01/01/2027.
 *
 * Limite connue (décision du 16/12/2026) : la date de conclusion retenue est
 * la prise d'effet (`startDate`), aucune date de signature n'étant
 * enregistrée. Un bail signé avant le 24/08/2022 qui prend effet après cette
 * date est donc traité comme conclu après : il est gelé.
 * Ces débuts ne font que se succéder : le gel, une fois applicable, l'est pour
 * toutes les révisions suivantes. La date retenue est le premier début de
 * contrat au moins égal au seuil.
 *
 * Données manquantes (aucune devinette) : sans `endDate`, la reconduction ne
 * peut pas être calculée → seuil appliqué à la seule date de révision
 * (comportement antérieur, gel le plus large) ; de même quand la qualité du
 * bailleur est inconnue alors que la durée de reconduction en dépend ; en
 * colocation et sous-location, caractère meublé inconnu → règle antérieure,
 * reconduction pour la durée du bail, au moins un an (décision du 16/12/2026
 * « ancienne règle + avertissement », comme `lease-term.ts`) ; sans code postal
 * → seuil de métropole (le plus tôt).
 */
export function dpeFreezeStartDate(input: DpeFreezeInput): Date | null {
  if (input.regime !== "LOI_1989") return null;
  if (!input.dpeClass || !DPE_FROZEN_CLASSES.has(String(input.dpeClass).toUpperCase())) return null;
  const threshold = isDpeFreezeOverseas(input.postalCode) ? DPE_FREEZE_START_OVERSEAS : DPE_FREEZE_START;
  if (!input.endDate || !input.startDate) return threshold;

  const candidates: Date[] = [toParisDay(input.startDate), ...(input.renewalDates ?? []).map(toParisDay)];
  const leaseType = String(input.leaseType);
  // Qualité du bailleur inconnue : toutes les valeurs possibles
  // sont essayées ; seule une durée qui n'en dépend pas est retenue, sinon seuil.
  const lessorValues = typeof input.naturalPersonLessor === "boolean" ? [input.naturalPersonLessor] : [true, false];
  // Logement meublé inconnu : règle antérieure au 16/12/2026 (durée du bail), sans hypothèse
  // (décision du 16/12/2026 « ancienne règle + avertissement »).
  const furnishedValues: (boolean | null)[] = typeof input.isFurnished === "boolean" ? [input.isFurnished] : [null];
  const periods = new Set<number | null>();
  for (const lessor of lessorValues) {
    for (const furnished of furnishedValues) {
      periods.add(tacitRenewalPeriodMonths(leaseType, input.durationMonths, lessor, furnished));
    }
  }
  if (periods.size > 1) return threshold;
  const period = [...periods][0] ?? null;
  if (period !== null && period > 0) {
    let reconduction = input.endDate;
    for (let guard = 0; guard < 400 && toParisDay(reconduction).getTime() < threshold.getTime(); guard++) {
      reconduction = addMonthsClamped(reconduction, period);
    }
    candidates.push(toParisDay(reconduction));
  }
  const eligible = candidates.filter((d) => d.getTime() >= threshold.getTime()).sort((a, b) => a.getTime() - b.getTime());
  return eligible[0] ?? null;
}

/**
 * Le gel DPE s'applique-t-il à une révision prenant effet à `effectiveDate` ?
 * Règle UNIQUE du moteur (motif DPE_FREEZE), du simulateur et de la
 * validation, toujours évaluée à la date d'effet retenue à la validation
 * (`computeValidatedEffectiveDate`).
 */
export function isDpeFreezeApplicable(input: DpeFreezeInput, effectiveDate: Date | null | undefined): boolean {
  if (!effectiveDate) return false;
  const from = dpeFreezeStartDate(input);
  return from !== null && toParisDay(effectiveDate).getTime() >= from.getTime();
}

/** Fréquence minimale de la révision triennale (L145-38). */
export const TRIENNIAL_MIN_FREQUENCY = 36;

/** Tolérance pour rattacher une révision historique (sans échéance exacte) à son échéance. */
const SCHEDULE_TOLERANCE_MS = 31 * 86_400_000;

export const INDEX_ALERT_THRESHOLD_PCT: Record<string, number> = {
  IRL: 10,
  ILC: 15,
  ILAT: 15,
  ICC: 20,
};

/** Délai de publication INSEE après la fin du trimestre (jours, approximatif). */
export const INDEX_PUBLICATION_LAG_DAYS: Record<string, number> = {
  IRL: 20,
  ILC: 80,
  ILAT: 80,
  ICC: 80,
};

// ── Plafonds légaux (I6) ──────────────────────────────────────────────────

export type CapTerritory = "METROPOLE" | "DOM" | "CORSE";

export interface LegalIndexCap {
  indexType: "IRL" | "ILC";
  /** Premier trimestre de référence concerné (inclus) */
  from: { quarter: number; year: number };
  /** Dernier trimestre de référence concerné (inclus) */
  to: { quarter: number; year: number };
  /** Variation annuelle maximale en % */
  maxAnnualVariationPct: number;
  /** IRL : territoire du logement ; ILC : locataire PME uniquement */
  scope: CapTerritory | "PME";
  legalRef: string;
}

/**
 * Bouclier loyers. IRL : loi n° 2022-1158 du 16/08/2022 art. 12 (T3 2022 →
 * T2 2023), prolongé jusqu'au T1 2024 par la loi n° 2023-568 du 07/07/2023 —
 * 3,5 % en métropole, 2,5 % outre-mer (art. 73 de la Constitution), 2 % en
 * Corse (art. 12 IV + arrêté préfectoral, source ANIL). L'INSEE publie déjà un
 * IRL métropolitain plafonné : le plafond métropole est alors sans effet, il
 * reste ici pour être explicite. ILC : art. 14 de la même loi (T2 2022 →
 * T1 2023, prolongé au T1 2024), PME uniquement ; l'ILAT n'est pas plafonné.
 */
export const LEGAL_INDEX_CAPS: readonly LegalIndexCap[] = [
  {
    indexType: "IRL",
    from: { quarter: 3, year: 2022 },
    to: { quarter: 1, year: 2024 },
    maxAnnualVariationPct: 3.5,
    scope: "METROPOLE",
    legalRef: "Loi n° 2022-1158 art. 12, prolongée par la loi n° 2023-568",
  },
  {
    indexType: "IRL",
    from: { quarter: 3, year: 2022 },
    to: { quarter: 1, year: 2024 },
    maxAnnualVariationPct: 2.5,
    scope: "DOM",
    legalRef: "Loi n° 2022-1158 art. 12 (outre-mer), prolongée par la loi n° 2023-568",
  },
  {
    indexType: "IRL",
    from: { quarter: 3, year: 2022 },
    to: { quarter: 1, year: 2024 },
    maxAnnualVariationPct: 2,
    scope: "CORSE",
    legalRef: "Loi n° 2022-1158 art. 12 IV et arrêté préfectoral (Corse)",
  },
  {
    indexType: "ILC",
    from: { quarter: 2, year: 2022 },
    to: { quarter: 1, year: 2024 },
    maxAnnualVariationPct: 3.5,
    scope: "PME",
    legalRef: "Loi n° 2022-1158 art. 14, prolongée par la loi n° 2023-568",
  },
];

/** Territoire déduit du code postal du lot (971–976 → DOM, 20xxx → Corse). */
export function resolveCapTerritory(postalCode: string | null | undefined): CapTerritory {
  const cp = (postalCode ?? "").replace(/\s/g, "");
  if (/^97[1-6]/.test(cp)) return "DOM";
  if (/^20\d{3}$/.test(cp) || /^2[AB]/i.test(cp)) return "CORSE";
  return "METROPOLE";
}

const quarterKey = (q: number, y: number) => y * 4 + (q - 1);

/** Plafond légal applicable à la variation annuelle d'un trimestre de référence. */
export function getLegalIndexCap(
  indexType: string,
  quarter: number,
  year: number,
  opts: { territory: CapTerritory; tenantIsSme: boolean },
): LegalIndexCap | null {
  const key = quarterKey(quarter, year);
  for (const cap of LEGAL_INDEX_CAPS) {
    if (cap.indexType !== indexType) continue;
    if (key < quarterKey(cap.from.quarter, cap.from.year) || key > quarterKey(cap.to.quarter, cap.to.year)) continue;
    if (cap.scope === "PME" ? opts.tenantIsSme : cap.scope === opts.territory) return cap;
  }
  return null;
}

// ── Régime ────────────────────────────────────────────────────────────────

export function resolveIndexationRegime(lease: {
  indexationRegime?: IndexationRegime | null;
  leaseType: LeaseType | string | null | undefined;
}): IndexationRegime {
  if (lease.indexationRegime) return lease.indexationRegime;
  return lease.leaseType && LOI_1989_LEASE_TYPES.has(lease.leaseType as LeaseType)
    ? "LOI_1989"
    : "ECHELLE_MOBILE";
}

/** Régimes où la révision prend effet au plus tôt à la date de la demande. */
export function isEffectOnRequestRegime(regime: IndexationRegime): boolean {
  return regime === "LOI_1989" || regime === "REVISION_TRIENNALE";
}

/** Fréquence effective : 12 mois en loi 1989, 36 mois minimum en triennale. */
export function getEffectiveRevisionFrequency(regime: IndexationRegime, frequency: number | null | undefined): number {
  const freq = frequency && frequency > 0 ? frequency : 12;
  if (regime === "LOI_1989") return 12;
  if (regime === "REVISION_TRIENNALE") return Math.max(freq, TRIENNIAL_MIN_FREQUENCY);
  return freq;
}

// ── Bail révisable ────────────────────────────────────────────────────────

/**
 * Le bail peut-il être révisé (proposition, validation, simulation) ? Seul un
 * bail « En cours » l'est : sinon motif `LEASE_INACTIVE`. Règle unique, lue par
 * le moteur, la validation, le simulateur et la fiche du bail (A196).
 */
export function isLeaseRevisable(status: LeaseStatus | string): boolean {
  return status === "EN_COURS";
}

// ── Taux fixe : règle d'application (A194) ────────────────────────────────

// Constantes dans un module sans dépendance serveur (lu côté client).
export { FIXED_RATE_MODES, type FixedRateMode };

/**
 * Exposant d'une indexation à taux fixe sur `revisionCount` échéances de
 * `frequencyMonths` mois. SEUL endroit où se décide la règle, lu par le moteur
 * de révision (proposition, facturation) ET par le simulateur :
 *  - `PAR_REVISION` (défaut, règle historique du moteur) : le taux est appliqué
 *    une fois par échéance, quelle que soit la fréquence → (1 + r)^n
 *    (fréquence 24 mois, 3 % : 1 000 € → 1 030 €) ;
 *  - `PAR_AN` : taux annuel capitalisé sur la durée écoulée →
 *    (1 + r)^(n × fréquence / 12) (fréquence 24 mois, 3 % : 1 060,90 €).
 */
export function fixedRateExponent(input: {
  revisionCount: number;
  frequencyMonths: number;
  mode?: FixedRateMode | string | null;
}): number {
  const n = Math.max(1, input.revisionCount);
  if (input.mode === "PAR_AN") {
    const freq = input.frequencyMonths > 0 ? input.frequencyMonths : 12;
    return (n * freq) / 12;
  }
  return n;
}

/** Facteur d'une indexation à taux fixe (`ratePct` en %, ex. 3 pour +3 %). */
export function fixedRateFactor(input: {
  ratePct: number;
  revisionCount: number;
  frequencyMonths: number;
  mode?: FixedRateMode | string | null;
}): number {
  return Math.pow(1 + input.ratePct / 100, fixedRateExponent(input));
}

// ── Dates ─────────────────────────────────────────────────────────────────

/** Jour calendaire Europe/Paris de `date` (M3 : le serveur tourne en UTC). */
export function startOfDay(date: Date): Date {
  return toParisDay(date);
}

/** Ajoute n mois en restant sur le dernier jour du mois si besoin (31/01 + 1 mois → 28/02). */
export function addMonthsClamped(date: Date, months: number): Date {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1, date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds());
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(date.getDate(), lastDay));
  return target;
}

/** Jour/mois valides (31/02 refusé ; 29/02 accepté, ramené au 28 les années non bissextiles). */
export function isValidDayOfMonth(month: number, day: number): boolean {
  if (!Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(2024, month, 0).getDate();
}

export function getRevisionAnchorDate(
  startDate: Date,
  entryDate: Date | null,
  revisionDateBasis: string | null,
  customMonth: number | null,
  customDay: number | null,
): Date {
  startDate = toParisDay(startDate);
  entryDate = entryDate ? toParisDay(entryDate) : null;
  switch (revisionDateBasis) {
    case "DATE_ENTREE":
      return entryDate ?? startDate;
    case "PREMIER_JANVIER":
      return new Date(startDate.getFullYear() + 1, 0, 1);
    case "DATE_PERSONNALISEE": {
      const m = (customMonth ?? 1) - 1;
      const build = (year: number) => {
        const lastDay = new Date(year, m + 1, 0).getDate();
        return new Date(year, m, Math.min(customDay ?? 1, lastDay));
      };
      const custom = build(startDate.getFullYear());
      return custom <= startDate ? build(startDate.getFullYear() + 1) : custom;
    }
    case "DATE_SIGNATURE":
    default:
      return startDate;
  }
}

export interface RevisionScheduleInput {
  startDate: Date;
  entryDate?: Date | null;
  revisionDateBasis?: RevisionDateBasis | string | null;
  revisionCustomMonth?: number | null;
  revisionCustomDay?: number | null;
  frequencyMonths: number;
}

/** k-ième échéance du calendrier (k = 0 → première révision). */
export function getScheduleDate(schedule: RevisionScheduleInput, k: number): Date {
  const anchor = getRevisionAnchorDate(
    schedule.startDate,
    schedule.entryDate ?? null,
    schedule.revisionDateBasis ?? null,
    schedule.revisionCustomMonth ?? null,
    schedule.revisionCustomDay ?? null,
  );
  // PREMIER_JANVIER / DATE_PERSONNALISEE : l'ancre est la 1re échéance.
  const offset =
    schedule.revisionDateBasis === "PREMIER_JANVIER" || schedule.revisionDateBasis === "DATE_PERSONNALISEE" ? 0 : 1;
  const result = addMonthsClamped(anchor, (k + offset) * schedule.frequencyMonths);
  // Une première échéance au 28 février ne doit pas figer le jour contractuel.
  if (schedule.revisionDateBasis === "DATE_PERSONNALISEE" && schedule.revisionCustomDay) {
    const last = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
    result.setDate(Math.min(schedule.revisionCustomDay, last));
  }
  return result;
}

/**
 * Rang de l'échéance couverte par une révision dont l'échéance enregistrée
 * est `date` : dernière échéance ≤ date (+31 j de tolérance pour les données
 * historiques dont `scheduledDate` = date d'effet). -1 si avant la 1re échéance.
 */
export function getCoveredScheduleIndex(schedule: RevisionScheduleInput, date: Date): number {
  const limit = toParisDay(date).getTime() + SCHEDULE_TOLERANCE_MS;
  if (getScheduleDate(schedule, 0).getTime() > limit) return -1;
  let k = 0;
  while (k < 2000 && getScheduleDate(schedule, k + 1).getTime() <= limit) k++;
  return k;
}

/** Plus grand rang k tel que l'échéance k soit ≤ date (-1 si aucune). */
function lastScheduleIndexBefore(schedule: RevisionScheduleInput, date: Date): number {
  if (getScheduleDate(schedule, 0).getTime() > date.getTime()) return -1;
  let k = 0;
  while (k < 2000 && getScheduleDate(schedule, k + 1).getTime() <= date.getTime()) k++;
  return k;
}

/** Statuts qui consomment une échéance du calendrier (I1 : un rejet fait avancer). */
export const SCHEDULE_CONSUMING_STATUSES: ReadonlySet<RevisionStatus> = new Set<RevisionStatus>([
  "PROPOSEE",
  "VALIDEE",
  "REJETEE",
  "RENONCEE",
]);

export interface ScheduleSituation {
  /** Prochaine échéance non couverte */
  nextScheduledDate: Date;
  nextIndex: number;
  /** Échéance à traiter : la plus récente non couverte ≤ horizon (null si aucune) */
  dueScheduledDate: Date | null;
  dueIndex: number | null;
  /** Nombre d'échéances non couvertes ≤ horizon (0 si rien n'est dû) */
  uncoveredCount: number;
}

/** Calendrier des révisions (C1 : basé sur l'échéance couverte, pas sur la date d'effet). */
export function getScheduleSituation(
  schedule: RevisionScheduleInput,
  revisions: Array<{ status: RevisionStatus; scheduledDate: Date | null; effectiveDate: Date }>,
  horizon: Date,
): ScheduleSituation {
  let covered = -1;
  for (const r of revisions) {
    if (!SCHEDULE_CONSUMING_STATUSES.has(r.status)) continue;
    covered = Math.max(covered, getCoveredScheduleIndex(schedule, r.scheduledDate ?? r.effectiveDate));
  }
  const nextIndex = covered + 1;
  const nextScheduledDate = getScheduleDate(schedule, nextIndex);
  const lastDue = lastScheduleIndexBefore(schedule, horizon);
  if (lastDue < nextIndex) {
    return { nextScheduledDate, nextIndex, dueScheduledDate: null, dueIndex: null, uncoveredCount: 0 };
  }
  return {
    nextScheduledDate,
    nextIndex,
    dueScheduledDate: getScheduleDate(schedule, lastDue),
    dueIndex: lastDue,
    uncoveredCount: lastDue - nextIndex + 1,
  };
}

// ── Indices ───────────────────────────────────────────────────────────────

/** Parse "T3 2024" → { quarter: 3, year: 2024 } (format strict, I13). */
export function parseIndexQuarter(value: string | null | undefined): { quarter: number; year: number } | null {
  if (!value) return null;
  const match = value.trim().match(/^T([1-4]) (\d{4})$/);
  if (!match) return null;
  return { quarter: Number(match[1]), year: Number(match[2]) };
}

export function formatIndexQuarter(quarter: number, year: number): string {
  return `T${quarter} ${year}`;
}

/**
 * Année de l'indice applicable : le trimestre `quarter` le plus récent publié
 * à `revisionDate` (délai de parution estimé — cf. I12, traité à part).
 */
export function getApplicableIndexYear(indexType: string, quarter: number, revisionDate: Date): number {
  // Comparaison en jours calendaires Europe/Paris (M3).
  const dayKey = toParisDayKey(revisionDate);
  let year = getParisDateParts(revisionDate).year;
  for (;;) {
    if (getEstimatedReleaseDayKey(indexType, year, quarter) <= dayKey) return year;
    year--;
  }
}

/** Classe DPE (A–G) lue dans le résultat textuel d'un diagnostic. */
export function parseDpeClass(result: string | null | undefined): string | null {
  if (!result) return null;
  const text = result.trim();
  const bare = text.match(/^([A-G])$/i);
  if (bare) return bare[1].toUpperCase();
  const labelled = text.match(/(?:classe|[ée]tiquette|dpe|[ée]nergie)\s*(?:[:=-]\s*)?(?:dpe\s*)?([A-G])\b/i);
  return labelled ? labelled[1].toUpperCase() : null;
}

/**
 * Classe DPE effective du lot : valeur saisie sur le lot, sinon déduite du
 * dernier diagnostic DPE de l'immeuble dont le résultat contient une lettre.
 */
export function resolveDpeClass(
  lotDpeClass: string | null | undefined,
  diagnostics: Array<{ type: string; performedAt: Date; result: string | null }> = [],
): { dpeClass: string | null; source: "LOT" | "DIAGNOSTIC" | null } {
  if (lotDpeClass && /^[A-G]$/i.test(lotDpeClass)) return { dpeClass: lotDpeClass.toUpperCase(), source: "LOT" };
  const dpe = [...diagnostics]
    .filter((d) => /dpe|performance [ée]nerg/i.test(d.type))
    .sort((a, b) => b.performedAt.getTime() - a.performedAt.getTime());
  for (const d of dpe) {
    const cls = parseDpeClass(d.result);
    if (cls) return { dpeClass: cls, source: "DIAGNOSTIC" };
  }
  return { dpeClass: null, source: null };
}

// ── Calcul ────────────────────────────────────────────────────────────────

export type RevisionBlockCode =
  | "NOT_INDEXED"
  | "LEASE_INACTIVE"
  | "PENDING_EXISTS"
  | "RENT_CHANGED"
  | "FIXED_RATE_MISSING"
  | "BASE_QUARTER_MISSING"
  | "BASE_INDEX_MISSING"
  | "NOT_DUE"
  | "DPE_FREEZE"
  | "INDEX_NOT_PUBLISHED"
  | "INDEX_HISTORY_MISSING"
  | "NO_CHANGE"
  | "VARIATION_TOO_HIGH";

export interface RevisionBlockReason {
  code: RevisionBlockCode;
  message: string;
}

export type RevisionAlertCode =
  | "LEGAL_CAP_APPLIED"
  | "L145_39_THRESHOLD"
  | "MISSED_SCHEDULES"
  | "HABITATION_YEARS_LOST"
  | "UNUSUAL_VARIATION"
  | "EFFECT_ON_REQUEST"
  | "DPE_FROM_DIAGNOSTIC"
  | "UP_ONLY_CLAUSE_RISK"
  | "UP_ONLY_CLAUSE_IGNORED"
  | "CONTRACT_FLOOR_APPLIED"
  | "CONTRACT_FLOOR_IGNORED"
  | "CONTRACT_CAP_APPLIED";

export interface RevisionAlert {
  code: RevisionAlertCode;
  message: string;
}

export interface RevisionLeaseInput {
  id: string;
  leaseType: LeaseType | string;
  status: LeaseStatus | string;
  indexationRegime?: IndexationRegime | null;
  indexType: IndexType | null;
  baseIndexValue: number | null;
  baseIndexQuarter: string | null;
  currentRentHT: number;
  baseRentHT?: number | null;
  startDate: Date;
  entryDate?: Date | null;
  /** Fin de la période contractuelle en cours et durée (gel DPE : date du contrat en cours). */
  endDate?: Date | null;
  durationMonths?: number | null;
  /** Colocation, sous-location : logement meublé ; null = inconnu (gel DPE). */
  isFurnished?: boolean | null;
  revisionFrequency: number | null;
  revisionDateBasis?: RevisionDateBasis | string | null;
  revisionCustomMonth?: number | null;
  revisionCustomDay?: number | null;
  fixedAnnualIndexationRate?: number | null;
  /** Application du taux fixe (A194) : absente = `PAR_REVISION`. */
  fixedRateMode?: FixedRateMode | string | null;
  tenantIsSme?: boolean | null;
  comparisonIndexMode?: string | null;
  /** Clause d'indexation à la hausse uniquement */
  indexationUpOnly?: boolean | null;
  /** Plancher contractuel de variation par révision (%) */
  indexationFloorPct?: number | null;
  /** Plafond contractuel de variation par révision (%) */
  indexationCapPct?: number | null;
}

export interface RevisionHistoryEntry {
  id: string;
  status: RevisionStatus;
  scheduledDate: Date | null;
  effectiveDate: Date;
  previousRentHT: number;
  newRentHT: number;
  formula?: string | null;
}

export interface RevisionProposalContext {
  /** Date de calcul (défaut : maintenant) */
  now?: Date;
  /** Fenêtre d'anticipation des échéances (défaut : 30 jours) */
  horizonDays?: number;
  /** Indices INSEE du type du bail (tous trimestres/années disponibles) */
  /** releasedAt : date de parution constatée (I12) ; absente → délai forfaitaire. */
  indices: Array<{ quarter: number; year: number; value: number; releasedAt?: Date | null }>;
  /** Révisions du bail, tous statuts */
  revisions: RevisionHistoryEntry[];
  /** Classe DPE effective (cf. resolveDpeClass) */
  dpeClass?: string | null;
  dpeSource?: "LOT" | "DIAGNOSTIC" | null;
  /** Territoire du logement pour les plafonds IRL */
  territory?: CapTerritory;
  /** Code postal de l'immeuble (gel DPE : seuil de métropole ou d'outre-mer) */
  postalCode?: string | null;
  /** Dates d'effet des renouvellements du bail (gel DPE : date du contrat en cours) */
  renewalDates?: Date[] | null;
  /** Bailleur personne physique ou défini à l'article 13 (gel DPE : durée des reconductions, art. 10) */
  naturalPersonLessor?: boolean | null;
  /** Loyer à la dernière fixation (L145-39) ; défaut : lease.baseRentHT */
  lastFixationRentHT?: number | null;
}

export interface RevisionProposal {
  leaseId: string;
  regime: IndexationRegime;
  indexType: IndexType | null;
  isFixedRate: boolean;
  frequencyMonths: number;
  /** Prochaine échéance non couverte du calendrier */
  nextScheduledDate: Date | null;
  /** Échéance couverte par la proposition (due la plus récente, sinon la prochaine) */
  scheduledDate: Date | null;
  /** Échéance dans l'horizon (passée ou ≤ now + horizonDays) */
  isDue: boolean;
  /** Nombre d'échéances non couvertes absorbées par cette proposition (≥ 1 si due) */
  coveredScheduleCount: number;
  /** Date d'effet proposée (habitation/triennale : jamais antérieure à aujourd'hui) */
  effectiveDate: Date | null;
  reference: { value: number; quarter: number; year: number } | null;
  base: { value: number; quarter: number | null; year: number | null } | null;
  previousRentHT: number;
  newRentHT: number | null;
  variationPct: number | null;
  formula: string | null;
  legalCap: { pct: number; legalRef: string } | null;
  /** Clause particulière ayant borné la variation (hausse uniquement, plancher, plafond) */
  contractualBound: ContractualBound | null;
  pendingRevision: RevisionHistoryEntry | null;
  blockReason: RevisionBlockReason | null;
  alerts: RevisionAlert[];
}

/** Arrondi au centime, insensible aux erreurs binaires (1071.225 → 1071.23). */
const round2 = (n: number) => Math.round(Number((n * 100).toFixed(6))) / 100;
const fmtPct = (pct: number) => `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
const fmtDateFr = (d: Date) => formatDateFr(d);

function block(code: RevisionBlockCode, message: string): RevisionBlockReason {
  return { code, message };
}

/**
 * Calcule la révision à proposer pour un bail. Pure et déterministe.
 *
 * - `scheduledDate` : échéance contractuelle couverte (à enregistrer sur la
 *   révision) — la plus récente échéance non couverte ≤ now + horizon ;
 *   les plus anciennes sont absorbées (`coveredScheduleCount`).
 * - `blockReason` : null si la révision peut être créée. `NO_CHANGE` signale
 *   une échéance sans variation (à enregistrer comme traitée, cf. M4).
 *   `NOT_DUE` laisse un aperçu (estimation) si l'indice est connu.
 * - `alerts` : informations non bloquantes (plafond légal, L145-39…).
 */
export function computeRevisionProposal(lease: RevisionLeaseInput, ctx: RevisionProposalContext): RevisionProposal {
  const now = ctx.now ?? new Date();
  const today = toParisDay(now);
  const horizon = addParisDays(today, ctx.horizonDays ?? 30);
  const regime = resolveIndexationRegime(lease);
  const frequencyMonths = getEffectiveRevisionFrequency(regime, lease.revisionFrequency);
  const isFixedRate = lease.indexType === "POURCENTAGE_FIXE";
  const alerts: RevisionAlert[] = [];
  const pendingRevision = ctx.revisions.find((r) => r.status === "PROPOSEE") ?? null;

  const result: RevisionProposal = {
    leaseId: lease.id,
    regime,
    indexType: lease.indexType,
    isFixedRate,
    frequencyMonths,
    nextScheduledDate: null,
    scheduledDate: null,
    isDue: false,
    coveredScheduleCount: 0,
    effectiveDate: null,
    reference: null,
    base: null,
    previousRentHT: lease.currentRentHT,
    newRentHT: null,
    variationPct: null,
    formula: null,
    legalCap: null,
    contractualBound: null,
    pendingRevision,
    blockReason: null,
    alerts,
  };

  if (!lease.indexType) {
    result.blockReason = block("NOT_INDEXED", "Aucune clause d'indexation n'est configurée sur ce bail.");
    return result;
  }

  // ── Calendrier ──
  const schedule: RevisionScheduleInput = {
    startDate: lease.startDate,
    entryDate: lease.entryDate,
    revisionDateBasis: lease.revisionDateBasis,
    revisionCustomMonth: lease.revisionCustomMonth,
    revisionCustomDay: lease.revisionCustomDay,
    frequencyMonths,
  };
  const situation = getScheduleSituation(schedule, ctx.revisions, horizon);
  result.nextScheduledDate = situation.nextScheduledDate;
  result.isDue = situation.dueScheduledDate !== null;
  const scheduledDate = situation.dueScheduledDate ?? situation.nextScheduledDate;
  result.scheduledDate = scheduledDate;
  result.coveredScheduleCount = situation.uncoveredCount;
  result.effectiveDate =
    isEffectOnRequestRegime(regime) && scheduledDate.getTime() < today.getTime() ? today : scheduledDate;

  if (!isLeaseRevisable(lease.status)) {
    result.blockReason = block("LEASE_INACTIVE", "Le bail n'est pas en cours : aucune révision ne peut être proposée.");
    return result;
  }

  if (pendingRevision) {
    result.blockReason =
      Math.abs(pendingRevision.previousRentHT - lease.currentRentHT) > 0.005
        ? block(
            "RENT_CHANGED",
            `Le loyer a changé depuis la proposition (${pendingRevision.previousRentHT.toFixed(2)} → ${lease.currentRentHT.toFixed(2)}) : rejetez-la puis recalculez.`,
          )
        : block("PENDING_EXISTS", "Une révision est déjà en attente de validation.");
    return result;
  }

  if (situation.uncoveredCount > 1) {
    alerts.push(
      regime === "LOI_1989"
        ? {
            code: "HABITATION_YEARS_LOST",
            message: `${situation.uncoveredCount - 1} échéance(s) antérieure(s) non réclamée(s) : perdue(s) en habitation (art. 17-1, renonciation au-delà d'un an).`,
          }
        : {
            code: "MISSED_SCHEDULES",
            message: `${situation.uncoveredCount} échéances non traitées : une seule révision les couvre.`,
          },
    );
  }
  if (isEffectOnRequestRegime(regime)) {
    alerts.push({
      code: "EFFECT_ON_REQUEST",
      message:
        regime === "LOI_1989"
          ? "Habitation : la révision prend effet au plus tôt à la date de la demande au locataire (pas de rétroactivité)."
          : "Révision triennale : effet à la date de la demande (LRAR ou acte), variation limitée à celle de l'indice (L145-38).",
    });
  }

  // DPE F/G (I7) : règle unique, évaluée à la date d'effet que retiendrait la validation
  // aujourd'hui (`result.effectiveDate` = `computeValidatedEffectiveDate` sans demande
  // antérieure), comme le simulateur et la validation.
  const dpeFreezeInput: DpeFreezeInput = {
    regime,
    leaseType: lease.leaseType,
    dpeClass: ctx.dpeClass,
    startDate: lease.startDate,
    endDate: lease.endDate,
    durationMonths: lease.durationMonths,
    renewalDates: ctx.renewalDates,
    postalCode: ctx.postalCode,
    naturalPersonLessor: ctx.naturalPersonLessor,
    isFurnished: lease.isFurnished ?? null,
  };
  if (ctx.dpeClass && isDpeFreezeApplicable(dpeFreezeInput, result.effectiveDate)) {
    if (ctx.dpeSource === "DIAGNOSTIC") {
      alerts.push({ code: "DPE_FROM_DIAGNOSTIC", message: "Classe DPE déduite du dernier diagnostic de l'immeuble." });
    }
    const from = dpeFreezeStartDate(dpeFreezeInput);
    result.blockReason = block(
      "DPE_FREEZE",
      `${DPE_FREEZE_REFUSAL_MESSAGE} : classe ${ctx.dpeClass.toUpperCase()}, contrat en cours conclu, renouvelé ou reconduit le ${from ? fmtDateFr(from) : "?"} ou depuis ; aucune révision possible.`,
    );
    return result;
  }

  const notDue = !result.isDue
    ? block("NOT_DUE", `Prochaine échéance le ${fmtDateFr(scheduledDate)} : rien à réviser pour l'instant.`)
    : null;

  // ── Taux fixe (C3, M5) ──
  if (isFixedRate) {
    const rate = lease.fixedAnnualIndexationRate;
    if (rate == null) {
      result.blockReason = block("FIXED_RATE_MISSING", "Indexation à taux fixe : renseignez le pourcentage annuel sur le bail.");
      return result;
    }
    const n = regime === "LOI_1989" ? 1 : Math.max(1, situation.uncoveredCount);
    // Règle d'application du taux fixe : fonction unique partagée avec le simulateur (A194).
    const fixedMode = { revisionCount: n, frequencyMonths, mode: lease.fixedRateMode };
    const exponent = fixedRateExponent(fixedMode);
    const clauses = applyContractualIndexationClauses({
      regime,
      factor: fixedRateFactor({ ratePct: rate, ...fixedMode }),
      revisionCount: n,
      legalCeiling: null,
      upOnly: lease.indexationUpOnly,
      floorPct: lease.indexationFloorPct,
      capPct: lease.indexationCapPct,
    });
    alerts.push(...clauses.alerts);
    result.contractualBound = clauses.bound;
    const fmtExponent = Number.isInteger(exponent) ? String(exponent) : exponent.toFixed(2).replace(/\.?0+$/, "");
    const fixedCore =
      exponent !== 1
        ? `${lease.currentRentHT.toFixed(2)} × (1 + ${rate}%)^${fmtExponent}`
        : `${lease.currentRentHT.toFixed(2)} × (1 + ${rate}%)`;
    return finalize(result, lease, ctx, {
      factor: clauses.factor,
      formulaCore: clauses.formulaSuffix ? `${fixedCore}${clauses.formulaSuffix}` : fixedCore,
      notDue,
      unusualThreshold: null,
    });
  }

  // ── Indice INSEE ──
  const baseQuarter = parseIndexQuarter(lease.baseIndexQuarter);
  if (!baseQuarter) {
    result.blockReason = block(
      "BASE_QUARTER_MISSING",
      "Trimestre de référence du bail absent ou invalide (format attendu « T3 2024 ») : complétez le bail.",
    );
    return result;
  }
  if (regime !== "LOI_1989" && (lease.baseIndexValue == null || lease.baseIndexValue <= 0)) {
    result.blockReason = block("BASE_INDEX_MISSING", "Indice de référence manquant : complétez le bail avant de calculer une révision.");
    return result;
  }

  const indexType = lease.indexType;
  const findIndex = (q: number, y: number) => ctx.indices.find((i) => i.quarter === q && i.year === y) ?? null;
  const mode: ComparisonIndexMode =
    lease.comparisonIndexMode === "MEME_TRIMESTRE_A_PARUTION" ? "MEME_TRIMESTRE_A_PARUTION" : "PUBLIE_A_ECHEANCE";
  let referenceYear = getApplicableIndexYear(indexType, baseQuarter.quarter, scheduledDate);
  // I12 : la date de parution réellement constatée prime sur l'estimation.
  const releasedAtSchedule = (y: number): boolean | null => {
    const idx = findIndex(baseQuarter.quarter, y);
    if (!idx?.releasedAt) return null;
    return isIndexReleasedAt({ indexType, quarter: baseQuarter.quarter, year: y, releasedAt: idx.releasedAt }, scheduledDate);
  };
  if (releasedAtSchedule(referenceYear + 1) === true) referenceYear += 1;
  else if (releasedAtSchedule(referenceYear) === false) referenceYear -= 1;
  if (referenceYear <= baseQuarter.year) {
    if (mode === "MEME_TRIMESTRE_A_PARUTION") {
      // M12 : on attend la parution du même trimestre de l'année suivante.
      referenceYear = baseQuarter.year + 1;
    } else {
      result.base = { value: lease.baseIndexValue ?? 0, quarter: baseQuarter.quarter, year: baseQuarter.year };
      result.blockReason =
        notDue ??
        block(
          "NO_CHANGE",
          `L'indice ${indexType} publié à l'échéance du ${fmtDateFr(scheduledDate)} est celui de la base (${formatIndexQuarter(baseQuarter.quarter, baseQuarter.year)}) : aucune variation.`,
        );
      result.newRentHT = lease.currentRentHT;
      result.variationPct = 0;
      return result;
    }
  }

  const reference = findIndex(baseQuarter.quarter, referenceYear);
  if (!reference) {
    result.blockReason =
      notDue ??
      block(
        "INDEX_NOT_PUBLISHED",
        `Indice ${indexType} ${formatIndexQuarter(baseQuarter.quarter, referenceYear)} pas encore publié ou importé : synchronisez les indices INSEE.`,
      );
    return result;
  }
  result.reference = { value: reference.value, quarter: reference.quarter, year: reference.year };

  const territory = ctx.territory ?? "METROPOLE";
  const capOpts = { territory, tenantIsSme: Boolean(lease.tenantIsSme) };
  let factor: number;
  let formulaCore: string;
  let appliedCap: LegalIndexCap | null = null;
  /** Facteur maximal autorisé par les plafonds légaux (null : aucun plafond en jeu) */
  let legalCeiling: number | null = null;

  if (regime === "LOI_1989") {
    // Variation annuelle uniquement (art. 17-1).
    const previous = findIndex(baseQuarter.quarter, referenceYear - 1);
    if (!previous) {
      result.blockReason = block(
        "INDEX_HISTORY_MISSING",
        `Indice ${indexType} ${formatIndexQuarter(baseQuarter.quarter, referenceYear - 1)} introuvable : synchronisez l'historique INSEE.`,
      );
      return result;
    }
    result.base = { value: previous.value, quarter: previous.quarter, year: previous.year };
    factor = reference.value / previous.value;
    const cap = getLegalIndexCap(indexType, baseQuarter.quarter, referenceYear, capOpts);
    if (cap) legalCeiling = 1 + cap.maxAnnualVariationPct / 100;
    if (cap && factor > 1 + cap.maxAnnualVariationPct / 100) {
      factor = 1 + cap.maxAnnualVariationPct / 100;
      appliedCap = cap;
    }
    formulaCore = appliedCap
      ? `${lease.currentRentHT.toFixed(2)} × (1 + ${appliedCap.maxAnnualVariationPct}% plafond légal) [${formatIndexQuarter(reference.quarter, reference.year)}]`
      : `${lease.currentRentHT.toFixed(2)} × (${reference.value} [${formatIndexQuarter(reference.quarter, reference.year)}] / ${previous.value})`;
  } else {
    const baseValue = lease.baseIndexValue as number; // vérifié > 0 ci-dessus (régime hors 1989)
    result.base = { value: baseValue, quarter: baseQuarter.quarter, year: baseQuarter.year };
    const cappedYears: number[] = [];
    for (let y = baseQuarter.year + 1; y <= referenceYear; y++) {
      if (getLegalIndexCap(indexType, baseQuarter.quarter, y, capOpts)) cappedYears.push(y);
    }
    if (cappedYears.length === 0) {
      factor = reference.value / baseValue;
      formulaCore = `${lease.currentRentHT.toFixed(2)} × (${reference.value} [${formatIndexQuarter(reference.quarter, reference.year)}] / ${baseValue})`;
    } else {
      // Plafond annuel : chaînage année par année, variation plafonnée les années concernées.
      factor = 1;
      let ceiling = 1;
      let prev = baseValue;
      for (let y = baseQuarter.year + 1; y <= referenceYear; y++) {
        const idx = y === referenceYear ? reference : findIndex(baseQuarter.quarter, y);
        if (!idx) {
          result.blockReason = block(
            "INDEX_HISTORY_MISSING",
            `Indice ${indexType} ${formatIndexQuarter(baseQuarter.quarter, y)} introuvable : nécessaire pour appliquer le plafond légal année par année.`,
          );
          return result;
        }
        let yearFactor = idx.value / prev;
        const cap = getLegalIndexCap(indexType, baseQuarter.quarter, y, capOpts);
        ceiling *= cap ? 1 + cap.maxAnnualVariationPct / 100 : yearFactor;
        if (cap && yearFactor > 1 + cap.maxAnnualVariationPct / 100) {
          yearFactor = 1 + cap.maxAnnualVariationPct / 100;
          appliedCap = cap;
        }
        factor *= yearFactor;
        prev = idx.value;
      }
      legalCeiling = ceiling;
      formulaCore = appliedCap
        ? `${lease.currentRentHT.toFixed(2)} × ${factor.toFixed(6)} (variation ${baseValue} → ${reference.value} [${formatIndexQuarter(reference.quarter, reference.year)}], plafonnée à ${appliedCap.maxAnnualVariationPct}%/an)`
        : `${lease.currentRentHT.toFixed(2)} × (${reference.value} [${formatIndexQuarter(reference.quarter, reference.year)}] / ${baseValue})`;
    }
  }

  if (appliedCap) {
    result.legalCap = { pct: appliedCap.maxAnnualVariationPct, legalRef: appliedCap.legalRef };
    alerts.push({
      code: "LEGAL_CAP_APPLIED",
      message: `Variation plafonnée à ${appliedCap.maxAnnualVariationPct} % par an (${appliedCap.legalRef}).`,
    });
  }

  // Clauses particulières (hausse uniquement, plancher, plafond) après les plafonds légaux.
  const clauses = applyContractualIndexationClauses({
    regime,
    factor,
    revisionCount: regime === "LOI_1989" ? 1 : Math.max(1, situation.uncoveredCount),
    legalCeiling,
    upOnly: lease.indexationUpOnly,
    floorPct: lease.indexationFloorPct,
    capPct: lease.indexationCapPct,
  });
  alerts.push(...clauses.alerts);
  result.contractualBound = clauses.bound;
  factor = clauses.factor;
  if (clauses.formulaSuffix) formulaCore += clauses.formulaSuffix;

  if (reference.value === result.base?.value && !appliedCap && !clauses.bound) {
    result.newRentHT = lease.currentRentHT;
    result.variationPct = 0;
    result.formula = `${formulaCore} = ${lease.currentRentHT.toFixed(2)} [+0.00%]`;
    result.blockReason =
      notDue ??
      block("NO_CHANGE", `Indice ${indexType} identique à l'indice de base : aucune variation à l'échéance du ${fmtDateFr(scheduledDate)}.`);
    return result;
  }

  return finalize(result, lease, ctx, {
    factor,
    formulaCore,
    notDue,
    unusualThreshold: INDEX_ALERT_THRESHOLD_PCT[indexType] ?? 20,
  });
}

function finalize(
  result: RevisionProposal,
  lease: RevisionLeaseInput,
  ctx: RevisionProposalContext,
  opts: { factor: number; formulaCore: string; notDue: RevisionBlockReason | null; unusualThreshold: number | null },
): RevisionProposal {
  const newRentHT = round2(lease.currentRentHT * opts.factor);
  const variationPct = (opts.factor - 1) * 100;
  result.newRentHT = newRentHT;
  result.variationPct = Math.round(variationPct * 100) / 100;
  result.formula = `${opts.formulaCore} = ${newRentHT.toFixed(2)} [${fmtPct(variationPct)}]`;

  if (Math.abs(opts.factor - 1) > MAX_AUTOMATIC_VARIATION) {
    result.blockReason = block(
      "VARIATION_TOO_HIGH",
      `Variation calculée anormale (${fmtPct(variationPct)}) : vérifiez l'indice de base et saisissez la révision manuellement.`,
    );
    return result;
  }
  if (Math.abs(newRentHT - lease.currentRentHT) < 0.005) {
    result.blockReason =
      opts.notDue ?? block("NO_CHANGE", "La révision ne modifie pas le loyer : l'échéance sera marquée comme traitée.");
    return result;
  }

  if (opts.unusualThreshold !== null && Math.abs(variationPct) > opts.unusualThreshold) {
    result.alerts.push({
      code: "UNUSUAL_VARIATION",
      message: `Variation inhabituelle (${fmtPct(variationPct)}, seuil ${opts.unusualThreshold} %) : vérifiez les indices.`,
    });
  }
  if (result.regime === "ECHELLE_MOBILE") {
    const fixation = ctx.lastFixationRentHT ?? lease.baseRentHT ?? null;
    if (fixation && exceedsL145_39Threshold(newRentHT, fixation)) {
      result.alerts.push({
        code: "L145_39_THRESHOLD",
        message: `Loyer révisé supérieur de plus de 25 % au loyer de la dernière fixation (${fixation.toFixed(2)}) : révision judiciaire possible (art. L145-39).`,
      });
    }
  }

  result.blockReason = opts.notDue;
  return result;
}

// ── Clauses particulières ─────────────────────────────────────────────────

export interface ContractualBound {
  kind: "UP_ONLY" | "FLOOR" | "CAP";
  /** Variation retenue par révision (%) : 0 pour la hausse uniquement */
  pct: number;
}

export interface ContractualClauseInput {
  regime: IndexationRegime;
  /** Facteur de variation après plafonds légaux */
  factor: number;
  /** Nombre d'échéances couvertes par la révision (bornes composées : (1 + x)^n) */
  revisionCount: number;
  /** Facteur maximal autorisé par les plafonds légaux (null : aucun) */
  legalCeiling: number | null;
  upOnly?: boolean | null;
  floorPct?: number | null;
  capPct?: number | null;
}

export interface ContractualClauseResult {
  factor: number;
  bound: ContractualBound | null;
  alerts: RevisionAlert[];
  /** Mention ajoutée à la formule (« → plafond contractuel +3 % ») */
  formulaSuffix: string | null;
}

/** Jurisprudence : clause d'indexation ne jouant qu'à la hausse, réputée non écrite en bail commercial. */
export const UP_ONLY_CASE_LAW = "Cass. 3e civ., 14 janv. 2016, n° 14-24.681 ; Cass. 3e civ., 29 nov. 2018, n° 17-23.058";

const EPS = 1e-9;
const fmtClausePct = (pct: number) => `${pct > 0 ? "+" : ""}${pct.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %`;

/**
 * Applique les clauses particulières du bail au facteur de variation, APRÈS
 * les plafonds légaux (le plus restrictif l'emporte) :
 *  - hausse uniquement : facteur ≥ 1. Ignorée en loi 1989 (la baisse de l'IRL
 *    s'applique) ; appliquée mais signalée en échelle mobile / triennale
 *    (réputée non écrite en bail commercial) ;
 *  - plancher : facteur ≥ (1 + plancher)^n, sans jamais dépasser le plafond
 *    légal ; ignoré en loi 1989 (le loyer suit l'IRL) ;
 *  - plafond : facteur ≤ (1 + plafond)^n (tous régimes : favorable au locataire).
 * `n` = nombre d'échéances absorbées par la révision (bornes par échéance).
 */
export function applyContractualIndexationClauses(input: ContractualClauseInput): ContractualClauseResult {
  const alerts: RevisionAlert[] = [];
  const n = Math.max(1, input.revisionCount);
  const isCommercial = input.regime === "ECHELLE_MOBILE" || input.regime === "REVISION_TRIENNALE";
  let factor = input.factor;
  let bound: ContractualBound | null = null;
  let formulaSuffix: string | null = null;
  const floorPct = input.floorPct ?? null;
  const capPct = input.capPct ?? null;
  const times = n > 1 ? ` (× ${n} échéances)` : "";

  if (input.upOnly) {
    if (input.regime === "LOI_1989") {
      alerts.push({
        code: "UP_ONLY_CLAUSE_IGNORED",
        message:
          "Clause « à la hausse uniquement » ignorée : en habitation (loi 1989), la baisse de l'IRL s'applique au loyer.",
      });
    } else {
      if (isCommercial) {
        alerts.push({
          code: "UP_ONLY_CLAUSE_RISK",
          message: `Clause d'indexation « à la hausse uniquement » : réputée non écrite en bail commercial (${UP_ONLY_CASE_LAW}). Appliquée car elle figure au bail : faites valider ce point juridiquement.`,
        });
      }
      if (factor < 1 - EPS) {
        factor = 1;
        bound = { kind: "UP_ONLY", pct: 0 };
        formulaSuffix = " → baisse neutralisée (clause hausse uniquement)";
      }
    }
  }

  if (floorPct !== null) {
    if (isCommercial && floorPct >= 0 && !input.upOnly) {
      alerts.push({
        code: "UP_ONLY_CLAUSE_RISK",
        message: `Plancher contractuel de ${fmtClausePct(floorPct)} : il empêche toute baisse, comme une clause « à la hausse uniquement », réputée non écrite en bail commercial (${UP_ONLY_CASE_LAW}).`,
      });
    }
    const floorFactor = Math.pow(1 + floorPct / 100, n);
    if (factor < floorFactor - EPS) {
      if (input.regime === "LOI_1989") {
        alerts.push({
          code: "CONTRACT_FLOOR_IGNORED",
          message: `Plancher contractuel de ${fmtClausePct(floorPct)} ignoré : en habitation (loi 1989), le loyer révisé suit la variation de l'IRL.`,
        });
      } else {
        const ceiling = input.legalCeiling;
        const limitedByLaw = ceiling !== null && floorFactor > ceiling + EPS;
        const target = ceiling !== null && limitedByLaw ? Math.max(factor, ceiling) : floorFactor;
        if (target > factor + EPS) {
          factor = target;
          bound = { kind: "FLOOR", pct: floorPct };
          formulaSuffix = ` → plancher contractuel ${fmtClausePct(floorPct)}${times}${limitedByLaw ? ", limité par le plafond légal" : ""}`;
          alerts.push({
            code: "CONTRACT_FLOOR_APPLIED",
            message: `Plancher contractuel appliqué : variation portée à ${fmtClausePct(floorPct)} par révision${limitedByLaw ? ", dans la limite du plafond légal" : ""}.`,
          });
        }
      }
    }
  }

  if (capPct !== null) {
    const capFactor = Math.pow(1 + capPct / 100, n);
    if (factor > capFactor + EPS) {
      factor = capFactor;
      bound = { kind: "CAP", pct: capPct };
      formulaSuffix = ` → plafond contractuel ${fmtClausePct(capPct)}${times}`;
      alerts.push({
        code: "CONTRACT_CAP_APPLIED",
        message: `Plafond contractuel appliqué : variation limitée à ${fmtClausePct(capPct)} par révision (plus restrictif que l'indice${input.legalCeiling !== null ? " et le plafond légal" : ""}).`,
      });
    }
  }

  return { factor, bound, alerts, formulaSuffix };
}

// ── Validation ────────────────────────────────────────────────────────────

/** Contrôles avant validation d'une révision PROPOSEE (I2). */
export function checkRevisionValidation(
  revision: { status: RevisionStatus; previousRentHT: number },
  lease: { status: LeaseStatus | string; currentRentHT: number },
): RevisionBlockReason | null {
  if (revision.status !== "PROPOSEE") {
    return block("PENDING_EXISTS", "Seule une révision en attente peut être validée.");
  }
  if (!isLeaseRevisable(lease.status)) {
    return block("LEASE_INACTIVE", "Le bail n'est pas en cours : la révision ne peut pas être validée.");
  }
  if (Math.abs(lease.currentRentHT - revision.previousRentHT) > 0.005) {
    return block(
      "RENT_CHANGED",
      `Le loyer du bail (${lease.currentRentHT.toFixed(2)}) a changé depuis la proposition (${revision.previousRentHT.toFixed(2)}) : rejetez cette révision et recalculez-la.`,
    );
  }
  return null;
}

/**
 * Date d'effet retenue à la validation (I4). Habitation / triennale : jamais
 * antérieure à la demande — date de notification si elle précède la
 * validation, sinon date de validation — ni à l'échéance. Autres régimes :
 * date d'effet proposée inchangée.
 */
export function computeValidatedEffectiveDate(input: {
  regime: IndexationRegime;
  scheduledDate: Date | null;
  proposedEffectiveDate: Date;
  notifiedAt: Date | null;
  validationDate: Date;
}): Date {
  if (!isEffectOnRequestRegime(input.regime)) return input.proposedEffectiveDate;
  const validationDay = toParisDay(input.validationDate);
  const notifiedDay = input.notifiedAt ? toParisDay(input.notifiedAt) : null;
  const demand = notifiedDay && notifiedDay.getTime() < validationDay.getTime() ? notifiedDay : validationDay;
  const schedule = toParisDay(input.scheduledDate ?? input.proposedEffectiveDate);
  return demand.getTime() > schedule.getTime() ? demand : schedule;
}

/**
 * Un courriel envoyé par l'application vaut-il demande de révision (A535, audit du
 * 16/12/2026) ? Non en révision triennale : la demande est formée par acte extrajudiciaire
 * ou par lettre recommandée avec demande d'avis de réception (art. R. 145-20 du Code de
 * commerce) ; le courriel est informatif et sa date ne fixe jamais l'effet — la date de la
 * demande formelle est saisie par « Marquer notifiée ». Habitation (art. 17-1, I de la loi
 * du 6 juillet 1989, aucune forme imposée) et autres régimes : le courriel garde sa valeur.
 */
export function isEmailNotificationADemand(regime: IndexationRegime): boolean {
  return regime !== "REVISION_TRIENNALE";
}

/**
 * Notification postérieure à la date d'effet d'une révision VALIDÉE (A536, audit du
 * 16/12/2026). Habitation et triennale : la révision prend effet à compter de la demande
 * (art. 17-1, I de la loi du 6 juillet 1989 ; art. R. 145-20 du Code de commerce, « le
 * nouveau prix est dû à dater du jour de la demande ») ; une première demande datée après
 * l'effet déjà retenu rendrait cet effet antérieur à la demande. Choix prudent : refus,
 * jamais de recalcul silencieux d'une révision validée (loyer du bail et appels de loyer
 * déjà mis à jour) — la régularisation reste une décision explicite du gestionnaire.
 * Renvoie le message de refus, ou null si la notification est cohérente.
 */
export function notificationAfterEffectError(input: {
  regime: IndexationRegime;
  status: string;
  effectiveDate: Date;
  notifiedAt: Date;
}): string | null {
  if (input.status !== "VALIDEE" || !isEffectOnRequestRegime(input.regime)) return null;
  const effectDay = toParisDay(input.effectiveDate);
  const notifiedDay = toParisDay(input.notifiedAt);
  if (notifiedDay.getTime() <= effectDay.getTime()) return null;
  return (
    `Cette révision est validée avec effet au ${formatDateFr(effectDay)} : une demande datée du ` +
    `${formatDateFr(notifiedDay)} rendrait la date d'effet antérieure à la demande, ce que la loi ne permet pas ` +
    `(la révision prend effet à compter de la demande). Rien n'a été enregistré ni envoyé. Si la demande a ` +
    `réellement été faite à cette date, la révision validée doit être régularisée (nouvelle date d'effet et ` +
    `appels de loyer à reprendre) avant d'enregistrer la notification.`
  );
}

/**
 * Révision VALIDÉE en habitation ou en triennale, date d'effet passée, sans aucune demande
 * enregistrée. L'effet ne pouvant précéder la demande (art. 17-1, I de la loi du 6 juillet
 * 1989 ; art. R. 145-20 du Code de commerce), cet écart est signalé sur la révision.
 * Habitation : l'envoi par l'application vaut nouvelle demande datée et déplace l'effet à sa
 * date (décision B du 17/12/2026, `isDatedDemandCase`) ; triennale : courriel informatif
 * (décision du 16/12/2026), l'écart se règle à la main.
 * Même seuil que `notificationAfterEffectError` : effet strictement antérieur au jour donné.
 */
export function isEffectWithoutDemand(
  input: { regime: IndexationRegime; status: string; effectiveDate: Date; notifiedAt: Date | null },
  now: Date,
): boolean {
  if (input.notifiedAt || input.status !== "VALIDEE" || !isEffectOnRequestRegime(input.regime)) return false;
  return toParisDay(input.effectiveDate).getTime() < toParisDay(now).getTime();
}
