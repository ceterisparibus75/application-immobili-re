"use server";

import { getMailRequestRatelimit } from "@/lib/rate-limit";
import { emailLimitKey } from "@/lib/email-limit-key";
import { hashResetToken, signupCodeScope } from "@/lib/reset-token";
import { prisma } from "@/lib/prisma";
import { hash } from "bcryptjs";
import { randomInt } from "crypto";
import { z } from "zod";
import { sendMail, sendSignupCodeEmail } from "@/lib/email";

const registerSchema = z.object({
  email: z.string().email("Adresse email invalide"),
  name: z.string().min(2, "Le nom doit contenir au moins 2 caractères"),
  firstName: z.string().min(1, "Le prénom est requis"),
  plan: z.enum(["STARTER", "PRO", "ENTERPRISE"]).optional().default("STARTER"),
});

export type RegisterInput = z.infer<typeof registerSchema>;

export type RegisterResult = {
  success: boolean;
  data?: { email: string };
  error?: string;
  code?: "ACCOUNT_EXISTS";
};

/** Génère un code de confirmation à 6 chiffres */
function generateConfirmationCode(): string {
  return randomInt(100000, 1000000).toString();
}

/**
 * Inscription en attente : compte jamais activé (ni courriel vérifié, ni connexion).
 * Un compte désactivé par un administrateur ou anonymisé n'en est pas une.
 */
function isPendingSignup(user: { isActive: boolean; emailVerified: Date | null; lastLoginAt: Date | null }): boolean {
  return !user.isActive && user.emailVerified == null && user.lastLoginAt == null;
}

export async function registerUser(
  input: RegisterInput
): Promise<RegisterResult> {
  try {
    const parsed = registerSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { email, name, firstName, plan } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();
    if (!(await getMailRequestRatelimit().limit("signup:" + emailLimitKey(normalizedEmail))).success) {
      return { success: true, data: { email: normalizedEmail } };
    }
    const fullName = `${firstName.trim()} ${name.trim()}`;

    // Ne jamais supprimer ni révéler un compte existant : la réponse est la même
    // que pour une nouvelle inscription (pas d'énumération des comptes).
    const existing = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (existing) {
      if (isPendingSignup(existing)) {
        // Inscription en attente : nouveau code envoyé à l'adresse, rien d'autre ne change
        // (un tiers ne peut ni supprimer ni modifier l'inscription d'autrui).
        const refreshedCode = generateConfirmationCode();
        await prisma.user.update({
          where: { id: existing.id, isActive: false, lastLoginAt: null, emailVerified: null, AND: [{ resetToken: existing.resetToken }] },
          data: {
            // Plan choisi honoré à la première société (17/12/2026) :
            // l'inscription en attente rafraîchie met aussi le plan à jour.
            trialPlan: plan,
            resetToken: hashResetToken(refreshedCode, signupCodeScope(normalizedEmail)),
            resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
          },
        });
        await sendSignupCodeEmail({
          to: normalizedEmail,
          name: existing.name ?? fullName,
          code: refreshedCode,
        }).catch((err) => console.error("[registerUser] email error", err));
      } else if (existing.isActive) {
        // Compte déjà actif : le titulaire est prévenu par courriel.
        await sendMail(
          normalizedEmail,
          "Vous avez déjà un compte",
          `<p>Bonjour,</p><p>Une inscription vient d'être demandée avec votre adresse, mais vous avez déjà un compte.</p><p>Connectez-vous ou, si vous avez oublié votre mot de passe, utilisez « Mot de passe oublié » sur la page de connexion.</p><p>Si vous n'êtes pas à l'origine de cette demande, ignorez ce message.</p>`,
        ).catch((err) => console.error("[registerUser] email error", err));
      }
      return { success: true, data: { email: normalizedEmail } };
    }

    // Générer un code de confirmation — le mot de passe sera défini par le client
    const confirmationCode = generateConfirmationCode();
    const placeholderHash = await hash(crypto.randomUUID(), 12);

    // Créer l'utilisateur inactif avec le code dans resetToken
    try {
      await prisma.user.create({
        data: {
          email: normalizedEmail,
          name: fullName,
          firstName: firstName.trim(),
          lastName: name.trim(),
          passwordHash: placeholderHash,
          isActive: false,
          trialPlan: plan,
          resetToken: hashResetToken(confirmationCode, signupCodeScope(normalizedEmail)),
          resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000), // 30 min
        },
      });
    } catch (createError) {
      // Fallback si certaines colonnes n'existent pas en base
      const msg = createError instanceof Error ? createError.message : "";
      if (msg.includes("column") || msg.includes("field") || msg.includes("Unknown arg")) {
        await prisma.user.create({
          data: {
            email: normalizedEmail,
            name: fullName,
            passwordHash: placeholderHash,
            isActive: false,
            resetToken: hashResetToken(confirmationCode, signupCodeScope(normalizedEmail)),
            resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
          },
        });
      } else {
        throw createError;
      }
    }

    // Envoyer l'email avec le code de confirmation
    await sendSignupCodeEmail({
      to: normalizedEmail,
      name: fullName,
      code: confirmationCode,
    }).catch((err) => console.error("[registerUser] email error", err));

    return { success: true, data: { email: normalizedEmail } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("Unique constraint")) {
      // Inscription concurrente sur la même adresse : même réponse qu'en cas de succès.
      const email = typeof input?.email === "string" ? input.email.toLowerCase().trim() : "";
      return { success: true, data: { email } };
    }
    console.error("[registerUser]", error);
    return { success: false, error: "Erreur lors de la création du compte. Réessayez plus tard." };
  }
}
