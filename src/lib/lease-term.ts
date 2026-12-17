/**
 * Terme d'un bail et reconduction tacite (B11).
 *
 * Un bail arrivé à sa date de fin contractuelle sans congé ni résiliation
 * continue de produire ses effets :
 * - habitation vide (art. 10 loi n° 89-462) : reconduit tacitement pour 3 ans
 *   (bailleur personne physique ou défini à l'article 13) ou 6 ans (bailleur
 *   personne morale), quelle que soit la durée initiale — case « Bailleur
 *   personne physique ou assimilé » de la société (`lessor-type.ts`, décision
 *   du 16/12/2026) ;
 * - meublé (art. 25-7) : reconduit pour un an ;
 * - colocation, sous-location : selon la case « Logement meublé » du bail
 *   (`lease-furnished.ts`, décision du 16/12/2026) — meublé 1 an, vide 3 ou
 *   6 ans ; non renseignée → règle antérieure (durée du bail, au moins un an),
 *   avertissement « terme à vérifier » sur la fiche et dans l'alerte ;
 * - bail professionnel (art. 57 A loi n° 86-1290) : reconduit pour sa durée ;
 * - bail commercial (art. L145-9 C. com.) : tacite prolongation pour une durée
 *   indéterminée (congé six mois à l'avance, pour le dernier jour d'un
 *   trimestre civil) ;
 * - bail dérogatoire (art. L145-5) : locataire laissé en possession plus d'un
 *   mois après le terme → nouveau bail soumis au statut des baux commerciaux ;
 * - bail étudiant, mobilité, saisonnier, convention précaire, baux longs :
 *   pas de reconduction — le bail est échu.
 *
 * Sortie du locataire (audit A542, 16/12/2026) : seule une sortie du jour ou
 * passée termine le bail (`TERMINE`). Une sortie PROGRAMMÉE (`isScheduledExit`)
 * ne remplace pas le terme en cours : le calcul ci-dessus s'applique, et la
 * sortie prévue est exposée à part (`scheduledExit`, mention dans `detail`).
 *
 * Fonctions pures ; `now` injectable pour les tests.
 *
 * Convention de la date de fin (A212) : `endDate` = début + durée en mois,
 * bornée au dernier jour du mois (`computeLeaseEndDate`, `lease-creation.ts`) —
 * bail de 3 ans du 01/01/2026 : endDate 01/01/2029 (échéance), bail d'un mois
 * du 31/01/2026 : 28/02/2026. Les reconductions ajoutent leur période à cette date.
 */

import { addMonthsClamped } from "@/lib/date-months";
import { unfurnishedLeaseTermMonths } from "@/lib/lessor-type";
import { isScheduledExit } from "@/lib/lease-exit-date";
import { SUBLEASE_ESTIMATE_NOTE, SUBLEASE_PRINCIPAL_LEASE_NOTE } from "@/lib/lease-furnished";

export type LeaseTermRegime =
  | "EN_COURS" // terme contractuel non atteint
  | "RECONDUCTION" // reconduction tacite pour une nouvelle période
  | "PROLONGATION" // tacite prolongation à durée indéterminée
  | "REQUALIFICATION" // dérogatoire devenu bail commercial
  | "ECHU" // terme atteint, pas de reconduction légale
  | "TERMINE"; // bail résilié / locataire sorti

export type LeaseTermInput = {
  leaseType: string;
  status: string;
  startDate: Date | string;
  endDate: Date | string | null;
  durationMonths?: number | null;
  exitDate?: Date | string | null;
  /** Bailleur personne physique ou défini à l'article 13 (`Society.naturalPersonLessor`). */
  naturalPersonLessor: boolean;
  /** Colocation, sous-location : logement meublé (`Lease.isFurnished`) ; null = inconnu. */
  isFurnished: boolean | null;
};

export type LeaseTermStatus = {
  regime: LeaseTermRegime;
  /** Le bail continue de courir (facturation, listes, alertes). */
  isRunning: boolean;
  /** Fin de la période en cours (après reconductions) ; null = durée indéterminée. */
  currentTermEnd: Date | null;
  /** Nombre de reconductions tacites intervenues. */
  renewals: number;
  /** Libellé court (badge) ; null si rien à signaler. */
  shortLabel: string | null;
  /** Explication complète (infobulle, fiche du bail). */
  detail: string | null;
  /** Sortie du locataire programmée (date future) ; null sinon. Le terme en cours reste `currentTermEnd`. */
  scheduledExit: Date | null;
};

