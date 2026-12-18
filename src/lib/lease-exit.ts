/**
 * Sortie du locataire (B7) : préavis, date de sortie, dépôt de garantie et
 * solde de tout compte. Fonctions pures (aucun accès base), partagées entre
 * les actions serveur et le panneau de la fiche bail.
 *
 * Sources : loi n° 89-462 du 6 juillet 1989 art. 15 (bail vide), 25-8 (meublé),
 * 25-12 (mobilité), 22 (dépôt de garantie) ; code de commerce L145-4, L145-9 ;
 * loi n° 86-1290 art. 57 A (bail professionnel).
 *
 * Colocation (relecture R15, 17/12/2026) : la case « Logement meublé »
 * (`Lease.isFurnished`) fixe le régime — meublé : art. 25-8 (titre Ier bis, champ
 * défini à l'art. 25-3 ; l'art. 15 n'y figure pas parmi les articles applicables) ;
 * vide : art. 15 I ; non renseignée : ancienne règle (logement vide) et
 * avertissement (décision du 16/12/2026).
 *
 * Sous-location (décision du 17/12/2026, « Selon le contrat ») : « Les autres
 * dispositions de la présente loi ne sont pas applicables au contrat de
 * sous-location » (art. 8, dernière phrase) — aucun délai légal calculé, ni
 * préavis réduit ni congé motivé ; la case « Logement meublé » est sans effet sur
 * le préavis.
 */

import { toUtcDay } from "@/lib/lease-exit-prorata";
import { getParisDateParts } from "@/lib/paris-date";
import { IS_FURNISHED_MISSING_WARNING, isFurnishedMissing, leaseAsksFurnished } from "@/lib/lease-furnished";

export type NoticeGivenBy = "LOCATAIRE" | "BAILLEUR";

/**
 * Refus d'une résiliation par simple changement de statut : un bail ne se
 * résilie que par la sortie du locataire (prorata final, dépôt de garantie,
 * solde de tout compte).
 */
export const LEASE_TERMINATION_VIA_EXIT_ERROR =
  "Pour résilier le bail, utilisez « Résilier / Sortie du locataire » sur la fiche du bail : la dernière échéance est facturée au prorata et la restitution du dépôt de garantie est suivie jusqu'au solde de tout compte.";

/** Ancre de la fiche bail qui ouvre la fenêtre de sortie du locataire. */
export const LEASE_EXIT_HASH = "resilier";

/** Motifs de préavis réduit à un mois (art. 15 I loi 1989). */
export const REDUCED_NOTICE_REASONS = {
  ZONE_TENDUE: "Logement situé en zone tendue",
  MUTATION: "Mutation professionnelle",
  PERTE_EMPLOI: "Perte d'emploi",
  NOUVEL_EMPLOI: "Nouvel emploi consécutif à une perte d'emploi",
  PREMIER_EMPLOI: "Premier emploi",
  SANTE: "État de santé justifiant un changement de domicile",
  MINIMA_SOCIAUX: "Bénéficiaire du RSA ou de l'AAH",
  LOGEMENT_SOCIAL: "Attribution d'un logement social",
  VIOLENCES: "Ordonnance de protection / violences conjugales",
} as const;
export type ReducedNoticeReason = keyof typeof REDUCED_NOTICE_REASONS;

type NoticeFamily = "VIDE" | "MEUBLE" | "MOBILITE" | "COMMERCIAL" | "PROFESSIONNEL" | "SOUS_LOCATION" | "AUTRE";

/**
 * Régime de congé par type de bail. COLOCATION : « VIDE » est la règle par défaut
 * (case « Logement meublé » non renseignée ou décochée) ; `noticeFamilyOf` la classe
 * en « MEUBLE » quand la case est cochée. SOUS_LOCATION : stipulations du contrat
 * (art. 8), meublée ou vide. Ne jamais lire cette table directement : passer par
 * `noticeFamilyOf`.
 */
