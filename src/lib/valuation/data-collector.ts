import { prisma } from "@/lib/prisma";
import { rentAmendmentsInForceSelect, rentInForce, rentRevisionsInForceSelect } from "@/lib/rent-in-force";
import { ownerBornAmount, type ChargeNature } from "@/lib/charge-allocation";
import { loanOutstandingAt } from "@/lib/loan-outstanding";
import { startOfNextAccountingDay } from "@/lib/accounting-dates";
import { getOccupyingLeaseWhere, isLeaseOccupyingAt, lotOccupancyAt, occupancyLeaseSelect, type OccupancyLease } from "@/lib/reports/lease-scope";
import type { ValuationInput, RentValuationInput } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Collecte les données d'un immeuble pour alimenter l'IA d'évaluation.
 * Les vérifications de permissions sont faites au niveau de l'action appelante.
 */
export async function collectBuildingData(
  societyId: string,
  buildingId: string,
  today: Date = new Date()
): Promise<ValuationInput> {
  const twoYearsAgo = new Date(today.getTime() - 2 * 365 * DAY_MS);
  // Date de référence (A349, A351) : baux qui occupent leur lot à cette date (règle des
  // rapports, src/lib/reports/lease-scope.ts) et charges bornées à la fin de ce jour (Europe/Paris).
  const occupyingWhere = getOccupyingLeaseWhere(today);
  const referenceDayEnd = startOfNextAccountingDay(today);
  const building = await prisma.building.findFirstOrThrow({
    where: { id: buildingId, societyId },
    include: {
      lots: {
        include: {
          // Baux qui occupent le lot à la date de référence : un bail qui n'a pas commencé
          // n'apporte ni occupation ni loyer (il figure à part dans « baux à venir »).
          leases: {
            where: {
              OR: [
                occupyingWhere,
                { deletedAt: null, status: { in: ["EN_COURS", "RENOUVELE"] }, startDate: { gt: today } },
              ],
            },
            include: {
              leaseLots: occupancyLeaseSelect.leaseLots,
              // Loyer en vigueur (A56) : une révision validée à effet futur ne compte pas encore
              rentRevisions: rentRevisionsInForceSelect,
              amendments: rentAmendmentsInForceSelect, // avenants de loyer (A199)
              tenant: {
                select: {
                  firstName: true,
                  lastName: true,
                  companyName: true,
                  entityType: true,
                },
              },
            },
          },
          // Lots secondaires (LeaseLot) : un bail en cours occupe aussi ses lots secondaires.
          leaseLots: { where: { lease: occupyingWhere }, select: { lease: { select: occupancyLeaseSelect } } },
          _count: { select: { leases: { where: { deletedAt: null } }, leaseLots: { where: { lease: { deletedAt: null } } } } },
        },
      },
      charges: {
        where: {
          // Douze mois écoulés jusqu'à la fin du jour de référence (A351) : une charge
          // datée après la date de référence n'est pas une charge constatée.
          date: { gte: new Date(today.getTime() - 365 * DAY_MS), lt: referenceDayEnd },
        },
        include: {
          category: { select: { nature: true, recoverableRate: true } },
        },
      },
      // Travaux (A57) : réalisés sur les deux dernières années (date de réalisation,
      // à défaut date prévisionnelle passée) et travaux prévus (date future, non réalisés).
      maintenances: {
        where: {
          OR: [
            { completedAt: { gte: twoYearsAgo } },
            { completedAt: null, scheduledAt: { gte: twoYearsAgo } },
          ],
        },
        select: {
          title: true,
          cost: true,
          scheduledAt: true,
          completedAt: true,
        },
      },
      diagnostics: {
        select: {
          type: true,
          result: true,
          performedAt: true,
          expiresAt: true,
        },
        orderBy: { performedAt: "desc" },
      },
      documents: {
        select: {
          category: true,
          description: true,
          aiSummary: true,
        },
        where: {
          aiSummary: { not: null },
        },
        take: 20,
        orderBy: { createdAt: "desc" },
      },
      loans: {
        where: { status: "EN_COURS" },
        select: {
          amount: true,
          interestRate: true,
          lender: true,
          // Échéance en vigueur à la date du jour (A54/A55) : loanOutstandingAt
          amortizationLines: {
            orderBy: { period: "asc" },
            select: { period: true, dueDate: true, remainingBalance: true, totalPayment: true },
          },
        },
      },
    },
  });

  // Occupation à la date de référence (A349) : règle unique des rapports. Un lot est occupé
  // par un bail en cours à cette date ; un bail qui n'a pas commencé n'occupe rien, même si sa
  // création a déjà passé le lot à OCCUPE. Lot sans aucun bail : le statut saisi fait foi.
  const leasesInForce = building.lots.flatMap((lot) =>
    lot.leases.filter((lease) => isLeaseOccupyingAt(lease, today)).map((lease) => ({ lot, lease })),
  );
  const upcoming = building.lots.flatMap((lot) =>
    lot.leases
      .filter((lease) => !lease.deletedAt && new Date(lease.startDate).getTime() > today.getTime())
      .map((lease) => ({ lot, lease })),
  );
  const occupancyCandidates = new Map<string, OccupancyLease>();
  for (const { lease } of leasesInForce) {
    // Avenants de lot non chargés ici : la version complète (lots secondaires) prime ci-dessous.
    occupancyCandidates.set(lease.id, { ...lease, amendments: [] });
  }
  for (const lot of building.lots) {
    for (const link of lot.leaseLots ?? []) occupancyCandidates.set(link.lease.id, link.lease);
  }
  const occupancyByLot = lotOccupancyAt([...occupancyCandidates.values()], today);
  const hasLinkedLease = (lot: (typeof building.lots)[number]) =>
    lot.leases.length > 0 ||
    (lot.leaseLots?.length ?? 0) > 0 ||
    (lot._count?.leases ?? 0) + (lot._count?.leaseLots ?? 0) > 0;
  const isOccupied = (lot: (typeof building.lots)[number]) =>
    occupancyByLot.has(lot.id) || (lot.status === "OCCUPE" && !hasLinkedLease(lot));
  const occupiedLots = building.lots.filter(isOccupied);
  const vacantLots = building.lots.filter((lot) => !isOccupied(lot) && lot.status !== "EN_TRAVAUX" && lot.status !== "RESERVE");
  const totalArea = building.lots.reduce((sum, lot) => sum + lot.area, 0);
  const occupiedArea = occupiedLots.reduce((sum, lot) => sum + lot.area, 0);

  const describeLease = ({ lot, lease }: (typeof leasesInForce)[number]) => ({
    tenant: getTenantLabelForAi(lease.tenant),
    unitDescription: `Lot ${lot.number} — ${lot.lotType}`,
    area: lot.area,
    annualRent: rentInForce(lease, today) * getAnnualMultiplier(lease.paymentFrequency),
    startDate: lease.startDate.toISOString().split("T")[0],
    endDate: lease.endDate?.toISOString().split("T")[0],
    leaseType: lease.leaseType,
    indexationType: lease.indexType ?? undefined,
  });

  // Baux en cours à la date de référence
  const activeLeases = leasesInForce.map(describeLease);
  // Engagements futurs, présentés à part : jamais dans l'occupation ni le loyer en cours
  const upcomingLeases = upcoming.map(describeLease);

  const totalAnnualRent = activeLeases.reduce((sum, l) => sum + l.annualRent, 0);

  // Charges annuelles restant à la charge du propriétaire (A58) : règle commune
  // ownerBornAmount — MIXTE = part non récupérable seulement, RECUPERABLE = 0.
  const annualCharges = Math.round(
    building.charges.reduce(
      (sum, c) => sum + ownerBornAmount(c.amount, {
        nature: c.category.nature as ChargeNature,
        recoverableRate: c.category.recoverableRate,
      }),
      0
    ) * 100
  ) / 100;

  // Travaux (A57) : date de réalisation, à défaut date prévisionnelle déjà passée ;
  // les travaux à venir sont transmis à part (« travaux prévus »).
  const recentWorks: Array<{ description: string; amount: number; date: string }> = [];
  const plannedWorks: Array<{ description: string; amount: number; date: string }> = [];
  for (const m of building.maintenances) {
    const doneAt = m.completedAt ?? (m.scheduledAt && m.scheduledAt <= today ? m.scheduledAt : null);
    if (doneAt) {
      if (doneAt >= twoYearsAgo && doneAt <= today) {
        recentWorks.push({ description: m.title, amount: m.cost ?? 0, date: toIsoDay(doneAt) });
      }
    } else if (m.scheduledAt) {
      plannedWorks.push({ description: m.title, amount: m.cost ?? 0, date: toIsoDay(m.scheduledAt) });
    }
  }

  // Récupérer les rapports d'experts existants s'il y a déjà des évaluations
  const existingReports = await prisma.expertReport.findMany({
    where: {
      valuation: { buildingId, societyId },
    },
    select: {
      expertName: true,
      reportDate: true,
      estimatedValue: true,
      methodology: true,
      extractedData: true,
    },
    take: 5,
    orderBy: { reportDate: "desc" },
  });

  // Récupérer les comparables existants
  const existingComparables = await prisma.comparableSale.findMany({
    where: {
      valuation: { buildingId, societyId },
    },
    select: {
      address: true,
      saleDate: true,
      salePrice: true,
      builtArea: true,
      pricePerSqm: true,
      distanceKm: true,
      propertyType: true,
    },
    take: 20,
    orderBy: { saleDate: "desc" },
  });

  return {
    building: {
      name: building.name,
      address: `${building.addressLine1}${building.addressLine2 ? `, ${building.addressLine2}` : ""}`,
      city: building.city,
      postalCode: building.postalCode,
      country: building.country,
      buildingType: building.buildingType,
      constructionYear: building.yearBuilt ?? undefined,
      totalUsableArea: building.totalArea ?? totalArea,
      numberOfUnits: building.lots.length,
      acquisitionPrice: building.acquisitionPrice ?? undefined,
      acquisitionDate: building.acquisitionDate?.toISOString().split("T")[0],
      marketValue: building.marketValue ?? undefined,
      description: building.description ?? undefined,
      latitude: building.latitude ?? undefined,
      longitude: building.longitude ?? undefined,
    },
    occupancy: {
      occupancyRate: totalArea > 0 ? (occupiedArea / totalArea) * 100 : 0,
      totalAnnualRent,
      totalAnnualCharges: annualCharges,
      leases: activeLeases,
      upcomingLeases: upcomingLeases.length > 0 ? upcomingLeases : undefined,
      vacantUnits: vacantLots.map((lot) => ({
        description: `Lot ${lot.number} — ${lot.lotType}`,
        area: lot.area,
        estimatedMarketRent: lot.marketRentValue ?? undefined,
      })),
    },
    financials: {
      annualCharges: annualCharges || undefined,
      recentWorks: recentWorks.length > 0 ? recentWorks : undefined,
      plannedWorks: plannedWorks.length > 0 ? plannedWorks : undefined,
    },
    expertReports: existingReports.length > 0
      ? existingReports.map((r) => ({
          expertName: r.expertName,
          reportDate: r.reportDate.toISOString().split("T")[0],
          estimatedValue: r.estimatedValue ?? 0,
          methodology: r.methodology ?? "Non précisée",
          keyFindings: extractKeyFindings(r.extractedData),
        }))
      : undefined,
    comparables: existingComparables.length > 0
      ? existingComparables.map((c) => ({
          address: c.address,
          saleDate: c.saleDate.toISOString().split("T")[0],
          salePrice: c.salePrice,
          area: c.builtArea ?? 0,
          pricePerSqm: c.pricePerSqm ?? 0,
          distance: c.distanceKm ?? 0,
          propertyType: c.propertyType,
        }))
      : undefined,
    diagnostics: building.diagnostics.length > 0
      ? building.diagnostics.map((d) => ({
          type: d.type,
          result: d.result ?? undefined,
          performedAt: d.performedAt.toISOString().split("T")[0],
          expiresAt: d.expiresAt?.toISOString().split("T")[0],
        }))
      : undefined,
    documents: building.documents.length > 0
      ? building.documents.map((d) => ({
          category: d.category ?? "Autre",
          description: d.description ?? undefined,
          aiSummary: d.aiSummary ?? undefined,
        }))
      : undefined,
    loans: building.loans.length > 0
      ? building.loans.map((l) => {
          const outstanding = loanOutstandingAt(l, today);
          return {
            amount: l.amount,
            remainingBalance: outstanding.remainingBalance,
            monthlyPayment: outstanding.currentPayment ?? undefined,
            interestRate: l.interestRate ?? undefined,
            lender: l.lender ?? undefined,
          };
        })
      : undefined,
    acquisitionAnalysis: building.acquisitionPdfAnalysis ?? undefined,
  };
}

