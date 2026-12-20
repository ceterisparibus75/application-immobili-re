import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/escape-html";
import { sendSecurityAlertEmail } from "@/lib/email";
import { reportError } from "@/lib/non-blocking-log";

/**
 * Alertes de sécurité d'une société (revue de sécurité du 20/12/2026) : ajout d'un
 * administrateur, compte Stripe connecté ou déconnecté, nom de la banque modifié.
 * Destinataires : administrateurs actifs (ADMIN_SOCIETE, SUPER_ADMIN) et propriétaire
 * du compte. Depuis l'adresse de la plateforme. Ne lève jamais.
 * Sans dépendance « use server » : appelé par les actions après leurs contrôles d'accès.
 */

/** Délai pendant lequel un administrateur ajouté ne peut pas toucher aux encaissements. */
export const NEW_ADMIN_COOLDOWN_MS = 48 * 60 * 60 * 1000;

export const NEW_ADMIN_REFUSAL =
  "Vous êtes administrateur de cette société depuis moins de 48 heures : vous ne pouvez pas encore nommer un administrateur ni modifier les coordonnées bancaires ou le compte Stripe. Un autre administrateur ou le propriétaire peut le faire.";

export async function securityAlertRecipients(societyId: string, exceptUserId?: string, actorId?: string): Promise<string[]> {
  const [members, society] = await Promise.all([
    prisma.userSociety.findMany({
      where: {
        societyId,
        role: { in: ["ADMIN_SOCIETE", "SUPER_ADMIN"] },
        user: { isActive: true },
        ...(exceptUserId ? { userId: actorId ? { notIn: [exceptUserId, actorId] } : { not: exceptUserId } } : {}),
      },
      select: { user: { select: { email: true } } },
    }),
    prisma.society.findUnique({ where: { id: societyId }, select: { owner: { select: { id: true, email: true, isActive: true } } } }),
  ]);
  const emails = members.map((m) => m.user.email);
  const owner = society?.owner;
  if (owner?.isActive && owner.email && owner.id !== exceptUserId && owner.id !== actorId) emails.push(owner.email);
  return [...new Set(emails.map((e) => e.toLowerCase()))];
}

async function userLabel(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, firstName: true, email: true } });
  const name = [user?.firstName, user?.name].filter(Boolean).join(" ").trim();
  return name || user?.email || "un utilisateur";
}

async function sendToAll(
  scope: string,
  societyId: string,
  recipients: string[],
  mail: { title: string; introHtml: string; warning: string; ctaLabel: string; path: string },
): Promise<number> {
  let sent = 0;
  for (const to of recipients) {
    const result = await sendSecurityAlertEmail({
      to,
      title: mail.title,
      introHtml: mail.introHtml,
      warning: mail.warning,
      ctaLabel: mail.ctaLabel,
      manageUrl: `${env.AUTH_URL ?? ""}${mail.path}`,
    }).catch((error: unknown) => ({ success: false as const, error: error instanceof Error ? error.message : "erreur" }));
    if (result.success) sent++;
    else reportError(scope, new Error(String(result.error)), { societyId });
  }
  if (recipients.length === 0) reportError(`${scope}.sans-destinataire`, new Error("aucun destinataire"), { societyId });
  return sent;
}

async function societyName(societyId: string): Promise<string> {
  const s = await prisma.society.findUnique({ where: { id: societyId }, select: { name: true } });
  return s?.name ?? "votre société";
}

/** Un administrateur (ou super-administrateur) a été ajouté ou promu. */
export async function alertAdminGranted(params: {
  societyId: string;
  targetUserId: string;
  role: string;
  actorUserId: string;
}): Promise<number> {
  try {
    if (params.role !== "ADMIN_SOCIETE" && params.role !== "SUPER_ADMIN") return 0;
    const [recipients, target, actor, name] = await Promise.all([
      securityAlertRecipients(params.societyId, params.targetUserId, params.actorUserId),
      userLabel(params.targetUserId),
      userLabel(params.actorUserId),
      societyName(params.societyId),
    ]);
    const roleLabel = params.role === "SUPER_ADMIN" ? "super-administrateur" : "administrateur";
    return await sendToAll("security-alert.admin", params.societyId, recipients, {
      title: `Nouvel ${roleLabel} — ${name}`,
      introHtml: `<strong>${escapeHtml(target)}</strong> est désormais ${roleLabel} de <strong>${escapeHtml(name)}</strong>, à la demande de <strong>${escapeHtml(actor)}</strong>.`,
      warning:
        "Si vous n'êtes pas à l'origine de cet ajout, retirez ce compte et changez votre mot de passe : un tiers pourrait chercher à modifier les coordonnées bancaires.",
      ctaLabel: "Voir les utilisateurs",
      path: "/administration/utilisateurs",
    });
  } catch (error) {
    reportError("security-alert.admin", error, { societyId: params.societyId });
    return 0;
  }
}

