/**
 * Lien entre dotation d'amortissement et écriture comptable (audit Codex,
 * anomalie A118).
 *
 * `FixedAssetDepreciationLine.journalEntryId` pointe vers l'écriture OD de la
 * dotation (relation « FixedAssetDepreciationEntry », `onDelete: SetNull`).
 * Supprimer l'écriture laissait la dotation « POSTED » sans écriture et
 * l'immobilisation « FULLY_DEPRECIATED » : la régénération était refusée et la
 * charge disparaissait des comptes. Tout chemin qui supprime une écriture
 * appelle donc `releaseDepreciationLinesForEntries` dans la MÊME transaction,
 * avant la suppression.
 */

import type { Prisma } from "@/generated/prisma/client";

type DepreciationClient = Pick<Prisma.TransactionClient, "fixedAssetDepreciationLine" | "fixedAsset">;

/**
 * Dotation encore à comptabiliser : prévue, ou marquée comptabilisée alors que
 * son écriture n'existe plus (suppression antérieure au correctif).
 */
export const DEPRECIATION_LINE_TO_POST_WHERE = {
  OR: [{ status: "PLANNED" as const }, { status: "POSTED" as const, journalEntryId: null }],
};

/**
 * Remet à « PLANNED » les dotations liées aux écritures supprimées, détache
 * l'écriture et repasse leurs immobilisations « FULLY_DEPRECIATED » à
 * « ACTIVE » (il leur reste au moins une dotation à comptabiliser). Retourne
 * le nombre de dotations remises à comptabiliser.
 */
export async function releaseDepreciationLinesForEntries(
  client: DepreciationClient,
  entryIds: readonly string[]
): Promise<number> {
  const ids = [...new Set(entryIds.filter(Boolean))];
  if (ids.length === 0) return 0;

  const lines =
    (await client.fixedAssetDepreciationLine.findMany({
      where: { journalEntryId: { in: ids } },
      select: { id: true, fixedAssetId: true },
    })) ?? [];
  if (lines.length === 0) return 0;

  await client.fixedAssetDepreciationLine.updateMany({
    where: { id: { in: lines.map((line) => line.id) } },
    data: { status: "PLANNED", journalEntryId: null },
  });
  await client.fixedAsset.updateMany({
    where: { id: { in: [...new Set(lines.map((line) => line.fixedAssetId))] }, status: "FULLY_DEPRECIATED" },
    data: { status: "ACTIVE" },
  });
  return lines.length;
}
