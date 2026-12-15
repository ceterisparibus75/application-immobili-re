"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  ListDateFilter,
  ListPeriodPresets,
  ListSearch,
  ListSelectFilter,
  ListSortSelect,
  ListToolbar,
  type ListSelectOption,
} from "@/components/lists/list-toolbar";
import { exportInvoiceList } from "@/actions/invoice";
import { downloadCsv, type CsvColumn } from "@/lib/export-csv";
import { INVOICE_STATUS_LABELS } from "@/lib/labels/invoice-status";
import { INVOICE_SORT_OPTIONS, INVOICE_TYPE_LABELS, type InvoiceRegister } from "@/lib/lists/invoice-list";

type ExportRow = Awaited<ReturnType<typeof exportInvoiceList>>["rows"][number];

const EXPORT_COLUMNS: CsvColumn<ExportRow>[] = [
  { header: "N° Facture", accessor: (r) => r.invoiceNumber ?? "" },
  { header: "Type", accessor: (r) => INVOICE_TYPE_LABELS[r.invoiceType] ?? r.invoiceType },
  { header: "Statut", accessor: (r) => INVOICE_STATUS_LABELS[r.status] ?? r.status },
  { header: "Locataire", accessor: (r) => r.tenantName },
  { header: "Immeuble", accessor: (r) => r.building },
  { header: "Lot", accessor: (r) => r.lot },
  { header: "Date émission", accessor: (r) => r.issueDate },
  { header: "Date échéance", accessor: (r) => r.dueDate },
  { header: "Total HT", accessor: (r) => r.totalHT.toFixed(2) },
  { header: "Total TTC", accessor: (r) => r.totalTTC.toFixed(2) },
];

const STATUS_OPTIONS: ListSelectOption[] = Object.entries(INVOICE_STATUS_LABELS)
  .filter(([value]) => value !== "BROUILLON")
  .map(([value, label]) => ({ value, label }))
  .sort((a, b) => a.label.localeCompare(b.label, "fr"));

const TYPE_OPTIONS: ListSelectOption[] = Object.entries(INVOICE_TYPE_LABELS)
  .filter(([value]) => value !== "QUITTANCE")
  .map(([value, label]) => ({ value, label }))
  .sort((a, b) => a.label.localeCompare(b.label, "fr"));

function ExportRegisterButton({
  societyId,
  register,
  current,
}: {
  societyId: string;
  register: InvoiceRegister;
  current: Record<string, string>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-9"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const { rows, truncated } = await exportInvoiceList(societyId, register, current);
          if (rows.length === 0) {
            toast.info("Aucune ligne à exporter avec ces critères");
            return;
          }
          downloadCsv(rows, EXPORT_COLUMNS, `${register}-${new Date().toISOString().slice(0, 10)}`);
          if (truncated) toast.warning(`Export limité aux ${rows.length} premières lignes : affinez les filtres.`);
        } catch {
          toast.error("Export impossible");
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Download className="size-4" aria-hidden="true" />}
      Exporter CSV
    </Button>
  );
}

export function InvoiceRegisterToolbar({
  societyId,
  register,
  current,
  buildings,
  periodPresets,
}: {
  societyId: string;
  register: InvoiceRegister;
  current: Record<string, string>;
  buildings: ListSelectOption[];
  periodPresets: { label: string; from: string; to: string }[];
}) {
  return (
    <div className="flex flex-col gap-2">
      <ListToolbar current={current} viewKeys={["tab"]} label={`Rechercher dans le registre des ${register}`}>
        <ListSearch
          label="Rechercher une facture"
          placeholder="N°, locataire (même parti), lot, immeuble, montant…"
          className="basis-full lg:basis-auto"
        />
        <ListSelectFilter paramKey="statut" label="Statut" allLabel="Tous les statuts" options={STATUS_OPTIONS} />
        {register === "factures" && (
          <ListSelectFilter paramKey="type" label="Type" allLabel="Tous les types" options={TYPE_OPTIONS} />
        )}
        {buildings.length > 0 && (
          <ListSelectFilter paramKey="immeuble" label="Immeuble" allLabel="Tous les immeubles" options={buildings} />
        )}
        <ListPeriodPresets label="Échéance" presets={periodPresets} />
        <ListDateFilter paramKey="du" label="Échéance du" />
        <ListDateFilter paramKey="au" label="au" />
        <ListSortSelect
          options={[...INVOICE_SORT_OPTIONS]}
          defaultSort="echeance"
          defaultOrder="desc"
        />
        <ExportRegisterButton societyId={societyId} register={register} current={current} />
      </ListToolbar>
      <p className="text-[11px] text-muted-foreground">
        Plusieurs mots : chaque mot doit être trouvé. Un montant (ex. 1250,50) cherche le total TTC ou HT exact.
        La période porte sur la date d&apos;échéance.
      </p>
    </div>
  );
}