/** Compte Stripe Connect connecté ou déconnecté (paiements par carte des locataires). */
export async function alertStripeConnectChange(params: {
  societyId: string;
  event: "connected" | "disconnected";
  actorUserId: string;
}): Promise<number> {
  try {
    const [recipients, actor, name] = await Promise.all([
      securityAlertRecipients(params.societyId),
      userLabel(params.actorUserId),
      societyName(params.societyId),
    ]);
    const connected = params.event === "connected";
    return await sendToAll("security-alert.stripe", params.societyId, recipients, {
      title: connected ? `Compte Stripe connecté — ${name}` : `Compte Stripe déconnecté — ${name}`,
      introHtml: connected
        ? `<strong>${escapeHtml(actor)}</strong> a connecté un compte Stripe à <strong>${escapeHtml(name)}</strong> : les paiements par carte des locataires y seront versés.`
        : `<strong>${escapeHtml(actor)}</strong> a déconnecté le compte Stripe de <strong>${escapeHtml(name)}</strong> : les locataires ne peuvent plus payer par carte.`,
      warning:
        "Si vous n'êtes pas à l'origine de ce changement, déconnectez ce compte et changez votre mot de passe : un tiers pourrait chercher à détourner les paiements.",
      ctaLabel: "Voir le paiement en ligne",
      path: "/parametres/facturation",
    });
  } catch (error) {
    reportError("security-alert.stripe", error, { societyId: params.societyId });
    return 0;
  }
}

/** Nom de la banque modifié (société). */
export async function alertBankNameChanged(params: {
  societyId: string;
  oldName: string | null;
  newName: string | null;
  actorUserId: string;
}): Promise<number> {
  try {
    const [recipients, actor, name] = await Promise.all([
      securityAlertRecipients(params.societyId),
      userLabel(params.actorUserId),
      societyName(params.societyId),
    ]);
    return await sendToAll("security-alert.bank-name", params.societyId, recipients, {
      title: `Nom de la banque modifié — ${name}`,
      introHtml: `<strong>${escapeHtml(actor)}</strong> a remplacé le nom de la banque de <strong>${escapeHtml(name)}</strong> (« ${escapeHtml(params.oldName ?? "aucun")} ») par « ${escapeHtml(params.newName ?? "aucun")} ».`,
      warning: "Si vous n'êtes pas à l'origine de ce changement, vérifiez les coordonnées bancaires et changez votre mot de passe.",
      ctaLabel: "Voir les coordonnées bancaires",
      path: `/societes/${params.societyId}/modifier`,
    });
  } catch (error) {
    reportError("security-alert.bank-name", error, { societyId: params.societyId });
    return 0;
  }
}

/**
 * Refus si l'utilisateur détient ses droits sur la société depuis moins de 48 h :
 * compte créé, rattachement créé, rôle d'administrateur donné (journal d'audit
 * `UserSociety`, relecture du 20/12/2026 : inviter en LECTURE puis promouvoir 48 h plus
 * tard ne contourne plus le délai) ou société réclamée (`ownerAttachedAt`). Le
 * propriétaire d'origine de la société n'est pas concerné (inscription du jour comprise).
 */
export async function recentAdminRefusal(userId: string, societyId: string, now: Date = new Date()): Promise<string | null> {
  const since = new Date(now.getTime() - NEW_ADMIN_COOLDOWN_MS);
  const [society, membership, roleGrant] = await Promise.all([
    prisma.society.findUnique({
      where: { id: societyId },
      select: { ownerId: true, ownerAttachedAt: true, proprietaire: { select: { userId: true } } },
    }),
    prisma.userSociety.findUnique({
      where: { userId_societyId: { userId, societyId } },
      select: { createdAt: true, user: { select: { createdAt: true } } },
    }),
    prisma.auditLog.findFirst({
      where: {
        societyId,
        entity: "UserSociety",
        entityId: `${userId}-${societyId}`,
        createdAt: { gt: since },
        OR: [
          { details: { path: ["role"], equals: "ADMIN_SOCIETE" } },
          { details: { path: ["role"], equals: "SUPER_ADMIN" } },
        ],
      },
      select: { id: true },
    }),
  ]);
  const isOwner = society?.ownerId === userId || society?.proprietaire?.userId === userId;
  // Société réclamée récemment (claimSociety pose ownerAttachedAt) : le délai s'applique.
  const claimedRecently = society?.ownerAttachedAt ? society.ownerAttachedAt > since : false;
  if (isOwner && !claimedRecently) return null;
  if (claimedRecently) return NEW_ADMIN_REFUSAL;
  if (roleGrant) return NEW_ADMIN_REFUSAL;
  if (!membership) return null; // super-administrateur sans rattachement : contrôle d'accès déjà fait
  const latest = Math.max(membership.createdAt.getTime(), membership.user.createdAt.getTime());
  return now.getTime() - latest < NEW_ADMIN_COOLDOWN_MS ? NEW_ADMIN_REFUSAL : null;
}
