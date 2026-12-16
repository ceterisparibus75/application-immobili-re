import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/email";
import { escapeHtml } from "@/lib/escape-html";
import { reportError } from "@/lib/non-blocking-log";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";

/**
 * Prévient les administrateurs de la société (SUPER_ADMIN et ADMIN_SOCIETE
 * rattachés) qu'un webhook a été désactivé après une série d'échecs :
 * notification dans l'application (type WEBHOOK_DISABLED, lien vers
 * Paramètres › Clés API et webhooks) et courriel. Jamais bloquant.
 */
export const WEBHOOK_SETTINGS_PATH = "/parametres/api";

export async function notifyWebhookDisabled(input: {
  societyId: string;
  webhookId: string;
  url: string;
  failures: number;
  lastError: string;
}): Promise<void> {
  try {
    const admins = await prisma.userSociety.findMany({
      where: { societyId: input.societyId, role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } },
      select: { userId: true, user: { select: { email: true } } },
    });
    if (!admins?.length) return;

    const title = "Webhook désactivé après une série d'échecs";
    const message =
      `Le webhook ${input.url} a échoué ${input.failures} fois d'affilée (dernière erreur : ${input.lastError}). ` +
      "Il est désactivé : plus aucun événement ne lui est envoyé. Corrigez l'adresse de réception puis réactivez-le " +
      "depuis Paramètres › Clés API et webhooks.";

    // Règle unique des préférences (décision du 16/12/2026) : alerte de sécurité, obligatoire.
    const inApp = new Set(await filterRecipientsByPreference(admins.map((a) => a.userId), "WEBHOOK_DISABLED", "inApp"));
    const byEmail = new Set(await filterRecipientsByPreference(admins.map((a) => a.userId), "WEBHOOK_DISABLED", "email"));

    await prisma.notification.createMany({
      data: admins.filter((admin) => inApp.has(admin.userId)).map((admin) => ({
        userId: admin.userId,
        societyId: input.societyId,
        type: "WEBHOOK_DISABLED" as const,
        title,
        message,
        link: WEBHOOK_SETTINGS_PATH,
      })),
    });

    const html = `<p>Bonjour,</p>
<p>Le webhook <strong>${escapeHtml(input.url)}</strong> a échoué ${input.failures} fois d'affilée
(dernière erreur : ${escapeHtml(input.lastError)}).</p>
<p>Il a été <strong>désactivé</strong> : plus aucun événement ne lui est envoyé et les livraisons en attente sont abandonnées.
Corrigez l'adresse de réception, puis réactivez le webhook depuis <em>Paramètres › Clés API et webhooks</em>.</p>`;
    for (const admin of admins) {
      if (!byEmail.has(admin.userId)) continue;
      const email = admin.user?.email;
      if (!email) continue;
      const sent = await sendMail(email, title, html, undefined, undefined, undefined, undefined, input.societyId);
      if (!sent.success) reportError("webhooks.disabled-email", new Error(sent.error ?? "envoi refusé"), { webhookId: input.webhookId });
    }
  } catch (error) {
    reportError("webhooks.disabled-notify", error, { webhookId: input.webhookId });
  }
}
