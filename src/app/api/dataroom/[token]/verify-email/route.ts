import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { loadEmailRequiredDataroom } from "@/lib/dataroom-share-access";
import { issueViewerToken, normalizeViewerEmail, verifyViewerChallenge } from "@/lib/dataroom-viewer";
import { getDataroomViewerVerifyRatelimit } from "@/lib/rate-limit";

/**
 * Dataroom en mode « E-mail requis » : vérifie le code reçu par le visiteur et délivre
 * un jeton de visiteur signé (24 h) qui porte son adresse vérifiée
 * (src/lib/dataroom-viewer.ts, revue de sécurité du 20/12/2026). 5 essais par
 * 15 minutes par dataroom et adresse.
 */
const bodySchema = z.object({
  email: z.string().trim().email("Adresse email invalide").max(254),
  code: z.string().trim().regex(/^\d{6}$/, "Le code comporte 6 chiffres"),
  challenge: z.string().max(200),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const room = await loadEmailRequiredDataroom(req, token);
  if (room instanceof NextResponse) return room;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.errors[0]?.message ?? "Requête invalide" }, { status: 400 });
  }
  const email = normalizeViewerEmail(parsed.data.email);

  const { success } = await getDataroomViewerVerifyRatelimit().limit(`${room.id}:${email}`);
  if (!success) {
    return NextResponse.json({ error: "Trop d'essais pour cette adresse. Réessayez dans 15 minutes." }, { status: 429 });
  }

  const scope = { dataroomId: room.id, shareTokenHash: room.shareToken };
  if (!verifyViewerChallenge(scope, email, parsed.data.code, parsed.data.challenge)) {
    return NextResponse.json({ error: "Code invalide ou expiré" }, { status: 400 });
  }
  return NextResponse.json({ viewerToken: issueViewerToken(scope, email), email });
}
