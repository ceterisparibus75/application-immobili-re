/**
 * Alerte d'échéance / de renouvellement d'un bail (cron `lease-alerts`).
 *
 * Le terme pris en compte est celui de la période en cours, après reconduction
 * tacite (`getLeaseTermStatus`, `lease-term.ts`). Les délais de congé sont ceux
 * de `getNoticeRule` (`lease-exit.ts`) — loi du 6 juillet 1989 art. 15 (vide :
 * bailleur 6 mois, locataire 3 mois) et 25-8 (meublé : 3 mois / 1 mois), code de
 * commerce L145-4 et L145-9 (6 mois), loi du 23 décembre 1986 art. 57 A (6 mois).
 *
 * Règles de prudence (délai le plus long quand la loi ne fixe pas de préavis ou
 * que le type de bail est ambigu) :
 * - bail rural : congé au moins dix-huit mois avant l'expiration (art. L411-47
 *   du code rural) — 18 mois retenus pour les deux parties ;
 * - bail dérogatoire : pas de préavis légal, mais un bail commercial se forme si
 *   le locataire reste en place plus d'un mois après le terme (L145-5) — 6 mois ;
 * - sous-location : la loi du 6 juillet 1989 ne s'applique pas au contrat, hors son
 *   art. 8 (décision du 17/12/2026, « Selon le contrat ») — 6 mois, meublée ou vide,
 *   base « délais prévus au contrat de sous-location (art. 8…) » ;
 * - autres baux sans préavis légal (contrat) : 6 mois ;
 * - location saisonnière : pas d'alerte (durée < 90 jours, fin inhérente).
 *
 * L'alerte part un mois avant la date limite du congé le plus long
 * (terme − délai − 1 mois), pour laisser le temps de le délivrer. Un rappel
 * part 15 jours avant la date limite du congé du bailleur, tant qu'elle n'est
 * pas dépassée (`stage` = "RAPPEL", dédoublonné depuis `dedupeFrom`).
 *
 * Nouvelle alerte si l'échéance change (décision du 17/12/2026, relecture R15) :
 * une notification déjà envoyée ne compte que si elle annonce la même échéance
 * (`leaseRenewalAlertDedupe`) — ex. case « Logement meublé » cochée sur une
 * colocation : le terme passe du 01/07/2027 (règle antérieure) au 01/01/2027
 * (meublé), l'avis du vrai terme part. Même échéance : pas de doublon, même si
 * le lien affiché ou le délai de congé (donc la fenêtre) a changé. Un bail
 * commercial en tacite prolongation (durée indéterminée) n'a pas de terme :
 * pas d'alerte. Fonctions pures ; `now` injectable.
 */

import { addMonthsUtc, getNoticeRule, LONGEST_NOTICE_RULE_MONTHS, SUBLEASE_NOTICE_BASIS } from "@/lib/lease-exit";
import { toUtcDay } from "@/lib/lease-exit-prorata";
import { getLeaseTermStatus, type LeaseTermInput } from "@/lib/lease-term";
import { IS_FURNISHED_LABEL, IS_FURNISHED_MISSING_WARNING, isFurnishedFillHref, isFurnishedMissing, SUBLEASE_ESTIMATE_NOTE, SUBLEASE_PRINCIPAL_LEASE_NOTE } from "@/lib/lease-furnished";

/** Marge avant la date limite du congé, en mois. */
export const RENEWAL_ALERT_MARGIN_MONTHS = 1;

/** Rappel avant la date limite du congé du bailleur, en jours. */
export const RENEWAL_REMINDER_DAYS = 15;

/** Délai par défaut (mois) quand la loi ne fixe pas de préavis. */
const DEFAULT_NOTICE_MONTHS = 6;

/**
 * Règle sans délai légal de congé (relectures R16 et R17, 17/12/2026) : ni « Congé du
 * bailleur » ni « Préavis du locataire » dans la notification, phrase propre au bail
 * (`advice`, facultative) et rappel au titre neutre.
 */
