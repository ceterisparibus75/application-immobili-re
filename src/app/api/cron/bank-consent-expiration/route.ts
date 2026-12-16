import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { sendBankConsentExpiryEmail } from "@/lib/email";
import { alreadyNotifiedUserIds } from "@/lib/notifications-internal";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";
import { deliverEmail } from "@/lib/email-delivery";
import { cronJsonResponse } from "@/lib/cron-result";

// Vercel Pro : budget runtime pour balayer toutes les sociétés sans coupure.
export const maxDuration = 300;
import type { NotificationType } from "@/generated/prisma/client";

/**
 * CRON : prévient les utilisateurs ayant les droits de configuration des
 * connexions bancaires (COMPTABLE et plus) à l'approche de l'expiration
 * du consentement PSD2 (90 j Powens).
 *
 * Stades d'alerte, par ordre d'importance :
 *   D-15 → premier rappel
 *   D-7  → relance intermédiaire
 *   D-2  → dernier appel
 *   EXPIRED → la synchro est stoppée
 *
 * On n'envoie qu'un email par stade : lastExpiryNoticeStage mémorise le
 * dernier stade atteint pour chaque connexion ; on ne renvoie pas en
 * arrière si la date d'expiration a bougé (reconnexion = reset du stage
 * via le callback).
 *
 * Planifié dans vercel.json : "0 8 * * *" (quotidien 8h).
 */

/** Début de chaque stade, en jours avant l'expiration (`stageFor` : daysUntil ≤ N). */
const STAGE_START_DAYS: Record<"D15" | "D7" | "D2" | "EXPIRED", number> = {
  D15: 15,
  D7: 7,
  D2: 2,
  EXPIRED: 0,
};

/** Statuts d'une preuve d'envoi dont le courriel a été accepté par la messagerie. */
const ACCEPTED_PROOF_STATUSES = ["SENT", "DELIVERED", "BOUNCED", "COMPLAINED", "DELIVERY_DELAYED"] as const;

const STAGE_ORDER: Record<string, number> = {
  D15: 1,
  D7: 2,
  D2: 3,
  EXPIRED: 4,
};

function stageFor(daysUntil: number): "D15" | "D7" | "D2" | "EXPIRED" | null {
  if (daysUntil <= 0) return "EXPIRED";
  if (daysUntil <= 2) return "D2";
  if (daysUntil <= 7) return "D7";
  if (daysUntil <= 15) return "D15";
  return null;
}

