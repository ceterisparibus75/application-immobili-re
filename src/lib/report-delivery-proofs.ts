/**
 * Suivi par destinataire et période des envois automatiques de rapports (A362, A444, A447 —
 * audit du 16/12/2026). Module testé.
 *
 * Les preuves d'envoi (`EmailDeliveryProof`) sont créées par `sendMail` avant l'appel à la
 * messagerie, hors de toute transaction de l'appelant : elles survivent à une panne qui annule
 * l'enregistrement de l'envoi. Elles servent à classer chaque destinataire d'une période :
 * - `delivered` : courriel accepté par la messagerie (SENT, DELIVERED, DELIVERY_DELAYED, ou
 *   COMPLAINED — remis puis signalé comme indésirable) ;
 * - `uncertain` : preuve restée « en cours d'envoi » (SENDING, réponse perdue) — comptée comme
 *   remise (décision du 16/12/2026), signalée, jamais renvoyée ;
 * - `rejected` : rejet connu (BOUNCED, adresse refusée par le serveur du destinataire) — jamais
 *   renvoyé dans la même période, mais NI compté ni annoncé comme envoyé (A444) ;
 * - `pending` : aucune preuve, ou seulement des refus certains (FAILED) — à (re)tenter.
 * Plusieurs preuves pour un même destinataire : remis > incertain > rejeté.
 */

/** Type d'entité des preuves d'envoi des rapports programmés consolidés (A362). */
export const REPORT_SCHEDULE_PROOF_ENTITY = "REPORT_SCHEDULE";
/** Type d'entité des preuves d'envoi des rapports de consultation de dataroom (A447). */
export const DATAROOM_REPORT_PROOF_ENTITY = "DATAROOM_REPORT";

const DELIVERED_STATUSES = new Set(["SENT", "DELIVERED", "DELIVERY_DELAYED", "COMPLAINED"]);

export type RecipientProof = { recipientEmail: string; status: string };

export type RecipientProofClassification = {
  /** Destinataires à servir, tels que saisis (premier exemplaire, sans doublon de casse). */
  pending: string[];
  /** Adresses normalisées (minuscules, sans espaces). */
  delivered: string[];
  uncertain: string[];
  rejected: string[];
};

export function normalizeRecipient(recipient: string): string {
  return recipient.trim().toLowerCase();
}

export function classifyRecipientProofs(
  recipients: readonly string[],
  proofs: readonly RecipientProof[],
): RecipientProofClassification {
  const statuses = new Map<string, string[]>();
  for (const proof of proofs) {
    const key = normalizeRecipient(proof.recipientEmail);
    statuses.set(key, [...(statuses.get(key) ?? []), proof.status]);
  }
  const result: RecipientProofClassification = { pending: [], delivered: [], uncertain: [], rejected: [] };
  const seen = new Set<string>();
  for (const recipient of recipients) {
    const key = normalizeRecipient(recipient);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const known = (statuses.get(key) ?? []).filter((status) => status !== "FAILED");
    if (known.some((status) => DELIVERED_STATUSES.has(status))) result.delivered.push(key);
    else if (known.includes("SENDING")) result.uncertain.push(key);
    else if (known.includes("BOUNCED")) result.rejected.push(key);
    else result.pending.push(recipient);
  }
  return result;
}
