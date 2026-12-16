/**
 * Ajout de mois borné en fin de mois (A72, 17/12/2026), sans le débordement de `setMonth` :
 * 31/01 + 1 mois = 28/02 (29/02 en année bissextile), jamais 03/03.
 * Calcul en heure locale, heure de la journée conservée (mêmes conventions que `Date#setMonth`).
 */
export function addMonthsClamped(date: Date, months: number): Date {
  const year = date.getFullYear();
  const targetMonthIndex = date.getMonth() + months;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(targetYear, targetMonth + 1, 0).getDate();
  const result = new Date(date);
  result.setFullYear(targetYear, targetMonth, Math.min(date.getDate(), lastDay));
  return result;
}

/**
 * Même ajout borné, calculé en UTC sur les composantes année/mois/jour (dates
 * civiles stockées à minuit UTC : saisie « AAAA-MM-JJ », échéances d'emprunt,
 * dates de bail). Résultat à minuit UTC. Toujours appliquer depuis la date
 * d'origine (jamais en chaîne) pour éviter la dérive 31 → 28 → 28.
 * Implémentation unique (anciennement dupliquée dans `actions/loan-shared.ts`).
 */
export function addUtcMonthsClamped(origin: Date, months: number): Date {
  const y = origin.getUTCFullYear();
  const m = origin.getUTCMonth() + months;
  const day = origin.getUTCDate();
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, lastDay)));
}

/** Premier jour du mois de `date`, à minuit (heure locale). */
export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}