/**
 * Collecte les données d'un bail pour alimenter l'IA d'évaluation des loyers.
 */
export async function collectLeaseData(
  societyId: string,
  leaseId: string
): Promise<RentValuationInput> {
  const lease = await prisma.lease.findFirstOrThrow({
    where: { id: leaseId, societyId },
    include: {
      lot: {
        include: {
          building: {
            select: {
              name: true,
              addressLine1: true,
              addressLine2: true,
              city: true,
              postalCode: true,
              buildingType: true,
              yearBuilt: true,
              totalArea: true,
              latitude: true,
              longitude: true,
            },
          },
        },
      },
      rentRevisions: rentRevisionsInForceSelect,
      amendments: rentAmendmentsInForceSelect, // avenants de loyer (A199)
      tenant: {
        select: {
          entityType: true,
          firstName: true,
          lastName: true,
          companyName: true,
        },
      },
    },
  });

  const b = lease.lot.building;

  // Calculer le loyer annuel pour l'IA
  const frequencyMultiplier: Record<string, number> = {
    MENSUEL: 12,
    TRIMESTRIEL: 4,
    SEMESTRIEL: 2,
    ANNUEL: 1,
  };
  const multiplier = frequencyMultiplier[lease.paymentFrequency] ?? 12;
  // Loyer en vigueur (A56) : une révision validée à effet futur ne compte pas encore
  const currentRentHT = rentInForce(lease);
  const currentAnnualRentHT = currentRentHT * multiplier;

  return {
    lease: {
      leaseType: lease.leaseType,
      startDate: lease.startDate.toISOString().split("T")[0],
      endDate: lease.endDate?.toISOString().split("T")[0],
      durationMonths: lease.durationMonths,
      currentRentHT,
      currentAnnualRentHT,
      baseRentHT: lease.baseRentHT,
      paymentFrequency: lease.paymentFrequency,
      vatApplicable: lease.vatApplicable,
      vatRate: lease.vatRate,
      indexType: lease.indexType ?? undefined,
      baseIndexValue: lease.baseIndexValue ?? undefined,
      rentFreeMonths: lease.rentFreeMonths ?? undefined,
      entryFee: lease.entryFee ?? undefined,
    },
    unit: {
      lotType: lease.lot.lotType,
      area: lease.lot.area,
      floor: lease.lot.floor ?? undefined,
      description: lease.lot.description ?? undefined,
      marketRentValue: lease.lot.marketRentValue ?? undefined,
    },
    building: {
      name: b.name,
      address: `${b.addressLine1}${b.addressLine2 ? `, ${b.addressLine2}` : ""}`,
      city: b.city,
      postalCode: b.postalCode,
      buildingType: b.buildingType,
      constructionYear: b.yearBuilt ?? undefined,
      totalUsableArea: b.totalArea ?? undefined,
    },
    tenant: {
      entityType: lease.tenant.entityType,
      name: getTenantLabelForAi(lease.tenant),
    },
  };
}