const FAMILY_BY_TYPE: Record<string, NoticeFamily> = {
  HABITATION: "VIDE",
  ANAH: "VIDE",
  MIXTE: "VIDE",
  GLISSANT: "VIDE",
  COLOCATION: "VIDE",
  SOUS_LOCATION: "SOUS_LOCATION",
  MEUBLE: "MEUBLE",
  ETUDIANT: "MEUBLE",
  MOBILITE: "MOBILITE",
  COMMERCIAL_369: "COMMERCIAL",
  BAIL_PROFESSIONNEL: "PROFESSIONNEL",
};

/**
 * Baux soumis à la loi de 1989 (majoration de 10 % pour restitution tardive du dépôt).
 * Sans la sous-location (décision du 17/12/2026, « Retirer la majoration ») : « Les
 * autres dispositions de la présente loi ne sont pas applicables au contrat de
 * sous-location » (art. 8, dernière phrase).
 */
const LOI_1989_TYPES: ReadonlySet<string> = new Set([
  "HABITATION", "ANAH", "MIXTE", "GLISSANT", "COLOCATION", "MEUBLE", "ETUDIANT", "MOBILITE",
]);

export function isLoi1989Lease(leaseType: string): boolean {
  return LOI_1989_TYPES.has(leaseType);
}

/** Types dont le préavis dépend de la case « Logement meublé » (la sous-location suit son contrat). */
const FURNISHED_NOTICE_LEASE_TYPES: ReadonlySet<string> = new Set(["COLOCATION"]);

/** Le préavis de ce bail dépend-il de la case « Logement meublé » ? */
export function noticeDependsOnFurnished(leaseType: string): boolean {
  return FURNISHED_NOTICE_LEASE_TYPES.has(leaseType) && leaseAsksFurnished(leaseType);
}

/**
 * Régime de congé d'un bail : colocation meublée (case cochée) → meublé
 * (art. 25-8) ; sinon selon le type (colocation sans case : ancienne règle,
 * logement vide ; sous-location : contrat, quelle que soit la case).
 */
function noticeFamilyOf(leaseType: string, isFurnished?: boolean | null): NoticeFamily {
  if (noticeDependsOnFurnished(leaseType) && isFurnished === true) return "MEUBLE";
  return FAMILY_BY_TYPE[leaseType] ?? "AUTRE";
}

/** Le préavis réduit à un mois est-il possible (bail vide, congé du locataire) ? */
export function canReduceNotice(leaseType: string, givenBy: NoticeGivenBy, isFurnished?: boolean | null): boolean {
  return givenBy === "LOCATAIRE" && noticeFamilyOf(leaseType, isFurnished) === "VIDE";
}

export type NoticeRule = {
  /** Durée du préavis en mois ; null = congé impossible pour cette partie. */
  months: number | null;
  basis: string;
  /** Le congé doit viser le terme du bail (congé du bailleur). */
  forTerm: boolean;
  note: string | null;
  /**
   * Délais fixés par le seul contrat (sous-location, art. 8) : aucun préavis ni date
   * de sortie calculés.
   */
  contractual?: boolean;
};

/** Base affichée du préavis d'une sous-location (décision du 17/12/2026). */
export const SUBLEASE_NOTICE_BASIS = "délais prévus au contrat de sous-location (art. 8 de la loi du 6 juillet 1989)";

/**
 * Préavis d'un congé. `isFurnished` : case « Logement meublé » d'une colocation ou
 * d'une sous-location (ignorée pour les autres types).
 */
