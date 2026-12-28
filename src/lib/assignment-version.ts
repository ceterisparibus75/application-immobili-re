import { createHash } from "node:crypto";

// Calcul serveur uniquement. La veille et la page n'ordonnent pas les tâches
// de la même façon. Ne transmettre ni les clés ni les libellés dans le compteur.
export function assignmentVersion(societyId: string, userId: string, keys: readonly string[]) {
  return createHash("sha256")
    .update(JSON.stringify([societyId, userId, [...keys].sort()]))
    .digest("base64url");
}
