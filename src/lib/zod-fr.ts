/**
 * Messages d'erreur Zod en français, appliqués à toute l'application.
 *
 * Les messages écrits dans un schéma (`z.string().min(2, "…")`) restent
 * prioritaires ; cette table ne remplace que les messages anglais par défaut
 * de Zod (« String must contain at least 2 character(s) », « Required »…).
 *
 * Chargé pour effet de bord :
 * - côté serveur par `src/lib/prisma.ts` (importé par tout le code serveur) et
 *   `src/instrumentation.ts` ;
 * - côté navigateur par `src/instrumentation-client.ts`.
 */
import { z, ZodIssueCode, ZodParsedType, type ZodErrorMap } from "zod";
import { formatNumberBound } from "@/lib/number-input";

function pluriel(n: number | bigint, singulier: string, plurielForme: string): string {
  return Number(n) > 1 ? plurielForme : singulier;
}

function formatDate(value: number | bigint): string {
  return new Date(Number(value)).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
}

const TYPES_FR: Partial<Record<string, string>> = {
  [ZodParsedType.string]: "un texte",
  [ZodParsedType.number]: "un nombre",
  [ZodParsedType.nan]: "un nombre",
  [ZodParsedType.integer]: "un nombre entier",
  [ZodParsedType.float]: "un nombre",
  [ZodParsedType.boolean]: "oui ou non",
  [ZodParsedType.date]: "une date",
  [ZodParsedType.bigint]: "un nombre",
  [ZodParsedType.array]: "une liste",
  [ZodParsedType.object]: "un objet",
  [ZodParsedType.null]: "vide",
  [ZodParsedType.undefined]: "vide",
};

const FORMATS_FR: Record<string, string> = {
  email: "Adresse e-mail invalide",
  url: "Adresse web invalide",
  uuid: "Identifiant invalide",
  cuid: "Identifiant invalide",
  cuid2: "Identifiant invalide",
  ulid: "Identifiant invalide",
  nanoid: "Identifiant invalide",
  datetime: "Date et heure invalides",
  date: "Date invalide",
  time: "Heure invalide",
  duration: "Durée invalide",
  ip: "Adresse IP invalide",
  cidr: "Plage d'adresses IP invalide",
  emoji: "Caractère invalide",
  base64: "Contenu encodé invalide",
  base64url: "Contenu encodé invalide",
  jwt: "Jeton invalide",
  regex: "Format invalide",
};

export const frenchErrorMap: ZodErrorMap = (issue, ctx) => {
  switch (issue.code) {
    case ZodIssueCode.invalid_type:
      if (issue.received === ZodParsedType.undefined || issue.received === ZodParsedType.null) {
        return { message: "Ce champ est requis" };
      }
      if (issue.received === ZodParsedType.nan) {
        return { message: "Nombre invalide" };
      }
      return { message: `Valeur invalide : ${TYPES_FR[issue.expected] ?? "autre type"} attendu` };

    case ZodIssueCode.invalid_literal:
      return { message: "Valeur invalide" };

    case ZodIssueCode.unrecognized_keys:
      return { message: `Champ${issue.keys.length > 1 ? "s" : ""} non reconnu${issue.keys.length > 1 ? "s" : ""} : ${issue.keys.join(", ")}` };

    case ZodIssueCode.invalid_union:
    case ZodIssueCode.invalid_union_discriminator:
    case ZodIssueCode.invalid_intersection_types:
      return { message: "Valeur invalide" };

    case ZodIssueCode.invalid_enum_value:
      return { message: "Choix invalide" };

    case ZodIssueCode.invalid_arguments:
    case ZodIssueCode.invalid_return_type:
      return { message: "Valeur invalide" };

    case ZodIssueCode.invalid_date:
      return { message: "Date invalide" };

    case ZodIssueCode.invalid_string: {
      const validation = issue.validation;
      if (typeof validation === "object") {
        if ("startsWith" in validation) return { message: `Doit commencer par « ${validation.startsWith} »` };
        if ("endsWith" in validation) return { message: `Doit se terminer par « ${validation.endsWith} »` };
        if ("includes" in validation) return { message: `Doit contenir « ${validation.includes} »` };
        return { message: "Format invalide" };
      }
      return { message: FORMATS_FR[validation] ?? "Format invalide" };
    }

    case ZodIssueCode.too_small: {
      const min = issue.minimum;
      if (issue.type === "string") {
        if (issue.exact) return { message: `Doit contenir exactement ${min} ${pluriel(min, "caractère", "caractères")}` };
        if (Number(min) === 1 && issue.inclusive) return { message: "Ce champ est requis" };
        return { message: `Doit contenir au moins ${min} ${pluriel(min, "caractère", "caractères")}` };
      }
      if (issue.type === "array" || issue.type === "set") {
        if (issue.exact) return { message: `Doit contenir exactement ${min} ${pluriel(min, "élément", "éléments")}` };
        return { message: `Doit contenir au moins ${min} ${pluriel(min, "élément", "éléments")}` };
      }
      if (issue.type === "number" || issue.type === "bigint") {
        if (issue.exact) return { message: `Doit être égal à ${formatNumberBound(min)}` };
        return { message: issue.inclusive ? `Doit être supérieur ou égal à ${formatNumberBound(min)}` : `Doit être supérieur à ${formatNumberBound(min)}` };
      }
      if (issue.type === "date") {
        return { message: issue.inclusive ? `La date doit être au plus tôt le ${formatDate(min)}` : `La date doit être postérieure au ${formatDate(min)}` };
      }
      return { message: "Valeur trop petite" };
    }

    case ZodIssueCode.too_big: {
      const max = issue.maximum;
      if (issue.type === "string") {
        if (issue.exact) return { message: `Doit contenir exactement ${max} ${pluriel(max, "caractère", "caractères")}` };
        return { message: `Doit contenir au plus ${max} ${pluriel(max, "caractère", "caractères")}` };
      }
      if (issue.type === "array" || issue.type === "set") {
        if (issue.exact) return { message: `Doit contenir exactement ${max} ${pluriel(max, "élément", "éléments")}` };
        return { message: `Doit contenir au plus ${max} ${pluriel(max, "élément", "éléments")}` };
      }
      if (issue.type === "number" || issue.type === "bigint") {
        if (issue.exact) return { message: `Doit être égal à ${formatNumberBound(max)}` };
        return { message: issue.inclusive ? `Doit être inférieur ou égal à ${formatNumberBound(max)}` : `Doit être inférieur à ${formatNumberBound(max)}` };
      }
      if (issue.type === "date") {
        return { message: issue.inclusive ? `La date doit être au plus tard le ${formatDate(max)}` : `La date doit être antérieure au ${formatDate(max)}` };
      }
      return { message: "Valeur trop grande" };
    }

    case ZodIssueCode.not_multiple_of:
      return { message: `Doit être un multiple de ${formatNumberBound(issue.multipleOf)}` };

    case ZodIssueCode.not_finite:
      return { message: "Nombre invalide" };

    case ZodIssueCode.custom:
      return { message: "Valeur invalide" };

    default:
      return { message: ctx.defaultError };
  }
};

z.setErrorMap(frenchErrorMap);
