"use server";

import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { UnauthenticatedActionError } from "@/lib/action-society";
import {
  generateTOTPSecret,
  generateTOTPUri,
  generateQRCode,
  encryptTOTPSecret,
  decryptTOTPSecret,
  generateRecoveryCodes,
  encryptRecoveryCodes,
} from "@/lib/two-factor";
import { prisma } from "@/lib/prisma";
import { claimTotpStep } from "@/lib/totp-replay";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { compareSync } from "bcryptjs";
import { createAuditLogsForUserSocieties } from "@/lib/audit";
import { requiresTwoFactor } from "@/lib/plan-limits";
import { env } from "@/lib/env";
import { getReauthAttemptRatelimit, getTotpAttemptRatelimit } from "@/lib/rate-limit";

export async function getTwoFactorStatus(): Promise<ActionResult<{ enabled: boolean }>> {
  try {
    const context = await requireAuthenticatedActionContext();
    const user = await prisma.user.findUnique({
      where: { id: context.userId },
      select: { twoFactorEnabled: true },
    });
    return { success: true, data: { enabled: user?.twoFactorEnabled ?? false } };
  } catch {
    return { success: false, error: "Non authentifie" };
  }
}

export async function initSetupTwoFactor(): Promise<ActionResult<{ qrCode: string; secret: string }>> {
  try {
    const context = await requireAuthenticatedActionContext(true);

    const user = await prisma.user.findUnique({
      where: { id: context.userId },
      select: { email: true, twoFactorEnabled: true },
    });

    if (!user) return { success: false, error: "Utilisateur introuvable" };
    if (user.twoFactorEnabled) return { success: false, error: "2FA deja active" };

    const secret = generateTOTPSecret();
    const uri = generateTOTPUri(secret, user.email);
    const qrCode = await generateQRCode(uri);

    // Stocker le secret temporaire chiffre en DB (pas dans le JWT)
    await prisma.user.update({
      where: { id: context.userId, isActive: true, twoFactorEnabled: false },
      data: { pendingTwoFactorSecret: encryptTOTPSecret(secret) },
    });

    // Le secret est retourne en clair uniquement pour permettre la saisie manuelle
    // dans l'application d'authentification. Il n'est jamais stocke cote client.
    return { success: true, data: { qrCode, secret } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    console.error("[initSetupTwoFactor]", error);
    return { success: false, error: "Erreur lors de l'initialisation" };
  }
}

export async function confirmSetupTwoFactor(code: string): Promise<ActionResult<{ recoveryCodes: string[] }>> {
  try {
    const context = await requireAuthenticatedActionContext(true);

    // Lire le secret temporaire depuis la DB (chiffre)
    const user = await prisma.user.findUnique({
      where: { id: context.userId },
      select: { pendingTwoFactorSecret: true },
    });
    if (!user?.pendingTwoFactorSecret) return { success: false, error: "Aucune configuration 2FA en attente" };

    // 5 essais par 15 minutes et par compte
    const { success: allowed } = await getTotpAttemptRatelimit().limit(`setup:${context.userId}`);
    if (!allowed) return { success: false, error: "Trop de tentatives. Réessayez dans 15 minutes." };
    const pendingSecret = decryptTOTPSecret(user.pendingTwoFactorSecret);

    // Verifier le code avec le secret temporaire (dechiffre)
    const { TOTP, Secret } = await import("otpauth");
    const totp = new TOTP({
      issuer: env.NEXT_PUBLIC_APP_NAME ?? "MyGestia",
      label: "account",
      algorithm: "SHA1",
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(pendingSecret),
    });
    const now = Date.now();
    const delta = totp.validate({ token: code.replace(/\s/g, ""), window: 1, timestamp: now });
    if (delta === null) return { success: false, error: "Code invalide ou expire" };
    // Le code d'activation ne pourra pas resservir à la connexion.
    await claimTotpStep(context.userId, totp.counter({ timestamp: now }) + delta);

    const encryptedSecret = encryptTOTPSecret(pendingSecret);
    const recoveryCodes = generateRecoveryCodes(8);
    const encryptedRecoveryCodes = encryptRecoveryCodes(recoveryCodes);

    await prisma.user.update({
      where: { id: context.userId, isActive: true, twoFactorEnabled: false, pendingTwoFactorSecret: user.pendingTwoFactorSecret },
      data: {
        twoFactorEnabled: true,
        twoFactorSecret: encryptedSecret,
        twoFactorRecoveryCodes: encryptedRecoveryCodes,
        pendingTwoFactorSecret: null,
      },
    });

    // Garder le formulaire monté jusqu’à la sauvegarde des codes de secours.
    await createAuditLogsForUserSocieties({
      userId: context.userId,
      action: "UPDATE",
      entity: "User",
      entityId: context.userId,
      details: { event: "TWO_FACTOR_ENABLED" },
    });
    return { success: true, data: { recoveryCodes } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    console.error("[confirmSetupTwoFactor]", error);
    return { success: false, error: "Erreur lors de la confirmation" };
  }
}

export async function disableTwoFactor(password: string): Promise<ActionResult<void>> {
  try {
    const context = await requireAuthenticatedActionContext();

    const user = await prisma.user.findUnique({
      where: { id: context.userId },
      select: { passwordHash: true, twoFactorEnabled: true },
    });

    if (!user) return { success: false, error: "Utilisateur introuvable" };
    if (!user.twoFactorEnabled) return { success: false, error: "2FA non active" };

    // Empecher la desactivation si le plan exige le 2FA
    const mandatory = await requiresTwoFactor(context.userId);
    if (mandatory) {
      return {
        success: false,
        error: "L'authentification à deux facteurs est obligatoire pour les administrateurs.",
      };
    }

    // Essais de mot de passe limités, compteur partagé (relecture du 20/12/2026).
    const { success: underLimit } = await getReauthAttemptRatelimit().limit(`user:${context.userId}`);
    if (!underLimit) {
      return { success: false, error: "Trop d'essais de mot de passe. Réessayez dans 15 minutes." };
    }
    if (!user.passwordHash || !compareSync(password, user.passwordHash)) {
      return { success: false, error: "Mot de passe incorrect" };
    }

    await prisma.user.update({
      where: { id: context.userId },
      data: { twoFactorEnabled: false, twoFactorSecret: null, twoFactorRecoveryCodes: [] },
    });

    revalidatePath("/settings/security");
    await createAuditLogsForUserSocieties({
      userId: context.userId,
      action: "UPDATE",
      entity: "User",
      entityId: context.userId,
      details: { event: "TWO_FACTOR_DISABLED" },
    });
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    console.error("[disableTwoFactor]", error);
    return { success: false, error: "Erreur lors de la desactivation" };
  }
}
