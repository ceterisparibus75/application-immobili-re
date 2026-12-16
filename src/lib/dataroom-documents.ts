import type { Prisma } from "@/generated/prisma/client";

/**
 * Règle unique des pièces d'une dataroom (A270, audit du 16/12/2026).
 *
 * Une pièce dont le document est supprimé de la GED (`Document.deletedAt`, corbeille)
 * n'existe plus pour la dataroom : ni dans l'administration (liste, compteurs), ni dans la
 * consultation externe. La consultation externe retire en plus les pièces masquées.
 */
export const DATAROOM_ACTIVE_DOCUMENT_WHERE = {
  document: { deletedAt: null },
} satisfies Prisma.DataroomDocumentWhereInput;

export const DATAROOM_PUBLIC_DOCUMENT_WHERE = {
  ...DATAROOM_ACTIVE_DOCUMENT_WHERE,
  accessLevel: { not: "HIDDEN" },
} satisfies Prisma.DataroomDocumentWhereInput;

/**
 * Curseur du sélecteur de documents d'une dataroom (contre-audit A273) : position
 * stable dans le tri `createdAt` décroissant puis `id` décroissant, sans décalage ni
 * plafond de page. Chaîne opaque `<millisecondes>.<identifiant>`.
 */
export type DocumentPickerCursor = { createdAt: Date; id: string };

export function encodeDocumentPickerCursor(row: DocumentPickerCursor): string {
  return `${row.createdAt.getTime()}.${row.id}`;
}

/** Curseur lu, ou null s'il est illisible (jamais de retour silencieux au début de la liste). */
export function decodeDocumentPickerCursor(raw: string): DocumentPickerCursor | null {
  const match = /^(\d{1,15})\.([A-Za-z0-9_-]{1,64})$/.exec(raw);
  if (!match) return null;
  const createdAt = new Date(Number(match[1]));
  return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id: match[2] };
}

/** Pièces strictement après le curseur dans l'ordre `createdAt` desc, `id` desc. */
export function documentsAfterCursor(cursor: DocumentPickerCursor) {
  return {
    OR: [
      { createdAt: { lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { lt: cursor.id } },
    ],
  } satisfies Prisma.DocumentWhereInput;
}
