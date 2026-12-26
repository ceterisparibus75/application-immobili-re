import { runAfterResponse } from "@/lib/after-response";
import { consumePortalCode } from "@/lib/portal-code";
import { emailLimitKey } from "@/lib/email-limit-key";
import { trustedIp } from "@/lib/trusted-ip";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hash, compare } from "bcryptjs";
import { randomInt } from "crypto";
import { createPortalSession } from "@/lib/portal-auth";
import { portalLoginRequestSchema, portalLoginVerifySchema } from "@/validations/portal";
import { sendPortalLoginCodeEmail } from "@/lib/email";
import { getPortalCodeRequestRatelimit, getPortalLoginAttemptRatelimit, getPortalRatelimit } from "@/lib/rate-limit";
import { escapeLikeWildcards } from "@/lib/prisma-like";

/**
 * Résout un email portail vers un tenant + éventuel mandataire.
 *
 * Cherche dans 3 sources, dans l'ordre :
 *  1. Tenant.email            (locataire principal)
 *  2. Tenant.billingEmail     (email de facturation dédié)
 *  3. TenantMandataire.email  (comptable, gérant… avec canAccessPortal=true)
 *
 * Accepte uniquement une identité active non ambiguë.
 */
async function resolvePortalIdentity(rawEmail: string) {
  const email = rawEmail.toLowerCase().trim();

  // 1 + 2. Locataire principal (email ou billingEmail)
  const tenants = await prisma.tenant.findMany({
    where: {
      isActive: true,
      deletedAt: null,
      OR: [
        { email: { equals: escapeLikeWildcards(email), mode: "insensitive" } },
        { billingEmail: { equals: escapeLikeWildcards(email), mode: "insensitive" } },
      ],
    },
    orderBy: [{ societyId: "asc" }, { id: "asc" }],
    include: { portalAccess: true },
  });
  const tenant = tenants.find((t) => t.portalAccess?.isActive) ?? tenants[0];

  // 3. Mandataire (comptable, gérant…)
  const mandataires = await prisma.tenantMandataire.findMany({
    where: {
      email: { equals: escapeLikeWildcards(email), mode: "insensitive" },
      canAccessPortal: true,
      tenant: { isActive: true, deletedAt: null },
    },
    include: {
      tenant: { include: { portalAccess: true } },
    },
  });
  // L’adresse seule ne permet pas de choisir entre deux dossiers actifs.
  const active = new Set([
    ...tenants.filter(t => t.portalAccess?.isActive).map(t => JSON.stringify([t.societyId, t.id])),
    ...mandataires.filter(m => m.tenant.portalAccess?.isActive).map(m => JSON.stringify([m.tenant.societyId, m.tenant.id])),
  ]);
  if (active.size !== 1) return null;
  if (tenant?.portalAccess?.isActive) {
    return { kind: "tenant" as const, tenant, mandataire: null };
  }
  const mandataire =
    mandataires.find((m) => m.tenant.portalAccess?.isActive) ?? mandataires[0];
  if (mandataire?.tenant.portalAccess?.isActive) {
    return { kind: "mandataire" as const, tenant: mandataire.tenant, mandataire };
  }

  return null;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    // Rate limiting (par IP)
    const ip =
      trustedIp(req.headers) ??
      "127.0.0.1";
    const limiter = getPortalRatelimit();
    const { success: rateLimitOk } = await limiter.limit(ip);
    if (!rateLimitOk) {
      return NextResponse.json(
        { error: "Trop de tentatives. Réessayez dans quelques minutes." },
        { status: 429 }
      );
    }

    // ── Étape 2 : vérification du code ───────────────────────────────
    if (body.code) {
      const parsed = portalLoginVerifySchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.errors.map((e) => e.message).join(", ") },
          { status: 400 }
        );
      }

      const { email, code } = parsed.data;
      const attemptKey = `email:${emailLimitKey(email)}`;
      const { success: allowed } = await getPortalLoginAttemptRatelimit().limit(attemptKey);
      const identity = await resolvePortalIdentity(email);

      // 5 essais par courriel et par 15 minutes : au-delà, le code est invalidé.
      if (!allowed) {
        if (identity?.tenant.portalAccess?.activationCode) {
          await prisma.tenantPortalAccess.update({
            where: { id: identity.tenant.portalAccess.id },
            data: { activationCode: null, activationCodeExpiresAt: null },
          });
        }
        return NextResponse.json(
          { error: "Trop de tentatives : ce code n'est plus valable. Redemandez un code." },
          { status: 429 }
        );
      }

      const dummyHash = "$2b$10$gwLqbQ6b6wyH.9hD5RFLJeL42SumANJ6XjVsANgUr1bvgsz3.Xyve";
      if (!identity?.tenant.portalAccess?.isActive) {
        await compare(code, dummyHash);
        return NextResponse.json({ error: "Code invalide" }, { status: 400 });
      }

      const portal = identity.tenant.portalAccess;
      const hashToCompare = portal.activationCode ?? dummyHash;
      const isValid = await compare(code, hashToCompare);
      if (!portal.activationCode || !isValid || (portal.activationCodeExpiresAt && new Date() > portal.activationCodeExpiresAt)) {
        return NextResponse.json({ error: "Code invalide" }, { status: 400 });
      }

      if (!(await consumePortalCode(identity.tenant, portal, "login"))) {
        return NextResponse.json({ error: "Code invalide" }, { status: 400 });
      }
      await getPortalLoginAttemptRatelimit().resetUsedTokens?.(attemptKey);
      if (identity.kind === "mandataire" && identity.mandataire) {
        await prisma.tenantMandataire.update({
          where: { id: identity.mandataire.id },
          data: { lastLoginAt: new Date() },
        });
      }

      // La session porte l'email qui s'est réellement connecté (mandataire
      // ou tenant) mais reste scopée sur tenantId — le portail affiche
      // toujours les données du locataire, avec traçabilité de qui a agi.
      await createPortalSession(identity.tenant.id, email, identity.tenant.societyId);
      return NextResponse.json({ success: true });
    }

    // ── Étape 1 : envoi du code ──────────────────────────────────────
    const parsed = portalLoginRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.errors.map((e) => e.message).join(", ") },
        { status: 400 }
      );
    }

    const { email } = parsed.data;
    // Demandes de code limitées par adresse, compte existant ou non (pas d'oracle) :
    // borne les essais malgré la remise à zéro du compteur à chaque nouveau code.
    const { success: requestAllowed } = await getPortalCodeRequestRatelimit().limit(
      `email:${emailLimitKey(email)}`,
    );
    if (!requestAllowed) {
      return NextResponse.json(
        { error: "Trop de codes demandés pour cette adresse. Réessayez dans une heure." },
        { status: 429 },
      );
    }
    runAfterResponse("portal-login", async () => {
      const identity = await resolvePortalIdentity(email);

      if (!identity?.tenant.portalAccess?.isActive) {
        // Ne pas révéler si le compte existe ou non
        return;
      }

      // Générer un code de connexion (15 min)
      const loginCode = String(randomInt(100000, 999999));
      const hashedCode = await hash(loginCode, 10);

      await prisma.tenantPortalAccess.update({
        where: { id: identity.tenant.portalAccess.id },
        data: {
          activationCode: hashedCode,
          activationCodeExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
        },
      });

      const tenant = identity.tenant;
      const tenantName =
        tenant.entityType === "PERSONNE_MORALE"
          ? (tenant.companyName ?? "")
          : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();

      // ⚠️ Envoyer le code à l'email qui a fait la demande (pas forcément
      // le tenant principal) : sinon un mandataire ne recevrait jamais le
      // code alors qu'il en a besoin pour se connecter.
      // Nouveau code = nouveau compteur d'essais : un tiers qui épuise les essais sur
      // l'adresse d'un locataire (code invalidé) ne l'empêche pas de se reconnecter en
      // redemandant un code (revue de sécurité du 20/12/2026). Chaque code reste limité
      // à 5 essais, et les demandes de code à 3 par heure et par adresse.
      await getPortalLoginAttemptRatelimit().resetUsedTokens?.(`email:${emailLimitKey(email)}`);

      await sendPortalLoginCodeEmail({
        to: email,
        tenantName,
        code: loginCode,
      });
    });
    return NextResponse.json({ codeSent: true });
  } catch (error) {
    console.error("[portal/login]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
