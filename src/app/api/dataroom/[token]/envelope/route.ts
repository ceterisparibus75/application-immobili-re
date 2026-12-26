import { NextResponse } from "next/server";
import { z } from "zod";
import { loadEmailRequiredDataroom } from "@/lib/dataroom-share-access";
import { issueViewerToken, verifyViewerToken } from "@/lib/dataroom-viewer";
import { checkDataroomSignature } from "@/lib/dataroom-entitlements";
import { proofSummary, startEnvelope, refreshEnvelope, providerMode, signingLink } from "@/lib/dataroom-envelope";
import { signerName } from "@/lib/dataroom-nda-server";
import { completedScope, digest } from "@/lib/dataroom-signature-policy";
import { prisma } from "@/lib/prisma";
export const maxDuration = 120;
const headers = { "Cache-Control": "private, no-store" };
const input = z.object({
  action: z.enum(["start", "refresh", "signed"]),
  signer: signerName.refine((s) => s.length <= 85),
});
const error = (message: string, status = 403) => NextResponse.json({ error: message }, { status, headers });
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const room = await loadEmailRequiredDataroom(req, token);
  if (room instanceof NextResponse) return room;
  const { ceremony, invitedEmail, invitationId } = room;
  if (!ceremony || !invitedEmail || !invitationId) return error("Invitation DocuSign requise.");
  const email = verifyViewerToken(
    { dataroomId: room.id, shareTokenHash: room.shareToken },
    req.headers.get("x-viewer-token"),
  );
  if (!email || email !== invitedEmail) return error("Confirmez votre adresse avec un nouveau code.", 401);
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error("Indiquez votre prénom et votre nom.", 400);
  if (!providerMode() || !(await checkDataroomSignature(room.societyId)).allowed)
    return error("DocuSign indisponible. Contactez le gestionnaire.", 503);
  const { action, signer } = parsed.data;
  try {
    const where = { societyId: room.societyId, dataroomId: room.id, invitationId, email, revision: ceremony.revision };
    if (action === "signed") {
      const proof = await prisma.dataroomEnvelope.findFirst({
        where: { ...where, status: "COMPLETED", OR: [{ integrityValid: null }, { integrityValid: true }] },
        select: { signed: true, signedHash: true },
      });
      if (!proof?.signed || digest(proof.signed) !== proof.signedHash) return error("Document signé indisponible.");
      return new NextResponse(new Uint8Array(proof.signed), {
        headers: {
          ...headers,
          "Content-Type": "application/pdf",
          "Content-Disposition": 'attachment; filename="accord-signe.pdf"',
        },
      });
    }
    const row =
      action === "start"
        ? await startEnvelope(room, email, signer)
        : await prisma.dataroomEnvelope.findFirst({ where, select: proofSummary });
    if (!row) return error("Lancez d’abord la signature.", 409);
    if (row.signer !== signer && row.status !== "COMPLETED")
      return error("Une signature est déjà réservée sous un autre nom. Contactez le gestionnaire.", 409);
    const live = action === "refresh" ? await refreshEnvelope(row) : row;
    if (live.integrityValid === false) return error("Preuve indisponible. Contactez le gestionnaire.");
    if (live.status === "COMPLETED" && live.completedAt && live.signedHash && live.certificateHash) {
      const result = await prisma.dataroomInvitation.updateMany({
        where: {
          id: invitationId,
          dataroomId: room.id,
          email,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          room: {
            status: "ACTIF",
            shareToken: room.originalHash,
            password: room.passwordHash,
            expiresAt: { gt: new Date() },
          },
        },
        data: { acceptedAt: live.completedAt },
      });
      if (!result.count) return error("Invitation indisponible.");
      const viewerToken = issueViewerToken(
        { dataroomId: room.id, shareTokenHash: completedScope(ceremony.sessionKey, ceremony.revision) },
        email,
      );
      return NextResponse.json({ viewerToken, signer: live.signer }, { headers });
    }
    if (["DECLINED", "VOIDED"].includes(live.status))
      return error("Signature refusée ou annulée. Contactez le gestionnaire.", 409);
    return NextResponse.json(
      { url: action === "start" ? await signingLink(live) : null, status: live.status },
      { headers },
    );
  } catch {
    return error("Signature non confirmée. Vérifiez le statut avant toute reprise. Accès bloqué.", 503);
  }
}
