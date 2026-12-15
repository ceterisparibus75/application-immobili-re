import { Resend } from "resend";
import { headers } from "next/headers";
import { env } from "@/lib/env";
import { getPortalRatelimit } from "@/lib/rate-limit";

/**
 * Circuit commun des formulaires publics du site vitrine (contact, candidature au pilote) :
 * limite d'envoi par adresse IP et envoi par Resend à l'adresse de contact de l'éditeur.
 * À appeler depuis une action serveur.
 */

/** Adresse IP du visiteur (première adresse de x-forwarded-for, sinon x-real-ip). */
export async function ipVisiteur(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "inconnue";
}

/**
 * Limite d'envoi par adresse IP (5 envois par tranche de 5 minutes, limiteur du portail).
 * `prefixe` sépare les compteurs de chaque formulaire (« contact », « pilote »).
 */
export async function envoiAutorise(prefixe: string): Promise<boolean> {
  const ip = await ipVisiteur();
  const rate = await getPortalRatelimit().limit(`${prefixe}:${ip}`);
  return rate.success;
}

export const MESSAGE_TROP_D_ENVOIS = "Trop de messages envoyés depuis votre connexion. Réessayez dans quelques minutes.";

/** Destinataire des formulaires publics : EMAIL_CONTACT, sinon EMAIL_FROM, sinon contact@mygestia.immo. */
export function destinataireContact(): string {
  return env.EMAIL_CONTACT ?? env.EMAIL_FROM ?? "contact@mygestia.immo";
}

export interface EnvoiContact {
  /** Nom affiché de l'expéditeur (« MyGestia Contact », « MyGestia Pilote »). */
  nomExpediteur: string;
  subject: string;
  html: string;
  text?: string;
  /** Adresse saisie par le visiteur : la réponse lui revient directement. */
  replyTo: string;
  /** Préfixe des journaux d'erreur. */
  journal: string;
}

/** Envoie le message à l'adresse de contact ; renvoie un message d'erreur lisible en cas d'échec. */
export async function envoyerAuContact(envoi: EnvoiContact): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!env.RESEND_API_KEY) {
    console.error(`[${envoi.journal}] RESEND_API_KEY manquant`);
    return { ok: false, error: "Service email non configuré. Réessayez plus tard." };
  }

  const resend = new Resend(env.RESEND_API_KEY);
  const from = `"${envoi.nomExpediteur}" <${env.EMAIL_FROM ?? "noreply@mygestia.immo"}>`;
  const echec = "Erreur lors de l'envoi. Réessayez ou écrivez à contact@mygestia.immo.";

  try {
    const result = await resend.emails.send({
      from,
      to: destinataireContact(),
      replyTo: envoi.replyTo,
      subject: envoi.subject,
      html: envoi.html,
      ...(envoi.text ? { text: envoi.text } : {}),
    });
    // Resend signale la plupart des refus dans `error` sans lever d'exception.
    if (result && "error" in result && result.error) {
      console.error(`[${envoi.journal}]`, result.error);
      return { ok: false, error: echec };
    }
  } catch (error) {
    console.error(`[${envoi.journal}]`, error);
    return { ok: false, error: echec };
  }
  return { ok: true };
}
