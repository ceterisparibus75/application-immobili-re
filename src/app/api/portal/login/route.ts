import { runAfterResponse } from "@/lib/after-response";
import { consumePortalCode } from "@/lib/portal-code";
import { emailLimitKey } from "@/lib/email-limit-key";
import { trustedIp } from "@/lib/trusted-ip";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hash, compare } from "bcryptjs";
import { randomInt, createHash, randomBytes } from "crypto";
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
 * Déduplique les dossiers actifs avant le choix explicite après validation du code.
 */
async function resolvePortalIdentities(rawEmail: string) {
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
    include: { portalAccess: true, society: { select: { name: true, city: true } } },
  });


  // 3. Mandataire (comptable, gérant…)
  const mandataires = await prisma.tenantMandataire.findMany({
    where: {
      email: { equals: escapeLikeWildcards(email), mode: "insensitive" },
      canAccessPortal: true,
      tenant: { isActive: true, deletedAt: null },
    },
    orderBy: [{ tenantId: "asc" }, { id: "asc" }],
    include: {
      tenant: { include: { portalAccess: true, society: { select: { name: true, city: true } } } },
    },
  });
  const identities = new Map<string, {
    tenant: typeof tenants[number]; mandataire: typeof mandataires[number] | null;
  }>();
  for (const tenant of tenants) {
    if (tenant.portalAccess?.isActive) identities.set(tenant.id, { tenant, mandataire: null });
  }
  for (const mandate of mandataires) {
    if (mandate.tenant.portalAccess?.isActive && !identities.has(mandate.tenant.id)) {
      identities.set(mandate.tenant.id, { tenant: mandate.tenant, mandataire: mandate });
    }
  }
  return [...identities.values()];
}

type Identities = Awaited<ReturnType<typeof resolvePortalIdentities>>;

function scope(email: string, identities: Identities) {
  return createHash("sha256").update(JSON.stringify([email, identities.map(({ tenant, mandataire }) =>
    [tenant.societyId, tenant.id, tenant.portalAccess?.id, mandataire?.id])])).digest("base64url");
}

const invalidCode = () => NextResponse.json({ error: "Code invalide" }, { status: 400 });
const dummyHash = "$2b$10$gwLqbQ6b6wyH.9hD5RFLJeL42SumANJ6XjVsANgUr1bvgsz3.Xyve";

async function openPortal(identity: Identities[number], email: string) {
  if (identity.mandataire) {
    await prisma.tenantMandataire.update({
      where: { id: identity.mandataire.id, canAccessPortal: true },
      data: { lastLoginAt: new Date() },
    });
  }
  await createPortalSession(identity.tenant.id, email, identity.tenant.societyId);
  return NextResponse.json({ success: true });
}

function dossierLabels(identities: Identities) {
  const labels = identities.map(({ tenant }) => [tenant.society.name, tenantLabel(tenant)].filter(Boolean).join(" — "));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) duplicates.add(label);
    seen.add(label);
  }
  return labels.map((label, index) => {
    if (!duplicates.has(label)) return label;
    const { tenant } = identities[index];
    return [label, tenant.society.city, "Dossier " + (index + 1) + " · " + tenant.id.slice(-6)].filter(Boolean).join(" — ");
  });
}

function tenantLabel(tenant: Identities[number]["tenant"]) {
  return tenant.entityType === "PERSONNE_MORALE" ? tenant.companyName ?? ""
    : [tenant.firstName, tenant.lastName].filter(Boolean).join(" ");
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    // Rate limiting (par IP)
    const ip =
      trustedIp(req.headers) ??
      "127.0.0.1";
    const limiter = getPortalRatelimit();
    const { success: rateLimitOk, reset } = await limiter.limit(ip);
    if (!rateLimitOk) {
      return NextResponse.json(
        { error: "Trop de tentatives. Réessayez dans quelques minutes." },
        { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))) } }
      );
    }

    // Choix après validation du courriel. Une seule fiche peut consommer le ticket.
    if (body.ticket !== undefined) {
      const parsed = portalLoginRequestSchema.safeParse(body);
      if (!parsed.success || typeof body.ticket !== "string" || !/^[a-f0-9]{64}$/.test(body.ticket) ||
          !Number.isSafeInteger(body.index) || body.index < 0) return invalidCode();
      const { email } = parsed.data;
      const identities = await resolvePortalIdentities(email);
      const selected = identities[body.index];
      if (!selected || identities.length < 2) return invalidCode();
      const consumed = await prisma.verificationToken.deleteMany({ where: {
        token: "portal:" + emailLimitKey(email),
        identifier: "choice:" + createHash("sha256").update(body.ticket + scope(email, identities)).digest("hex"),
        expires: { gt: new Date() },
      } });
      if (consumed.count !== 1) return invalidCode();
      await prisma.tenantPortalAccess.update({
        where: { id: selected.tenant.portalAccess!.id, isActive: true }, data: { lastLoginAt: new Date() },
      });
      return openPortal(selected, email);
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
      const identities = await resolvePortalIdentities(email);
      const identity = identities.length === 1 ? identities[0] : null;
      const token = "portal:" + emailLimitKey(email);

      // 5 essais par courriel et par 15 minutes : au-delà, le code est invalidé.
      if (!allowed) {
        if (identities.length > 1) await prisma.verificationToken.deleteMany({
          where: { token, identifier: { startsWith: "otp:" } },
        });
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

      if (identities.length > 1) {
        const challenge = await prisma.verificationToken.findUnique({ where: { token } });
        const digest = challenge?.identifier.startsWith("otp:") ? challenge.identifier.slice(4) : null;
        const binding = scope(email, identities);
        const valid = await compare(code + binding, digest ?? dummyHash);
        if (!challenge || !digest || !valid) return invalidCode();
        const ticket = randomBytes(32).toString("hex");
        const changed = await prisma.verificationToken.updateMany({
          where: { token, identifier: challenge.identifier, expires: { gt: new Date() } },
          data: { identifier: "choice:" + createHash("sha256").update(ticket + binding).digest("hex"),
            expires: new Date(Date.now() + 120_000) },
        });
        if (changed.count !== 1) return invalidCode();
        await getPortalLoginAttemptRatelimit().resetUsedTokens?.(attemptKey);
        return NextResponse.json({ ticket, choices: dossierLabels(identities) },
          { headers: { "Cache-Control": "private, no-store" } });
      }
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
      return openPortal(identity, email);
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
      const identities = await resolvePortalIdentities(email);
      const identity = identities.length === 1 ? identities[0] : null;
      const token = "portal:" + emailLimitKey(email);

      if (identities.length > 1) {
        const code = String(randomInt(100000, 1000000));
        const identifier = "otp:" + await hash(code + scope(email, identities), 10);
        const expires = new Date(Date.now() + 15 * 60_000);
        await prisma.verificationToken.upsert({
          where: { token }, create: { token, identifier, expires }, update: { identifier, expires },
        });
        await getPortalLoginAttemptRatelimit().resetUsedTokens?.("email:" + emailLimitKey(email));
        await sendPortalLoginCodeEmail({ to: email, tenantName: "à vous", code });
        return;
      }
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
