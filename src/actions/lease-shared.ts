// Helpers et constantes partagés — pas de "use server".

export function formatTenantName(tenant: {
  entityType: string;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}) {
  return tenant.entityType === "PERSONNE_MORALE"
    ? (tenant.companyName ?? "Locataire")
    : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "Locataire";
}

export const LEASE_INCLUDE = {
  lot: {
    include: {
      building: { select: { id: true, name: true, addressLine1: true, postalCode: true, city: true } },
    },
  },
  leaseLots: {
    include: {
      lot: {
        include: {
          building: { select: { id: true, name: true, addressLine1: true, postalCode: true, city: true } },
        },
      },
    },
    orderBy: { isPrimary: "desc" as const },
  },
  tenant: {
    select: {
      id: true,
      entityType: true,
      companyName: true,
      firstName: true,
      lastName: true,
    },
  },
  // Dernière échéance couverte (toute révision, y compris rejetée/renoncée/en
  // attente) : le calendrier avance sur scheduledDate, pas sur la date d'effet.
  rentRevisions: {
    orderBy: { scheduledDate: { sort: "desc" as const, nulls: "last" as const } },
    take: 1,
    select: { effectiveDate: true, scheduledDate: true, status: true },
  },
  // Durée de reconduction tacite d'un bail vide (art. 10, décision du 16/12/2026).
  society: { select: { naturalPersonLessor: true } },
} as const;

// Numéro de bail : attribué dans la transaction de création par
// `allocateLeaseNumber` (`src/lib/lease-numbering.ts`), seul point d'attribution.