export type PrudenceNotice = {
  /** Phrase de la notification (null : aucune, l'issue au terme dit l'essentiel). */
  advice: string | null;
  /** Titre du rappel. */
  reminderTitle: string;
};

/** Délais imposés (bailleur, locataire), prioritaires sur `getNoticeRule`. */
const NOTICE_OVERRIDES: Record<string, { landlord: number; tenant: number; basis: string; prudence?: PrudenceNotice }> = {
  RURAL: { landlord: 18, tenant: 18, basis: "art. L411-47 du code rural et de la pêche maritime" },
  DEROGATOIRE: {
    landlord: 6,
    tenant: 6,
    // Art. L145-5 (Légifrance, LEGIARTI000029108698) : nouveau bail statutaire si, au plus
    // tard un mois après l'échéance, le preneur « reste et est laissé en possession » ;
    // c'est l'absence d'opposition du bailleur qui compte, pas une reprise des lieux.
    basis:
      "délai de prudence ; art. L145-5 du code de commerce (nouveau bail soumis au statut des baux commerciaux si le locataire reste et est laissé en possession, sans opposition du bailleur, au-delà d'un mois après le terme)",
    prudence: { advice: null, reminderTitle: "Rappel : échéance du bail dérogatoire à examiner" },
  },
  // Sous-location (décision du 17/12/2026, « Selon le contrat ») : la loi du 6 juillet
  // 1989 ne s'applique pas, hors son art. 8 ; délai de prudence de 6 mois, meublée ou vide.
  SOUS_LOCATION: {
    landlord: DEFAULT_NOTICE_MONTHS,
    tenant: DEFAULT_NOTICE_MONTHS,
    basis: `délai de prudence ; ${SUBLEASE_NOTICE_BASIS}`,
    prudence: {
      advice: `Délai de prudence retenu : ${DEFAULT_NOTICE_MONTHS} mois avant le terme (vérifiez les délais du contrat de sous-location).`,
      reminderTitle: "Rappel : échéance de la sous-location à examiner",
    },
  },
};

/**
 * Plus longue fenêtre d'alerte possible, en mois avant le terme : plus grand délai
 * connu (délais imposés ci-dessus, délai par défaut, délais légaux de `getNoticeRule`)
 * + marge. La première alerte d'une échéance se dédoublonne depuis cette date : un
 * changement de régime qui raccourcit la fenêtre (colocation déclarée meublée) ne
 * renvoie pas l'alerte d'une même échéance.
 */
const LONGEST_ALERT_WINDOW_MONTHS =
  Math.max(
    DEFAULT_NOTICE_MONTHS,
    LONGEST_NOTICE_RULE_MONTHS,
    ...Object.values(NOTICE_OVERRIDES).flatMap((o) => [o.landlord, o.tenant]),
  ) + RENEWAL_ALERT_MARGIN_MONTHS;

const NO_ALERT_TYPES: ReadonlySet<string> = new Set(["SAISONNIER"]);

export type LeaseRenewalAlert = {
  /** Terme de la période en cours. */
  termEnd: Date;
  /** Début de la fenêtre d'alerte. */
  alertFrom: Date;
  /** Première alerte, ou rappel avant la date limite du congé du bailleur. */
  stage: "ALERTE" | "RAPPEL";
  /**
   * Une notification annonçant la même échéance créée depuis cette date vaut pour
   * l'étape en cours (pas de doublon) : début de la plus longue fenêtre possible pour
   * la première alerte, début du rappel pour le rappel.
   */
  dedupeFrom: Date;
  /** Délai de congé du bailleur (mois) ; null = le bailleur ne peut pas donner congé. */
  landlordNoticeMonths: number | null;
  /** Délai de congé du locataire (mois). */
  tenantNoticeMonths: number | null;
  /** Date limite du congé du bailleur pour le terme ; null si sans objet. */
  landlordDeadline: Date | null;
  basis: string;
  /** Ce qui se passe au terme à défaut de congé. */
  outcome: string;
  /**
   * Délai de prudence d'une règle sans délai légal (sous-location, bail dérogatoire) ;
   * null = délais légaux annoncés.
   */
  prudence: PrudenceNotice | null;
  /**
   * Sous-location : terme reconduit estimé (décision du 17/12/2026, « Estimation
   * signalée ») ; null pour les autres baux.
   */
  sublease: { termEstimated: boolean } | null;
  /**
   * Colocation ou sous-location sans case « Logement meublé » : terme calculé
   * selon la règle antérieure, à vérifier (décision du 16/12/2026).
   */
  furnishedMissing: boolean;
};

