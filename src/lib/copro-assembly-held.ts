import { startOfNextAccountingDay } from "@/lib/accounting-dates";

/** Jour civil de Paris, au format français (17/12/2026). */
export function formatParisDay(date: Date): string {
  return date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
}

/**
 * Assemblée tenue (décision de l'utilisateur du 17/12/2026, « lendemain ») :
 * marquée terminée (`COMPLETED`), ou à partir du lendemain de sa date, en jour
 * civil de Paris (`startOfNextAccountingDay`) — une date saisie sans heure
 * (minuit UTC) reste ainsi sur son jour. Sinon, message qui indique à partir de
 * quand la décision pourra être enregistrée.
 */
export function assemblyNotHeldMessage(assembly: { date: Date; status: string }, now: Date): string | null {
  if (assembly.status === "COMPLETED") return null;
  const from = startOfNextAccountingDay(assembly.date);
  if (now.getTime() >= from.getTime()) return null;
  return `L'assemblée générale du ${formatParisDay(assembly.date)} n'est pas encore tenue : la décision pourra être enregistrée à partir du ${formatParisDay(from)}, ou dès que l'assemblée aura été marquée comme tenue`;
}
