import type { Prisma } from "@/generated/prisma/client";
import { LEASE_SCOPED_DOCUMENT_CATEGORIES } from "./document-lease-association";
import { bankSelection } from "./bank-document";

// La fiche et la réservation de signature doivent désigner le même PDF de secours.
export function leaseDocumentsForDisplay(
  db: Pick<Prisma.TransactionClient, "document">, societyId: string, leaseId: string,
  lease: { tenantId: string; lotId: string },
) {
  return db.document.findMany({
    where: {
      societyId,
      deletedAt: null,
      OR: [
        { leaseId },
        {
          leaseId: null,
          tenantId: lease.tenantId,
          category: { in: [...LEASE_SCOPED_DOCUMENT_CATEGORIES] },
        },
        {
          leaseId: null,
          lotId: lease.lotId,
          category: { in: [...LEASE_SCOPED_DOCUMENT_CATEGORIES] },
        },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { versionNumber: "desc" }, { id: "desc" }],
    take: 20,
    select: {
      id: true, versionOf: true,
      fileUrl: true, ...bankSelection,
      description: true,
      createdAt: true,
      fileSize: true,
    },
  });
}
