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