export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const now = new Date();
  const horizon = new Date(now.getTime() + 15 * 24 * 60 * 60 * 1000);

  const connections = await prisma.bankConnection.findMany({
    where: {
      // On couvre tous les stades (D-15 à EXPIRED) : on filtre côté SQL ce
      // qui sort du cadre pour éviter de lire toute la table.
      expiresAt: { lte: horizon },
      // Les connexions purement manuelles (sans provider) n'expirent pas.
      provider: { in: ["POWENS", "QONTO"] },
      society: NOT_DEMO_SOCIETY,
    },
    select: {
      id: true,
      societyId: true,
      provider: true,
      institutionName: true,
      expiresAt: true,
      lastExpiryNoticeStage: true,
      society: { select: { name: true } },
      bankAccounts: {
        where: { isActive: true },
        select: { accountName: true },
        take: 1,
      },
    },
  });

  const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
  const results: Array<{
    connectionId: string;
    stage: string;
    recipients: number;
    skipped?: string;
  }> = [];

  for (const connection of connections) {
    if (!connection.expiresAt) continue;
    const expiresAt = connection.expiresAt;
    const daysUntil = Math.ceil(
      (connection.expiresAt.getTime() - now.getTime()) / 86_400_000
    );
    const stage = stageFor(daysUntil);
    if (!stage) continue;

    // Ne renvoie pas un stade déjà notifié (ou antérieur).
    if (
      connection.lastExpiryNoticeStage &&
      STAGE_ORDER[connection.lastExpiryNoticeStage] >= STAGE_ORDER[stage]
    ) {
      results.push({
        connectionId: connection.id,
        stage,
        recipients: 0,
        skipped: `already notified at ${connection.lastExpiryNoticeStage}`,
      });
      continue;
    }

    // Destinataires : tout utilisateur de la société avec droit >= COMPTABLE
    // (hiérarchie des rôles : SUPER_ADMIN > ADMIN_SOCIETE > GESTIONNAIRE > COMPTABLE > LECTURE).
    const members = await prisma.userSociety.findMany({
      where: {
        societyId: connection.societyId,
        role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE", "GESTIONNAIRE", "COMPTABLE"] },
      },
      select: {
        userId: true,
        user: { select: { email: true, firstName: true, name: true } },
      },
    });
    // Règle unique des préférences (décision du 16/12/2026) : alerte obligatoire sur les deux
    // canaux, aucun destinataire n'est écarté. La rendre désactivable imposerait de suivre
    // chaque canal séparément dans le bilan « prévenu » ci-dessous (A250, A283).
    const allowedMembers = new Set(
      await filterRecipientsByPreference(members.map((m) => m.userId), "BANK_CONSENT_EXPIRING", "email"),
    );
    const memberships = members.filter((m) => allowedMembers.has(m.userId));

    if (memberships.length === 0) {
      results.push({
        connectionId: connection.id,
        stage,
        recipients: 0,
        skipped: "no admins/accountants in society",
      });
      continue;
    }

    const accountName = connection.bankAccounts[0]?.accountName ?? "—";
    const renewUrl = `${baseUrl}/banque`;

    // A174 (17/12/2026) : déduplication par destinataire. La notification de la
    // connexion et du stade (lien propre) marque le destinataire servi : un passage
    // interrompu avant la mémorisation du stade ne renvoie ni courriel ni
    // notification à ceux qui les ont déjà reçus, et complète les autres.
    const notificationLink = `/banque?connexion=${connection.id}&stade=${stage}`;
    const alreadyServed = await alreadyNotifiedUserIds({
      societyId: connection.societyId,
      type: "BANK_CONSENT_EXPIRING",
      link: notificationLink,
      since: new Date(connection.expiresAt.getTime() - 16 * 86_400_000),
      userIds: memberships.map((m) => m.userId),
    });

    const notify = async (userId: string) => {
      try {
        await prisma.notification.create({
          data: {
            userId,
            societyId: connection.societyId,
            type: "BANK_CONSENT_EXPIRING" satisfies NotificationType,
            title:
              stage === "EXPIRED"
                ? `Consentement bancaire expiré — ${connection.institutionName}`
                : `Consentement bancaire à renouveler (${connection.institutionName})`,
            message:
              stage === "EXPIRED"
                ? `La synchronisation du compte ${accountName} est stoppée. Renouvelez le consentement PSD2 pour reprendre.`
                : `Le consentement expire dans ${daysUntil} jour${daysUntil > 1 ? "s" : ""}. Renouvelez-le en un clic depuis la page Banque.`,
            link: notificationLink,
          },
        });
        return true;
      } catch (err) {
        console.error("[cron/bank-consent-expiration] notification error", userId, err);
        return false;
      }
    };

    // Envoi par deliverEmail (17/12/2026) : un refus de la messagerie n'est pas
    // compté. Suivi par destinataire (A250) : un membre est « prévenu » quand sa
    // notification de la connexion et du stade existe (elle suit un envoi accepté,
    // part seule pour un membre sans adresse, ou sert de repli après un refus).
    //
    // A283 (16/12/2026) : réussite suivie PAR CANAL. Canal interne = la notification
    // ci-dessus ; canal courriel = une preuve d'envoi acceptée (EmailDeliveryProof,
    // créée par `sendMail` pour cette connexion) datée depuis le début du stade. Un
    // destinataire dont le courriel est parti mais dont la notification a échoué ne
    // reçoit au passage suivant QUE la notification. Si la preuve n'a pas pu être
    // écrite (incident de base pendant l'envoi), le courriel peut repartir une fois.
    const stageStart = new Date(expiresAt.getTime() - STAGE_START_DAYS[stage] * 86_400_000);
    const pending = memberships.filter((m) => !alreadyServed.has(m.userId));
    const pendingEmails = pending
      .map((m) => m.user?.email?.trim().toLowerCase())
      .filter((email): email is string => Boolean(email));
    const acceptedProofs = pendingEmails.length === 0
      ? []
      : (await prisma.emailDeliveryProof.findMany({
          where: {
            societyId: connection.societyId,
            entityType: "BankConnection",
            entityId: connection.id,
            status: { in: [...ACCEPTED_PROOF_STATUSES] },
            sentAt: { gte: stageStart },
            recipientEmail: { in: pendingEmails, mode: "insensitive" },
          },
          select: { recipientEmail: true },
        })) ?? [];
    const alreadyEmailed = new Set(acceptedProofs.map((proof) => proof.recipientEmail.trim().toLowerCase()));
    let sentCount = 0;
    let reached = 0;
    const servedNow = new Set<string>();
    const failedUserIds: string[] = [];
    for (const membership of pending) {
      const email = membership.user?.email;
      if (!email) {
        if (await notify(membership.userId)) {
          servedNow.add(membership.userId);
          reached++;
        }
        continue;
      }

      // Courriel déjà accepté à ce stade : seul le canal manquant (notification) est repris.
      if (alreadyEmailed.has(email.trim().toLowerCase())) {
        reached++;
        if (await notify(membership.userId)) servedNow.add(membership.userId);
        continue;
      }

      const outcome = await deliverEmail(
        "cron/bank-consent-expiration.send-failed",
        () =>
          sendBankConsentExpiryEmail({
            to: email,
            recipientName: membership.user?.firstName ?? membership.user?.name ?? null,
            societyName: connection.society?.name ?? "",
            institutionName: connection.institutionName,
            accountName,
            expiresAt,
            daysUntil,
            renewUrl,
            proofContext: {
              societyId: connection.societyId,
              entityType: "BankConnection",
              entityId: connection.id,
            },
          }),
        { connectionId: connection.id, userId: membership.userId, stage }
      );
      if (!outcome.ok) {
        failedUserIds.push(membership.userId);
        continue;
      }
      sentCount++;
      reached++;
      if (await notify(membership.userId)) servedNow.add(membership.userId);
    }

    // Personne n'est joint (aucun courriel accepté, aucun membre déjà prévenu ou
    // notifié sans adresse) : ni notification ni stade, tout est retenté au
    // passage suivant.
    if (failedUserIds.length > 0 && reached === 0 && alreadyServed.size === 0) {
      results.push({
        connectionId: connection.id,
        stage,
        recipients: 0,
        skipped: "all emails failed, will retry",
      });
      continue;
    }
    // Échec partiel : les membres non joints par courriel reçoivent la notification.
    for (const userId of failedUserIds) {
      if (await notify(userId)) servedNow.add(userId);
    }

    // Stade enregistré seulement quand CHAQUE destinataire a reçu au moins un canal
    // (A250) ; sinon le passage suivant ne reprend que les membres non prévenus.
    if (pending.some((m) => !servedNow.has(m.userId))) {
      results.push({
        connectionId: connection.id,
        stage,
        recipients: sentCount,
        skipped: "some recipients not reached, will retry",
      });
      continue;
    }

    // Mémoriser le stade atteint pour ne pas renvoyer avant qu'un nouveau
    // seuil ne soit franchi (ou qu'un reconnect ne reset le stage).
    await prisma.bankConnection.update({
      where: { id: connection.id },
      data: { lastExpiryNoticeAt: now, lastExpiryNoticeStage: stage },
    });

    results.push({ connectionId: connection.id, stage, recipients: sentCount });
  }

  // Règle commune des tâches planifiées (A248) : une connexion dont le stade n'a pas
  // pu être enregistré (destinataires non joints, nouvel essai) est un échec.
  const failed = results.filter((r) => r.skipped?.endsWith("will retry")).length;
  const succeeded = results.filter((r) => !r.skipped).length;
  return cronJsonResponse({ processed: results.length, results }, { succeeded, failed });
}
