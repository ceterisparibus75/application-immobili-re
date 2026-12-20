/**
 * Durée de conservation des locataires archivés (RGPD) : anonymisation 5 ans
 * après la DERNIÈRE fin d'occupation réelle, tous baux du locataire confondus
 * (décision du 15/12/2026, anomalie A63 de l'audit).
 *
 * La date de fin contractuelle (`Lease.endDate`) ne compte pas : un locataire
 * resté dans les lieux après le terme (tacite reconduction) occupe toujours le
 * local. Seule la sortie effective enregistrée par `recordLeaseExit`
 * (`src/actions/lease-exit.ts` : statut `RESILIE` + `exitDate`) fait foi.
 *
 * Un locataire n'est retenu que si TOUTES ces conditions sont réunies :
 * - archivé (`isActive = false`) et pas encore anonymisé ;
 * - au moins un bail, et chaque bail (archivés compris) résilié avec une date de
 *   sortie effective antérieure de plus de 5 ans ; un bail actif, renouvelé, en
 *   négociation, en contentieux, ou résilié sans date de sortie l'exclut (doute) ;
 * - aucun événement juridique ouvert ou en cours sur ses baux (procédure, congé,
 *   restitution du dépôt de garantie non soldée) ;
 * - aucune facture non soldée (ni brouillon) ;
 * - aucune activité depuis 5 ans : facture émise ou créée, paiement, ajustement
 *   de solde, document déposé.
 *
 * L'éligibilité est entièrement filtrée en base, avec un tri déterministe
 * (jamais tentés, puis tentative la plus ancienne et identifiant croissant) et la limite appliquée après filtrage : des locataires
 * archivés sans bail ne bloquent plus chaque passage (audit A73).
 *
 * Module pur (sans Prisma) : testé seul.
 */

export const TENANT_RETENTION_YEARS = 5;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** Locataires anonymisés à chaque passage de la tâche. */
export const TENANT_RETENTION_BATCH_SIZE = 100;

/** Statuts de facture considérés comme soldés (rien ne reste dû). */
export const SETTLED_INVOICE_STATUSES = ["PAYE", "ANNULEE", "IRRECOUVRABLE"] as const;

/** Date limite : une fin d'occupation antérieure à cette date est périmée. */
export function tenantRetentionCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - TENANT_RETENTION_YEARS * YEAR_MS);
}

type LeaseOccupation = {
  status: string;
  exitDate: Date | null;
};

/**
 * Dernière fin d'occupation réelle du locataire, ou `null` si elle n'est pas
 * établie : aucun bail, un bail non résilié (occupation en cours ou tacite
 * reconduction), ou un bail résilié sans date de sortie effective.
 */
export function lastOccupationEnd(leases: LeaseOccupation[]): Date | null {
  if (leases.length === 0) return null;
  let last: Date | null = null;
  for (const lease of leases) {
    if (lease.status !== "RESILIE" || !lease.exitDate) return null;
    if (!last || lease.exitDate.getTime() > last.getTime()) last = lease.exitDate;
  }
  return last;
}

/** Vrai si la dernière fin d'occupation réelle est antérieure à `cutoff`. */
export function isOccupationRetentionExpired(leases: LeaseOccupation[], cutoff: Date): boolean {
  const last = lastOccupationEnd(leases);
  return last !== null && last.getTime() < cutoff.getTime();
}

/**
 * Critères d'éligibilité appliqués en base (fragment `where` de
 * `prisma.tenant.findMany`), hors filtre « pas encore anonymisé ».
 */
export function tenantRetentionWhere(cutoff: Date) {
  return {
    isActive: false,
    leases: {
      // Au moins un bail (« every » est vrai pour un locataire sans bail) :
      // filtré en base, pour que la limite par passage porte sur des
      // locataires réellement éligibles (audit A73).
      some: {},
      every: {
        status: "RESILIE" as const,
        exitDate: { not: null, lt: cutoff },
        legalEvents: { none: { status: { in: ["OUVERT" as const, "EN_COURS" as const] } } },
      },
    },
    invoices: {
      none: {
        OR: [
          { status: { notIn: [...SETTLED_INVOICE_STATUSES] } },
          { issueDate: { gte: cutoff } },
          { createdAt: { gte: cutoff } },
          { payments: { some: { OR: [{ paidAt: { gte: cutoff } }, { createdAt: { gte: cutoff } }] } } },
        ],
      },
    },
    balanceAdjustments: { none: { OR: [{ createdAt: { gte: cutoff } }, { dueDate: { gte: cutoff } }] } },
    documents: { none: { createdAt: { gte: cutoff } } },
  };
}
