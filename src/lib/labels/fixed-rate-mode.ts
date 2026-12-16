// Mode d'application du taux fixe d'un bail (A194, décision du 17/12/2026).
// Règle de calcul : fixedRateFactor (src/lib/rent-revision-proposal.ts).
import { FIXED_RATE_MODES, type FixedRateMode } from "@/lib/rent-revision-proposal";

export const FIXED_RATE_MODE_LABELS: Record<FixedRateMode, string> = {
  PAR_REVISION: "À chaque révision",
  PAR_AN: "Par année écoulée (capitalisé)",
};

export const FIXED_RATE_MODE_OPTIONS = FIXED_RATE_MODES.map((value) => ({ value, label: FIXED_RATE_MODE_LABELS[value] }));

export const FIXED_RATE_MODE_HINT =
  "À chaque révision : le taux s'applique une fois par révision, quelle que soit la fréquence (3 % tous les 2 ans : 1 000 € → 1 030 €). " +
  "Par année écoulée : le taux annuel est capitalisé sur la durée entre deux révisions (3 % tous les 2 ans : 1 000 € → 1 060,90 €).";

export function isFixedRateMode(value: unknown): value is FixedRateMode {
  return typeof value === "string" && (FIXED_RATE_MODES as readonly string[]).includes(value);
}
