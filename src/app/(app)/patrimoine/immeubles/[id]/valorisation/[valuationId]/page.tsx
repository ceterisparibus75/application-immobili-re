export const maxDuration = 90; // DVF télécharge 3 années de CSV en parallèle

import { getValuation } from "@/actions/valuation";
import { ValuationDashboard } from "@/components/valuation/valuation-dashboard";
import { AiAnalysisPanel } from "@/components/valuation/ai-analysis-panel";
import { ExpertReportUploader } from "@/components/valuation/expert-report-uploader";
import { ComparablesTable } from "@/components/valuation/comparables-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Download, FileText } from "lucide-react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { notFound } from "next/navigation";
import { requirePageSocietyAccess } from "@/lib/active-society";

const STATUS_LABELS: Record<string, string> = {
  DRAFT: "Brouillon",
  IN_PROGRESS: "En cours",
  COMPLETED: "Terminée",
  ARCHIVED: "Archivée",
};

export default async function ValuationDetailPage({
  params,
}: {
  params: Promise<{ id: string; valuationId: string }>;
}) {
  const { valuationId } = await params;
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));

  if (!societyId) redirect("/societes");

  const valuation = await getValuation(societyId, valuationId);
  if (!valuation) notFound();

  return (
    <div className="space-y-6">

      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
              Avis de valeur — {valuation.building.name}
            </h1>
            <Badge
              variant="outline"
              className={`text-[10px] font-medium ${
                valuation.status === "COMPLETED"
                  ? "border-[var(--color-status-positive)] text-[var(--color-status-positive)] bg-[var(--color-status-positive-bg)]"
                  : valuation.status === "IN_PROGRESS"
                    ? "border-[var(--color-status-caution)] text-[var(--color-status-caution)] bg-[var(--color-status-caution-bg)]"
                    : ""
              }`}
            >
              {STATUS_LABELS[valuation.status] ?? valuation.status}
            </Badge>
          </div>
          <p className="text-sm text-[#94A3B8] mt-0.5">
            {valuation.building.addressLine1}, {valuation.building.postalCode} {valuation.building.city}
          </p>
        </div>
        <Button variant="outline" asChild>
          <Link href={`/api/valuations/${valuationId}/pdf`} target="_blank">
            <Download className="h-4 w-4 mr-2" />
            Télécharger le rapport PDF
          </Link>
        </Button>
      </div>

      {/* KPIs */}
      <ValuationDashboard
        estimatedValueMid={valuation.estimatedValueMid}
        estimatedValueLow={valuation.estimatedValueLow}
        estimatedValueHigh={valuation.estimatedValueHigh}
        estimatedRentalValue={valuation.estimatedRentalValue}
        pricePerSqm={valuation.pricePerSqm}
        capitalizationRate={valuation.capitalizationRate}
      />

      {/* Tabs */}
      <Tabs defaultValue="ai">
        <TabsList>
          <TabsTrigger value="ai">
            Analyses IA ({valuation.aiAnalyses.length})
          </TabsTrigger>
          <TabsTrigger value="experts">
            <FileText className="h-3.5 w-3.5 mr-1.5" />
            Experts ({valuation.expertReports.length})
          </TabsTrigger>
          <TabsTrigger value="comparables">
            Comparables ({valuation.comparableSales.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="ai" className="mt-4">
          <AiAnalysisPanel
            analyses={valuation.aiAnalyses}
            valuationId={valuationId}
            societyId={societyId}
          />
        </TabsContent>

        <TabsContent value="experts" className="mt-4">
          <ExpertReportUploader
            reports={valuation.expertReports}
            valuationId={valuationId}
            societyId={societyId}
          />
        </TabsContent>

        <TabsContent value="comparables" className="mt-4">
          <ComparablesTable
            comparables={valuation.comparableSales}
            valuationId={valuationId}
            societyId={societyId}
            buildingLat={(valuation.building as { latitude?: number | null }).latitude}
            buildingLng={(valuation.building as { longitude?: number | null }).longitude}
            buildingName={valuation.building.name}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
