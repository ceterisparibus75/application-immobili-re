"use client";

import { LEASE_EXPORT_LIMIT } from "@/lib/lists/lease-list";
import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { exportLeaseList } from "@/actions/lease";
import { PAYMENT_FREQUENCY_LABELS } from "@/lib/indexation-labels";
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
  { header: "N° de bail", accessor: (r) => r.leaseNumber },
  { header: "Nom d’affichage", accessor: (r) => r.displayName },
  { header: "Rythme du loyer HT", accessor: (r) => PAYMENT_FREQUENCY_LABELS[r.paymentFrequency] ?? r.paymentFrequency },
  { header: "Équivalent mensuel HT", accessor: (r) => r.monthlyRentHT.toFixed(2) },
];

/** Export CSV des baux correspondant aux critères de la liste (toutes pages). */
export function ExportBaux({ societyId, current, total = 0 }: { total?: number; societyId: string; current: Record<string, string> }) {
  const [busy, setBusy] = useState(false);
  const [batch, choose] = useState(0);
  const multi = total > LEASE_EXPORT_LIMIT;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
    {multi && <label>{total} baux · tranche CSV <select disabled={busy} value={batch} onChange={e=>choose(Number(e.target.value))}>
      {Array.from({ length: Math.ceil(total / LEASE_EXPORT_LIMIT) }, (_,i) =>
        <option key={i} value={i}>{i*LEASE_EXPORT_LIMIT+1} à {Math.min(total,(i+1)*LEASE_EXPORT_LIMIT)}</option>)}
    </select></label>}
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="gap-1.5"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const { rows, truncated } = multi ? await exportLeaseList(societyId, current, batch) : await exportLeaseList(societyId, current);
          if (rows.length === 0) {
            toast.info("Aucun bail à exporter avec ces critères");
            return;
          }
          downloadCsv(rows, columns, `baux-${new Date().toISOString().slice(0, 10)}${multi ? "-lot-"+(batch+1) : ""}`);
          if (multi && truncated) toast.info("Sélectionnez la tranche suivante pour poursuivre.");
          if (!multi && truncated) toast.warning(`Export limité aux ${rows.length} premiers baux : affinez les filtres.`);
        } catch {
          toast.error("Export impossible");
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
      Exporter CSV
    </Button></div>
  );
}
