import { approvalFields, approvalStillValid, dualApprovalEnabled } from "./bank-approval";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/encryption";
import { env } from "@/lib/env";
import { maskIban } from "@/lib/supplier-iban-check";
import { getReauthAttemptRatelimit } from "@/lib/rate-limit";
import { sendBankDetailsChangeAlertEmail } from "@/lib/email";
import { reportError } from "@/lib/non-blocking-log";

/**
 * Changement de coordonnées bancaires protégé (revue de sécurité du 20/12/2026) :
 * défense contre la fraude au changement de RIB (un compte administrateur volé
 * remplace l'IBAN de la société pour détourner les loyers).
 *
 *  1. Nouvelle authentification : mot de passe de l'utilisateur exigé, essais limités.
 *  2. Délai de 48 h après notification, y compris pour la première saisie et le retrait.
 *  3. Alerte : courriel à chaque administrateur (société) ou au titulaire (propriétaire),
 *     à la demande, à l'application et à l'annulation.
 *
 * Application des changements échus : tâche `/api/cron/apply-pending-bank-changes`.
 * Sans dépendance « use server » : appelé par les actions après leurs contrôles d'accès.
 */
export const BANK_CHANGE_DELAY_MS = 48 * 60 * 60 * 1000;

export const REAUTH_REQUIRED_MESSAGE =
  "Saisissez votre mot de passe pour confirmer cette modification (coordonnées bancaires, paiement en ligne).";
export const REAUTH_FAILED_MESSAGE = "Mot de passe incorrect : rien n'a été modifié.";
export const REAUTH_LOCKED_MESSAGE =
  "Trop d'essais de mot de passe. Réessayez dans 15 minutes : rien n'a été modifié.";

/** Vérifie le mot de passe de l'utilisateur ; `null` si correct, sinon le message d'erreur. */
export async function verifyUserPassword(userId: string, password: string | undefined | null): Promise<string | null> {
  if (!password) return REAUTH_REQUIRED_MESSAGE;
  const { success } = await getReauthAttemptRatelimit().limit(`user:${userId}`);
  if (!success) return REAUTH_LOCKED_MESSAGE;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (!user?.passwordHash) return REAUTH_FAILED_MESSAGE;
  return (await bcrypt.compare(password, user.passwordHash)) ? null : REAUTH_FAILED_MESSAGE;
}

export interface BankFields {
  ibanEncrypted: string | null;
  bicEncrypted: string | null;
}

/** Coordonnées lues avant une demande : en vigueur et, s'il existe, changement en attente. */
export interface CurrentBank extends BankFields {
  pendingIbanEncrypted?: string | null;
  pendingBicEncrypted?: string | null;
  pendingBankEffectiveAt?: Date | null;
  pendingBankRequestId?: string | null;
}

/** Champs à sélectionner pour `planBankChange` et `bankWriteGuard`. */
export const CURRENT_BANK_SELECT = {
  ibanEncrypted: true,
  bicEncrypted: true,
  pendingIbanEncrypted: true,
  pendingBicEncrypted: true,
  pendingBankEffectiveAt: true,
  pendingBankRequestId: true,
} as const;

/**
 * Condition d'écriture des coordonnées : inchangées depuis la lecture (relecture du
 * 20/12/2026). Sans elle, une demande « BIC seul » lue juste avant l'application d'un
 * changement réinstallait l'ancien IBAN 48 h plus tard.
 */
export function bankWriteGuard(current: CurrentBank) {
  return {
    ibanEncrypted: current.ibanEncrypted,
    bicEncrypted: current.bicEncrypted,
    pendingBankEffectiveAt: current.pendingBankEffectiveAt ?? null,
    pendingBankRequestId: current.pendingBankRequestId ?? null,
  };
}

export class BankChangedConcurrentlyError extends Error {
  constructor() {
    super("Les coordonnées bancaires ont été modifiées entre-temps : rechargez la page puis recommencez.");
    this.name = "BankChangedConcurrentlyError";
  }
}