function fmt(date: Date): string {
  return date.toLocaleDateString("fr-FR", { timeZone: "UTC" });
}

/** Jour au format AAAA-MM-JJ (paramètre `echeance` du lien de la notification). */
function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function noticeMonths(
  leaseType: string,
  isFurnished: boolean | null,
): { landlord: number | null; tenant: number | null; basis: string; prudence?: PrudenceNotice } {
  const override = NOTICE_OVERRIDES[leaseType];
  if (override) return override;
  // Colocation meublée : art. 25-8 (relecture R15) ; case non renseignée : ancienne
  // règle (logement vide), signalée par `furnishedMissing`.
  const landlord = getNoticeRule(leaseType, "BAILLEUR", false, isFurnished);
  const tenant = getNoticeRule(leaseType, "LOCATAIRE", false, isFurnished);
  // Préavis « 0 » = pas de préavis légal (contrat) : délai de prudence.
  if (landlord.months === 0 && tenant.months === 0) {
    return { landlord: DEFAULT_NOTICE_MONTHS, tenant: DEFAULT_NOTICE_MONTHS, basis: "délai de prudence (stipulations du contrat)" };
  }
  const basis = landlord.basis === tenant.basis ? landlord.basis : `${landlord.basis} ; ${tenant.basis}`;
  return { landlord: landlord.months, tenant: tenant.months, basis };
}

/** Durée totale maximale des baux dérogatoires successifs (art. L145-5 du code de commerce). */
const DEROGATORY_MAX_MONTHS = 36;

/** Bail dérogatoire : effet du maintien en possession (art. L145-5, LEGIARTI000029108698). */
export const DEROGATORY_OUTCOME =
  "Si le locataire reste et est laissé en possession, sans opposition de votre part, au-delà d'un mois après le terme, un nouveau bail soumis au statut des baux commerciaux se forme (art. L145-5 du code de commerce) : pour l'éviter, manifestez votre opposition à son maintien dans les lieux, de préférence avant le terme et au plus tard dans le mois qui suit.";

/** Bail dérogatoire de moins de trois ans : un nouveau bail dérogatoire reste possible dans la limite de trois ans au total. */
export const DEROGATORY_SHORT_LEASE_RESERVE =
  "Ce bail durant moins de trois ans, un nouveau bail dérogatoire peut aussi être conclu, à condition que la durée totale des baux successifs ne dépasse pas trois ans (art. L145-5 du code de commerce).";

function outcomeAtTerm(lease: LeaseTermInput, termEnd: Date): string {
  if (lease.leaseType === "DEROGATOIRE") {
    return DEROGATORY_OUTCOME + (lease.durationMonths != null && lease.durationMonths < DEROGATORY_MAX_MONTHS ? ` ${DEROGATORY_SHORT_LEASE_RESERVE}` : "");
  }
  // Sous-location : la reconduction légale (art. 10, 25-7) ne s'applique pas au contrat (art. 8).
  if (lease.leaseType === "SOUS_LOCATION") return "À défaut de congé, le sort du bail au terme dépend du contrat de sous-location.";
  const dayAfter = new Date(termEnd.getTime() + 24 * 60 * 60 * 1000);
  const next = getLeaseTermStatus({ ...lease, endDate: termEnd, exitDate: null }, dayAfter);
  if (next.regime === "RECONDUCTION") return "À défaut de congé, le bail sera reconduit tacitement.";
  if (next.regime === "PROLONGATION") {
    return "À défaut de congé ou de demande de renouvellement, le bail se prolongera tacitement pour une durée indéterminée (art. L145-9 du code de commerce).";
  }
  return "Le bail prendra fin à son terme : préparez la sortie du locataire ou un nouveau bail.";
}

