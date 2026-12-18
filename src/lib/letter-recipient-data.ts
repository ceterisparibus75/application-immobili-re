import { prisma } from "@/lib/prisma";
import { getLeaseTermStatus, naturalPersonLessorOf } from "@/lib/lease-term";
import { getTenantDisplayName, getTenantMailingAddress } from "@/lib/tenant-format";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { AutoFillData } from "@/lib/letter-recipient-values";

/**
 * Lecture en base des données d'un destinataire de courrier (A187, 16/12/2026). Fonction interne
 * sans contrôle d'accès : l'appelant a déjà vérifié la société (`requireSocietyActionContext`).
 * Jamais dans un fichier `"use server"`.
 */

const DESTINATION_LABELS: Record<string, string> = {
  HABITATION: "logement",
  BUREAU: "bureau",
  COMMERCE: "local commercial",
  ACTIVITE: "local d'activité",
  ENTREPOT: "entrepôt",
  INDUSTRIEL: "local industriel",
  PROFESSIONNEL: "local professionnel",
  MIXTE: "locaux mixtes",
  PARKING: "parking/garage",
  TERRAIN: "terrain",
  AGRICOLE: "exploitation agricole",
  HOTELLERIE: "local hôtelier",
  EQUIPEMENT: "local d'équipement",
  AUTRE: "bien immobilier",
};

const TENANT_SELECT = {
  entityType: true,
  companyName: true,
  companyAddress: true,
  firstName: true,
  lastName: true,
  personalAddress: true,
} as const;

const LEASE_SELECT = {
  id: true,
  tenantId: true,
  leaseType: true,
  status: true,
  startDate: true,
  endDate: true,
  durationMonths: true,
  exitDate: true,
  isFurnished: true,
  currentRentHT: true,
  destination: true,
  tenant: { select: TENANT_SELECT },
  lot: { select: { building: { select: { addressLine1: true, city: true, postalCode: true } } } },
  chargeProvisions: { where: { isActive: true }, select: { monthlyAmount: true } },
  society: { select: { naturalPersonLessor: true } },
} as const;

export async function loadSocietyLetterData(societyId: string): Promise<AutoFillData | null> {
  const society = await prisma.society.findUnique({
    where: { id: societyId },
    select: { name: true, addressLine1: true, addressLine2: true, city: true, postalCode: true, siret: true },
  });
  if (!society) return null;
  return {
    societyName: society.name,
    societyAddress: [society.addressLine1, society.addressLine2, [society.postalCode, society.city].filter(Boolean).join(" ")]
      .filter(Boolean)
      .join("\n"),
    societySiret: society.siret ?? "",
  };
}

export type LetterRecipientLookup =
  | { ok: true; data: AutoFillData; leaseId: string | null; tenantId: string | null }
  | { ok: false; error: string };

/**
 * Données d'UN destinataire : le bail désigné (et lui seul) s'il est fourni — il doit appartenir
 * au locataire désigné — sinon le bail en cours le plus récent du locataire. Les champs absents
 * restent `undefined` : jamais de valeur reprise d'un autre destinataire.
 */
export async function loadLetterRecipientData(
  societyId: string,
  target: { tenantId?: string | null; leaseId?: string | null },
): Promise<LetterRecipientLookup> {
  const data = await loadSocietyLetterData(societyId);
  if (!data) return { ok: false, error: "Société introuvable" };

  if (target.leaseId) {
    const lease = await prisma.lease.findFirst({
      where: { id: target.leaseId, societyId, ...(target.tenantId ? { tenantId: target.tenantId } : {}) },
      select: LEASE_SELECT,
    });
    if (!lease) return { ok: false, error: "Bail introuvable pour ce locataire" };
    fillFromLease(data, lease);
    data.tenantName = getTenantDisplayName(lease.tenant, "");
    data.tenantAddress = getTenantMailingAddress(lease.tenant);
    return { ok: true, data, leaseId: lease.id, tenantId: lease.tenantId ?? target.tenantId ?? null };
  }

  if (target.tenantId) {
    const tenant = await prisma.tenant.findFirst({
      where: { id: target.tenantId, societyId, deletedAt: null },
      select: TENANT_SELECT,
    });
    if (!tenant) return { ok: false, error: "Locataire introuvable" };
    data.tenantName = getTenantDisplayName(tenant, "");
    data.tenantAddress = getTenantMailingAddress(tenant);
    const lease = await prisma.lease.findFirst({
      where: { tenantId: target.tenantId, societyId, status: "EN_COURS", deletedAt: null },
      select: LEASE_SELECT,
      orderBy: { startDate: "desc" },
    });
    if (lease) fillFromLease(data, lease);
    return { ok: true, data, leaseId: lease?.id ?? null, tenantId: target.tenantId };
  }

  return { ok: true, data, leaseId: null, tenantId: null };
}

type LeaseForLetter = {
  leaseType?: string | null;
  status?: string | null;
  startDate: Date;
  endDate: Date | null;
  durationMonths?: number | null;
  exitDate?: Date | null;
  isFurnished?: boolean | null;
  currentRentHT: number;
  destination: string | null;
  lot: { building: { addressLine1: string | null; city: string | null; postalCode: string | null } };
  chargeProvisions: { monthlyAmount: number }[];
  society: { naturalPersonLessor: boolean };
};

function fillFromLease(data: AutoFillData, lease: LeaseForLetter) {
  const building = lease.lot.building;
  data.lotAddress = [building.addressLine1, [building.postalCode, building.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  data.leaseStart = formatDate(lease.startDate);
  // Fin du bail = terme de la période en cours, après reconduction tacite (lease-term.ts).
  const term = getLeaseTermStatus({
    leaseType: lease.leaseType ?? "",
    status: lease.status ?? "EN_COURS",
    startDate: lease.startDate,
    endDate: lease.endDate,
    durationMonths: lease.durationMonths ?? null,
    exitDate: lease.exitDate ?? null,
    naturalPersonLessor: naturalPersonLessorOf(lease),
    isFurnished: lease.isFurnished ?? null,
  });
  // A542 : une sortie programmée ne remplace pas ce terme ; elle a son propre champ.
  const termEnd = term.currentTermEnd ?? lease.endDate;
  data.leaseEnd = termEnd ? formatDate(termEnd) : "";
  // Sous-location : date reconduite estimée (décision du 17/12/2026), signalée au formulaire.
  data.leaseType = lease.leaseType ?? undefined;
  data.leaseEndEstimated = lease.leaseType === "SOUS_LOCATION" && term.regime === "RECONDUCTION";
  data.leaseExit = term.scheduledExit ? formatDate(term.scheduledExit) : "";
  data.rentAmount = formatCurrency(lease.currentRentHT);
  data.chargesAmount = formatCurrency(lease.chargeProvisions.reduce((sum, cp) => sum + cp.monthlyAmount, 0));
  if (lease.destination) data.destinationBien = DESTINATION_LABELS[lease.destination] ?? "logement";
}
