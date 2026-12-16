import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Unicité du numéro de lot dans un immeuble (audit Codex du 16/12/2026, A240).
 *
 * Deux numéros désignent le même lot s'ils ne diffèrent que par la casse ou
 * les espaces : « a1 », « A1 » et « A 1 » sont un seul lot. Avant, la base
 * comparait à la casse près (« a1 » puis « A1 » créaient deux lots) alors que
 * le fichier importé l'ignorait. Règle unique pour l'import en masse, la
 * création et la modification d'un lot, et la création depuis un bail lu par l'IA.
 */
export function lotNumberKey(number: string): string {
  return number.normalize("NFC").replace(/\s+/g, "").toLowerCase();
}

/** Numéro tel qu'il est enregistré : espaces de bord retirés, espaces intérieurs réduits à un. */
export function cleanLotNumber(number: string): string {
  return number.normalize("NFC").replace(/\s+/g, " ").trim();
}

type LotReader = Pick<Prisma.TransactionClient, "lot"> | typeof prisma;

/**
 * Lot de l'immeuble portant le même numéro (casse et espaces ignorés), hors
 * `excludeLotId` (le lot modifié lui-même). Les numéros d'un immeuble sont peu
 * nombreux : comparaison en mémoire, sans dépendre d'une collation PostgreSQL.
 */
export async function findLotWithSameNumber(
  buildingId: string,
  number: string,
  options: { excludeLotId?: string; db?: LotReader } = {},
): Promise<{ id: string; number: string } | null> {
  const db = options.db ?? prisma;
  const key = lotNumberKey(number);
  const lots = await db.lot.findMany({
    where: { buildingId },
    select: { id: true, number: true },
  });
  return (
    (lots ?? []).find(
      (l) => l.id !== options.excludeLotId && typeof l.number === "string" && lotNumberKey(l.number) === key,
    ) ?? null
  );
}
