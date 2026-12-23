import { randomUUID } from "node:crypto";
import { prisma } from "./prisma";
import { alertStripeConnectChange, recentAdminRefusal, securityAlertRecipients } from "./security-alerts";
import { sendSecurityAlertEmail } from "./email";
import { requireSocietyAccess } from "./permissions";
import { createAuditLog } from "./audit";
import { deauthorizeConnectAccount, retrieveConnectAccount } from "./stripe-connect";

export const clearStripe = { stripePendingId: null, stripePendingActor: null, stripePendingAt: null, stripePendingRequest: null };
export async function planStripe(id: string, actor: string, account: string | null) {
  const refusal = await recentAdminRefusal(actor, id);
  if (refusal) return refusal;
  if (await prisma.stripeFollowUp.findUnique({where:{societyId:id}})) return "La précédente modification Stripe reste à finaliser.";
  const request = randomUUID();
  const to = await securityAlertRecipients(id);
  if (!to.length) return "Aucun administrateur joignable.";
  const messages = await Promise.all(to.map(address => sendSecurityAlertEmail({
    to: address, title: account ? "Demande de connexion Stripe" : "Demande de déconnexion Stripe",
    introHtml: "Une modification de l’encaissement par carte a été demandée. Elle ne prendra effet qu’après 48 heures minimum.",
    warning: "Si cette demande est inattendue, annulez-la dans les paramètres de facturation et vérifiez les accès.",
    ctaLabel: "Vérifier Stripe", manageUrl: "https://app.mygestia.immo/parametres/facturation",
  })));
  if (!messages.every(m => m.success)) return "Notification incomplète. Aucun changement programmé.";
  const at = new Date(Date.now() + 48 * 3600000);
  const updated = await prisma.society.updateMany({
    where: { id, stripePendingRequest: null, stripeConnectId: account ? null : { not: null } },
    data: { stripePendingId: account, stripePendingActor: actor, stripePendingAt: at, stripePendingRequest: request },
  });
  if (!updated.count) return "État Stripe incompatible ou demande déjà en cours.";
  await createAuditLog({ societyId: id, userId: actor, entity: "Society", entityId: id, action: "UPDATE",
    details: { event: "STRIPE_PENDING", effectiveAt: at.toISOString() } });
  return null;
}

export async function applyStripe(now = new Date()) {
  const rows = await prisma.society.findMany({ where: { stripePendingAt: { lte: now } },
    select: { id: true, stripePendingActor: true, stripePendingRequest: true, stripeConnectId: true, stripePendingId: true },
    orderBy: { stripePendingAt: "asc" }, take: 30 });
  let failed = 0;
  for (const row of rows) {
    try {
      const { id, stripePendingActor: actor, stripePendingId: account } = row;
      if (!actor || !row.stripePendingRequest) throw new Error();
      const user = await prisma.user.findUnique({ where: { id: actor }, select: { isActive: true, twoFactorEnabled: true } });
      if (!user?.isActive || !user.twoFactorEnabled) throw new Error();
      await requireSocietyAccess(actor, id, { minRole: "ADMIN_SOCIETE", module: "banque", permission: "write" });
      if (await recentAdminRefusal(actor, id)) throw new Error();
      const info = account ? await retrieveConnectAccount(account) : null;
      if (account && info?.id !== account) throw new Error();
      const changed = await prisma.$transaction(async tx => {
        const updated = await tx.society.updateMany({
          where: { id, stripePendingRequest: row.stripePendingRequest, stripeConnectId: row.stripeConnectId, stripePendingAt: { lte: now } },
          data: { ...clearStripe, stripeConnectId: account, stripeConnectAt: account ? now : null,
            stripeConnectStatus: info ? (info.charges_enabled && info.payouts_enabled ? "active" : "pending") : null },
        });
        if (!updated.count) return false;
        await tx.invoice.updateMany({ where: { societyId: id, stripeCheckoutSessionId: { not: null } },
          data: { stripeCheckoutSessionId: null, stripePaymentUrl: null } });
        await tx.stripeFollowUp.create({data:{id:row.stripePendingRequest!, societyId:id, actor,
          connected:!!account, disconnectId:account ? null : row.stripeConnectId, retryAt:now}});
        return true;
      });
      if (!changed) continue;
      await createAuditLog({ societyId: id, userId: actor, entity: "Society", entityId: id, action: "UPDATE",
        details: { event: "STRIPE_APPLIED" } });
    } catch { failed++; }
  }
  const due = await prisma.stripeFollowUp.findMany({where:{retryAt:{lte:now}},take:30,orderBy:{retryAt:"asc"}});
  for (const job of due) {
    try {
      const where = { id:job.id };
      const claim = await prisma.stripeFollowUp.updateMany({where:{...where,retryAt:{lte:now}},
        data:{retryAt:new Date(now.getTime()+15*60000)}});
      if (!claim.count) continue;
      if (job.disconnectId) {
        await deauthorizeConnectAccount(job.disconnectId, job.id);
        await prisma.stripeFollowUp.update({where,data:{disconnectId:null}});
      }
      if (!await alertStripeConnectChange({ societyId:job.societyId, event:job.connected?"connected":"disconnected", actorUserId:job.actor })) throw new Error();
      await prisma.stripeFollowUp.delete({where});
    } catch { failed++; }
  }
  return failed;
}
