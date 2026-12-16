// État de l'invitation d'un contact comme utilisateur (audit Codex du 16/12/2026, A165-A166).
// Logique pure, sans "use server" : partagée par l'action et la fiche contact.

/**
 * - `NONE` : aucun compte pour cette adresse, ou compte sans rattachement à la société ;
 * - `TO_SEND` : rattaché, compte jamais connecté, aucune invitation confirmée envoyée
 *   (échec de la messagerie ou panne avant l'envoi) — à renvoyer ;
 * - `SENT` : invitation acceptée par la messagerie, compte pas encore activé (renvoi possible) ;
 * - `ACTIVE` : compte déjà connecté et rattaché à la société.
 */
export type ContactInvitationState = "NONE" | "TO_SEND" | "SENT" | "ACTIVE";

export type ContactInvitationStatus = {
  state: ContactInvitationState;
  sentAt: Date | null;
  error: string | null;
};

export function contactInvitationStatus(
  user: { lastLoginAt: Date | null } | null,
  membership: { invitationSentAt: Date | null; invitationError: string | null } | null,
): ContactInvitationStatus {
  if (!user || !membership) return { state: "NONE", sentAt: null, error: null };
  if (user.lastLoginAt) return { state: "ACTIVE", sentAt: membership.invitationSentAt, error: null };
  if (membership.invitationSentAt) {
    return { state: "SENT", sentAt: membership.invitationSentAt, error: membership.invitationError };
  }
  return { state: "TO_SEND", sentAt: null, error: membership.invitationError };
}

/** Un compte jamais connecté reçoit (de nouveau) ses identifiants ; un compte actif est seulement rattaché. */
export function invitationNeedsEmail(user: { lastLoginAt: Date | null } | null): boolean {
  return !user || !user.lastLoginAt;
}

/**
 * Message d'échec : le compte existe et reste rattaché, l'invitation est à renvoyer.
 * `retryPlace` : où trouver « Renvoyer l'invitation » (fiche du contact par défaut ;
 * « dans Compte › Utilisateurs » pour l'administration des utilisateurs).
 */
export function invitationNotSentMessage(
  name: string,
  reason: string,
  retryPlace = "sur la fiche du contact",
): string {
  return `Le compte de ${name} est rattaché à la société, mais le courriel d'invitation n'a pas été envoyé (${reason}). L'invitation reste à renvoyer : utilisez « Renvoyer l'invitation » ${retryPlace}.`;
}

/** Enregistrement du résultat d'un envoi d'invitation sur le rattachement (UserSociety). */
export function invitationDeliveryData(
  delivery: { ok: true } | { ok: false; error: string },
  now: Date = new Date(),
): { invitationSentAt: Date; invitationError: null } | { invitationError: string } {
  return delivery.ok
    ? { invitationSentAt: now, invitationError: null }
    : { invitationError: delivery.error.slice(0, 500) };
}
