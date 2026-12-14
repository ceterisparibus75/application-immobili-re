"use server";

import { prisma } from "@/lib/prisma";
import { hash } from "bcryptjs";
import { randomInt, timingSafeEqual } from "crypto";
import { z } from "zod";
import type { ActionResult } from "@/actions/society";
import { strongPasswordSchema } from "@/validations/auth";
import { getSignupConfirmAttemptRatelimit } from "@/lib/rate-limit";

const INVALID_CODE = "Code de confirmation invalide ou expiré. Demandez un nouveau code si besoin.";
const TOO_MANY_ATTEMPTS = "Trop de tentatives. Demandez un nouveau code de confirmation.";

function codesMatch(expected: string, received: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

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
    // demander un nouveau (le compteur repart à zéro au renvoi du code).
    const attempts = getSignupConfirmAttemptRatelimit();
    const attemptKey = `email:${normalizedEmail}`;
    const { success: allowed } = await attempts.limit(attemptKey);

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (!allowed) {
      if (user && isPendingSignup(user) && user.resetToken) {
        await prisma.user.update({
          where: { id: user.id },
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
      !codesMatch(user.resetToken, code) ||
      (user.resetTokenExpiresAt && new Date() > user.resetTokenExpiresAt)
    ) {
      return { success: false, error: INVALID_CODE };
    }

    // Activer le compte avec le mot de passe définitif
    const passwordHash = await hash(password, 12);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        isActive: true,
        emailVerified: new Date(),
        resetToken: null,
        resetTokenExpiresAt: null,
      },
    });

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
      where: { id: user.id },
      data: {
        resetToken: newCode,
        resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });
    await getSignupConfirmAttemptRatelimit().resetUsedTokens?.(`email:${normalizedEmail}`);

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
