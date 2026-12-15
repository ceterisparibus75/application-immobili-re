"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { updateDraftInvoice } from "@/actions/invoice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ArrowLeft, Loader2, AlertTriangle } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import {
  InvoiceLinesEditor,
  computeInvoiceLineTotals,
  emptyInvoiceLine,
  parseInvoiceLines,
  toInvoiceLineDrafts,
  type InvoiceLineData,
  type InvoiceLineDraft,
  type InvoiceLineError,
} from "../../../_components/invoice-lines-editor";

function fmt(v: number) {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(v);
}

interface Props {
  invoiceId: string;
  societyId: string;
  hasLease: boolean;
  invoiceNumber: string | null;
  issueDate: string;
  dueDate: string;
  periodStart: string;
  periodEnd: string;
  initialLines: InvoiceLineData[];
}

export function EditDraftForm({
  invoiceId,
  societyId,
  hasLease,
  invoiceNumber,
  issueDate: initIssueDate,
  dueDate: initDueDate,
  periodStart: initPeriodStart,
  periodEnd: initPeriodEnd,
  initialLines,
}: Props) {
  const router = useRouter();
  const [issueDate, setIssueDate] = useState(initIssueDate);
  const [dueDate, setDueDate] = useState(initDueDate);
  const [periodStart, setPeriodStart] = useState(initPeriodStart);
  const [periodEnd, setPeriodEnd] = useState(initPeriodEnd);
  const [lines, setLines] = useState<InvoiceLineDraft[]>(
    initialLines.length > 0 ? toInvoiceLineDrafts(initialLines) : [emptyInvoiceLine()]
  );
  const [lineError, setLineError] = useState<InvoiceLineError | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const totals = computeInvoiceLineTotals(lines);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseInvoiceLines(lines);
    if (!parsed.ok) {
      setLineError(parsed.error);
      toast.error(parsed.error.message);
      return;
    }
    setLineError(null);
    setIsSaving(true);
    try {
      const result = await updateDraftInvoice(societyId, invoiceId, {
        issueDate,
        dueDate,
        periodStart: periodStart || null,
        periodEnd: periodEnd || null,
        lines: parsed.lines,
      });
      if (result.success) {
        toast.success("Brouillon mis à jour");
        router.push(`/facturation/${invoiceId}`);
      } else {
        toast.error(result.error ?? "Erreur lors de la sauvegarde");
      }
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6 max-w-3xl">
      {/* En-tête */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" asChild>
          <Link href={`/facturation/${invoiceId}`} aria-label="Retour à la facture">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Modifier le brouillon
          </h1>
          <p className="text-muted-foreground">
            {invoiceNumber ?? "Brouillon sans numéro"} — les modifications sont appliquées à la sauvegarde
          </p>
        </div>
      </div>

      {/* Avertissement Actualiser */}
      {hasLease && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            Ce brouillon est lié à un bail. Si vous cliquez sur <strong>Actualiser</strong> depuis la page détail, les paramètres du bail écraseront vos modifications.
          </span>
        </div>
      )}

      {/* Dates */}
      <Card>
        <CardHeader>
          <CardTitle>Dates</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="issueDate">Date d&apos;émission *</Label>
              <Input
                id="issueDate"
                type="date"
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="dueDate">Date d&apos;échéance *</Label>
              <Input
                id="dueDate"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                required
              />
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="periodStart">Début de période</Label>
              <Input
                id="periodStart"
                type="date"
                value={periodStart}
                onChange={(e) => setPeriodStart(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="periodEnd">Fin de période</Label>
              <Input
                id="periodEnd"
                type="date"
                value={periodEnd}
                onChange={(e) => setPeriodEnd(e.target.value)}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Lignes */}
      <Card>
        <CardHeader>
          <CardTitle>Lignes de facturation</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <InvoiceLinesEditor lines={lines} onChange={setLines} error={lineError} />

          <div className="border-t pt-4 space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Total HT</span>
              <span className="font-medium">{fmt(totals.ht)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">TVA</span>
              <span className="font-medium">{fmt(totals.vat)}</span>
            </div>
            <div className="flex justify-between text-base font-semibold">
              <span>Total TTC</span>
              <span>{fmt(totals.ttc)}</span>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end gap-3">
        <Button variant="outline" asChild>
          <Link href={`/facturation/${invoiceId}`}>Annuler</Link>
        </Button>
        <Button type="submit" disabled={isSaving}>
          {isSaving ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Sauvegarde…
            </>
          ) : (
            "Enregistrer les modifications"
          )}
        </Button>
      </div>
    </form>
  );
}