import { getLeaseById } from "@/actions/lease";
import { getManagementReports } from "@/actions/management-report";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ArrowLeft, FileText } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { CRGUploadForm } from "./crg-upload-form";
import { CRGHistory, type CRGHistoryRow } from "./crg-history";
import { historyMissingFields } from "@/lib/management-report-completeness";
import type { TenantEntityType } from "@/generated/prisma/client";
import { requirePageSocietyAccess } from "@/lib/active-society";

function tenantName(t: {
  entityType: TenantEntityType;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}) {
  return t.entityType === "PERSONNE_MORALE"
    ? (t.companyName ?? "--")
    : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || "--";
}

export default async function GestionTiersPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));

  if (!societyId) redirect("/societes");

  const lease = await getLeaseById(societyId, id);
  if (!lease) notFound();

  if (!lease.isThirdPartyManaged) {
    redirect(`/baux/${id}`);
  }

  const reportsResult = await getManagementReports(societyId, id);
  const reports =
    reportsResult.success && reportsResult.data
      ? (reportsResult.data.reports as Array<{
          id: string;
          periodStart: string | Date;
          periodEnd: string | Date;
          grossRent: number;
          chargesAmount: number | null;
          feeAmountHT: number;
          feeAmountTTC: number;
          netTransfer: number;
          aiAnalyzed: boolean;
          aiConfidence: number | null;
          aiRawResponse: unknown;
          isReconciled: boolean;
          createdAt: string | Date;
        }>)
      : [];
  const iso = (d: string | Date) => new Date(d).toISOString();
  // Champs non lus calculés ici, pour les seuls comptes rendus non rapprochés :
  // l'historique affiche « Non lu », jamais la valeur de remplacement.
  const rows: CRGHistoryRow[] = reports.map((r) => ({
    id: r.id,
    isReconciled: r.isReconciled,
    createdAt: iso(r.createdAt),
    missingFields: historyMissingFields(r),
    report: {
      id: r.id,
      periodStart: iso(r.periodStart),
      periodEnd: iso(r.periodEnd),
      grossRent: r.grossRent,
      chargesAmount: r.chargesAmount,
      feeAmountHT: r.feeAmountHT,
      feeAmountTTC: r.feeAmountTTC,
      netTransfer: r.netTransfer,
      aiAnalyzed: r.aiAnalyzed,
      aiConfidence: r.aiConfidence,
      aiRawResponse: (r.aiRawResponse ?? null) as CRGHistoryRow["report"]["aiRawResponse"],
    },
  }));

  const displayName = tenantName(lease.tenant);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button aria-label="Retour au bail" variant="ghost" size="icon" asChild>
          <Link href={`/baux/${id}`}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Gestion tiers &mdash; {displayName}
          </h1>
          <p className="text-muted-foreground">
            Comptes rendus de gestion pour ce bail
          </p>
        </div>
      </div>

      {/* Upload section */}
      <CRGUploadForm leaseId={id} />

      {/* Existing reports table */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4" />
            Historique des comptes rendus ({reports.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          <CRGHistory rows={rows} />
        </CardContent>
      </Card>
    </div>
  );
}
