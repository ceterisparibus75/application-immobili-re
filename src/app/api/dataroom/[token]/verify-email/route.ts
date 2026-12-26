import { challengeScope, signerName, recordSignature, signedScope } from "@/lib/dataroom-nda-server";
import { agreementText } from "@/lib/dataroom-nda";
import { checkDataroomSignature } from "@/lib/dataroom-entitlements";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { loadEmailRequiredDataroom } from "@/lib/dataroom-share-access";
import { issueViewerToken, normalizeViewerEmail, verifyViewerChallenge } from "@/lib/dataroom-viewer";
import { getDataroomViewerVerifyRatelimit } from "@/lib/rate-limit";

/**
 * Dataroom en mode « E-mail requis » : vérifie le code reçu par le visiteur et délivre
 * un jeton de visiteur signé (30 minutes avec signature, 24 h sinon) qui porte son adresse vérifiée
 * (src/lib/dataroom-viewer.ts, revue de sécurité du 20/12/2026). 5 essais par
 * 15 minutes par dataroom et adresse.
 */
const bodySchema = z.object({
  signer: z.string().optional(),
  agreement: z.string().max(2000).optional(),
  consent: z.boolean().optional(),
  email: z.string().trim().email("Adresse email invalide").max(254),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Le code comporte 6 chiffres"),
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
  if (room.invitedEmail && room.invitedEmail !== email)
    return NextResponse.json({ error: "Adresse non autorisée pour cette invitation" }, { status: 403 });

  const { success } = await getDataroomViewerVerifyRatelimit().limit(`${room.id}:${email}`);
  if (!success) {
    return NextResponse.json(
      { error: "Trop d'essais pour cette adresse. Réessayez dans 15 minutes." },
      { status: 429 },
    );
  }

  const scope = challengeScope(room, name);
  if (!verifyViewerChallenge(scope, email, parsed.data.code, parsed.data.challenge)) {
    return NextResponse.json({ error: "Code invalide ou expiré" }, { status: 400 });
  }
  if (room.ndaRequired) {
    try {
      const receipt = await recordSignature(room, email, name, parsed.data.challenge);
      if (!receipt)
        return NextResponse.json({ error: "Accord ou accès modifié. Rechargez le dossier." }, { status: 409 });
      const viewerToken = issueViewerToken(
        { dataroomId: room.id, shareTokenHash: signedScope(room.shareToken, receipt.id) },
        email,
      );
      return NextResponse.json({ viewerToken, receipt, email }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) {
      const used = error && typeof error === "object" && "code" in error && error.code === "P2002";
      return NextResponse.json(
        {
          error: used
            ? "Code déjà utilisé. Demandez un nouveau code."
            : "Signature non confirmée. Accès bloqué, réessayez.",
        },
        { status: used ? 409 : 503 },
      );
    }
  }
  return NextResponse.json({ viewerToken: issueViewerToken(scope, email), email }, { headers: { "Cache-Control": "private, no-store" } });
}
