/**
 * Recherche dans le texte extrait des documents (décisions « Extraire chaque
 * version » et « Dernière version stricte » de l'utilisateur, 17/12/2026) : un
 * document de la liste correspond si le texte de sa DERNIÈRE version contient la
 * saisie. Le texte d'une version remplacée ne fait plus remonter le document.
 *
 * « Dernière version » : la ligne de plus haut numéro de version (document
 * d'origine ou version non supprimée de la même société), qu'elle ait du texte ou
 * non. Aucun repli sur la version précédente : si la dernière version n'a pas de
 * texte (image, PDF scanné, extraction en cours ou échouée, version déposée avant
 * le 17/12/2026, jamais extraite), le document n'est pas trouvé par son contenu,
 * seulement par son nom, sa description, ses étiquettes ou son résumé.
 *
 * Le texte n'est jamais lu : la correspondance est comparée en SQL (`ILIKE`, jokers
 * échappés), sur les seules lignes qui contiennent la saisie (`hits`), ce qui
 * permet à PostgreSQL d'utiliser l'index trigramme sur `"fullText"` (migration
 * 20261217070000) ; la dernière version n'est cherchée que pour ces documents.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { escapeLikeWildcards } from "@/lib/prisma-like";

export type DocumentContentSearch = {
  societyId: string;
  /** Saisie brute (les jokers d'ILIKE sont échappés ici). */
  q: string;
  tenantId?: string | null;
  /** Nombre maximal d'identifiants renvoyés. */
  limit: number;
};

/** Requête SQL (exportée pour les tests sur PostgreSQL embarqué). */
export function documentContentSearchSql({ societyId, q, tenantId, limit }: DocumentContentSearch): Prisma.Sql {
  const pattern = `%${escapeLikeWildcards(q)}%`;
  const tenantFilter = tenantId ? Prisma.sql`AND r."tenantId" = ${tenantId}` : Prisma.empty;
  return Prisma.sql`
    WITH hits AS (
      SELECT h."id", COALESCE(h."versionOf", h."id") AS "root"
      FROM "Document" h
      WHERE h."societyId" = ${societyId}
        AND h."deletedAt" IS NULL
        AND h."fullText" ILIKE ${pattern}
    )
    SELECT r."id"
    FROM "Document" r
    WHERE r."id" IN (SELECT "root" FROM hits)
      AND r."societyId" = ${societyId}
      AND r."deletedAt" IS NULL
      AND r."versionOf" IS NULL
      ${tenantFilter}
      AND (
        SELECT x."id"
        FROM "Document" x
        WHERE x."id" = r."id" OR (x."versionOf" = r."id" AND x."deletedAt" IS NULL AND x."societyId" = ${societyId})
        ORDER BY x."versionNumber" DESC, x."createdAt" DESC
        LIMIT 1
      ) IN (SELECT "id" FROM hits)
    ORDER BY r."createdAt" DESC, r."id" DESC
    LIMIT ${limit}
  `;
}

/** Identifiants des documents de la liste dont le texte de la dernière version contient la saisie. */
export async function searchDocumentContent(params: DocumentContentSearch): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(documentContentSearchSql(params));
  return rows.map((row) => row.id);
}
