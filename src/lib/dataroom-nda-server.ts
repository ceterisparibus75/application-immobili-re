import { createHash, createHmac, randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { agreementText, type Receipt } from "./dataroom-nda";
import type { ShareableDataroom } from "./dataroom-share-access";
import { externalGroups } from "./dataroom-policy";
import { z } from "zod";

export const signerName = z
  .string()
  .trim()
  .min(3)
  .max(100)
  .regex(/^[\p{L}\p{M} .’'‐-]+$/u)
  .refine((v) => v.split(/\s+/).filter((p) => /\p{L}/u.test(p)).length >= 2);
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export function challengeScope(room: ShareableDataroom, signer: string) {
  const key = room.ndaRequired
    ? room.shareToken + ":nda:" + digest(JSON.stringify([agreementText(room.societyName, room.name), signer]))
    : room.shareToken;
  return { dataroomId: room.id, shareTokenHash: key };
}
export function signedScope(key: string, reference: string) {
  return key + ":signed:" + reference;
}
function stamp(r: Omit<Receipt, "seal">) {
  const key = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!key) throw Error("Configuration indisponible");
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        "mygestia:nda:v1",
        r.id,
        r.dataroomId,
        r.invitationId,
        r.agreement,
        r.signer,
        r.email,
        new Date(r.signedAt).toISOString(),
      ]),
    )
    .digest("hex");
}
export function validReceipt(r: Receipt, agreement: string) {
  return r.agreement === agreement && stamp(r) === r.seal;
}
export async function recordSignature(room: ShareableDataroom, email: string, signer: string, challenge: string) {
  const agreement = agreementText(room.societyName, room.name);
  const challengeHash = digest(challenge);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${room.id} AND "societyId"=${room.societyId} FOR UPDATE`;
    const live = await tx.dataroom.findFirst({
      where: {
        id: room.id,
        societyId: room.societyId,
        ndaRequired: true,
        status: "ACTIF",
        name: room.name,
        society: { name: room.societyName, isActive: true, isDemo: false },
        shareToken: room.originalHash,
        password: room.passwordHash,
        expiresAt: { gt: new Date() },
        ...(!room.invitationId ? { invitationsOnly: false } : {}),
      },
    });
    if (!live || Number(challenge.split(".")[0]) <= Date.now()) return null;
    const signedAt = new Date();
    if (room.invitationId) {
      const active = await tx.dataroomInvitation.updateMany({
        where: {
          id: room.invitationId,
          dataroomId: live.id,
          email,
          groupId: { in: externalGroups(live).map((g) => g.id) },
          revokedAt: null,
          expiresAt: { gt: signedAt },
        },
        data: { acceptedAt: signedAt },
      });
      if (!active.count) return null;
    }
    const data = {
      id: randomUUID(),
      dataroomId: live.id,
      invitationId: room.invitationId ?? null,
      email,
      signer,
      agreement,
      signedAt,
    };
    const receipt = { ...data, seal: stamp(data) };
    // Le verrou de salle sérialise les validations. L’index unique protège aussi les reprises concurrentes.
    await tx.dataroomSignature.create({ data: { ...receipt, challengeHash } });
    return receipt;
  });
}