export function getNoticeRule(
  leaseType: string,
  givenBy: NoticeGivenBy,
  reducedNotice = false,
  isFurnished?: boolean | null,
): NoticeRule {
  const family = noticeFamilyOf(leaseType, isFurnished);
  const tenant = givenBy === "LOCATAIRE";
  switch (family) {
    case "VIDE":
      return tenant
        ? {
            months: reducedNotice ? 1 : 3,
            basis: "art. 15 I de la loi du 6 juillet 1989",
            forTerm: false,
            note: reducedNotice ? "Préavis réduit : le motif doit être justifié lors de l'envoi du congé." : null,
          }
        : {
            months: 6,
            basis: "art. 15 I de la loi du 6 juillet 1989",
            forTerm: true,
            note: "Congé pour vendre, reprendre ou motif légitime et sérieux, au moins six mois avant le terme.",
          };
    case "MEUBLE":
      return tenant
        ? { months: 1, basis: "art. 25-8 de la loi du 6 juillet 1989", forTerm: false, note: null }
        : {
            months: 3,
            basis: "art. 25-8 de la loi du 6 juillet 1989",
            forTerm: true,
            note: "Congé motivé, au moins trois mois avant le terme.",
          };
    case "MOBILITE":
      return tenant
        ? { months: 1, basis: "art. 25-12 de la loi du 6 juillet 1989", forTerm: false, note: null }
        : {
            months: null,
            basis: "art. 25-12 de la loi du 6 juillet 1989",
            forTerm: true,
            note: "Le bailleur ne peut pas donner congé : le bail mobilité prend fin à son terme.",
          };
    case "COMMERCIAL":
      return tenant
        ? {
            months: 6,
            basis: "art. L145-4 du code de commerce",
            forTerm: false,
            note: "Congé à l'expiration d'une période triennale, par acte extrajudiciaire ou lettre recommandée.",
          }
        : {
            months: 6,
            basis: "art. L145-9 du code de commerce",
            forTerm: true,
            note: "Congé par acte extrajudiciaire, pour le terme du bail ou, en tacite prolongation, pour le dernier jour d'un trimestre civil.",
          };
    case "PROFESSIONNEL":
      return tenant
        ? { months: 6, basis: "art. 57 A de la loi du 23 décembre 1986", forTerm: false, note: null }
        : {
            months: 6,
            basis: "art. 57 A de la loi du 23 décembre 1986",
            forTerm: true,
            note: "Congé au moins six mois avant le terme.",
          };
    case "SOUS_LOCATION":
      return {
        months: 0,
        basis: SUBLEASE_NOTICE_BASIS,
        forTerm: false,
        contractual: true,
        note: "La loi du 6 juillet 1989 ne s'applique pas au contrat de sous-location, hors son article 8 : appliquez les délais du contrat ; aucune date de sortie n'est calculée.",
      };
    default:
      return {
        months: 0,
        basis: "stipulations du contrat",
        forTerm: false,
        note: "Pas de préavis légal pour ce type de bail : se reporter au contrat.",
      };
  }
}

/**
 * Plus long délai de congé calculé par `getNoticeRule` (toutes familles, deux parties,
 * case « Logement meublé » cochée ou non). Sert à la fenêtre de déduplication des
 * alertes d'échéance (`lease-renewal-alert.ts`).
 */
export const LONGEST_NOTICE_RULE_MONTHS: number = Math.max(
  0,
  ...Object.keys(FAMILY_BY_TYPE).flatMap((leaseType) =>
    (["BAILLEUR", "LOCATAIRE"] as const).flatMap((party) =>
      [true, false].map((furnished) => getNoticeRule(leaseType, party, false, furnished).months ?? 0),
    ),
  ),
);

export function addMonthsUtc(date: Date, months: number): Date {
  const d = toUtcDay(date);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, lastDay)));
}

function lastDayOfCivilQuarterOnOrAfter(date: Date): Date {
  const d = toUtcDay(date);
  const quarterEndMonth = Math.floor(d.getUTCMonth() / 3) * 3 + 3;
  return new Date(Date.UTC(d.getUTCFullYear(), quarterEndMonth, 0));
}

function fmt(date: Date): string {
  return date.toLocaleDateString("fr-FR", { timeZone: "UTC" });
}

