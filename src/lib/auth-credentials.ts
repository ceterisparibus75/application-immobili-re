import { runAfterResponse } from "./after-response";
import { compareSync } from "bcryptjs";
import { prisma } from "./prisma";
import { createAuditLogsForUserSocieties } from "./audit";

export const ACCOUNT_LOCK_THRESHOLD = 5;
export const ACCOUNT_LOCK_DURATION_MS = 15 * 60 * 1000;

export type AuthorizeResult =
  | null
  | {
      id: string;
      email: string;
      name: string;
      image: string | null;
      requires2FA?: true;
      sessionVersion?: number;
    };

/**
 * Vérifie les credentials, gère le verrouillage de compte (5 échecs → 15 min),
 * journalise les évènements LOGIN_FAILED / ACCOUNT_LOCKED / LOGIN_SUCCESS.
 * Extrait du provider `Credentials` pour rester testable en isolation.
 */
export async function authorizeCredentials(
  credentials: Partial<Record<"email" | "password", unknown>> | undefined,
): Promise<AuthorizeResult> {
  const start = Date.now();
  const result = await verifyCredentials(credentials);
  // Absorbe les écarts usuels de journalisation sans retarder les succès.
  if (!result && process.env.NODE_ENV === "production") {
    const delay = Math.max(0, 500 - (Date.now() - start));
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
  }
  return result;
}

async function verifyCredentials(
  credentials: Partial<Record<"email" | "password", unknown>> | undefined,
): Promise<AuthorizeResult> {
  if (!credentials?.email || !credentials?.password) {
    return null;
  }

  const email = credentials.email as string;
  const password = credentials.password as string;

  let user;
  try {
    user = await prisma.user.findUnique({
      where: { email: email.toLowerCase() },
      include: {
        userSocieties: {
          include: { society: { select: { id: true, name: true } } },
        },
      },
    });
  } catch (err) {
    console.error("[auth] DB error:", err);
    return null;
  }

  if (!user || !user.isActive || (user.lockedUntil && new Date() < user.lockedUntil)) {
    // Même coût bcrypt que pour un compte actif. Résultat volontairement ignoré.
    compareSync(password, "$2a$12$gwLqbQ6b6wyH.9hD5RFLJeL42SumANJ6XjVsANgUr1bvgsz3.Xyve");
    return null;
  }


  const isPasswordValid = compareSync(password, user.passwordHash);
  if (!isPasswordValid) {
    try {
      // Comparaison et écriture indivisibles. En cas de conflit, relire le compteur
      // sans refaire bcrypt. Un changement de mot de passe annule la tentative.
      let snapshot = user;
      let newAttempts = 0;
      for (let retry = 0; ; retry++) {
        if (snapshot.lockedUntil && snapshot.lockedUntil > new Date()) return null;
        newAttempts = snapshot.lockedUntil ? 1 : snapshot.failedLoginAttempts + 1;
        try {
          await prisma.user.update({
            where: {
              id: user.id, isActive: true, passwordHash: user.passwordHash,
              failedLoginAttempts: snapshot.failedLoginAttempts, lockedUntil: snapshot.lockedUntil,
            },
            data: {
              failedLoginAttempts: newAttempts,
              ...(newAttempts >= ACCOUNT_LOCK_THRESHOLD
                ? { lockedUntil: new Date(Date.now() + ACCOUNT_LOCK_DURATION_MS) }
                : snapshot.lockedUntil ? { lockedUntil: null } : {}),
            },
          });
          break;
        } catch (error) {
          if ((error as { code?: string })?.code !== "P2025" || retry >= ACCOUNT_LOCK_THRESHOLD) throw error;
          const current = await prisma.user.findUnique({
            where: { id: user.id, isActive: true, passwordHash: user.passwordHash },
            select: { failedLoginAttempts: true, lockedUntil: true },
          });
          if (!current) return null;
          snapshot = { ...snapshot, ...current };
        }
      }
      if (newAttempts >= ACCOUNT_LOCK_THRESHOLD) {
        console.error("[SECURITY] ACCOUNT_LOCKED");
      }
      const auditFailure = () => createAuditLogsForUserSocieties({
        societyIds: user.userSocieties.map((membership) => membership.societyId),
        userId: user.id,
        action: "LOGIN",
        entity: "User",
        entityId: user.id,
        details: {
          event: newAttempts >= ACCOUNT_LOCK_THRESHOLD ? "ACCOUNT_LOCKED" : "LOGIN_FAILED",
          email: user.email,
          failedLoginAttempts: newAttempts,
        },
      });
      if (process.env.NODE_ENV === "production") runAfterResponse("login-denied", auditFailure);
      else await auditFailure();
    } catch (err) {
      console.error("[auth] update failedLoginAttempts error:", err);
    }
    return null;
  }

  try {
    await prisma.user.update({
      where: { id: user.id, isActive: true, passwordHash: user.passwordHash, OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }] },
      data: {
        lastLoginAt: new Date(),
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });
  } catch {
    return null;
  }
  try {
    if (!user.twoFactorEnabled) {
      const owned = await prisma.society.findMany({
        where: { OR: [{ ownerId: user.id }, { proprietaire: { userId: user.id } }] }, select: { id: true },
      }) ?? [];
      await createAuditLogsForUserSocieties({
        societyIds: [...new Set([...user.userSocieties.map(m => m.societyId), ...owned.map(s => s.id)])],
        userId: user.id,
        action: "LOGIN",
        entity: "User",
        entityId: user.id,
        details: {
          event: owned.length > 0 || user.userSocieties.some(m => m.role === "ADMIN_SOCIETE" || m.role === "SUPER_ADMIN")
            ? "MFA_ENROLLMENT_REQUIRED" : "LOGIN_SUCCESS",
          email: user.email,
        },
      });
    }
  } catch (err) {
    console.error("[auth] login audit error:", err);
  }

  if (user.twoFactorEnabled) {
    return {
      id: user.id,
      sessionVersion: user.sessionVersion,
      email: user.email,
      name: user.name ?? user.firstName ?? user.email,
      image: user.image,
      requires2FA: true,
    };
  }

  return {
    id: user.id,
    sessionVersion: user.sessionVersion,
    email: user.email,
    name: user.name ?? user.firstName ?? user.email,
    image: user.image,
  };
}
