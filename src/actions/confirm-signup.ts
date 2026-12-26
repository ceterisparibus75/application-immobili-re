"use server";

import { getMailRequestRatelimit, getSignupConfirmAttemptRatelimit } from "@/lib/rate-limit";
import { emailLimitKey } from "@/lib/email-limit-key";
import { prisma } from "@/lib/prisma";
import { hash } from "bcryptjs";
import { randomInt } from "crypto";
import { hashResetToken, resetTokenMatches, signupCodeScope } from "@/lib/reset-token";
import { z } from "zod";
import type { ActionResult } from "@/actions/society";
import { strongPasswordSchema } from "@/validations/auth";

const INVALID_CODE = "Code de confirmation invalide ou expiré. Demandez un nouveau code si besoin.";
const TOO_MANY_ATTEMPTS = "Trop de tentatives. Réessayez dans 15 minutes avec un nouveau code.";


const confirmSignupSchema = z.object({
  email: z.string().email("Adresse email invalide"),
  code: z
    .string()
    .length(6, "Le code doit contenir 6 chiffres")
    .regex(/^\d{6}$/, "Le code doit contenir uniquement des chiffres"),
  password: strongPasswordSchema,
  confirmPassword: z.string(),
}).refine((data) => data.password === data.confirmPassword, {
  message: "Les mots de passe ne correspondent pas",
  path: ["confirmPassword"],
});

/**
 * Inscription en attente : compte jamais activé (ni courriel vérifié, ni connexion).
 * Un compte désactivé par un administrateur ou anonymisé n'en est pas une.
 */
function isPendingSignup(user: { isActive: boolean; emailVerified: Date | null; lastLoginAt: Date | null }): boolean {
  return !user.isActive && user.emailVerified == null && user.lastLoginAt == null;
}

export type ConfirmSignupInput = z.infer<typeof confirmSignupSchema>;

export async function confirmSignup(
  input: ConfirmSignupInput
): Promise<ActionResult<{ email: string }>> {
  try {
    const parsed = confirmSignupSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { email, code, password } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();

    // 5 essais par courriel ; au-delà, le code en cours est invalidé et il faut en
    // demander un nouveau (le renvoi conserve le compteur pendant 15 minutes).
    const attempts = getSignupConfirmAttemptRatelimit();
    const attemptKey = `email:${emailLimitKey(normalizedEmail)}`;
    const { success: allowed } = await attempts.limit(attemptKey);

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (!allowed) {
      if (user && isPendingSignup(user) && user.resetToken) {
        await prisma.user.update({
          where: { id: user.id, isActive: false, lastLoginAt: null, emailVerified: null, AND: [{ resetToken: user.resetToken }] },
          data: { resetToken: null, resetTokenExpiresAt: null },
        });
      }
      return { success: false, error: TOO_MANY_ATTEMPTS };
    }

    // Message unique : ne révèle pas si un compte existe ni s'il est déjà activé.
    if (
      !user ||
      !isPendingSignup(user) ||
      !user.resetToken ||
      !resetTokenMatches(user.resetToken, code, signupCodeScope(normalizedEmail)) ||
      (user.resetTokenExpiresAt && new Date() > user.resetTokenExpiresAt)
    ) {
      return { success: false, error: INVALID_CODE };
    }

    // Activer le compte avec le mot de passe définitif
    const passwordHash = await hash(password, 12);

    // Usage unique : écriture conditionnée au code lu (deux confirmations simultanées,
    // une seule aboutit).
    const { count } = await prisma.user.updateMany({
      where: { id: user.id, resetToken: user.resetToken, isActive: false, lastLoginAt: null, emailVerified: null, resetTokenExpiresAt: { gt: new Date() } },
      data: {
        passwordHash,
        isActive: true,
        emailVerified: new Date(),
        resetToken: null,
        resetTokenExpiresAt: null,
      },
    });
    if (count !== 1) return { success: false, error: INVALID_CODE };

    await attempts.resetUsedTokens?.(attemptKey);

    return { success: true, data: { email: normalizedEmail } };
  } catch (error) {
    console.error("[confirmSignup]", error);
    return { success: false, error: "Erreur lors de la confirmation du compte" };
  }
}

/** Renvoyer le code de confirmation */
export async function resendConfirmationCode(
  email: string
): Promise<ActionResult<{ email: string }>> {
  try {
    const normalizedEmail = email.toLowerCase().trim();
    if (!(await getMailRequestRatelimit().limit("signup:" + emailLimitKey(normalizedEmail))).success) {
      return { success: true, data: { email: normalizedEmail } };
    }
    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    // Même réponse qu'il y ait ou non une inscription en attente (pas d'énumération).
    if (!user || !isPendingSignup(user)) {
      return { success: true, data: { email: normalizedEmail } };
    }

    // Générer un nouveau code
    const newCode = randomInt(100000, 1000000).toString();

    await prisma.user.update({
      where: { id: user.id, isActive: false, lastLoginAt: null, emailVerified: null, AND: [{ resetToken: user.resetToken }] },
      data: {
        resetToken: hashResetToken(newCode, signupCodeScope(normalizedEmail)),
        resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });


    // Envoyer le nouveau code par email
    const { sendSignupCodeEmail } = await import("@/lib/email");
    await sendSignupCodeEmail({
      to: normalizedEmail,
      name: user.name ?? normalizedEmail,
      code: newCode,
    }).catch((err) => console.error("[resendConfirmationCode] email error", err));

    return { success: true, data: { email: normalizedEmail } };
  } catch (error) {
    console.error("[resendConfirmationCode]", error);
    return { success: false, error: "Erreur lors du renvoi du code" };
  }
}