/** Avertissement d'un congé sur une colocation sans case « Logement meublé ». */
export const FURNISHED_MISSING_NOTICE_WARNING = `${IS_FURNISHED_MISSING_WARNING}. Préavis calculé selon la règle du logement vide (art. 15 I de la loi du 6 juillet 1989) ; en meublé (art. 25-8) : 3 mois pour le congé du bailleur, 1 mois pour celui du locataire.`;

export type NoticeComputation = {
  rule: NoticeRule;
  /** Fin du préavis (réception du congé + durée). */
  noticeEndDate: Date | null;
  /** Date de sortie à retenir (fin du préavis, échéance triennale ou terme). */
  exitDate: Date | null;
  warnings: string[];
};

/**
 * Calcule la date de sortie à partir de la date de réception du congé.
 * `currentTermEnd` = fin de la période en cours (après reconduction) ; null en
 * tacite prolongation d'un bail commercial.
 */
export function computeNotice(params: {
  leaseType: string;
  givenBy: NoticeGivenBy;
  noticeDate: Date;
  reducedNotice?: boolean;
  leaseStartDate: Date;
  currentTermEnd: Date | null;
  /** Colocation, sous-location : case « Logement meublé » (null = non renseignée). */
  isFurnished?: boolean | null;
}): NoticeComputation {
  const reduced = Boolean(params.reducedNotice) && canReduceNotice(params.leaseType, params.givenBy, params.isFurnished);
  const rule = getNoticeRule(params.leaseType, params.givenBy, reduced, params.isFurnished);
  const warnings: string[] = [];
  // Colocation sans case : ancienne règle (logement vide), avec avertissement (décision du
  // 16/12/2026). Sans objet pour une sous-location (préavis selon le contrat).
  if (noticeDependsOnFurnished(params.leaseType) && isFurnishedMissing(params.leaseType, params.isFurnished)) {
    warnings.push(FURNISHED_MISSING_NOTICE_WARNING);
  }
  if (rule.contractual) return { rule, noticeEndDate: null, exitDate: null, warnings };
  if (rule.months === null) {
    return { rule, noticeEndDate: null, exitDate: params.currentTermEnd, warnings: [...warnings, ...(rule.note ? [rule.note] : [])] };
  }
  const noticeEndDate = addMonthsUtc(params.noticeDate, rule.months);
  const family = noticeFamilyOf(params.leaseType, params.isFurnished);

  // Locataire d'un bail commercial : sortie à la fin d'une période triennale.
  if (family === "COMMERCIAL" && params.givenBy === "LOCATAIRE") {
    let k = 1;
    let triennial = addMonthsUtc(params.leaseStartDate, 36);
    while (triennial.getTime() < noticeEndDate.getTime() && k < 40) {
      k += 1;
      triennial = addMonthsUtc(params.leaseStartDate, 36 * k);
    }
    // La période triennale s'achève la veille de l'anniversaire.
    const exitDate = new Date(triennial.getTime() - 86_400_000);
    if (exitDate.getTime() < noticeEndDate.getTime()) {
      const next = addMonthsUtc(params.leaseStartDate, 36 * (k + 1));
      return { rule, noticeEndDate, exitDate: new Date(next.getTime() - 86_400_000), warnings };
    }
    return { rule, noticeEndDate, exitDate, warnings };
  }

  if (rule.forTerm) {
    // Bail commercial en tacite prolongation : dernier jour d'un trimestre civil.
    if (family === "COMMERCIAL" && params.currentTermEnd === null) {
      return { rule, noticeEndDate, exitDate: lastDayOfCivilQuarterOnOrAfter(noticeEndDate), warnings };
    }
    const term = params.currentTermEnd ? toUtcDay(params.currentTermEnd) : null;
    if (term && noticeEndDate.getTime() > term.getTime()) {
      warnings.push(
        `Congé délivré moins de ${rule.months} mois avant le terme du ${fmt(term)} : il ne produit pas effet pour ce terme (${rule.basis}).`,
      );
    }
    return { rule, noticeEndDate, exitDate: term ?? noticeEndDate, warnings };
  }

  return { rule, noticeEndDate, exitDate: noticeEndDate, warnings };
}

