/**
 * Date de sortie du locataire : sortie effective ou programmée (A77 ; audit
 * A542, 16/12/2026). Fonctions pures (sans base), partagées par le terme du bail
 * (`lease-term.ts`), la résiliation à la date de sortie (`lease-exit-finalize.ts`)
 * et les courriers (`letter-recipient-data.ts`).
 */

import { toParisDayKey } from "@/lib/paris-date";

/** Date de sortie (minuit UTC du jour saisi) comparable au jour Paris courant. */
export function exitDayKey(exitDate: Date): string {
  return exitDate.toISOString().slice(0, 10);
}

/**
 * Une sortie est programmée si son jour est postérieur à aujourd'hui (Europe/Paris) :
 * le bail court jusque-là, avec son terme en cours (reconduction tacite comprise).
 */
export function isScheduledExit(exitDate: Date, now: Date = new Date()): boolean {
  return exitDayKey(exitDate) > toParisDayKey(now);
}
