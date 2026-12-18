/**
 * Liens des notifications propres à UNE demande de signature (relecture R13,
 * 16/12/2026). Module sans dépendance serveur : partagé par la reprise
 * (`signature-archive.ts`) et la cloche des notifications.
 *
 * Le paramètre `signature=<id>` rend la clé de déduplication de
 * `notifyRecipientsOnce` propre à la demande : chaque demande abandonnée ou
 * débloquée prévient une fois, y compris après une relance suivie d'un nouvel
 * abandon sur le même bail (avant : un seul avis par bail, et un seul par
 * société hors bail, pour toujours). Les pages ignorent ce paramètre : le
 * lien ouvre le bail (panneau « Signature électronique ») ou les documents.
 */
export const SIGNATURE_LINK_PARAM = "signature";

/**
 * Motif ajouté au lien quand une même demande peut recevoir plusieurs avis de
 * nature différente : chaque motif a sa propre clé de déduplication
 * (relecture R14 : l'avis « Enveloppe DocuSign introuvable » était avalé par
 * l'avis d'abandon déjà envoyé pour la même demande).
 */
export type SignatureLinkReason = "introuvable" | "bloque";

export function signatureRequestLink(
  request: { id: string; leaseId: string | null },
  reason?: SignatureLinkReason
): string {
  const query = `?${SIGNATURE_LINK_PARAM}=${encodeURIComponent(request.id)}${reason ? `&motif=${reason}` : ""}`;
  return request.leaseId ? `/baux/${encodeURIComponent(request.leaseId)}${query}` : `/documents${query}`;
}

/** Lien d'une notification qui demande une action sur une demande de signature (ton « action » de la cloche). */
export function isSignatureActionLink(link: string | null | undefined): boolean {
  if (!link) return false;
  const index = link.indexOf("?");
  if (index < 0) return false;
  return new URLSearchParams(link.slice(index + 1)).has(SIGNATURE_LINK_PARAM);
}