type RenewalRule = (durationMonths: number, naturalPersonLessor: boolean, isFurnished: boolean | null) => number;

/**
 * Colocation / sous-location : meublé 1 an, vide 3 ou 6 ans ; inconnu → règle
 * antérieure au 16/12/2026 (durée du bail, au moins un an), sans reconduction
 * forcée à un an — décision du 16/12/2026 « ancienne règle + avertissement ».
 */
const furnishedOrUnfurnished: RenewalRule = (d, natural, furnished) => {
  if (furnished === true) return 12;
  if (furnished === false) return unfurnishedLeaseTermMonths(natural);
  return Math.max(12, d);
};

const RENEWAL_MONTHS_BY_TYPE: Record<string, RenewalRule> = {
  // Habitation vide (art. 10) : 3 ou 6 ans selon le bailleur, quelle que soit la durée initiale.
  HABITATION: (_d, natural) => unfurnishedLeaseTermMonths(natural),
  ANAH: (_d, natural) => unfurnishedLeaseTermMonths(natural),
  MIXTE: (_d, natural) => unfurnishedLeaseTermMonths(natural),
  GLISSANT: (_d, natural) => unfurnishedLeaseTermMonths(natural),
  // Colocation et sous-location : case « Logement meublé » du bail (décision du 16/12/2026) ;
  // pour une sous-location, terme présenté comme une estimation (décision du 17/12/2026).
  COLOCATION: furnishedOrUnfurnished,
  SOUS_LOCATION: furnishedOrUnfurnished,
  MEUBLE: () => 12,
  BAIL_PROFESSIONNEL: (d) => Math.max(72, d),
  RURAL: (d) => Math.max(108, d),
};

/**
 * Durée, en mois, d'une période de reconduction tacite du bail : habitation
 * vide 3 ans (bailleur personne physique ou défini à l'article 13) ou 6 ans
 * (bailleur personne morale), quelle que soit la durée initiale ; meublé 1 an ;
 * colocation et sous-location selon `isFurnished` (meublé 1 an, vide comme
 * ci-dessus, inconnu : durée du bail, au moins un an — règle antérieure) ;
 * null si le type de bail n'est pas reconduit tacitement (étudiant, mobilité…).
 * Fonction unique, partagée par le terme du bail et par le gel DPE (date du
 * contrat en cours, `dpeFreezeStartDate`, `rent-revision-proposal.ts`) —
 * décision du 16/12/2026.
 */
export function tacitRenewalPeriodMonths(
  leaseType: string,
  durationMonths: number | null | undefined,
  naturalPersonLessor: boolean,
  isFurnished: boolean | null = null,
): number | null {
  const rule = RENEWAL_MONTHS_BY_TYPE[leaseType];
  return rule ? rule(durationMonths ?? 0, naturalPersonLessor, isFurnished) : null;
}

/**
 * Qualité du bailleur d'un bail lu avec `society: { select: { naturalPersonLessor: true } }`.
 * Société absente (lecture partielle) → valeur par défaut de la colonne : personne morale.
 */
