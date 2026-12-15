"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Pencil, X, Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { updateDraftLines } from "@/actions/invoice";
import {
  InvoiceLinesEditor,
  computeInvoiceLineTotals,
  parseInvoiceLines,
  toInvoiceLineDrafts,
  type InvoiceLineDraft,
  type InvoiceLineError,
} from "../../_components/invoice-lines-editor";

type Line = {
  label: string;
  quantity: number;
  unitPrice: number;
  vatRate: number;
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
};

function fmt(v: number) {
  return v.toLocaleString("fr-FR", { maximumFractionDigits: 2 }) + " €";
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

interface Props {
  invoiceId: string;
  societyId: string;
  isDraft: boolean;
  initialLines: Line[];
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
}

export function LinesEditor({
  invoiceId,
  societyId,
  isDraft,
  initialLines,
  totalHT: initHT,
  totalVAT: initVAT,
  totalTTC: initTTC,
}: Props) {
  const router = useRouter();
  const [isEditing, setIsEditing] = useState(false);
  const [lines, setLines] = useState<InvoiceLineDraft[]>(toInvoiceLineDrafts(initialLines));
  const [lineError, setLineError] = useState<InvoiceLineError | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    const parsed = parseInvoiceLines(lines);
    if (!parsed.ok) {
      setLineError(parsed.error);
      toast.error(parsed.error.message);
      return;
    }
    setLineError(null);
    setSaving(true);
    try {
      const result = await updateDraftLines(societyId, invoiceId, parsed.lines);
      if (result.success) {
        toast.success("Lignes mises à jour");
        setIsEditing(false);
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur lors de la sauvegarde");
      }
    } finally {
      setSaving(false);
    }
  }

  function handleCancel() {
    setLines(toInvoiceLineDrafts(initialLines));
    setLineError(null);
    setIsEditing(false);
  }

  // Totaux recalculés pendant l'édition ; en lecture, les props sont toujours
  // fraîches (rendu serveur après router.refresh()).
  const editTotals = computeInvoiceLineTotals(lines);
  const totals = isEditing
    ? { ht: round2(editTotals.ht), vat: round2(editTotals.vat), ttc: round2(editTotals.ttc) }
    : { ht: initHT, vat: initVAT, ttc: initTTC };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>Détail de la facture</CardTitle>
          {isDraft && !isEditing && (
            <Button variant="ghost" size="sm" onClick={() => {
              setLines(toInvoiceLineDrafts(initialLines));
              setLineError(null);
              setIsEditing(true);
            }} className="text-muted-foreground hover:text-foreground gap-1.5">
              <Pencil className="h-3.5 w-3.5" />
              Modifier les lignes
            </Button>
          )}
          {isDraft && isEditing && (
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={handleCancel} disabled={saving}>
                <X className="h-3.5 w-3.5" />
                Annuler
              </Button>
              <Button size="sm" onClick={handleSave} disabled={saving || lines.some((l) => !l.label.trim())}>
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                Enregistrer
              </Button>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {!isEditing ? (
          <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="text-left pb-2">Désignation</th>
                <th className="text-right pb-2">Qté</th>
                <th className="text-right pb-2">PU HT</th>
                <th className="text-right pb-2">TVA %</th>
                <th className="text-right pb-2">Total HT</th>
                <th className="text-right pb-2">Total TTC</th>
              </tr>
            </thead>
            <tbody>
              {initialLines.map((line, i) => (
                <tr key={i} className="border-b last:border-0">
                  <td className="py-2">{line.label}</td>
                  <td className="py-2 text-right">{line.quantity}</td>
                  <td className="py-2 text-right">{fmt(line.unitPrice)}</td>
                  <td className="py-2 text-right">{line.vatRate} %</td>
                  <td className="py-2 text-right">{fmt(line.totalHT)}</td>
                  <td className="py-2 text-right font-medium">{fmt(line.totalTTC)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        ) : (
          <InvoiceLinesEditor
            lines={lines}
            onChange={setLines}
            error={lineError}
            labelPlaceholder="Désignation"
            compact
            disabled={saving}
          />
        )}

        <Separator className="my-4" />

        <div className="space-y-1 text-sm max-w-xs ml-auto">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Total HT</span>
            <span>{fmt(totals.ht)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">TVA</span>
            <span>{fmt(totals.vat)}</span>
          </div>
          <div className="flex justify-between text-base font-semibold border-t pt-1 mt-1">
            <span>Total TTC</span>
            <span>{fmt(totals.ttc)}</span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}