/**
 * Délai légal de restitution du dépôt (art. 22) applicable à ce bail ? Non pour une
 * sous-location (décision du 17/12/2026, « Plus d'échéance ») : « Les autres
 * dispositions de la présente loi ne sont pas applicables au contrat de
 * sous-location » (art. 8) — ni date limite, ni état « en retard », ni majoration.
 */
export function hasDepositRefundDeadline(leaseType: string): boolean {
  return leaseType !== "SOUS_LOCATION";
}

/** Restitution du dépôt d'une sous-location : texte de l'événement de sortie et de la fenêtre de sortie. */
export const SUBLEASE_DEPOSIT_REFUND_TEXT =
  "Restitution du dépôt de garantie selon le contrat de sous-location (la loi du 6 juillet 1989 ne s'applique pas au contrat de sous-location, hors son art. 8).";

/**
 * Sortie d'une sous-location enregistrée sous l'ancienne règle : la description stockée
 * cite l'art. 22 (« restitution du dépôt sous un mois », « due au plus tard le … »).
 * Correction à l'affichage seulement, la base n'est pas réécrite : ces phrases sont
 * remplacées par le texte actuel. Les autres événements et baux sont rendus tels quels.
 */
export function exitEventDescriptionForDisplay(
  leaseType: string,
  event: { type: string; title: string; description: string | null },
): string | null {
  if (leaseType !== "SOUS_LOCATION" || event.type !== "AUTRE" || event.title !== EXIT_EVENT_TITLE || !event.description) {
    return event.description;
  }
  if (!/art\. 22 de la loi du 6 juillet 1989/.test(event.description)) return event.description;
  const lines = event.description
    .split("\n")
    .filter((line) => !/^Restitution du dépôt de garantie due au plus tard le .*\(art\. 22 de la loi du 6 juillet 1989\)\.$/.test(line))
    .map((line) =>
      line.replace(/ : restitution du dépôt sous (?:un|deux) mois\.$/, "."),
    );
  if (!lines.includes(SUBLEASE_DEPOSIT_REFUND_TEXT)) lines.push(SUBLEASE_DEPOSIT_REFUND_TEXT);
  return lines.join("\n");
}

/** Échéance de restitution du dépôt : 1 mois si l'état des lieux de sortie est conforme, 2 mois sinon (art. 22). */
export function computeDepositRefundDueDate(keysReturnedAt: Date, inventoryConforms: boolean): Date {
  return addMonthsUtc(keysReturnedAt, inventoryConforms ? 1 : 2);
}

/**
 * Majoration pour restitution tardive (art. 22) : 10 % du loyer mensuel hors
 * charges par période mensuelle commencée en retard. Baux loi 1989 seulement.
 */
export function computeDepositLatePenalty(params: {
  leaseType: string;
  monthlyRentHT: number;
  dueDate: Date;
  /** Date de restitution effective, ou date du jour si non restitué. */
  referenceDate: Date;
}): { monthsLate: number; amount: number } {
  if (!isLoi1989Lease(params.leaseType)) return { monthsLate: 0, amount: 0 };
  return latePenaltyByArticle22(params.monthlyRentHT, params.dueDate, params.referenceDate);
}

/** Calcul de l'art. 22, sans condition sur le type de bail. */
function latePenaltyByArticle22(monthlyRentHT: number, dueDate: Date, referenceDate: Date): { monthsLate: number; amount: number } {
  const params = { monthlyRentHT, dueDate, referenceDate };
  const due = toUtcDay(params.dueDate);
  const ref = toUtcDay(params.referenceDate);
  if (ref.getTime() <= due.getTime()) return { monthsLate: 0, amount: 0 };
  let monthsLate = 0;
  while (addMonthsUtc(due, monthsLate).getTime() < ref.getTime() && monthsLate < 600) monthsLate += 1;
  return { monthsLate, amount: Math.round(params.monthlyRentHT * 0.1 * monthsLate * 100) / 100 };
}

