/**
 * Date d'effet proposée à la saisie d'une provision sur charges (rattrapage du
 * 17/12/2026).
 *
 * Le formulaire proposait toujours la date du jour : un bail importé ou saisi
 * après son début recevait une première provision « depuis » le jour de la
 * saisie (14 provisions sur 35 en production, dont la date d'effet était
 * exactement le jour de la saisie). Règle :
 * - première provision du bail : date de début du bail ;
 * - provision supplémentaire (bail qui en a déjà une) : date du jour, en jour
 *   civil de Paris (changement de montant ou nouvelle provision en cours de bail).
 *
 * Renvoie une date AAAA-MM-JJ pour un champ `<input type="date">`.
 */

import { toParisDayKey } from "@/lib/paris-date";

export function defaultProvisionStartDate(input: {
  leaseStartDate: Date | string;
  existingProvisionCount: number;
  now?: Date;
}): string {
  if (input.existingProvisionCount === 0) {
    const leaseStart = new Date(input.leaseStartDate);
    if (!Number.isNaN(leaseStart.getTime())) return toParisDayKey(leaseStart);
  }
  return toParisDayKey(input.now ?? new Date());
}