// ============================================================
// Helpers
// ============================================================

function toIsoDay(d: Date): string {
  return d.toISOString().split("T")[0];
}

/**
 * Libellé du locataire transmis aux IA d'évaluation (Anthropic, OpenAI). Revue de
 * sécurité du 20/12/2026 : le nom d'une personne physique (donnée personnelle) ne part
 * plus ; seule la raison sociale d'une personne morale est conservée, utile pour juger
 * la solidité d'un bail commercial.
 */
export function getTenantLabelForAi(tenant: {
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  entityType: string;
}): string {
  if (tenant.entityType === "PERSONNE_MORALE" && tenant.companyName) {
    return tenant.companyName;
  }
  return "Locataire particulier";
}

function getAnnualMultiplier(frequency: string): number {
  switch (frequency) {
    case "MENSUEL":
      return 12;
    case "TRIMESTRIEL":
      return 4;
    case "SEMESTRIEL":
      return 2;
    case "ANNUEL":
      return 1;
    default:
      return 12;
  }
}

function extractKeyFindings(extractedData: unknown): string {
  if (
    typeof extractedData === "object" &&
    extractedData !== null &&
    "keyFindings" in extractedData &&
    typeof (extractedData as Record<string, unknown>).keyFindings === "string"
  ) {
    return (extractedData as Record<string, unknown>).keyFindings as string;
  }
  return "Voir rapport complet";
}
