import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

/** Appeler après autorisation. La société provient du contexte serveur validé. */
export async function withApiTenant<T>(
  societyId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (!societyId?.trim() || societyId !== societyId.trim()) throw new Error("Société invalide");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL ROLE mygestia_api_tenant`;
    await tx.$queryRaw`SELECT set_config('app.current_society_id', ${societyId}, true)`;
    return work(tx);
  }, { isolationLevel: "ReadCommitted" });
}
