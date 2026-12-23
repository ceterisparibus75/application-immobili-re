import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";

/**
 * Magic link portail à usage unique.
 *
 * Un lien magic est un token cryptographique aléatoire (32 bytes hex = 64 chars)
 * qui permet à un locataire ou un de ses mandataires de se connecter au
 * portail sans saisir de code OTP. Injecté dans les emails automatiques
 * (facture, quittance, relance) pour simplifier l'accès.
 *
 * Sécurité :
 *  - Seule l'empreinte SHA-256 du jeton est stockée (`h:<hex>`) : une lecture de
 *    la base ne livre pas de lien utilisable. Les anciens liens en clair sont refusés.
 *  - Usage unique, consommé atomiquement (deux clics simultanés : une seule session)
 *  - Expiration configurable (défaut : 7 jours)
 *  - IP + userAgent tracés à l'usage pour audit
 *  - Lié à un tenant OU à un mandataire (JWT session contient l'identité)
 */

const DEFAULT_TTL_DAYS = 7;
const HASH_PREFIX = "h:";
const TOKEN_FORMAT = /^[a-f0-9]{64}$/;

/** Valeur stockée en base pour un jeton (empreinte préfixée). */
export function hashPortalMagicToken(token: string): string {
  return `${HASH_PREFIX}${createHash("sha256").update(token).digest("hex")}`;
}

export async function generatePortalMagicLink(params: {
  tenantId: string;
  mandataireId?: string | null;
  ttlDays?: number;
}): Promise<{ url: string; token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("hex");
  const ttl = params.ttlDays ?? DEFAULT_TTL_DAYS;
  const expiresAt = new Date(Date.now() + ttl * 24 * 60 * 60 * 1000);

  await prisma.portalMagicLink.create({
    data: {
      tenantId: params.tenantId,
      mandataireId: params.mandataireId ?? null,
      token: hashPortalMagicToken(token),
      expiresAt,
    },
  });

  const baseUrl = env.AUTH_URL ?? "https://app.mygestia.immo";
  const url = `${baseUrl}/api/portal/magic/${token}`;

  return { url, token, expiresAt };
}

/**
 * Valide et consomme un magic link. Renvoie l'identité résolue si valide.
 * `null` si token inconnu, expiré ou déjà utilisé.
 */
export async function consumePortalMagicLink(
  token: string,
  meta: { ipAddress?: string | null; userAgent?: string | null }
): Promise<{
  tenantId: string;
  societyId: string;
  tenantEmail: string;
  mandataireId: string | null;
  mandataireEmail: string | null;
} | null> {
  // Jeton émis : 64 caractères hexadécimaux. Tout autre format (dont une
  // empreinte « h:… » lue en base) est refusé avant toute requête.
  if (!TOKEN_FORMAT.test(token)) return null;

  const link = await prisma.portalMagicLink.findFirst({
    where: { token: hashPortalMagicToken(token) },
    include: {
      tenant: { select: { id: true, societyId: true, email: true, isActive: true, deletedAt: true } },
      mandataire: { select: { id: true, tenantId: true, email: true, canAccessPortal: true } },
    },
  });

  if (!link) return null;
  if (link.usedAt) return null;
  const now = new Date();
  if (link.expiresAt < now) return null;
  if (!link.tenant?.societyId?.trim() || !link.tenant.isActive || link.tenant.deletedAt) return null;
  if (link.mandataireId && (link.mandataire?.tenantId !== link.tenantId || !link.mandataire.canAccessPortal)) return null;

  // Consommation atomique : seule la requête qui pose usedAt ouvre une session.
  const { count } = await prisma.portalMagicLink.updateMany({
    where: {
      id: link.id,
      tenantId: link.tenantId,
      tenant: {
        societyId: link.tenant.societyId, isActive: true, deletedAt: null,
        portalAccess: { is: { isActive: true } },
      },
      usedAt: null,
      expiresAt: { gt: now },
    },
    data: {
      usedAt: now,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent?.slice(0, 500) ?? null,
    },
  });
  if (count !== 1) return null;

  // Trace du login sur l'entité active
  if (link.mandataireId) {
    await prisma.tenantMandataire.update({
      where: { id: link.mandataireId, tenantId: link.tenantId, canAccessPortal: true },
      data: { lastLoginAt: new Date() },
    });
  } else {
    await prisma.tenantPortalAccess.updateMany({
      where: { tenantId: link.tenantId },
      data: { lastLoginAt: new Date() },
    });
  }

  return {
    tenantId: link.tenantId,
    societyId: link.tenant.societyId,
    tenantEmail: link.tenant.email,
    mandataireId: link.mandataireId,
    mandataireEmail: link.mandataire?.email ?? null,
  };
}

/** Purge des magic links expirés depuis + de 30 jours (best-effort). */
export async function cleanupExpiredMagicLinks(): Promise<void> {
  const threshold = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  await prisma.portalMagicLink
    .deleteMany({ where: { expiresAt: { lt: threshold } } })
    .catch((err) => {
      console.warn("[cleanupExpiredMagicLinks]", err);
    });
}