export type FinalStatementInput = {
  depositHeld: number;
  retentions: Array<{ reason: string; amount: number }>;
  /** Solde du compte locataire (positif = dû par le locataire), factures validées. */
  tenantBalance: number;
  /** Factures de sortie en brouillon (non encore dans le solde). */
  draftInvoicesTTC: number;
  /** Restitutions déjà versées. */
  refundsPaid: number;
  latePenalty: number;
};

export type FinalStatement = {
  depositHeld: number;
  totalRetentions: number;
  balanceDue: number;
  /** Positif : à reverser au locataire ; négatif : reste dû par le locataire. */
  net: number;
  refundsPaid: number;
  latePenalty: number;
  remainingToRefund: number;
  remainingDueByTenant: number;
};

const r2 = (value: number): number => Math.round(value * 100) / 100;

/** Solde de tout compte : dépôt − retenues − sommes dues (+ majoration de retard). */
export function computeFinalStatement(input: FinalStatementInput): FinalStatement {
  const totalRetentions = r2(input.retentions.reduce((sum, r) => sum + r.amount, 0));
  const balanceDue = r2(input.tenantBalance + input.draftInvoicesTTC);
  const net = r2(input.depositHeld - totalRetentions - balanceDue + input.latePenalty);
  const remaining = r2(net - input.refundsPaid);
  return {
    depositHeld: r2(input.depositHeld),
    totalRetentions,
    balanceDue,
    net,
    refundsPaid: r2(input.refundsPaid),
    latePenalty: r2(input.latePenalty),
    remainingToRefund: Math.max(0, remaining),
    remainingDueByTenant: Math.max(0, -remaining),
  };
}

/** Titre de l'événement juridique « sortie » (porte l'échéance de restitution du dépôt). */
export const EXIT_EVENT_TITLE = "Sortie du locataire";

/** Tolérance d'arrondi pour considérer un reste à restituer comme nul. */
export const DEPOSIT_SETTLEMENT_EPSILON = 0.005;

export type DepositMovementLike = {
  id: string;
  type: string;
  amount: number;
  reason?: string | null;
  createdAt: Date;
};

export type DepositSettlement = {
  depositHeld: number;
  /** Restitutions triées par date (la plus ancienne d'abord). */
  refunds: DepositMovementLike[];
  /** Vrai seulement si au moins une restitution a été versée et que le reste à restituer est nul. */
  settled: boolean;
  /** Date de la restitution qui solde le dépôt (null si non soldé). */
  settledAt: Date | null;
  latePenalty: { monthsLate: number; amount: number };
  /**
   * Sous-location : majoration de retard de l'ancienne règle, reconnue par le motif de la
   * dernière restitution qui en porte un (quelle que soit sa date) ou, sans motif, par un
   * calcul de l'art. 22 égal au centime au trop-versé des restitutions datées au plus tard
   * le jour de la mise en ligne (`subleaseLatePenaltyCutover`) ; considérée comme réglée, comptée dans
   * `statement.latePenalty`, jamais présentée comme une dette du locataire.
   */
  acquiredLatePenalty: number;
  statement: FinalStatement;
  /** Restitution en retard : échéance dépassée et reste à restituer non nul (jamais pour une sous-location). */
  overdue: boolean;
};

