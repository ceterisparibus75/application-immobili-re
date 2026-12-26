import { createHash, randomUUID } from "node:crypto";
import { prisma } from "./prisma";

// Un objet en attente de rattachement ne doit jamais être enregistré comme traité.
export class PendingDelivery extends Error {}

const WINDOW = 7 * 86400_000;
export function recentDelivery(value: unknown, now = Date.now()) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return false;
  const age = now - Date.parse(value);
  return age >= -300_000 && age <= WINDOW;
}

// Une réservation courte permet la reprise après interruption de la fonction.
// Un doublon en cours demande une nouvelle livraison, un doublon terminé est acquitté.
export async function processDelivery(provider: "docusign" | "gocardless", key: string, processEvent: () => Promise<void>) {
  const token = "delivery:" + provider + ":" + createHash("sha256").update(key).digest("hex");
  const identifier = "processing:" + randomUUID();
  const expires = new Date(Date.now() + 5 * 60_000);
  const db = prisma.verificationToken;
  const inserted = await db.createMany({ data: [{ token, identifier, expires }], skipDuplicates: true });
  if (!inserted.count) {
    const previous = await db.findUnique({ where: { token } });
    if (previous?.identifier === "delivery:done") return;
    const claimed = await db.updateMany({ where: { token, expires: { lt: new Date() } }, data: { identifier, expires } });
    if (!claimed.count) throw new Error("Livraison en cours");
  }
  try {
    await processEvent();
    await db.update({ where: { token, identifier }, data: { identifier: "delivery:done", expires: new Date(Date.now() + WINDOW + 300_000) } });
  } catch (error) {
    await db.deleteMany({ where: { token, identifier } });
    throw error;
  }
}
