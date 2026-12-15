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

/** Premier jour du mois de `date`, à minuit (heure locale). */
export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}
