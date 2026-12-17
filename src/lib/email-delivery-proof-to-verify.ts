/**
 * Preuve « à vérifier » (relecture R14 du 16/12/2026) — règle pure, sans migration.
 *
 * Une issue incertaine (coupure, délai dépassé, réponse illisible ou 5xx de la messagerie)
 * laisse la preuve « en cours d'envoi » (SENDING), pour qu'un événement tardif du webhook
 * (envoyé, livré, rejeté) puisse encore s'y appliquer. Sans aucun événement au bout de
 * 24 heures, la preuve n'est plus présentée comme « en cours » : elle est affichée
 * « À vérifier » avec un message clair. Le statut en base ne change pas (aucune tâche, aucune
 * colonne) : c'est un statut d'AFFICHAGE, calculé à la lecture (registre des preuves, fiche
 * d'une preuve, révisions de loyer). Un événement reçu plus tard s'applique normalement.
 */

export const PROOF_TO_VERIFY_DELAY_MS = 24 * 60 * 60 * 1000;

export const PROOF_TO_VERIFY_LABEL = "À vérifier";

export const PROOF_TO_VERIFY_MESSAGE =
  "Aucune confirmation de la messagerie depuis plus de 24 heures : le courriel a pu partir ou non. Vérifiez auprès du destinataire avant tout renvoi ; si le courriel est confirmé plus tard, le statut se mettra à jour.";

/** Preuve restée « en cours d'envoi » plus de 24 h après sa création. */
export function isProofToVerify(proof: { status: string; createdAt: Date }, now: Date = new Date()): boolean {
  return proof.status === "SENDING" && now.getTime() - proof.createdAt.getTime() > PROOF_TO_VERIFY_DELAY_MS;
}
