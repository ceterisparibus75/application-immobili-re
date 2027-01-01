"use client";

import { usePortalFilters } from "@/components/portal/portal-filters";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Download } from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/utils";
import { PortalPaymentStatusBadge } from "@/components/ui/status-badge";
import { QuittancesArchiveButton } from "./quittances-archive-button";
import { portalInvoiceRowsTotalDue, type PortalInvoiceRow } from "@/lib/portal-invoices";

export type DocumentsTab = "baux" | "documents" | "factures" | "quittances";

const CATEGORY_LABELS: Record<string, string> = {
  bail: "Bail", avenant: "Avenant", diagnostic: "Diagnostic",
  assurance: "Assurance", titre_propriete: "Titre de propriété", transmis_locataire: "Document transmis",
  contrat: "Contrat", etat_des_lieux: "État des lieux",
};

type GedDoc = {
  /** Route du portail (A221) : jamais l'URL signée enregistrée au dépôt. */
  id: string; fileName: string; href: string;
  category: string | null; description: string | null; createdAt: string;
};

type Lease = {
  id: string; status: string; startDate: string; leaseFileHref: string | null;
  lotName: string; societyName: string | null; docs: GedDoc[];
};

type Invoice = {
  id: string; invoiceNumber: string | null; status: string;
  totalHT: number; totalTTC: number | null;
  issueDate: string; dueDate: string | null; fileUrl: string | null; paidAt: string | null;
};

type Props = {
  leases: Lease[];
  standaloneGedDocs: GedDoc[];
  /** Factures et avoirs (A219) : tout document compté dans le montant dû, avec son reste dû. */
  invoices: PortalInvoiceRow[];
  quittances: Invoice[];
  /** Onglet ouvert à l'arrivée (`?onglet=factures` depuis « Voir les factures »). */
  initialTab?: DocumentsTab;
  /** Quittances téléchargeables en archive (toutes, pas seulement celles listées). */
  quittanceArchive?: { count: number; years: number[] };
};

function TabCount({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <span className="ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/10 px-1 text-xs font-medium text-primary">
      {n}
    </span>
  );
}

