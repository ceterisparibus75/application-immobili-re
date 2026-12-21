import { emailLimitKey } from "@/lib/email-limit-key";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { loadEmailRequiredDataroom } from "@/lib/dataroom-share-access";
import { createViewerChallenge, generateViewerCode, normalizeViewerEmail } from "@/lib/dataroom-viewer";
import { getDataroomViewerCodeRatelimit, getDataroomViewerRoomRatelimit } from "@/lib/rate-limit";
import { consumeEmailQuota } from "@/lib/email-quota";
import { sendDataroomViewerCodeEmail } from "@/lib/email";

/**
 * Dataroom en mode « E-mail requis » : envoie un code à 6 chiffres à l'adresse du
 * visiteur et renvoie le défi signé à présenter avec le code (src/lib/dataroom-viewer.ts,
 * revue de sécurité du 20/12/2026). Limites : par IP, 5 envois par 15 minutes par
 * dataroom et adresse, quota quotidien de courriels de la société.
 */
const bodySchema = z.object({ email: z.string().trim().email("Adresse email invalide").max(254) });

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const room = await loadEmailRequiredDataroom(req, token);
  if (room instanceof NextResponse) return room;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.errors[0]?.message ?? "Adresse email invalide" }, { status: 400 });
  }
  const email = normalizeViewerEmail(parsed.data.email);

  const { success } = await getDataroomViewerCodeRatelimit().limit(`${room.id}:${emailLimitKey(email)}`);
  if (!success) {
    return NextResponse.json({ error: "Trop de codes demandés pour cette adresse. Réessayez dans 15 minutes." }, { status: 429 });
  }
  // Plafond par dataroom, toutes adresses confondues : un visiteur qui change d'adresse
  // ne peut pas épuiser le quota quotidien de courriels de la société.
  const { success: roomAllowed } = await getDataroomViewerRoomRatelimit().limit(room.id);
  if (!roomAllowed) {
    return NextResponse.json({ error: "Trop de codes demandés pour cette dataroom. Réessayez dans une heure." }, { status: 429 });
  }
  if (await consumeEmailQuota(room.societyId)) {
    return NextResponse.json({ error: "Envoi impossible pour le moment. Réessayez plus tard." }, { status: 429 });
  }

  const code = generateViewerCode();
  const challenge = createViewerChallenge({ dataroomId: room.id, shareTokenHash: room.shareToken }, email, code);
  const delivery = await sendDataroomViewerCodeEmail({
    to: email,
    societyId: room.societyId,
    dataroomName: room.name,
    societyName: room.societyName,
    code,
  }).catch((error: unknown) => ({ success: false as const, error: error instanceof Error ? error.message : "erreur" }));
  if (!delivery.success) {
    console.error("[dataroom/email-code] envoi refusé", delivery.error);
    return NextResponse.json({ error: "Le code n'a pas pu être envoyé. Réessayez." }, { status: 502 });
  }
  return NextResponse.json({ challenge });
}
