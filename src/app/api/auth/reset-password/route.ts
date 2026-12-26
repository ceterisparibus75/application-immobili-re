import { trustedIp } from "@/lib/trusted-ip";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashSync } from "bcryptjs";
import { getLoginRatelimit } from "@/lib/rate-limit";
import { strongPasswordSchema } from "@/validations/auth";
import { isResetLinkTokenFormat, RESET_LINK_SCOPE, resetTokenLookupValues, resetTokenMatches } from "@/lib/reset-token";

export async function POST(request: NextRequest) {
  // Rate limiting
  const ip = trustedIp(request.headers) ?? "127.0.0.1";
  const limiter = getLoginRatelimit();
  const { success } = await limiter.limit(ip);
  if (!success) {
    return NextResponse.json({ error: "Trop de tentatives" }, { status: 429 });
  }

  const body = await request.json();
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!token || !password) {
    return NextResponse.json({ error: "Token et mot de passe requis" }, { status: 400 });
  }

  const passwordResult = strongPasswordSchema.safeParse(password);
  if (!passwordResult.success) {
    return NextResponse.json(
      { error: passwordResult.error.issues[0]?.message ?? "Mot de passe invalide" },
      { status: 400 }
    );
  }

  try {
    // La base ne garde que l'empreinte du jeton (src/lib/reset-token.ts).
    // Seuls les liens (64 caractères hexadécimaux) sont acceptés ici : un code
    // d'inscription à 6 chiffres ne peut pas servir de lien de réinitialisation.
    const lookupValues = isResetLinkTokenFormat(token) ? resetTokenLookupValues(token, RESET_LINK_SCOPE) : [];
    const user = lookupValues.length
      ? await prisma.user.findFirst({ where: { isActive: true, resetToken: { in: lookupValues } } })
      : null;

    if (
      !user?.isActive ||
      (user.lockedUntil && user.lockedUntil > new Date()) ||
      !resetTokenMatches(user.resetToken, token, RESET_LINK_SCOPE) ||
      !user.resetTokenExpiresAt ||
      user.resetTokenExpiresAt < new Date()
    ) {
      return NextResponse.json({ error: "Lien invalide ou expire" }, { status: 400 });
    }

    const passwordHash = hashSync(password, 12);

    // Usage unique : écriture conditionnée à la valeur lue (deux envois simultanés du
    // même lien ne réinitialisent qu'une fois).
    const { count } = await prisma.user.updateMany({
      where: {
        id: user.id, resetToken: user.resetToken, isActive: true, resetTokenExpiresAt: { gt: new Date() },
        OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }],
      },
      data: {
        passwordHash,
        sessionVersion: { increment: 1 },
        resetToken: null,
        resetTokenExpiresAt: null,
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });
    if (count !== 1) {
      return NextResponse.json({ error: "Lien invalide ou expire" }, { status: 400 });
    }

    return NextResponse.json({ message: "Mot de passe réinitialisé avec succès" });
  } catch (err) {
    console.error("[reset-password]", err);
    return NextResponse.json({ error: "Erreur lors de la reinitialisation" }, { status: 500 });
  }
}
