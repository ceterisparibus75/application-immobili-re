import { isSafeStoragePath } from "@/lib/storage-paths";

/**
 * Attestation d'assurance déposée par le locataire depuis le portail
 * (A168 à A171, 17/12/2026). Règles pures, partagées par la route de dépôt, la
 * consultation authentifiée, la liste des locataires et l'anonymisation.
 *
 * - Fichier rangé sous `insurance/<tenantId>/<horodatage>_<nom>` (racine du bucket,
 *   hors préfixe société) : seul ce préfixe est accepté pour lire ou supprimer.
 * - L'échéance est exigée au dépôt : une attestation remplacée ne garde jamais
 *   l'échéance de la précédente.
 * - Une attestation déposée sans échéance (dépôts antérieurs) est « Échéance à
 *   renseigner » pour le gestionnaire.
 */

const INSURANCE_ROOT = "insurance";
const DAY_MS = 24 * 60 * 60 * 1000;
/** Échéance la plus lointaine acceptée (contrats pluriannuels compris). */
export const INSURANCE_MAX_YEARS_AHEAD = 3;

/**
 * Texte unique « échéance à renseigner », affiché dans le portail et repris dans la
 * relance par courriel (`sendInsuranceExpiryMissingEmail`).
 */
export const INSURANCE_EXPIRY_MISSING_MESSAGE =
  "Échéance à renseigner : déposez à nouveau votre attestation en indiquant sa date d'échéance.";

/** Préfixe de stockage des attestations d'un locataire (`insurance/<tenantId>/`). */
export function insuranceStoragePrefix(tenantId: string): string {
  return `${INSURANCE_ROOT}/${tenantId}/`;
}

/** Le chemin désigne-t-il une attestation de CE locataire (et rien d'autre) ? */
export function isTenantInsurancePath(path: string | null | undefined, tenantId: string): path is string {
  if (!path || !tenantId || !isSafeStoragePath(path)) return false;
  const prefix = insuranceStoragePrefix(tenantId);
  if (!path.startsWith(prefix)) return false;
  const rest = path.slice(prefix.length);
  return rest.length > 0 && !rest.includes("/");
}

/** Jour civil de Paris au format AAAA-MM-JJ. */
function parisDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export type InsuranceExpiryParse = { ok: true; date: Date } | { ok: false; error: string };

/**
 * Date d'échéance saisie au dépôt (AAAA-MM-JJ, champ `expiresAt`) : obligatoire,
 * pas antérieure à aujourd'hui (heure de Paris), au plus 3 ans plus tard.
 * Stockée à minuit UTC du jour saisi, comme les autres dates de l'application.
 */
export function parseInsuranceExpiry(raw: unknown, now: Date = new Date()): InsuranceExpiryParse {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) {
    return { ok: false, error: "Indiquez la date d'échéance figurant sur l'attestation." };
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return { ok: false, error: "Date d'échéance invalide." };
  }
  if (value < parisDay(now)) {
    return {
      ok: false,
      error: "Cette attestation est déjà échue : déposez une attestation en cours de validité.",
    };
  }
  const max = new Date(Date.UTC(now.getUTCFullYear() + INSURANCE_MAX_YEARS_AHEAD, now.getUTCMonth(), now.getUTCDate()));
  if (date.getTime() > max.getTime()) {
    return {
      ok: false,
      error: `Date d'échéance invalide : plus de ${INSURANCE_MAX_YEARS_AHEAD} ans après aujourd'hui. Vérifiez la date saisie.`,
    };
  }
  return { ok: true, date };
}

export type InsuranceStatus = {
  label: string;
  variant: "success" | "warning" | "destructive" | "secondary";
};

/** Statut affiché au gestionnaire (liste des locataires). */
export function insuranceStatus(
  tenant: { insuranceUploadedAt?: Date | null; insuranceExpiresAt: Date | null },
  now: Date = new Date(),
): InsuranceStatus {
  const expiresAt = tenant.insuranceExpiresAt;
  if (!expiresAt) {
    return tenant.insuranceUploadedAt
      ? { label: "Échéance à renseigner", variant: "warning" }
      : { label: "Non renseignée", variant: "secondary" };
  }
  const daysUntil = Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS);
  if (daysUntil < 0) return { label: "Expirée", variant: "destructive" };
  if (daysUntil < 30) return { label: `Expire dans ${daysUntil}j`, variant: "warning" };
  return { label: "Valide", variant: "success" };
}
