import { challengeScope, signerName } from "@/lib/dataroom-nda-server";
import { agreementText } from "@/lib/dataroom-nda";
import { checkDataroomSignature } from "@/lib/dataroom-entitlements";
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
const bodySchema = z.object({
  previewAgreement: z.boolean().optional(),
  signer: z.string().optional(),
  agreement: z.string().max(2000).optional(),
  consent: z.boolean().optional(),
  email: z.string().trim().email("Adresse email invalide").max(254),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const room = await loadEmailRequiredDataroom(req, token);
  if (room instanceof NextResponse) return room;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.errors[0]?.message ?? "Adresse email invalide" }, { status: 400 });
  }
  const email = normalizeViewerEmail(parsed.data.email);
  if (room.invitedEmail && room.invitedEmail !== email)
    return NextResponse.json({ error: "Adresse non autorisée pour cette invitation" }, { status: 403 });

  if (parsed.data.previewAgreement) {
    if (!room.ndaRequired)
      return NextResponse.json({ error: "Les conditions ont changé. Rechargez la page." }, { status: 409 });
    return NextResponse.json(
      { agreement: agreementText(room.societyName, room.name) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (!room.ndaRequired && parsed.data.agreement !== undefined)
    return NextResponse.json({ error: "Les conditions ont changé. Rechargez la page." }, { status: 409 });
  let name = "";
  if (room.ndaRequired) {
    const value = signerName.safeParse(parsed.data.signer);
    if (
      !value.success ||
      parsed.data.agreement !== agreementText(room.societyName, room.name) ||
      parsed.data.consent !== true
    )
      return NextResponse.json(
        { error: "Vérifiez votre prénom, votre nom et l’accord à signer. Rechargez la page si le dossier a changé." },
        { status: 400 },
      );
    if (!(await checkDataroomSignature(room.societyId)).allowed)
      return NextResponse.json({ error: "Signature indisponible. Contactez le gestionnaire." }, { status: 403 });
    name = value.data;
  }
  const { success } = await getDataroomViewerCodeRatelimit().limit(`${room.id}:${emailLimitKey(email)}`);
  if (!success) {
    return NextResponse.json(
      { error: "Trop de codes demandés pour cette adresse. Réessayez dans 15 minutes." },
      { status: 429 },
    );
  }
  // Plafond par dataroom, toutes adresses confondues : un visiteur qui change d'adresse
  // ne peut pas épuiser le quota quotidien de courriels de la société.
  const { success: roomAllowed } = await getDataroomViewerRoomRatelimit().limit(room.id);
  if (!roomAllowed) {
    return NextResponse.json(
      { error: "Trop de codes demandés pour cette dataroom. Réessayez dans une heure." },
      { status: 429 },
    );
  }
  if (await consumeEmailQuota(room.societyId)) {
    return NextResponse.json({ error: "Envoi impossible pour le moment. Réessayez plus tard." }, { status: 429 });
  }

  const code = generateViewerCode();
  const challenge = createViewerChallenge(challengeScope(room, name), email, code);
  const delivery = await sendDataroomViewerCodeEmail({
    to: email,
    societyId: room.societyId,
    dataroomName: room.name,
    ...(room.ndaRequired ? { signer: name } : {}),
    societyName: room.societyName,
    code,
  }).catch((error: unknown) => ({ success: false as const, error: error instanceof Error ? error.message : "erreur" }));
  if (!delivery.success) {
    console.error("[dataroom/email-code] envoi refusé", delivery.error);
    return NextResponse.json({ error: "Le code n'a pas pu être envoyé. Réessayez." }, { status: 502 });
  }
  return NextResponse.json({ challenge });
}