/**
 * Sous-location, reconnaissance SANS motif (calcul exact) : une restitution compte si elle
 * est DATÉE (date de restitution saisie, `createdAt` = minuit UTC du jour saisi) au plus
 * tard le jour, à Paris, de la mise en ligne de la nouvelle règle (`cutover`, posée une
 * seule fois en base au premier affichage d'une fiche de sous-location en production :
 * `src/lib/sublease-penalty-cutover.ts`). Comparaison au jour : une restitution datée du
 * jour de la mise en ligne compte, y compris une restitution faite ce jour-là avec le
 * nouveau code dont le trop-versé égalerait l'art. 22 par coïncidence. Limite : une
 * restitution saisie après la mise en ligne mais antidatée passe aussi.
 */
export function refundDatedOnOrBeforeCutover(refundDate: Date, cutover: Date): boolean {
  const { year, month, day } = getParisDateParts(cutover);
  return refundDate.getTime() < Date.UTC(year, month - 1, day + 1);
}

/**
 * Montant « dont majoration de retard 80,00 € » du motif de la DERNIÈRE restitution qui
 * en porte un. Jamais de somme : chaque motif de l'ancienne règle portait la majoration
 * cumulée à sa date, pas la part versée ce jour-là.
 */
function lastPenaltyInReasons(refunds: DepositMovementLike[]): number | null {
  for (let i = refunds.length - 1; i >= 0; i -= 1) {
    const match = refunds[i].reason?.match(/majoration de retard\s+([\d\s\u00a0\u202f.]+(?:,\d{1,2})?)\s*€/i);
    if (!match) continue;
    const amount = Number(match[1].replace(/[\s\u00a0\u202f.]/g, "").replace(",", "."));
    if (Number.isFinite(amount)) return Math.round(amount * 100) / 100;
  }
  return null;
}

/**
 * État du dépôt de garantie, recalculé à partir des mouvements (A27, 17/12/2026).
 *
 * Le dépôt n'est soldé que si le reste à restituer est nul : le type des mouvements
 * (RESTITUTION_TOTALE) ne fait jamais foi, car la suppression d'une restitution antérieure
 * rouvre le reste dû. La majoration de retard court jusqu'à la dernière restitution si
 * celle-ci solde le dépôt, sinon jusqu'à `now`.
 */
