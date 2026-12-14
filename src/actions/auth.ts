"use server";

import { update } from "@/lib/auth";
import { requirePendingTwoFactorActionContext } from "@/lib/action-auth";
import { createTwoFactorProof } from "@/lib/auth-jwt";
import { getTotpAttemptRatelimit } from "@/lib/rate-limit";
import { verifyTOTPStep, decryptRecoveryCodes } from "@/lib/two-factor";
import { claimTotpStep } from "@/lib/totp-replay";
import { prisma } from "@/lib/prisma";
import type { ActionResult } from "@/actions/society";
import { createAuditLogsForUserSocieties } from "@/lib/audit";
import { timingSafeEqual } from "crypto";
import { UnauthenticatedActionError } from "@/lib/action-society";

export async function completeTwoFactorLogin(code: string): Promise<ActionResult<{ redirectTo: string }>> {
  try {
    // Seule action accessible avec une session à moitié ouverte (second facteur en attente).
    const context = await requirePendingTwoFactorActionContext();

    // 5 essais par 15 minutes et par compte (en plus de la limite par IP du proxy).
    const attempts = getTotpAttemptRatelimit();
    const attemptKey = `user:${context.userId}`;
    const { success: allowed } = await attempts.limit(attemptKey);
    if (!allowed) {
      return { success: false, error: "Trop de tentatives. Réessayez dans 15 minutes." };
    }

    const user = await prisma.user.findUnique({
      where: { id: context.userId },
      select: { twoFactorSecret: true, twoFactorRecoveryCodes: true },
    });

    if (!user?.twoFactorSecret) {
      return { success: false, error: "Configuration 2FA introuvable" };
    }

    const totpStep = verifyTOTPStep(user.twoFactorSecret, code.replace(/\s/g, ""));

    if (totpStep !== null) {
      // Un code déjà accepté (même pas de 30 s) ne rouvre pas une seconde session.
      if (!(await claimTotpStep(context.userId, totpStep))) {
        return { success: false, error: "Ce code a déjà été utilisé. Attendez le code suivant de votre application." };
      }
    } else {
      // Verify recovery code using constant-time comparison to prevent timing attacks
      const decryptedCodes = decryptRecoveryCodes(user.twoFactorRecoveryCodes);
      const inputCode = code.trim().toUpperCase();
      const codeIndex = decryptedCodes.findIndex((c) => {
        if (c.length !== inputCode.length) return false;
        try {
          return timingSafeEqual(Buffer.from(c), Buffer.from(inputCode));
        } catch {
          return false;
        }
      });

      if (codeIndex === -1) {
        return { success: false, error: "Code invalide ou expire" };
      }

      // Supprimer le code de recuperation utilise (usage unique)
      // Consommation atomique : la liste ne change que si personne ne l'a modifiée
      // entre-temps (deux envois simultanés du même code de secours).
      const newEncryptedCodes = user.twoFactorRecoveryCodes.filter((_, i) => i !== codeIndex);
      const { count } = await prisma.user.updateMany({
        where: { id: context.userId, twoFactorRecoveryCodes: { equals: user.twoFactorRecoveryCodes } },
        data: { twoFactorRecoveryCodes: newEncryptedCodes },
      });
      if (count !== 1) {
        return { success: false, error: "Code invalide ou expire" };
      }
    }

    await attempts.resetUsedTokens?.(attemptKey);
    // Preuve signée côté serveur : le callback jwt ignore toute autre donnée.
    await update({ twoFactorProof: createTwoFactorProof(context.userId, context.twoFactorNonce) });
    await createAuditLogsForUserSocieties({
      userId: context.userId,
      action: "LOGIN",
      entity: "User",
      entityId: context.userId,
      details: { event: "TWO_FACTOR_LOGIN" },
    });
    return { success: true, data: { redirectTo: "/proprietaire" } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    console.error("[completeTwoFactorLogin]", error);
    return { success: false, error: "Erreur lors de la verification" };
  }
}