export type BankChangePlan =
  | { kind: "none" }
  | { kind: "immediate"; data: BankFields }
  | {
      kind: "pending";
      data: {
        pendingIbanEncrypted: string | null;
        pendingBicEncrypted: string | null;
        pendingBankEffectiveAt: Date;
        pendingBankRequestedBy: string;
        pendingBankRequestId: string;
        pendingBankApprovedBy: null;
        pendingBankApprovalSociety: null;
        pendingBankAlertSentAt: null;
      };
    };

function normalizeBank(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

/**
 * Décide l'effet d'une saisie `iban` / `bic` (undefined = champ non envoyé, "" = retrait).
 * Le BIC suit l'IBAN : sans IBAN envoyé, un BIC seul reste lié à l'IBAN existant.
 */
export function planBankChange(
  current: CurrentBank,
  input: { iban?: string | null; bic?: string | null },
  requestedBy: string,
  now: Date = new Date(),
): BankChangePlan {
  if (input.iban === undefined && input.bic === undefined) return { kind: "none" };
  // Un changement déjà en attente sert de base : « BIC seul » le complète au lieu de
  // l'écraser par l'IBAN en vigueur.
  const base = current.pendingBankEffectiveAt
    ? { iban: current.pendingIbanEncrypted ?? null, bic: current.pendingBicEncrypted ?? null }
    : { iban: current.ibanEncrypted, bic: current.bicEncrypted };
  const nextIban = input.iban === undefined ? base.iban : input.iban ? encrypt(normalizeBank(input.iban)) : null;
  const nextBic = input.bic === undefined ? base.bic : input.bic ? encrypt(normalizeBank(input.bic)) : null;
  return {
    kind: "pending",
    data: {
      pendingIbanEncrypted: nextIban,
      pendingBicEncrypted: nextBic,
      pendingBankEffectiveAt: new Date(now.getTime() + BANK_CHANGE_DELAY_MS),
      pendingBankRequestedBy: requestedBy,
      pendingBankRequestId: randomUUID(),
      pendingBankApprovedBy: null,
      pendingBankApprovalSociety: null,
      pendingBankAlertSentAt: null,
    },
  };
}

export function maskedFromEncrypted(cipher: string | null): string | null {
  if (!cipher) return null;
  try {
    return maskIban(decrypt(cipher));
  } catch {
    return "IBAN illisible";
  }
}

function appUrl(path: string): string {
  return `${env.AUTH_URL ?? ""}${path}`;
}

/** Adresses des administrateurs d'une société (comptes actifs) et de son propriétaire. */
async function societyAdminEmails(societyId: string): Promise<string[]> {
  const [members, society] = await Promise.all([
    prisma.userSociety.findMany({
      where: { societyId, role: { in: ["ADMIN_SOCIETE", "SUPER_ADMIN"] }, user: { isActive: true } },
      select: { user: { select: { email: true } } },
    }),
    prisma.society.findUnique({ where: { id: societyId }, select: { owner: { select: { email: true, isActive: true } } } }),
  ]);
  const emails = members.map((m) => m.user.email);
  if (society?.owner?.isActive && society.owner.email) emails.push(society.owner.email);
  return [...new Set(emails.map((e) => e.toLowerCase()))];
}

async function actorLabel(userId: string | null): Promise<string> {
  if (!userId) return "MyGestia (délai écoulé)";
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
  return user?.name?.trim() || user?.email || "un utilisateur";
}

export interface BankAlert {
  holder: { kind: "society"; id: string; label: string; supplierInvoiceId?: string } | { kind: "proprietaire"; id: string; label: string; ownerEmail: string | null };
  event: "pending" | "applied" | "cancelled";
  oldIbanEncrypted: string | null;
  newIbanEncrypted: string | null;
  effectiveAt: Date | null;
  actorUserId: string | null;
}

/**
 * Accord d'impression de l'IBAN d'un propriétaire (usufruitier) sur les factures :
 * administrateurs de chacune de ses sociétés et titulaire prévenus. Ne lève jamais.
 */
export async function sendInvoiceIbanConsentAlerts(params: {
  proprietaireId: string;
  label: string;
  ownerEmail: string | null;
  ibanEncrypted: string | null;
  actorUserId: string;
}): Promise<number> {
  try {
    const societies = await prisma.society.findMany({
      where: { proprietaireId: params.proprietaireId },
      select: { id: true },
    });
    const emails = new Set<string>();
    for (const society of societies) for (const e of await societyAdminEmails(society.id)) emails.add(e);
    if (params.ownerEmail) emails.add(params.ownerEmail.toLowerCase());
    const actor = await actorLabel(params.actorUserId);
    let sent = 0;
    for (const to of emails) {
      const result = await sendBankDetailsChangeAlertEmail({
        to,
        holderLabel: params.label,
        event: "consent",
        oldIbanMasked: null,
        newIbanMasked: maskedFromEncrypted(params.ibanEncrypted),
        effectiveAt: null,
        actorLabel: actor,
        manageUrl: appUrl("/proprietaire"),
        senderSocietyId: null,
      }).catch((error: unknown) => ({ success: false as const, error: error instanceof Error ? error.message : "erreur" }));
      if (result.success) sent++;
      else reportError("bank-change.alerte-accord", new Error(String(result.error)), { proprietaireId: params.proprietaireId });
    }
    return sent;
  } catch (error) {
    reportError("bank-change.alerte-accord", error, { proprietaireId: params.proprietaireId });
    return 0;
  }
}

/** Envoie l'alerte à chaque destinataire ; ne lève jamais (échecs signalés). Rend le nombre d'envois acceptés. */
async function ownerRecipients(id: string, ownerEmail: string | null) {
  const societies = await prisma.society.findMany({ where: { proprietaireId: id }, select: { id: true } });
  const targets = new Set<string>();
  if (ownerEmail) targets.add(ownerEmail.toLowerCase());
  for (const society of societies) {
    for (const address of await societyAdminEmails(society.id)) targets.add(address);
  }
  return [...targets];
}

export async function sendBankChangeAlerts(alert: BankAlert): Promise<number> {
  try {
    const recipients =
      alert.holder.kind === "society"
        ? await societyAdminEmails(alert.holder.id)
        : await ownerRecipients(alert.holder.id, alert.holder.ownerEmail);
    const manageUrl =
      alert.holder.kind === "society" ? appUrl(alert.holder.supplierInvoiceId ? "/banque/factures-fournisseurs/" + alert.holder.supplierInvoiceId : `/societes/${alert.holder.id}/modifier`) : appUrl("/proprietaire");
    const actor = await actorLabel(alert.actorUserId);
    let sent = 0;
    for (const to of recipients) {
      const result = await sendBankDetailsChangeAlertEmail({
        to,
        holderLabel: alert.holder.label,
        event: alert.event,
        oldIbanMasked: maskedFromEncrypted(alert.oldIbanEncrypted),
        newIbanMasked: maskedFromEncrypted(alert.newIbanEncrypted),
        effectiveAt: alert.effectiveAt,
        actorLabel: actor,
        manageUrl,
        // Adresse de la plateforme, jamais l'expéditeur de la société : un administrateur
        // malveillant pourrait l'avoir configuré (relecture du 20/12/2026).
        senderSocietyId: null,
      }).catch((error: unknown) => ({ success: false as const, error: error instanceof Error ? error.message : "erreur" }));
      if (result.success) sent++;
      else reportError("bank-change.alerte", new Error(String(result.error)), { holder: alert.holder.id, event: alert.event });
    }
    if (recipients.length === 0) {
      reportError("bank-change.alerte-sans-destinataire", new Error("aucun destinataire"), { holder: alert.holder.id });
    }
    return sent === recipients.length ? sent : 0;
  } catch (error) {
    reportError("bank-change.alerte", error, { holder: alert.holder.id, event: alert.event });
    return 0;
  }
}

/**
 * Applique les changements échus (société et propriétaire). Écriture conditionnée à la
 * date d'effet lue : une annulation concurrente l'emporte, jamais les deux.
 */
export async function applyDueBankChanges(
  now: Date = new Date(),
): Promise<{ applied: number; failed: number; realerted: number }> {
  let applied = 0;
  let failed = 0;

  const alerted = await realertUnannouncedChanges(now);

  const societies = await prisma.society.findMany({
    where: { ...(dualApprovalEnabled() && { pendingBankApprovedBy: { not: null } }), pendingBankEffectiveAt: { lte: now }, pendingBankAlertSentAt: { not: null } },
    orderBy: { pendingBankEffectiveAt: "asc" },
    select: { ...approvalFields, id: true, name: true, ibanEncrypted: true, pendingIbanEncrypted: true, pendingBicEncrypted: true, pendingBankEffectiveAt: true },
    take: 200,
  });
  for (const s of societies) {
    try {
      if (dualApprovalEnabled() && !(await approvalStillValid(s, false))) { failed++; continue; }
      const { count } = await prisma.society.updateMany({
        where: { id: s.id, pendingBankRequestId: s.pendingBankRequestId, pendingBankApprovedBy: s.pendingBankApprovedBy, pendingBankEffectiveAt: s.pendingBankEffectiveAt },
        data: {
          ibanEncrypted: s.pendingIbanEncrypted,
          bicEncrypted: s.pendingBicEncrypted,
          ...CLEARED_PENDING,
        },
      });
      if (count !== 1) continue;
      applied++;
      const delivered = await sendBankChangeAlerts({
        holder: { kind: "society", id: s.id, label: s.name },
        event: "applied",
        oldIbanEncrypted: s.ibanEncrypted,
        newIbanEncrypted: s.pendingIbanEncrypted,
        effectiveAt: now,
        actorUserId: null,
      });
      if (!delivered) failed++;
    } catch (error) {
      failed++;
      reportError("bank-change.application-societe", error, { societyId: s.id });
    }
  }

  const proprietaires = await prisma.proprietaire.findMany({
    where: { ...(dualApprovalEnabled() && { pendingBankApprovedBy: { not: null } }), pendingBankEffectiveAt: { lte: now }, pendingBankAlertSentAt: { not: null } },
    orderBy: { pendingBankEffectiveAt: "asc" },
    select: {
      id: true,
      label: true,
      ibanEncrypted: true,
      pendingIbanEncrypted: true,
      pendingBicEncrypted: true,
      ...approvalFields,
      pendingBankEffectiveAt: true,
      user: { select: { email: true } },
    },
    take: 200,
  });
  for (const p of proprietaires) {
    try {
      if (dualApprovalEnabled() && !(await approvalStillValid(p, true))) { failed++; continue; }
      const { count } = await prisma.proprietaire.updateMany({
        where: { id: p.id, pendingBankRequestId: p.pendingBankRequestId, pendingBankApprovedBy: p.pendingBankApprovedBy, pendingBankEffectiveAt: p.pendingBankEffectiveAt },
        data: {
          ibanEncrypted: p.pendingIbanEncrypted,
          bicEncrypted: p.pendingBicEncrypted,
          // L'accord d'impression valait pour l'ancien IBAN (règle nextInvoiceIbanConsentAt).
          invoiceIbanConsentAt: null,
          ...CLEARED_PENDING,
        },
      });
      if (count !== 1) continue;
      applied++;
      const delivered = await sendBankChangeAlerts({
        holder: { kind: "proprietaire", id: p.id, label: p.label, ownerEmail: p.user?.email ?? null },
        event: "applied",
        oldIbanEncrypted: p.ibanEncrypted,
        newIbanEncrypted: p.pendingIbanEncrypted,
        effectiveAt: now,
        actorUserId: null,
      });
      if (!delivered) failed++;
    } catch (error) {
      failed++;
      reportError("bank-change.application-proprietaire", error, { proprietaireId: p.id });
    }
  }

  return { applied, failed: failed + alerted.failed, realerted: alerted.sent };
}

/** Délai laissé à l'action qui fait la demande pour envoyer elle-même la première alerte. */
const REALERT_GRACE_MS = 10 * 60 * 1000;

/**
 * Un changement n'est jamais appliqué sans qu'une alerte soit partie (relecture du
 * 20/12/2026) : une demande dont l'alerte a échoué est réannoncée chaque heure ; dès
 * qu'une alerte part, le délai de 48 h repart de cet envoi.
 */
async function realertUnannouncedChanges(now: Date): Promise<{ sent: number; failed: number }> {
  const requestedBefore = new Date(now.getTime() + BANK_CHANGE_DELAY_MS - REALERT_GRACE_MS);
  const where = { pendingBankAlertSentAt: null, pendingBankEffectiveAt: { not: null, lte: requestedBefore } };
  let sent = 0;
  let failed = 0;
  function reschedule() {
    const acceptedAt = new Date(Math.max(now.getTime(), Date.now()));
    return { pendingBankAlertSentAt: acceptedAt, pendingBankEffectiveAt: new Date(acceptedAt.getTime() + BANK_CHANGE_DELAY_MS) };
  }

  const societies = await prisma.society.findMany({
    where,
    select: { id: true, name: true, ibanEncrypted: true, pendingIbanEncrypted: true, pendingBankEffectiveAt: true, pendingBankRequestedBy: true },
    take: 200,
  });
  for (const s of societies) {
    const accepted = await sendBankChangeAlerts({
      holder: { kind: "society", id: s.id, label: s.name },
      event: "pending",
      oldIbanEncrypted: s.ibanEncrypted,
      newIbanEncrypted: s.pendingIbanEncrypted,
      effectiveAt: reschedule().pendingBankEffectiveAt,
      actorUserId: s.pendingBankRequestedBy,
    });
    if (accepted === 0) {
      failed++;
      continue;
    }
    await prisma.society.updateMany({
      where: { id: s.id, pendingBankEffectiveAt: s.pendingBankEffectiveAt, pendingBankAlertSentAt: null },
      data: reschedule(),
    });
    sent++;
  }

  const proprietaires = await prisma.proprietaire.findMany({
    where,
    select: {
      id: true,
      label: true,
      ibanEncrypted: true,
      pendingIbanEncrypted: true,
      pendingBankEffectiveAt: true,
      pendingBankRequestedBy: true,
      user: { select: { email: true } },
    },
    take: 200,
  });
  for (const p of proprietaires) {
    const accepted = await sendBankChangeAlerts({
      holder: { kind: "proprietaire", id: p.id, label: p.label, ownerEmail: p.user?.email ?? null },
      event: "pending",
      oldIbanEncrypted: p.ibanEncrypted,
      newIbanEncrypted: p.pendingIbanEncrypted,
      effectiveAt: reschedule().pendingBankEffectiveAt,
      actorUserId: p.pendingBankRequestedBy,
    });
    if (accepted === 0) {
      failed++;
      continue;
    }
    await prisma.proprietaire.updateMany({
      where: { id: p.id, pendingBankEffectiveAt: p.pendingBankEffectiveAt, pendingBankAlertSentAt: null },
      data: reschedule(),
    });
    sent++;
  }
  return { sent, failed };
}

/** Note l'envoi de la première alerte d'une demande (écriture conditionnée à la demande). */
export async function markBankAlertSent(
  holder: { kind: "society" | "proprietaire"; id: string },
  effectiveAt: Date,
  requestId: string,
): Promise<Date | null> {
  const now = new Date();
  const earliest = new Date(now.getTime() + BANK_CHANGE_DELAY_MS);
  const args = {
    where: { id: holder.id, pendingBankRequestId: requestId, pendingBankEffectiveAt: effectiveAt, pendingBankAlertSentAt: null },
    data: { pendingBankAlertSentAt: now, pendingBankEffectiveAt: earliest },
  };
  const result = holder.kind === "society" ? await prisma.society.updateMany(args) : await prisma.proprietaire.updateMany(args);
  return result?.count === 1 ? earliest : null;
}

export const CLEARED_PENDING = {
  pendingIbanEncrypted: null,
  pendingBicEncrypted: null,
  pendingBankEffectiveAt: null,
  pendingBankRequestedBy: null,
  pendingBankRequestId: null,
  pendingBankApprovedBy: null,
  pendingBankApprovalSociety: null,
  pendingBankAlertSentAt: null,
} as const;
