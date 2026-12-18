import { getDefaultDepositMonths, type LeaseType } from "@/validations/lease";
import { defaultNaturalPersonLessor, NATURAL_PERSON_LESSOR_LABEL, unfurnishedLeaseTermMonths } from "@/lib/lessor-type";
import { IS_FURNISHED_LABEL, IS_FURNISHED_MISSING_WARNING, SUBLEASE_ESTIMATE_NOTE } from "@/lib/lease-furnished";

/**
 * Contrôles légaux d'un bail selon son type (B10).
 *
 * - `errors`   : violation claire d'une règle d'ordre public → création /
 *                modification refusée.
 * - `warnings` : situation inhabituelle ou dépendant d'un élément que
 *                l'application ne connaît pas (SCI familiale, colocation vide ou
 *                meublée…) → enregistrement accepté, avertissement affiché.
 *
 * Sources : loi n° 89-462 du 6 juillet 1989 (art. 10, 22, 25-6, 25-8, 25-13),
 * code de commerce L145-4 et L145-5, loi n° 86-1290 art. 57 A, CGI art. 261 D.
 *
 * Fonction pure, utilisable côté serveur (actions) comme côté client (formulaires).
 */

export type LeaseLegalInput = {
  leaseType: LeaseType;
  /** Loyer HT par période de facturation (cf. paymentFrequency). */
  baseRentHT: number;
  depositAmount: number;
  durationMonths: number;
  paymentFrequency?: string | null;
  billingTerm?: string | null;
  vatApplicable?: boolean | null;
  /** Forme juridique du bailleur (Society.legalForm). Inconnue → prudence. */
  landlordLegalForm?: string | null;
  /**
   * Case « Bailleur personne physique ou assimilé » de la société
   * (`Society.naturalPersonLessor`, décision du 16/12/2026). Renseignée, elle
   * décide seule de la durée minimale d'un bail vide (art. 10 : 3 ou 6 ans) ;
   * absente (formulaires), la forme juridique sert d'indication.
   */
  landlordNaturalPerson?: boolean | null;
  /**
   * Colocation, sous-location : case « Logement meublé » du bail
   * (`Lease.isFurnished`, décision du 16/12/2026). true = meublé, false = vide,
   * null / absent = inconnu (règle antérieure + avertissement, décision du 16/12/2026).
   */
  isFurnished?: boolean | null;
};

export type LeaseLegalIssues = {
  errors: string[];
  warnings: string[];
  /** Code stable de chaque erreur (même ordre que `errors`), indépendant des montants. */
  errorCodes: string[];
};

const PERIOD_MONTHS: Record<string, number> = {
  MENSUEL: 1,
  TRIMESTRIEL: 3,
  SEMESTRIEL: 6,
  ANNUEL: 12,
};

/** Baux d'habitation vides relevant du titre I de la loi de 1989. */
const UNFURNISHED_RESIDENTIAL: ReadonlySet<LeaseType> = new Set<LeaseType>(["HABITATION", "ANAH", "MIXTE"]);
/** Baux meublés (titre I bis) hors bail mobilité. */
const FURNISHED_RESIDENTIAL: ReadonlySet<LeaseType> = new Set<LeaseType>(["MEUBLE", "ETUDIANT"]);

const EPSILON = 0.005;

