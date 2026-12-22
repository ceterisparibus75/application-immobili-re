import type { Prisma } from "@/generated/prisma/client";
import { checkRentChain, type IntegrityRevision } from "./rent-revision-integrity";
import { toCents } from "./money-cents";

// Relire la chronologie dans la transaction de validation ou de réservation.
// Le résultat du contrôle nocturne peut être périmé, notamment après un avenant.
export async function revisionRentRefusal(
  tx: Prisma.TransactionClient, societyId: string, leaseId: string, expectedRent?: number, proposed?: IntegrityRevision,
): Promise<string | null> {
  const lease = await tx.lease.findFirst({
    where: { id: leaseId, societyId },
    select: {
      currentRentHT: true,
      rentRevisions: {
        where: { status: "VALIDEE" },
        select: { status: true, effectiveDate: true, scheduledDate: true, previousRentHT: true,
          newRentHT: true, newIndexValue: true, formula: true, validatedAt: true,
          indexType: true, referenceYear: true, referenceQuarter: true },
      },
      amendments: {
        where: { newRentHT: { not: null } },
        select: { amendmentNumber: true, amendmentType: true, effectiveDate: true,
          previousRentHT: true, newRentHT: true, createdAt: true },
      },
      rentSteps: { select: { startDate: true, rentHT: true } },
    },
  });
  if (!lease) return "Impossible de vérifier le loyer du bail.";
  if (expectedRent !== undefined && toCents(lease.currentRentHT) !== toCents(expectedRent))
    return "Le loyer du bail a changé. Recalculez la révision avant de poursuivre.";
  const issues = checkRentChain({ ...lease, revisions: lease.rentRevisions });
  if (!issues.length && proposed) {
    issues.push(...checkRentChain({
      ...lease, currentRentHT: proposed.newRentHT, revisions: [...lease.rentRevisions, proposed],
    }));
  }
  return issues.length ? "Loyer incohérent. Vérifiez le bail et ses avenants. " + issues.map(i => i.message).join(" · ") : null;
}
