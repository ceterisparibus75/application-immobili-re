import { createHash } from "node:crypto";
import type { Transfer, TransferRecipient } from "@/generated/prisma/client";
import { requireSocietyAccess } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/email";
import { consumeEmailQuota } from "@/lib/email-quota";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/html-escape";

// Les secrets (lien ou code) restent hors des preuves d’envoi et des journaux.
// Le contexte de société active l’expéditeur vérifié et le blocage des démos.
async function deliver(societyId: string, to: string, subject: string, body: string) {
  const html = `<div lang="fr" style="font-family:Arial,sans-serif;line-height:1.55;max-width:560px;margin:auto;color:#17263a">
    <p style="font-weight:bold;color:#126761">MyGestia · Transfert de fichiers</p>
    <h1 style="font-size:22px">${escapeHtml(subject)}</h1>${body}
  </div>`;
  return (await sendMail(to, subject, html, undefined, undefined, undefined, undefined, societyId)).success;
}

export async function sendTransferCode(societyId: string, to: string, code: string) {
  return deliver(
    societyId,
    to,
    "Votre code d’accès au transfert",
    `<p>Pour accéder à votre espace, saisissez ce code dans la fenêtre ouverte sur MyGestia.</p>
    <p style="font-size:28px;letter-spacing:5px;font-weight:bold">${escapeHtml(code)}</p>
    <p>Ce code est valable 10 minutes maximum et ne peut servir qu’une fois. Ne le communiquez à personne.</p>
    <p>Si vous n’avez pas demandé ce code, ignorez cet e-mail.</p>`,
  );
}

export async function sendTransferInvitation(
  transfer: Transfer,
  recipient: TransferRecipient,
  rawToken: string,
): Promise<void> {
  if (
    !/^[0-9a-f]{64}$/.test(rawToken) ||
    recipient.tokenHash !== createHash("sha256").update(rawToken).digest("hex") ||
    recipient.transferId !== transfer.id ||
    recipient.revokedAt ||
    transfer.status !== (transfer.collection ? "DRAFT" : "READY") ||
    transfer.purgedAt ||
    transfer.expiresAt <= new Date() ||
    !env.AUTH_URL
  )
    throw new Error("Invitation indisponible.");
  const problem = await consumeEmailQuota(transfer.societyId);
  if (problem) throw new Error(problem);
  const url = new URL("/transfer/" + rawToken, env.AUTH_URL);
  const expiry = transfer.expiresAt.toLocaleString("fr-FR", {
    timeZone: "Europe/Paris",
    dateStyle: "long",
    timeStyle: "short",
  });
  const sent = await deliver(
    transfer.societyId,
    recipient.email,
    transfer.collection
      ? "Des documents vous sont demandés sur MyGestia"
      : "Des fichiers vous attendent sur MyGestia",
    `<p>${escapeHtml(transfer.senderEmail)} ${transfer.collection ? "vous demande de déposer des fichiers." : "vous a envoyé des fichiers."}</p>
    <p><a href="${escapeHtml(url.href)}" style="display:inline-block;background:#126761;color:white;padding:12px 18px;border-radius:6px">${transfer.collection ? "Déposer mes fichiers" : "Accéder à mes fichiers"}</a></p>
    <p>Ce lien est personnel. Un code sera envoyé à cette adresse pour confirmer votre accès.</p>
    <p>Accès jusqu’au ${escapeHtml(expiry)} (heure de Paris), sous réserve du maintien de vos droits. Ne transférez pas ce lien.</p>`,
  );
  if (!sent) throw new Error("L’envoi du lien n’a pas été confirmé.");
}

// Une notification au premier lien de téléchargement émis pour chaque destinataire.
// Le service de stockage ne confirme pas la réception intégrale des octets.
export async function notifyTransferDownload(transfer: Transfer, recipient: TransferRecipient) {
  // Le créateur a pu changer d’adresse, de rôle ou quitter la société depuis l’envoi.
  if (recipient.transferId !== transfer.id) return false;
  const [access, sender] = await Promise.all([
    requireSocietyAccess(transfer.userId, transfer.societyId, {
      minRole: "GESTIONNAIRE",
      module: "documents",
      permission: "write",
    }).catch(() => null),
    prisma.user.findUnique({
      where: { id: transfer.userId },
      select: { isActive: true, email: true, emailVerified: true },
    }),
  ]);
  if (!access || !sender?.isActive || !sender.emailVerified || sender.email !== transfer.senderEmail)
    return false;
  if (await consumeEmailQuota(transfer.societyId)) return false;
  return deliver(
    transfer.societyId,
    sender.email,
    "Un téléchargement a été demandé",
    `<p>${escapeHtml(recipient.email)} a demandé un premier téléchargement pour le transfert <strong>${escapeHtml(transfer.title)}</strong>.</p>
    <p>MyGestia a autorisé cette demande. La réception complète du fichier n’est pas confirmée.</p>`,
  );
}