/** Alerte d'échéance à émettre aujourd'hui, ou null. */
export function getLeaseRenewalAlert(lease: LeaseTermInput, now: Date = new Date()): LeaseRenewalAlert | null {
  if (NO_ALERT_TYPES.has(lease.leaseType)) return null;
  const term = getLeaseTermStatus(lease, now);
  if (!term.isRunning || !term.currentTermEnd) return null;

  // Jour civil le plus proche : `lease-term` calcule les reconductions en heure
  // locale, ce qui peut décaler une date stockée à minuit UTC de quelques heures
  // (changement d'heure).
  const termEnd = toUtcDay(new Date(term.currentTermEnd.getTime() + 12 * 60 * 60 * 1000));
  const today = toUtcDay(now);
  if (termEnd.getTime() < today.getTime()) return null; // terme dépassé (bail échu) : hors périmètre

  const months = noticeMonths(lease.leaseType, lease.isFurnished);
  const longest = Math.max(months.landlord ?? 0, months.tenant ?? 0);
  const alertFrom = addMonthsUtc(termEnd, -(longest + RENEWAL_ALERT_MARGIN_MONTHS));
  if (today.getTime() < alertFrom.getTime()) return null;

  const landlordDeadline = months.landlord ? addMonthsUtc(termEnd, -months.landlord) : null;
  const reminderFrom = landlordDeadline
    ? new Date(landlordDeadline.getTime() - RENEWAL_REMINDER_DAYS * 24 * 60 * 60 * 1000)
    : null;
  const isReminder =
    !!reminderFrom &&
    !!landlordDeadline &&
    reminderFrom.getTime() > alertFrom.getTime() &&
    today.getTime() >= reminderFrom.getTime() &&
    today.getTime() <= landlordDeadline.getTime();

  return {
    termEnd,
    alertFrom,
    stage: isReminder ? "RAPPEL" : "ALERTE",
    dedupeFrom: isReminder ? reminderFrom! : addMonthsUtc(termEnd, -LONGEST_ALERT_WINDOW_MONTHS),
    landlordNoticeMonths: months.landlord,
    tenantNoticeMonths: months.tenant,
    landlordDeadline,
    basis: months.basis,
    outcome: outcomeAtTerm(lease, termEnd),
    prudence: months.prudence ?? null,
    sublease: lease.leaseType === "SOUS_LOCATION" ? { termEstimated: term.regime === "RECONDUCTION" } : null,
    furnishedMissing: isFurnishedMissing(lease.leaseType, lease.isFurnished),
  };
}

/** Paramètre du lien qui porte l'échéance annoncée (clé de l'occurrence, 17/12/2026). */
function withTerm(href: string, termEnd: Date): string {
  return `${href}?echeance=${isoDay(termEnd)}`;
}

/**
 * Lien de la notification : la case à renseigner si elle manque, sinon la fiche du
 * bail ; avec l'échéance annoncée (`?echeance=AAAA-MM-JJ`, ignoré par les pages).
 */
export function leaseRenewalAlertLink(alert: LeaseRenewalAlert, leaseId: string): string {
  return withTerm(alert.furnishedMissing ? isFurnishedFillHref(leaseId) : `/baux/${leaseId}`, alert.termEnd);
}

/** Texte de la notification qui annonce l'échéance (repère des notifications antérieures). */
function termSentence(termEnd: Date): string {
  return `arrive à échéance le ${fmt(termEnd)}.`;
}

