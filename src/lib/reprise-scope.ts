import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { preview92 } from "@/lib/reprise-preview";

// Périmètre déjà autorisé par l'action. Chaque règle SQL le recoupe avec
// Society sous RLS. Les deux valeurs sont locales à la transaction du pool.
export function readInScope<T>(
  scope: string | readonly string[],
  read: (db: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (!preview92()) return read(prisma);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const single = typeof scope === "string";
    await tx.$queryRaw`SELECT set_config('mg92.society', ${single ? scope : ""}, true),
      set_config('mg92.charge_scope', ${JSON.stringify(single ? [] : scope)}, true) AS charges`;
    return read(tx);
  });
}
