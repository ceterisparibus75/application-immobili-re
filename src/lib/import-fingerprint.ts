import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";

// Un même original peut concerner plusieurs dossiers. Signaler, sans fusionner.
export async function importFingerprint(societyId: string, bytes: Buffer) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const prior = await prisma.auditLog.findFirst({
    where: { societyId, entity: "Document", details: { path: ["sha256"], equals: sha256 } },
    select: { id: true },
  });
  return { sha256, duplicateDetected: Boolean(prior) };
}