export function computeDepositSettlement(params: {
  leaseType: string;
  monthlyRentHT: number;
  depositAmount: number;
  movements: DepositMovementLike[];
  depositRefundDueDate: Date | null;
  tenantBalance: number;
  draftInvoicesTTC: number;
  now: Date;
  /**
   * Sous-location : mise en ligne de la nouvelle règle de la majoration (valeur enregistrée
   * en base), borne de la seule reconnaissance sans motif. Absente (tests, base sans
   * valeur) : borne « maintenant » (`now`).
   */
  subleaseLatePenaltyCutover?: Date | null;
}): DepositSettlement {
  const { movements } = params;
  const sum = (types: string[]) => movements.filter((m) => types.includes(m.type)).reduce((s, m) => s + m.amount, 0);
  const received = sum(["ENCAISSEMENT"]);
  const depositHeld = received > 0 ? received : params.depositAmount;
  const refunds = movements
    .filter((m) => m.type === "RESTITUTION_PARTIELLE" || m.type === "RESTITUTION_TOTALE")
    .slice()
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const retentions = movements.filter((m) => m.type === "RETENUE").map((m) => ({ reason: m.reason ?? "", amount: m.amount }));
  const refundsPaid = sum(["RESTITUTION_PARTIELLE", "RESTITUTION_TOTALE"]);

  const penaltyAt = (referenceDate: Date) =>
    params.depositRefundDueDate && depositHeld > 0
      ? computeDepositLatePenalty({
          leaseType: params.leaseType,
          monthlyRentHT: params.monthlyRentHT,
          dueDate: params.depositRefundDueDate,
          referenceDate,
        })
      : { monthsLate: 0, amount: 0 };
  const statementWith = (latePenalty: number) =>
    computeFinalStatement({
      depositHeld,
      retentions,
      tenantBalance: params.tenantBalance,
      draftInvoicesTTC: params.draftInvoicesTTC,
      refundsPaid,
      latePenalty,
    });

  const lastRefund = refunds.length > 0 ? refunds[refunds.length - 1] : null;

  // Sous-location, majoration déjà versée sous l'ancienne règle :
  // - motif d'abord, SANS borne de date (« Motif sans date ») : le motif « dont majoration
  //   de retard … € » n'est écrit que par l'ancien code (`recordDepositRefund` ne l'écrit
  //   jamais pour une sous-location, test « aucun autre écrivain du motif ») ; montant du
  //   motif de la dernière restitution qui en porte un (jamais de somme), lecture
  //   littérale plafonnée au total restitué, pas au trop-versé : si la restitution ne
  //   dépassait pas le dépôt, la majoration du motif, non versée, redevient à restituer ;
  // - sans motif (« calcul exact ») : seules les restitutions datées au plus tard le jour
  //   de la mise en ligne comptent (`refundDatedOnOrBeforeCutover`) ; calcul de l'art. 22 à
  //   la date de la dernière d'entre elles, retenu seulement s'il égale au centime le
  //   trop-versé sur le dépôt (dépôt − retenues) ; sinon rien n'est acquis et le trop-versé
  //   reste dû par le locataire (doublon, faute de frappe). Le solde du compte locataire
  //   n'entre pas dans ce rapprochement : une dette ultérieure n'efface jamais la créance.
  const acquiredLatePenalty = (() => {
    if (hasDepositRefundDeadline(params.leaseType) || !params.depositRefundDueDate || depositHeld <= 0) return 0;
    if (refunds.length === 0) return 0;
    const fromReason = lastPenaltyInReasons(refunds);
    if (fromReason !== null) return r2(Math.max(0, Math.min(fromReason, r2(refundsPaid))));
    const cutover = params.subleaseLatePenaltyCutover ?? params.now;
    const before = refunds.filter((r) => refundDatedOnOrBeforeCutover(r.createdAt, cutover));
    if (before.length === 0) return 0;
    const paidBefore = r2(before.reduce((s, r) => s + r.amount, 0));
    const totalRetentions = retentions.reduce((s, r) => s + r.amount, 0);
    const overpaidOnDeposit = r2(paidBefore - (depositHeld - totalRetentions));
    if (overpaidOnDeposit <= DEPOSIT_SETTLEMENT_EPSILON) return 0;
    const legacy = latePenaltyByArticle22(params.monthlyRentHT, params.depositRefundDueDate, before[before.length - 1].createdAt).amount;
    return Math.abs(legacy - overpaidOnDeposit) <= DEPOSIT_SETTLEMENT_EPSILON ? overpaidOnDeposit : 0;
  })();

  if (lastRefund) {
    const penaltyAtLast = penaltyAt(lastRefund.createdAt);
    const statementAtLast = statementWith(penaltyAtLast.amount + acquiredLatePenalty);
    if (statementAtLast.remainingToRefund <= DEPOSIT_SETTLEMENT_EPSILON) {
      return {
        depositHeld,
        refunds,
        settled: true,
        settledAt: lastRefund.createdAt,
        latePenalty: penaltyAtLast,
        acquiredLatePenalty,
        statement: statementAtLast,
        overdue: false,
      };
    }
  }

  const latePenalty = penaltyAt(params.now);
  const statement = statementWith(latePenalty.amount + acquiredLatePenalty);
  const overdue = Boolean(
    hasDepositRefundDeadline(params.leaseType) &&
      params.depositRefundDueDate &&
      statement.remainingToRefund > DEPOSIT_SETTLEMENT_EPSILON &&
      toUtcDay(params.now).getTime() > toUtcDay(params.depositRefundDueDate).getTime(),
  );
  return { depositHeld, refunds, settled: false, settledAt: null, latePenalty, acquiredLatePenalty, statement, overdue };
}
