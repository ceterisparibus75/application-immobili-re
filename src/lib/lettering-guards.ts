import { Prisma as PrismaRuntime, type Prisma } from "@/generated/prisma/client";
import { letteredLinesMessage, toCents } from "@/lib/lettering-balance";

/**
 * Garde-fou A136 (audit Codex du 15/12/2026) : une ligne lettrée ne se
 * supprime pas et son compte ou son montant ne change pas, sinon le groupe
 * de lettrage se déséquilibre sans que personne ne le voie. Il faut d'abord
 * délettrer le groupe.
 *
 * Module sans contrôle d'accès (jamais « use server ») : les appelants
 * contrôlent la société et le rôle.
 */

export class LetteredLineError extends Error {
  constructor(public readonly codes: string[]) {
    super(letteredLinesMessage(codes));
    this.name = "LetteredLineError";
  }
}

type LineClient = Pick<Prisma.TransactionClient, "journalEntryLine">;

/** Codes de lettrage portés par les lignes des écritures données. */
export async function findLetteringCodesOfEntries(
  client: LineClient,
  entryIds: string[]
): Promise<string[]> {
  if (entryIds.length === 0) return [];
  const lines = await client.journalEntryLine.findMany({
    where: {
      journalEntryId: { in: entryIds },
      OR: [{ letteringCode: { not: null } }, { lettrage: { not: null } }],
    },
    select: { letteringCode: true, lettrage: true },
  });
  return [
    ...new Set(
      (lines ?? [])
        .map((line) => line.letteringCode ?? line.lettrage)
        .filter((code): code is string => Boolean(code))
    ),
  ];
}

/** Lève `LetteredLineError` si une ligne de ces écritures est lettrée. */
export async function assertEntriesNotLettered(
  client: LineClient,
  entryIds: string[]
): Promise<void> {
  const codes = await findLetteringCodesOfEntries(client, entryIds);
  if (codes.length > 0) throw new LetteredLineError(codes);
}

/**
 * Verrouille les lignes des écritures données (FOR UPDATE, triées par id) :
 * un lettrage concurrent attend la fin de la suppression ou de la
 * modification, et inversement.
 */
export async function lockEntryLines(
  client: Pick<Prisma.TransactionClient, "$queryRaw">,
  entryIds: string[]
): Promise<void> {
  if (entryIds.length === 0) return;
  await client.$queryRaw`
    SELECT "id" FROM "JournalEntryLine"
    WHERE "journalEntryId" IN (${PrismaRuntime.join(entryIds)})
    ORDER BY "id"
    FOR UPDATE
  `;
}

type ExistingLine = {
  accountId: string;
  debit: number;
  credit: number;
  letteringCode: string | null;
  lettrage: string | null;
  letteredAt: Date | null;
};

/**
 * Modification d'une écriture brouillon dont des lignes sont lettrées : chaque
 * ligne lettrée doit se retrouver à l'identique (même compte, même débit, même
 * crédit, au centime) parmi les nouvelles lignes, qui reprennent alors son
 * code. Sinon `LetteredLineError` (le libellé reste modifiable).
 */
export function carryLetteringToNewLines<T extends { accountId: string; debit: number; credit: number }>(
  existing: ExistingLine[],
  next: T[]
): Array<T & { letteringCode?: string | null; lettrage?: string | null; letteredAt?: Date | null }> {
  const result: Array<T & { letteringCode?: string | null; lettrage?: string | null; letteredAt?: Date | null }> =
    next.map((line) => ({ ...line }));
  const taken = new Set<number>();
  const missing: string[] = [];
  for (const old of existing) {
    const code = old.letteringCode ?? old.lettrage;
    if (!code) continue;
    const index = result.findIndex(
      (line, i) =>
        !taken.has(i) &&
        line.accountId === old.accountId &&
        toCents(line.debit) === toCents(old.debit) &&
        toCents(line.credit) === toCents(old.credit)
    );
    if (index === -1) {
      missing.push(code);
      continue;
    }
    taken.add(index);
    result[index] = {
      ...result[index],
      letteringCode: old.letteringCode,
      lettrage: old.lettrage,
      letteredAt: old.letteredAt,
    };
  }
  if (missing.length > 0) throw new LetteredLineError(missing);
  return result;
}
