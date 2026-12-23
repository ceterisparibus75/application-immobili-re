"use server";

/**
 * Contrôle de cohérence de la facturation (15/12/2026), page
 * /administration/coherence-facturation. Lecture seule, par société, réservé aux
 * administrateurs (ADMIN_SOCIETE et SUPER_ADMIN de la société). Filtres et
 * détection : src/lib/billing-consistency.ts (testés).
 */

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import {
  APPEL_DOUBLE_SELECT,
  APPEL_POUR_QUITTANCE_SELECT,
  appelsDoublesWhere,
  appelsEmisWhere,
  detectAppelsEnDouble,
  appelsPourQuittancesWhere,
  AVOIRS_NON_LETTRES_SELECT,
  AVOIRS_POSITIFS_SELECT,
  avoirsNonLettresWhere,
  avoirsPositifsWhere,
  detectAvoirsNonLettres,
  detectAvoirsPositifs,
  detectNonSoldeesCouvertes,
  detectPayeesNonCouvertes,
  detectQuittancesAppelNonPaye,
  FACTURE_COUVERTURE_SELECT,
  facturesNonSoldeesWhere,
  facturesPayeesWhere,
  QUITTANCE_SELECT,
  quittancesWhere,
  type BillingAnomaly,
  type BillingAnomalyKind,
} from "@/lib/billing-consistency";

/** Lignes affichées au plus par contrôle et par société (le total reste compté). */
const MAX_ROWS_PER_CHECK = 200;

export type BillingConsistencyCheck = {
  kind: BillingAnomalyKind;
  count: number;
  rows: BillingAnomaly[];
};

export type BillingConsistencySociety = {
  societyId: string;
  societyName: string;
  totalAnomalies: number;
  checks: BillingConsistencyCheck[];
};

const ORDER: BillingAnomalyKind[] = [
  "AVOIR_NON_LETTRE",
  "AVOIR_POSITIF",
  "PAYEE_NON_COUVERTE",
  "NON_SOLDEE_COUVERTE",
  "QUITTANCE_APPEL_NON_PAYE",
  "APPEL_LOYER_DOUBLE",
];

async function checkSociety(societyId: string): Promise<BillingConsistencyCheck[]> {
  const [avoirsNonLettres, avoirsPositifs, payees, nonSoldees, quittances] = await Promise.all([
    prisma.invoice.findMany({ where: avoirsNonLettresWhere(societyId), select: AVOIRS_NON_LETTRES_SELECT, orderBy: { issueDate: "asc" } }),
    prisma.invoice.findMany({ where: avoirsPositifsWhere(societyId), select: AVOIRS_POSITIFS_SELECT, orderBy: { issueDate: "asc" } }),
    prisma.invoice.findMany({ where: facturesPayeesWhere(societyId), select: FACTURE_COUVERTURE_SELECT, orderBy: { dueDate: "asc" } }),
    prisma.invoice.findMany({ where: facturesNonSoldeesWhere(societyId), select: FACTURE_COUVERTURE_SELECT, orderBy: { dueDate: "asc" } }),
    prisma.invoice.findMany({ where: quittancesWhere(societyId), select: QUITTANCE_SELECT, orderBy: { issueDate: "asc" } }),
  ]);
  const tenantIds = [...new Set(quittances.map((q) => q.tenantId))];
  const appels = tenantIds.length
    ? await prisma.invoice.findMany({ where: appelsPourQuittancesWhere(societyId, tenantIds), select: APPEL_POUR_QUITTANCE_SELECT })
    : [];

  // Appels de loyer en double : regroupement bail + période côté base, puis
  // chargement des seuls groupes de deux appels ou plus.
  const groupesDoubles = (await prisma.invoice.groupBy({
    by: ["leaseId", "periodStart", "periodEnd"],
    where: appelsEmisWhere(societyId),
    having: { id: { _count: { gt: 1 } } },
  })) ?? [];
  const appelsDoubles = groupesDoubles.length
    ? await prisma.invoice.findMany({ where: appelsDoublesWhere(societyId, groupesDoubles), select: APPEL_DOUBLE_SELECT })
    : [];

  const byKind: Record<BillingAnomalyKind, BillingAnomaly[]> = {
    AVOIR_NON_LETTRE: detectAvoirsNonLettres(avoirsNonLettres),
    AVOIR_POSITIF: detectAvoirsPositifs(avoirsPositifs),
    PAYEE_NON_COUVERTE: detectPayeesNonCouvertes(payees),
    NON_SOLDEE_COUVERTE: detectNonSoldeesCouvertes(nonSoldees),
    QUITTANCE_APPEL_NON_PAYE: detectQuittancesAppelNonPaye(quittances, appels),
    APPEL_LOYER_DOUBLE: detectAppelsEnDouble(appelsDoubles),
  };
  return ORDER.map((kind) => ({ kind, count: byKind[kind].length, rows: byKind[kind].slice(0, MAX_ROWS_PER_CHECK) }));
}

/**
 * Rapport de cohérence pour chaque société où l'utilisateur est administrateur.
 * Chaque société est contrôlée séparément (aucune requête inter-sociétés).
 */
export async function getBillingConsistencyReport(): Promise<ActionResult<BillingConsistencySociety[]>> {
  try {
    const context = await requireAuthenticatedActionContext();
    const memberships = await prisma.userSociety.findMany({
      where: { userId: context.userId, role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } },
      select: { societyId: true, society: { select: { name: true } } },
      orderBy: { society: { name: "asc" } },
    });

    const report: BillingConsistencySociety[] = [];
    for (const membership of memberships) {
      try {
        await requireSocietyActionContext(membership.societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "read" });
      } catch (error) {
        if (error instanceof ForbiddenError) continue;
        throw error;
      }
      const checks = await checkSociety(membership.societyId);
      report.push({
        societyId: membership.societyId,
        societyName: membership.society?.name ?? "—",
        totalAnomalies: checks.reduce((sum, c) => sum + c.count, 0),
        checks,
      });
    }
    return { success: true, data: report };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getBillingConsistencyReport]", error);
    return { success: false, error: "Erreur lors du contrôle de cohérence" };
  }
}
