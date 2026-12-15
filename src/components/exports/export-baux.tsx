"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { exportLeaseList } from "@/actions/lease";
import { downloadCsv, type CsvColumn } from "@/lib/export-csv";

type LeaseRow = Awaited<ReturnType<typeof exportLeaseList>>["rows"][number];

const columns: CsvColumn<LeaseRow>[] = [
  { header: "Locataire", accessor: (r) => r.tenantName },
  { header: "Immeuble", accessor: (r) => r.building },
  { header: "Lot", accessor: (r) => r.lotNumber },
  { header: "Type", accessor: (r) => r.leaseType },
  { header: "Statut", accessor: (r) => r.status },
  { header: "Début", accessor: (r) => r.startDate },
  { header: "Fin", accessor: (r) => r.endDate },
  { header: "Loyer HT", accessor: (r) => r.currentRentHT.toFixed(2) },
];

/** Export CSV des baux correspondant aux critères de la liste (toutes pages). */
export function ExportBaux({ societyId, current }: { societyId: string; current: Record<string, string> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="gap-1.5"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const { rows, truncated } = await exportLeaseList(societyId, current);
          if (rows.length === 0) {
            toast.info("Aucun bail à exporter avec ces critères");
            return;
          }
          downloadCsv(rows, columns, `baux-${new Date().toISOString().slice(0, 10)}`);
          if (truncated) toast.warning(`Export limité aux ${rows.length} premiers baux : affinez les filtres.`);
        } catch {
          toast.error("Export impossible");
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
      Exporter CSV
    </Button>
  );
}
