import { getMailRequestRatelimit, getLoginRatelimit } from "@/lib/rate-limit";
import { emailLimitKey } from "@/lib/email-limit-key";
import { runAfterResponse } from "@/lib/after-response";
import { trustedIp } from "@/lib/trusted-ip";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { randomBytes } from "crypto";
import { hashResetToken, RESET_LINK_SCOPE } from "@/lib/reset-token";

export async function POST(request: NextRequest) {
  // Rate limiting
  const ip = trustedIp(request.headers) ?? "127.0.0.1";
  const limiter = getLoginRatelimit();
  const { success } = await limiter.limit(ip);
  if (!success) {
    return NextResponse.json({ error: "Trop de tentatives" }, { status: 429 });
  }

  const body = await request.json();
  const email = typeof body.email === "string" ? body.email.toLowerCase().trim() : "";

  if (!email) {
    return NextResponse.json({ error: "Email requis" }, { status: 400 });
  }

  // Toujours repondre OK pour eviter l'enumeration de comptes
  const genericResponse = NextResponse.json({
    message: "Si un compte existe avec cet email, un lien de réinitialisation a été envoyé.",
  });

  if (!(await getMailRequestRatelimit().limit("reset:" + emailLimitKey(email))).success) return genericResponse;

  runAfterResponse("forgot-password", async () => {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.isActive) {
      return;
    }

    // Generer un token securise
    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 heure

    await prisma.user.update({
      where: { id: user.id },
      data: {
        // Seule l'empreinte est stockée ; le jeton en clair ne part que dans le courriel.
        resetToken: hashResetToken(token, RESET_LINK_SCOPE),
        resetTokenExpiresAt: expiresAt,
      },
    });

    // Envoyer l'email
    const { sendPasswordResetEmail } = await import("@/lib/email");
    const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
    const resetUrl = `${baseUrl}/reset-password#token=${token}`;

    await sendPasswordResetEmail({
      to: user.email,
      name: user.name ?? user.firstName ?? user.email,
      resetUrl,
    });
  });

  return genericResponse;
}
