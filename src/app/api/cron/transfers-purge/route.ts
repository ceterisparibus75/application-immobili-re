import { checkProofs, recordHealth } from "@/lib/dataroom-health";
import { prisma } from "@/lib/prisma";
import { verifyCronSecret } from "@/lib/cron-auth";
import { validUploadPath } from "@/lib/transfer-source";
import { TRANSFER_BUCKET, transferStorage } from "@/lib/transfer";
export const maxDuration = 300;
const hour = 3600000;
export async function GET(req: Request) {
  if (!verifyCronSecret(req.headers.get("authorization")))
    return Response.json({ error: "Non autorisé" }, { status: 401 });
  let purge;
  try {
    purge = await purgeTransfers();
  } catch {
    await recordHealth("purge", "storage").catch(() => undefined);
    return Response.json({ error: "Purge indisponible" }, { status: 500 });
  }
  // La maintenance des preuves ne doit jamais empêcher la suppression physique.
  try {
    await recordHealth("purge", purge.failed ? "storage" : undefined);
    const valid = await checkProofs();
    await recordHealth("proofs", valid ? undefined : "proofs");
  } catch {
    await recordHealth("proofs", "unavailable").catch(() => undefined);
    return Response.json(purge, { status: 500 });
  }
  return Response.json(purge, { status: purge.failed ? (purge.done ? 207 : 500) : 200 });
}

async function purgeTransfers() {
  const now = new Date();
  const due = {
    nextPurgeAt: { lte: now },
    OR: [
      {
        purgedAt: null,
        OR: [
          { expiresAt: { lte: now } },
          { status: "REVOKED" },
          { status: "DRAFT", createdAt: { lte: new Date(+now - 48 * hour) } },
        ],
      },
      { status: "REVOKED", sweptAt: null, purgedAt: { lte: new Date(+now - 28 * hour) } },
      { status: "REVOKED", purgedAt: { lte: new Date(+now - 30 * 24 * hour) } },
    ],
  };
  let done = 0,
    failed = 0;
  const rows = await prisma.transfer.findMany({
    where: due,
    take: 100,
    include: { files: true },
    orderBy: [{ nextPurgeAt: "asc" }, { id: "asc" }],
  });
  for (const row of rows) {
    if (Date.now() - now.getTime() > 240000) break;
    try {
      // Une erreur persistante passe derrière les autres entrées. L'état est revérifié au moment de la réservation.
      const claim = await prisma.transfer.updateMany({
        where: { ...due, id: row.id, purgedAt: row.purgedAt },
        data: { status: "REVOKED", nextPurgeAt: new Date(+now + hour) },
      });
      if (!claim.count) continue;
      const uploads = row.files.filter((f) => !f.documentId);
      if (uploads.some((f) => !validUploadPath(row, f))) throw Error();
      if (uploads.length) {
        const { error } = await transferStorage()
          .storage.from(TRANSFER_BUCKET)
          .remove(uploads.map((f) => f.path));
        if (error) throw Error();
      }
      // Deuxième suppression après expiration des autorisations de dépôt et sessions TUS tardives.
      const where = { id: row.id, status: "REVOKED", purgedAt: row.purgedAt };
      if (row.purgedAt && +row.purgedAt <= +now - 30 * 24 * hour) await prisma.transfer.deleteMany({ where });
      else await prisma.transfer.updateMany({ where, data: row.purgedAt ? { sweptAt: now } : { purgedAt: now } });
      done++;
    } catch {
      failed++;
    }
  }
  return { done, failed };
}