function formatEuros(value: number): string {
  return `${value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

/** Loyer mensuel hors charges, à partir du loyer de la période de facturation. */
export function monthlyRentFromPeriodRent(periodRentHT: number, paymentFrequency?: string | null): number {
  const months = PERIOD_MONTHS[paymentFrequency ?? "MENSUEL"] ?? 1;
  return periodRentHT / months;
}

/**
 * Dépôt de garantie maximal légal (en mois de loyer hors charges) pour les
 * baux où la loi en fixe un ; `null` = pas de plafond légal (usage contractuel).
 */
export function getLegalMaxDepositMonths(type: LeaseType): number | null {
  switch (type) {
    case "HABITATION":
    case "ANAH":
    case "MIXTE":
    case "MEUBLE":
    case "ETUDIANT":
    case "MOBILITE":
    case "COLOCATION":
      // Plafonds de getDefaultDepositMonths : 1 mois vide, 2 mois meublé, 0 mobilité.
      return getDefaultDepositMonths(type);
    default:
      return null;
  }
}

/** Montant de dépôt proposé par défaut au formulaire (plafond légal ou usage). */
export function getDefaultDepositAmount(type: LeaseType, baseRentHT: number, paymentFrequency?: string | null): number {
  const monthly = monthlyRentFromPeriodRent(baseRentHT, paymentFrequency);
  return Math.round(monthly * getDefaultDepositMonths(type) * 100) / 100;
}

export function getLeaseLegalIssues(input: LeaseLegalInput): LeaseLegalIssues {
  const errors: string[] = [];
  const errorCodes: string[] = [];
  const warnings: string[] = [];
  const fail = (code: string, message: string) => {
    errorCodes.push(code);
    errors.push(message);
  };
  const { leaseType: type, durationMonths: duration } = input;
  // Colocation : meublé ou vide selon la case du bail (décision du 16/12/2026).
  const furnishedColocation = type === "COLOCATION" && input.isFurnished === true;
  const unfurnishedColocation = type === "COLOCATION" && input.isFurnished === false;
  // Sous-location déclarée vide : même règle de TVA que l'habitation nue (relecture R14).
  const unfurnishedSublet = type === "SOUS_LOCATION" && input.isFurnished === false;
  const monthlyRent = monthlyRentFromPeriodRent(input.baseRentHT, input.paymentFrequency);
  const deposit = input.depositAmount ?? 0;

  // ── Dépôt de garantie ────────────────────────────────────────────────────
  const maxMonths = getLegalMaxDepositMonths(type);
  if (maxMonths !== null && deposit > 0) {
    const max = Math.round(monthlyRent * maxMonths * 100) / 100;
    if (type === "MOBILITE") {
      fail("DEPOSIT_MOBILITE", "Bail mobilité : aucun dépôt de garantie ne peut être exigé (art. 25-13 de la loi du 6 juillet 1989).");
    } else if (unfurnishedColocation) {
      if (deposit > monthlyRent + EPSILON) {
        fail("DEPOSIT_MAX",
          `Colocation d'un logement vide : le dépôt de garantie (${formatEuros(deposit)}) dépasse 1 mois de loyer hors charges (${formatEuros(monthlyRent)}) — art. 22 de la loi du 6 juillet 1989.`,
        );
      }
    } else if (furnishedColocation) {
      if (deposit > max + EPSILON) {
        fail("DEPOSIT_MAX",
          `Colocation d'un logement meublé : le dépôt de garantie (${formatEuros(deposit)}) dépasse 2 mois de loyer hors charges (${formatEuros(max)}) — art. 25-6 de la loi du 6 juillet 1989.`,
        );
      }
    } else if (type === "COLOCATION") {
      if (deposit > max + EPSILON) {
        fail("DEPOSIT_MAX",
          `Colocation : le dépôt de garantie (${formatEuros(deposit)}) dépasse 2 mois de loyer hors charges (${formatEuros(max)}).`,
        );
      } else if (deposit > monthlyRent + EPSILON) {
        warnings.push(
          `Colocation : si le logement est loué vide, le dépôt de garantie est limité à 1 mois de loyer hors charges (${formatEuros(monthlyRent)}).`,
        );
      }
    } else if (deposit > max + EPSILON) {
      const furnished = FURNISHED_RESIDENTIAL.has(type);
      fail("DEPOSIT_MAX",
        `Le dépôt de garantie (${formatEuros(deposit)}) dépasse ${furnished ? "2 mois" : "1 mois"} de loyer hors charges (${formatEuros(max)}) — ${
          furnished ? "art. 25-6" : "art. 22"
        } de la loi du 6 juillet 1989.`,
      );
    }
  }
  // Art. 22 al. 1 : loyer payable d'avance pour plus de deux mois → pas de dépôt, SAUF si le
  // locataire a demandé le paiement mensuel (art. 7) : le bailleur peut alors exiger un dépôt.
  // L'application ne connaît pas cette demande → avertissement, jamais de refus (relecture R13).
  if (
    (UNFURNISHED_RESIDENTIAL.has(type) || unfurnishedColocation) &&
    deposit > 0 &&
    input.billingTerm === "A_ECHOIR" &&
    (PERIOD_MONTHS[input.paymentFrequency ?? "MENSUEL"] ?? 1) > 2
  ) {
    warnings.push(
      "Loyer payable d'avance pour une période de plus de deux mois : aucun dépôt de garantie ne peut être exigé (art. 22 de la loi du 6 juillet 1989), sauf si le locataire a demandé le paiement mensuel du loyer (art. 7). Vérifiez ce point.",
    );
  }

  // ── Durée minimale / maximale ────────────────────────────────────────────
  if (UNFURNISHED_RESIDENTIAL.has(type) || unfurnishedColocation) {
    const form = input.landlordLegalForm ?? null;
    const naturalPerson = input.landlordNaturalPerson;
    if (duration < unfurnishedLeaseTermMonths(true)) {
      fail("DURATION_MIN", "Bail d'habitation vide : durée minimale de 3 ans (art. 10 de la loi du 6 juillet 1989).");
    } else if (duration < unfurnishedLeaseTermMonths(false)) {
      if (naturalPerson === true) {
        // Bailleur personne physique ou défini à l'article 13 : 3 ans suffisent.
      } else if (naturalPerson === false) {
        fail("DURATION_MIN",
          `Bailleur personne morale : durée minimale de 6 ans pour un bail d'habitation vide (art. 10 de la loi du 6 juillet 1989). Bailleur défini à l'article 13 (ex. SCI familiale) : cochez « ${NATURAL_PERSON_LESSOR_LABEL} » sur la fiche de la société.`,
        );
      } else if (form === "SCI") {
        warnings.push(
          "Bailleur SCI : la durée minimale est de 6 ans, sauf SCI familiale (associés parents ou alliés jusqu'au 4e degré) où 3 ans suffisent (art. 10 et 13).",
        );
      } else if (form === null) {
        warnings.push(
          "Bailleur personne morale : la durée minimale est de 6 ans (art. 10 de la loi du 6 juillet 1989). Vérifiez la forme juridique du bailleur.",
        );
      } else if (!defaultNaturalPersonLessor(form)) {
        fail("DURATION_MIN", "Bailleur personne morale : durée minimale de 6 ans pour un bail d'habitation vide (art. 10 de la loi du 6 juillet 1989).");
      }
    }
  } else if (type === "MEUBLE" || furnishedColocation) {
    if (duration < 12) fail("DURATION_MIN", "Bail meublé : durée minimale d'un an (art. 25-7 de la loi du 6 juillet 1989).");
  } else if (type === "ETUDIANT") {
    if (duration < 9) {
      fail("DURATION_MIN", "Bail meublé étudiant : durée minimale de 9 mois (art. 25-7 de la loi du 6 juillet 1989).");
    } else if (duration > 9 && duration < 12) {
      warnings.push("Au-delà de 9 mois, un bail meublé ordinaire d'au moins un an est attendu (type « Bail meublé »).");
    }
  } else if (type === "MOBILITE") {
    if (duration < 1 || duration > 10) {
      fail("DURATION_RANGE", "Bail mobilité : durée de 1 à 10 mois, non renouvelable (art. 25-14 de la loi du 6 juillet 1989).");
    }
  } else if (type === "COMMERCIAL_369") {
    if (duration < 108) fail("DURATION_MIN", "Bail commercial : durée minimale de 9 ans (art. L145-4 du code de commerce).");
  } else if (type === "DEROGATOIRE") {
    if (duration > 36) fail("DURATION_MAX", "Bail dérogatoire : durée totale de 3 ans maximum (art. L145-5 du code de commerce).");
  } else if (type === "BAIL_PROFESSIONNEL") {
    if (duration < 72) fail("DURATION_MIN", "Bail professionnel : durée minimale de 6 ans (art. 57 A de la loi du 23 décembre 1986).");
  } else if (type === "COLOCATION") {
    if (duration < 12) {
      fail("DURATION_MIN", "Colocation : durée minimale d'un an (meublé) ou de 3 ans (vide).");
    } else if (duration < 36) {
      warnings.push("Colocation vide : la durée minimale est de 3 ans (art. 10) ; un an suffit seulement si le logement est meublé.");
    }
    warnings.push(`Colocation : ${IS_FURNISHED_MISSING_WARNING} (case « ${IS_FURNISHED_LABEL} » du bail).`);
  } else if (type === "SOUS_LOCATION") {
    // Sous-location : la case suit la même répartition, en avertissement seulement et
    // présentée comme une estimation (décision du 17/12/2026, « Estimation signalée ») :
    // l'art. 8 écarte les art. 10 et 25-7 du contrat de sous-location.
    if (input.isFurnished === true) {
      if (duration < 12) {
        warnings.push(`Sous-location d'un logement meublé : durée inférieure à un an, durée de référence des meublés (art. 25-7) — ${SUBLEASE_ESTIMATE_NOTE}.`);
      }
    } else if (input.isFurnished === false) {
      // Qualité du bailleur inconnue : référence la plus longue (6 ans), relecture R13.
      const reference = unfurnishedLeaseTermMonths(input.landlordNaturalPerson === true);
      if (duration < reference) {
        warnings.push(
          `Sous-location d'un logement vide : durée inférieure à ${reference / 12} ans, durée de référence des logements vides (art. 10) — ${SUBLEASE_ESTIMATE_NOTE}.`,
        );
      }
    } else {
      warnings.push(`Sous-location : ${IS_FURNISHED_MISSING_WARNING} (case « ${IS_FURNISHED_LABEL} » du bail).`);
    }
  }

  // Colocation déclarée vide : rappel de la case qui change la règle.
  if (unfurnishedColocation) {
    const index = errorCodes.indexOf("DURATION_MIN");
    if (index >= 0) errors[index] += ` Logement loué meublé : cochez « ${IS_FURNISHED_LABEL} » sur le bail (un an suffit).`;
  }

  // ── TVA ──────────────────────────────────────────────────────────────────
  if (input.vatApplicable) {
    // Colocation (relecture R13) ou sous-location (relecture R14) déclarée vide : habitation nue.
    if (type === "HABITATION" || type === "ANAH" || unfurnishedColocation || unfurnishedSublet) {
      fail("VAT", "Location d'habitation nue : exonérée de TVA (art. 261 D du CGI). Décochez « TVA applicable ».");
    } else if (type === "MIXTE") {
      warnings.push("Bail mixte : la partie habitation est exonérée de TVA (art. 261 D du CGI). Vérifiez que la TVA est bien due.");
    } else if (FURNISHED_RESIDENTIAL.has(type) || type === "MOBILITE" || type === "COLOCATION") {
      warnings.push(
        "Location meublée d'habitation : exonérée de TVA sauf prestations para-hôtelières (art. 261 D 4° du CGI). Vérifiez que la TVA est bien due.",
      );
    }
  }

  return { errors, warnings, errorCodes };
}
