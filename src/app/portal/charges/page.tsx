import { checkCharges } from "@/lib/charge-preflight";
import { allocationLabels, statementNotice } from "@/lib/charge-statement-rules";
import { tenantHistoriesSelect } from "@/lib/lease-state-at";
import { canShareFullStatement } from "@/lib/regularization-holders";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { FileBarChart2 } from "lucide-react";
import { toParisDayKey } from "@/lib/paris-date";
import { ChargeReports } from "./charge-reports";
import { cents, readLines } from "./report-view";

export default async function PortalChargesPage() {
  let session;
  try {
    session = await requirePortalAuth();
  } catch {
    redirect("/portal/login");
  }

  // Locataire de la session (tenantId du JWT) : actif, accès portail non révoqué —
  // jamais de recherche par email, qui traverserait les sociétés.
  const portal = await resolvePortalTenant(session);
  if (!portal) redirect("/api/portal/logout");

  const tenants = await prisma.tenant.findMany({
    where: { id: portal.tenantId, societyId: portal.societyId },
    select: { id: true },
  });
  const tenantIds = tenants.map((t) => t.id);

  // Trouver les baux de tous les locataires
  const leases = await prisma.lease.findMany({
    where: { tenantId: { in: tenantIds }, societyId: portal.societyId, deletedAt: null },
    select: { id: true },
  });
  const leaseIds = leases.map((l) => l.id);

  const candidates = await prisma.chargeRegularization.findMany({
    where: { leaseId: { in: leaseIds }, societyId: portal.societyId, isFinalized: true },
    include: {
      lease: {
        include: {
          tenantHistories: tenantHistoriesSelect,
          lot: {
            include: {
              building: { select: { id: true, name: true, addressLine1: true, city: true } },
            },
          },
          society: { select: { name: true } },
        },
      },
    },
    orderBy: [{ fiscalYear: "desc" }],
  });

  const authorized = candidates.filter(r => r.lease.leaseType !== "MOBILITE" && canShareFullStatement(r, portal.tenantId));
  const checks = await checkCharges(prisma, portal.societyId, authorized);
  const regularizations = authorized.filter(r => checks.get(r.id)?.errors.length === 0);
  // Transmettre uniquement les champs du décompte visible, jamais les pièces,
  // les titulaires ni les identifiants internes du bail.
  const groups = new Map<string, number>();
  const reports = regularizations.map(r => {
    if (!groups.has(r.leaseId)) groups.set(r.leaseId, groups.size + 1);
    return {
      group: groups.get(r.leaseId)!,
      year: r.fiscalYear,
      start: toParisDayKey(r.periodStart),
      end: toParisDayKey(r.periodEnd),
      building: r.lease.lot.building.name,
      lot: String(r.lease.lot.number),
      company: r.lease.society?.name ?? "",
      charges: cents(r.totalCharges),
      provisions: cents(r.totalProvisions),
      balance: cents(r.balance),
      lines: readLines(r.details, allocationLabels),
      notice: statementNotice(r.lease.leaseType),
    };
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Charges locatives</h1>
        <p className="text-muted-foreground">Vos comptes rendus annuels de charges</p>
      </div>

      {regularizations.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <FileBarChart2 className="h-12 w-12 text-muted-foreground mb-4" />
            <h3 className="text-lg font-semibold mb-2">Aucun compte rendu disponible</h3>
            <p className="text-sm text-muted-foreground text-center max-w-md">
              Vos comptes rendus annuels de charges apparaîtront ici dès qu&apos;ils seront établis par votre
              gestionnaire.
            </p>
          </CardContent>
        </Card>
      ) : (
        <ChargeReports reports={reports} />
      )}
    </div>
  );
}