export function naturalPersonLessorOf(lease: { society?: { naturalPersonLessor?: boolean | null } | null }): boolean {
  return lease.society?.naturalPersonLessor ?? false;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

function fmt(date: Date): string {
  return date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
}

export function getLeaseTermStatus(lease: LeaseTermInput, now: Date = new Date()): LeaseTermStatus {
  const exit = lease.exitDate ? toDate(lease.exitDate) : null;
  // A542 : une sortie future ne termine pas le bail ; le terme en cours est conservé.
  const scheduledExit = exit && lease.status !== "RESILIE" && isScheduledExit(exit, now) ? exit : null;
  const status = computeTermStatus({ ...lease, exitDate: scheduledExit ? null : lease.exitDate }, now);
  if (!scheduledExit) return { ...status, scheduledExit: null };
  const note = `Sortie du locataire programmée le ${fmt(scheduledExit)}.`;
  return { ...status, scheduledExit, detail: status.detail ? `${status.detail} ${note}` : note };
}

function computeTermStatus(lease: LeaseTermInput, now: Date): Omit<LeaseTermStatus, "scheduledExit"> {
  if (lease.status === "RESILIE" || lease.exitDate) {
    return {
      regime: "TERMINE",
      isRunning: false,
      currentTermEnd: lease.endDate ? toDate(lease.endDate) : null,
      renewals: 0,
      shortLabel: null,
      detail: null,
    };
  }
  const endDate = lease.endDate ? toDate(lease.endDate) : null;
  if (!endDate || endDate.getTime() >= now.getTime()) {
    return { regime: "EN_COURS", isRunning: true, currentTermEnd: endDate, renewals: 0, shortLabel: null, detail: null };
  }

  const period = tacitRenewalPeriodMonths(
    lease.leaseType,
    lease.durationMonths,
    lease.naturalPersonLessor,
    lease.isFurnished,
  );
  if (period !== null) {
    let termEnd = endDate;
    let renewals = 0;
    while (termEnd.getTime() < now.getTime() && renewals < 100) {
      termEnd = addMonthsClamped(termEnd, period);
      renewals += 1;
    }
    const years = period % 12 === 0 ? `${period / 12} an${period > 12 ? "s" : ""}` : `${period} mois`;
    // Sous-location : terme reconduit présenté comme une estimation (décision du
    // 17/12/2026, « Estimation signalée ») — l'art. 8 écarte les art. 10 et 25-7.
    if (lease.leaseType === "SOUS_LOCATION") {
      return {
        regime: "RECONDUCTION",
        isRunning: true,
        currentTermEnd: termEnd,
        renewals,
        shortLabel: "Reconduction estimée",
        detail: `Terme initial du ${fmt(endDate)} dépassé sans congé : terme estimé au ${fmt(termEnd)} (reconduction de ${years}${
          renewals > 1 ? `, ${renewals} fois` : ""
        }) — ${SUBLEASE_ESTIMATE_NOTE} ; ${SUBLEASE_PRINCIPAL_LEASE_NOTE}.`,
      };
    }
    return {
      regime: "RECONDUCTION",
      isRunning: true,
      currentTermEnd: termEnd,
      renewals,
      shortLabel: "Reconduit tacitement",
      detail: `Terme initial du ${fmt(endDate)} dépassé sans congé : bail reconduit tacitement pour ${years}${
        renewals > 1 ? ` (${renewals} reconductions)` : ""
      }, jusqu'au ${fmt(termEnd)}.`,
    };
  }

  if (lease.leaseType === "COMMERCIAL_369") {
    return {
      regime: "PROLONGATION",
      isRunning: true,
      currentTermEnd: null,
      renewals: 0,
      shortLabel: "Tacite prolongation",
      detail: `Terme du ${fmt(endDate)} dépassé sans congé ni demande de renouvellement : le bail se prolonge tacitement pour une durée indéterminée (art. L145-9 du code de commerce). Congé à délivrer six mois à l'avance, pour le dernier jour d'un trimestre civil.`,
    };
  }

  if (lease.leaseType === "DEROGATOIRE") {
    const oneMonthAfter = addMonthsClamped(endDate, 1);
    if (now.getTime() > oneMonthAfter.getTime()) {
      return {
        regime: "REQUALIFICATION",
        isRunning: true,
        currentTermEnd: null,
        renewals: 0,
        shortLabel: "Devenu bail commercial",
        detail: `Locataire resté en place plus d'un mois après le terme du ${fmt(endDate)} : un nouveau bail soumis au statut des baux commerciaux s'est formé (art. L145-5 du code de commerce). Créez un bail commercial 3/6/9 pour en tenir compte.`,
      };
    }
    return {
      regime: "ECHU",
      isRunning: true,
      currentTermEnd: endDate,
      renewals: 0,
      shortLabel: "Terme atteint",
      detail: `Bail dérogatoire arrivé à son terme le ${fmt(endDate)}. Si le locataire reste en place plus d'un mois sans opposition, un bail commercial se forme (art. L145-5).`,
    };
  }

  return {
    regime: "ECHU",
    isRunning: true,
    currentTermEnd: endDate,
    renewals: 0,
    shortLabel: "Échu",
    detail: `Bail arrivé à son terme le ${fmt(endDate)}, non reconductible tacitement : enregistrez la sortie du locataire ou un nouveau bail.`,
  };
}