/**
 * Paramètres de déduplication de l'alerte pour `notifyRecipientsOnce` (décision du
 * 17/12/2026 « Nouvelle alerte si date change ») :
 * - verrou et clé : la fiche du bail (`/baux/<id>`), quel que soit le lien affiché (R14) ;
 * - seule compte une notification qui annonce la même échéance : lien portant
 *   `?echeance=` (fiche ou case « Logement meublé »), ou notification antérieure
 *   (lien sans échéance : `/baux/<id>` ou `/baux/<id>/modifier`) dont le message
 *   contient « arrive à échéance le JJ/MM/AAAA. » ;
 * - depuis `dedupeFrom` (étape de l'alerte).
 */
export function leaseRenewalAlertDedupe(alert: LeaseRenewalAlert, leaseId: string) {
  const sheet = `/baux/${leaseId}`;
  const fill = isFurnishedFillHref(leaseId);
  return {
    link: leaseRenewalAlertLink(alert, leaseId),
    dedupeLink: sheet,
    dedupeAlsoLinks: [fill],
    since: alert.dedupeFrom,
    occurrence: {
      links: [withTerm(sheet, alert.termEnd), withTerm(fill, alert.termEnd)],
      legacyMessageContains: termSentence(alert.termEnd),
    },
  };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Texte de la notification. */
export function formatLeaseRenewalAlert(
  alert: LeaseRenewalAlert,
  context: { tenantName: string; lotLabel: string },
  now: Date = new Date(),
): { title: string; message: string } {
  const days = Math.round((alert.termEnd.getTime() - toUtcDay(now).getTime()) / (24 * 60 * 60 * 1000));
  // Phrase repère de l'échéance : ne pas la reformuler (déduplication des notifications
  // antérieures au 17/12/2026, `leaseRenewalAlertDedupe`).
  const parts = [`Le bail de ${context.tenantName} (${context.lotLabel}) ${termSentence(alert.termEnd)}`];
  // Sous-location : date estimée après reconduction, fin du bail principal ignorée (R17).
  if (alert.sublease) {
    parts.push(
      alert.sublease.termEstimated
        ? `Date de terme : ${SUBLEASE_ESTIMATE_NOTE} ; ${SUBLEASE_PRINCIPAL_LEASE_NOTE}.`
        : `${capitalize(SUBLEASE_PRINCIPAL_LEASE_NOTE)}.`,
    );
  }
  if (alert.prudence) {
    // Pas de délai légal : ni « Congé du bailleur » ni « Préavis du locataire ».
    if (alert.prudence.advice) parts.push(alert.prudence.advice);
  } else if (alert.landlordDeadline && alert.landlordNoticeMonths) {
    const passed = alert.landlordDeadline.getTime() < toUtcDay(now).getTime();
    parts.push(
      `Congé du bailleur : ${alert.landlordNoticeMonths} mois avant le terme, soit au plus tard le ${fmt(alert.landlordDeadline)}${
        passed ? " (date dépassée)" : ""
      }.`,
    );
  } else {
    parts.push("Le bailleur ne peut pas donner congé pour ce type de bail.");
  }
  if (alert.tenantNoticeMonths && !alert.prudence) parts.push(`Préavis du locataire : ${alert.tenantNoticeMonths} mois.`);
  parts.push(`Base : ${alert.basis}.`);
  parts.push(alert.outcome);
  if (alert.furnishedMissing) {
    parts.push(`${IS_FURNISHED_MISSING_WARNING}. Renseignez la case « ${IS_FURNISHED_LABEL} » du bail depuis le lien de cette alerte.`);
  }
  if (alert.stage === "RAPPEL" && alert.prudence) {
    return { title: alert.prudence.reminderTitle, message: parts.join(" ") };
  }
  if (alert.stage === "RAPPEL" && alert.landlordDeadline) {
    const left = Math.round((alert.landlordDeadline.getTime() - toUtcDay(now).getTime()) / (24 * 60 * 60 * 1000));
    return {
      title: `Rappel : congé du bailleur à délivrer ${left === 0 ? "aujourd'hui" : `dans ${left} jour${left > 1 ? "s" : ""}`}`,
      message: parts.join(" "),
    };
  }
  return { title: `Échéance du bail dans ${days} jour${days > 1 ? "s" : ""}`, message: parts.join(" ") };
}
