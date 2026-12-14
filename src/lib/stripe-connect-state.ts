/**
 * Lien entre le lancement de l'OAuth Stripe Connect et son retour.
 *
 * Le nonce du state `societyId.userId.nonce` est conservé côté serveur dans un
 * cookie httpOnly de courte durée, posé au lancement et exigé au retour :
 * sans lui, un attaquant pourrait faire revenir un administrateur sur le
 * callback avec un `code` d'un compte Stripe qu'il contrôle (fixation).
 */
export const STRIPE_CONNECT_NONCE_COOKIE = "stripe-connect-nonce";
export const STRIPE_CONNECT_NONCE_MAX_AGE = 10 * 60; // 10 minutes
export const STRIPE_CONNECT_NONCE_PATH = "/api/stripe/connect";

export function stripeConnectNonceCookieOptions(maxAge = STRIPE_CONNECT_NONCE_MAX_AGE) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: STRIPE_CONNECT_NONCE_PATH,
    maxAge,
  };
}

/** Format attendu du nonce (32 caractères hexadécimaux). */
export function isValidStripeConnectNonce(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}
