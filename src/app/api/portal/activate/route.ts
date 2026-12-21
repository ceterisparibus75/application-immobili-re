import { emailLimitKey } from "@/lib/email-limit-key";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { compare } from "bcryptjs";
import { createPortalSession } from "@/lib/portal-auth";
import { portalActivateSchema } from "@/validations/portal";
import { getPortalActivateAttemptRatelimit } from "@/lib/rate-limit";
import { escapeLikeWildcards } from "@/lib/prisma-like";

const INVALID_CODE = "Code invalide ou expiré. Demandez un nouveau code à votre gestionnaire.";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = portalActivateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.errors.map((e) => e.message).join(", ") },
        { status: 400 }
      );
    }

    const { email, code } = parsed.data;
    const attemptKey = `email:${emailLimitKey(email)}`;
    const { success: allowed } = await getPortalActivateAttemptRatelimit().limit(attemptKey);

    // Trouver tous les locataires avec cet email (multi-société)
    const tenants = await prisma.tenant.findMany({
      where: { email: { equals: escapeLikeWildcards(email), mode: "insensitive" }, isActive: true },
      include: { portalAccess: true },
    });

    // Priorité : code valide non expiré > code quelconque > portail sans code
    const now = new Date();
    const tenant =
      tenants.find((t) => t.portalAccess?.activationCode && t.portalAccess.activationCodeExpiresAt && now <= t.portalAccess.activationCodeExpiresAt) ??
      tenants.find((t) => t.portalAccess?.activationCode) ??
      tenants.find((t) => t.portalAccess);

    // 5 essais par courriel et par 15 minutes : au-delà, les codes en attente sont
    // invalidés et le gestionnaire doit en envoyer un nouveau.
    if (!allowed) {
      const pendingIds = tenants
        .map((t) => t.portalAccess)
        .filter((p): p is NonNullable<typeof p> => !!p?.activationCode)
        .map((p) => p.id);
      if (pendingIds.length > 0) {
        await prisma.tenantPortalAccess.updateMany({
          where: { id: { in: pendingIds } },
          data: { activationCode: null, activationCodeExpiresAt: null },
        });
      }
      return NextResponse.json(
        { error: "Trop de tentatives. Demandez un nouveau code à votre gestionnaire." },
        { status: 429 }
      );
    }

    // Réponse unique : ne révèle pas si un compte portail existe pour ce courriel.
    if (!tenant || !tenant.portalAccess) {
      return NextResponse.json({ error: INVALID_CODE }, { status: 400 });
    }

    const portal = tenant.portalAccess;

    if (!portal.activationCode || !portal.activationCodeExpiresAt || new Date() > portal.activationCodeExpiresAt) {
      return NextResponse.json({ error: INVALID_CODE }, { status: 400 });
    }

    const isValid = await compare(code, portal.activationCode);
    if (!isValid) {
      return NextResponse.json({ error: INVALID_CODE }, { status: 400 });
    }

    // Activer le portail
    await prisma.tenantPortalAccess.update({
      where: { id: portal.id },
      data: {
        isActive: true,
        activationCode: null,
        activationCodeExpiresAt: null,
        lastLoginAt: new Date(),
      },
    });

    // Créer la session portail
    // Créer la session avec l’email (accès multi-société)
    await createPortalSession(tenant.id, email);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[portal/activate]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