export default function DocumentsTabs({ leases, standaloneGedDocs, invoices, quittances, quittanceArchive, initialTab = "baux" }: Props) {
  const leaseList = usePortalFilters(leases, lease => ({
    date: lease.startDate,
    text: [lease.lotName, lease.societyName, ...lease.docs.map(doc => CATEGORY_LABELS[doc.category ?? ""] ?? doc.fileName)].join(" "),
    tags: [lease.status === "EN_COURS" ? "Baux actifs" : "Autres baux"],
    downloadable: Boolean(lease.leaseFileHref || lease.docs.length),
  }), "Début du bail");
  const documents = usePortalFilters(standaloneGedDocs, doc => ({
    date: doc.createdAt, text: doc.description ?? doc.fileName,
    tags: [CATEGORY_LABELS[doc.category ?? ""] ?? "Autres documents"], downloadable: Boolean(doc.href),
  }), "Dépôt");
  const billList = usePortalFilters(invoices, inv => ({
    date: inv.issueDate, text: [inv.invoiceNumber, inv.typeLabel, inv.creditNoteForNumber].join(" "),
    tags: [
      inv.invoiceType === "AVOIR" ? "Avoirs" : "Factures",
      ...(inv.status === "ANNULEE" ? ["Pièces annulées"] : []),
      ...(inv.remainingDue > 0 ? ["À régler"] : []),
      ...(inv.displayStatus === "EN_RETARD" ? ["Échéances dépassées"] : []),
    ],
    downloadable: inv.hasFile,
  }), "Émission des factures");
  const receipts = usePortalFilters(quittances, q => ({
    date: q.issueDate, text: q.invoiceNumber ?? "",
    tags: [q.status === "ANNULEE" ? "Quittances annulées" : "Quittances non annulées"],
    downloadable: Boolean(q.fileUrl),
  }), "Émission des quittances");
  const totalDue = portalInvoiceRowsTotalDue(invoices);
  const withFile = quittances.filter((q) => q.fileUrl);
  const archive = quittanceArchive ?? {
    count: withFile.length,
    years: Array.from(new Set(withFile.map((q) => new Date(q.issueDate).getUTCFullYear()))).sort((a, b) => b - a),
  };
  return (
    <Tabs defaultValue={initialTab}>
      <TabsList aria-label="Catégories de documents" className="flex h-auto flex-wrap gap-1 bg-transparent p-0 border-b rounded-none pb-0">
        <TabsTrigger value="baux" className="rounded-t-md rounded-b-none border border-b-0 data-[state=active]:bg-background data-[state=active]:shadow-none">
          Baux <TabCount n={leases.length} />
        </TabsTrigger>
        <TabsTrigger value="documents" className="rounded-t-md rounded-b-none border border-b-0 data-[state=active]:bg-background data-[state=active]:shadow-none">
          Documents <TabCount n={standaloneGedDocs.length} />
        </TabsTrigger>
        <TabsTrigger value="factures" className="rounded-t-md rounded-b-none border border-b-0 data-[state=active]:bg-background data-[state=active]:shadow-none">
          Factures et avoirs <TabCount n={invoices.length} />
        </TabsTrigger>
        <TabsTrigger value="quittances" className="rounded-t-md rounded-b-none border border-b-0 data-[state=active]:bg-background data-[state=active]:shadow-none">
          Quittances <TabCount n={quittances.length} />
        </TabsTrigger>
      </TabsList>

      {/* Baux */}
      <TabsContent value="baux" className="min-w-0 [overflow-wrap:anywhere] mt-0 border border-t-0 rounded-b-lg rounded-tr-lg bg-card">
        {leaseList.controls}
        {leases.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">Aucun bail enregistré.</p>
        ) : (
          <div className="divide-y">
            {leaseList.visible.map((lease) => {
              const hasDownloads = lease.leaseFileHref || lease.docs.length > 0;
              return (
                <div key={lease.id} className="flex flex-col sm:flex-row items-start justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium">{lease.lotName}</p>
                      <Badge variant={lease.status === "EN_COURS" ? "success" : "secondary"} className="shrink-0">
                        {lease.status === "EN_COURS" ? "Actif" : lease.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Depuis le {formatDate(new Date(lease.startDate))}
                      {lease.societyName && <> &middot; {lease.societyName}</>}
                    </p>
                  </div>
                  {hasDownloads && (
                    <div className="flex items-center gap-1.5 max-w-full flex-wrap sm:justify-end">
                      {lease.leaseFileHref && (
                        <a href={lease.leaseFileHref} target="_blank" rel="noopener noreferrer"
                          className="inline-flex max-w-full min-h-11 items-center gap-1 rounded-md border px-2 py-1 text-xs text-primary hover:bg-accent transition-colors">
                          <Download className="h-3 w-3" />
                          Bail
                        </a>
                      )}
                      {lease.docs.map((doc) => (
                        <a key={doc.id} href={doc.href} target="_blank" rel="noopener noreferrer"
                          className="inline-flex max-w-full min-h-11 items-center gap-1 rounded-md border px-2 py-1 text-xs text-primary hover:bg-accent transition-colors">
                          <Download className="h-3 w-3" />
                          {CATEGORY_LABELS[doc.category ?? ""] ?? doc.fileName}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </TabsContent>

      {/* Documents */}
      <TabsContent value="documents" className="min-w-0 [overflow-wrap:anywhere] mt-0 border border-t-0 rounded-b-lg rounded-tr-lg bg-card">
        {documents.controls}
        {standaloneGedDocs.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">Aucun document disponible.</p>
        ) : (
          <div className="divide-y">
            {documents.visible.map((doc) => (
              <div key={doc.id} className="flex flex-wrap gap-y-2 items-center justify-between px-4 py-3">
                <div>
                  <p className="text-sm font-medium">{doc.description ?? doc.fileName}</p>
                  <p className="text-xs text-muted-foreground">{formatDate(new Date(doc.createdAt))}</p>
                </div>
                <a className="grid size-11 place-items-center" href={doc.href} target="_blank" rel="noopener noreferrer" aria-label={`Télécharger ${doc.description ?? doc.fileName}`}>
                  <Download className="h-4 w-4 text-primary hover:text-primary/80" />
                </a>
              </div>
            ))}
          </div>
        )}
      </TabsContent>

      {/* Factures et avoirs (A219) */}
      <TabsContent value="factures" className="min-w-0 [overflow-wrap:anywhere] mt-0 border border-t-0 rounded-b-lg rounded-tr-lg bg-card">
        <div className="flex flex-wrap gap-y-2 items-center justify-between gap-3 px-4 py-3 border-b">
          <p className="text-sm text-muted-foreground">
            Appels de loyer, régularisations, refacturations, dépôt de garantie et avoirs
          </p>
          <p className="text-sm font-semibold tabular-nums" data-testid="portal-invoices-total-due">
            Reste dû : {formatCurrency(totalDue)}
          </p>
        </div>
        {billList.controls}
        {billList.visible.length < invoices.length && (
          <p className="px-4 pb-3 text-sm">Reste dû sur la sélection · {formatCurrency(portalInvoiceRowsTotalDue(billList.visible))}</p>
        )}
        {invoices.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">Aucune facture.</p>
        ) : (
          <div className="divide-y">
            {billList.visible.map((inv) => {
              const isCreditNote = inv.invoiceType === "AVOIR";
              const label = inv.invoiceNumber ?? inv.typeLabel;
              return (
                <div key={inv.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="shrink-0">{inv.typeLabel}</Badge>
                      <p className="text-sm font-medium">{inv.invoiceNumber}</p>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Émis le {formatDate(new Date(inv.issueDate))}
                      {!isCreditNote && inv.dueDate && <> — Échéance {formatDate(new Date(inv.dueDate))}</>}
                      {isCreditNote && inv.creditNoteForNumber && <> — Déduit de la facture {inv.creditNoteForNumber}</>}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                    <div className="text-right">
                      <p className="text-sm font-medium tabular-nums">{formatCurrency(inv.totalTTC)}</p>
                      {inv.remainingDue > 0 && (
                        <p className="text-xs font-medium text-danger tabular-nums">
                          Reste dû {formatCurrency(inv.remainingDue)}
                        </p>
                      )}
                    </div>
                    {isCreditNote ? (
                      <Badge variant={inv.status === "ANNULEE" ? "secondary" : "success"} className="shrink-0">
                        {inv.status === "ANNULEE" ? "Annulé" : "Avoir"}
                      </Badge>
                    ) : (
                      <PortalPaymentStatusBadge status={inv.displayStatus} />
                    )}
                    {inv.hasFile && (
                      <a className="grid size-11 place-items-center"
                        href={`/api/portal/invoices/${inv.id}/pdf`}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Télécharger ${label}`}
                      >
                        <Download className="h-4 w-4 text-primary hover:text-primary/80" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </TabsContent>

      {/* Quittances */}
      <TabsContent value="quittances" className="min-w-0 [overflow-wrap:anywhere] mt-0 border border-t-0 rounded-b-lg rounded-tr-lg bg-card">
        <div className="flex flex-wrap gap-y-2 items-center justify-between px-4 py-3 border-b [&>div]:max-w-full [&>div>div]:flex-wrap">
          <p className="text-sm font-semibold text-muted-foreground">
            {quittances.length} quittance{quittances.length !== 1 ? "s" : ""}
          </p>
          {archive.count > 0 && <QuittancesArchiveButton count={archive.count} years={archive.years} />}
        </div>
        {receipts.controls}
        {archive.count > 0 && quittances.length > 0 && (
          <p className="px-4 text-xs">L’archive reste indépendante des filtres de la liste.</p>
        )}
        {quittances.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">Aucune quittance disponible.</p>
        ) : (
          <div className="divide-y">
            {receipts.visible.map((inv) => (
              <div key={inv.id} className="flex flex-wrap gap-y-2 items-center justify-between px-4 py-3">
                <div>
                  <p className="text-sm font-medium">{inv.invoiceNumber}</p>
                  <p className="text-xs text-muted-foreground">
                    {inv.paidAt && inv.status !== "ANNULEE"
                      ? `Payé le ${formatDate(new Date(inv.paidAt))}`
                      : formatDate(new Date(inv.issueDate))}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {/* A222 : une quittance annulée est signalée comme telle. */}
                  {inv.status === "ANNULEE" && <Badge variant="secondary" className="shrink-0">Annulée</Badge>}
                  <span className="text-sm font-medium tabular-nums">
                    {formatCurrency(inv.totalTTC ?? inv.totalHT)}
                  </span>
                  {inv.fileUrl && (
                    <a className="grid size-11 place-items-center" aria-label={`Télécharger la quittance ${inv.invoiceNumber ?? formatDate(new Date(inv.issueDate))}`} href={`/api/portal/invoices/${inv.id}/pdf`} target="_blank" rel="noopener noreferrer">
                      <Download className="h-4 w-4 text-primary hover:text-primary/80" />
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </TabsContent>
    </Tabs>
  );
}
