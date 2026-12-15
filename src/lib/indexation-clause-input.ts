/**
 * Contrôle à l'envoi du plancher et du plafond contractuels de variation par
 * révision (clauses particulières d'indexation d'un bail), partagé par les
 * formulaires bail complet et « Modifier le bail ».
 *
 * Champ vide permis (pas de borne) ; saisie illisible ou hors ±50 % refusée ;
 * plancher ≤ plafond quand les deux sont remplis (même règle que
 * `getIndexationClauseIssues`, src/validations/lease.ts). Avant ce contrôle,
 * une saisie illisible était signalée sous le champ mais partait en `null`.
 */
import { checkNumberField, parseNumberInput, type NumberFieldError, type NumberFieldRule } from "@/lib/number-input";

/** Identifiants (attribut `id`) des deux champs de `IndexationSpecialClauseFields`. */
export const INDEXATION_FLOOR_FIELD_ID = "indexationFloorPct";
export const INDEXATION_CAP_FIELD_ID = "indexationCapPct";

/** Bornes de saisie, identiques au schéma Zod (`indexationSpecialClauseShape`). */
export const INDEXATION_BOUND_LIMIT = 50;

export function indexationClauseNumberRules(floorPct: string, capPct: string): NumberFieldRule[] {
  return [
    {
      id: INDEXATION_FLOOR_FIELD_ID,
      label: "Plancher de variation par révision (%)",
      value: floorPct,
      min: -INDEXATION_BOUND_LIMIT,
      max: INDEXATION_BOUND_LIMIT,
    },
    {
      id: INDEXATION_CAP_FIELD_ID,
      label: "Plafond de variation par révision (%)",
      value: capPct,
      min: -INDEXATION_BOUND_LIMIT,
      max: INDEXATION_BOUND_LIMIT,
    },
  ];
}

/**
 * Toutes les erreurs du plancher et du plafond, dans l'ordre des champs.
 * La comparaison plancher ≤ plafond n'a lieu que si les deux valeurs sont lisibles.
 */
export function checkIndexationClauseInput(floorPct: string, capPct: string): NumberFieldError[] {
  const errors = indexationClauseNumberRules(floorPct, capPct)
    .map(checkNumberField)
    .filter((err): err is NumberFieldError => err !== null);
  if (errors.length > 0) return errors;
  const floor = parseNumberInput(floorPct);
  const cap = parseNumberInput(capPct);
  if (floor !== null && cap !== null && floor > cap) {
    return [
      {
        id: INDEXATION_FLOOR_FIELD_ID,
        message: "Plancher de variation par révision (%) : il doit être inférieur ou égal au plafond.",
      },
    ];
  }
  return [];
}
