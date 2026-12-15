"use client";

import { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { parseNumberInput } from "@/lib/number-input";

/**
 * Éditeur unique des lignes de facture (facture ponctuelle, modification d'un
 * brouillon, édition des lignes depuis la fiche). Les quantités et prix restent
 * des chaînes pendant la frappe (vide possible, virgule acceptée) et ne sont
 * convertis qu'à l'envoi par `parseInvoiceLines`.
 */

export const INVOICE_VAT_RATES = [
  { value: "0", label: "0 % (exonéré)" },
  { value: "2.1", label: "2,1 %" },
  { value: "5.5", label: "5,5 %" },
  { value: "8.5", label: "8,5 % (DOM-TOM)" },
  { value: "10", label: "10 %" },
  { value: "20", label: "20 %" },
];

/** Ligne envoyée au serveur (forme inchangée). */
export type InvoiceLineData = {
  label: string;
  quantity: number;
  unitPrice: number;
  vatRate: number;
};

/** Ligne en cours de saisie. */
export type InvoiceLineDraft = {
  label: string;
  quantity: string;
  unitPrice: string;
  vatRate: string;
};

export type InvoiceLineField = keyof InvoiceLineDraft;

export type InvoiceLineError = { index: number; field: InvoiceLineField; message: string };

export function emptyInvoiceLine(): InvoiceLineDraft {
  return { label: "", quantity: "1", unitPrice: "0", vatRate: "20" };
}

export function toInvoiceLineDrafts(lines: InvoiceLineData[]): InvoiceLineDraft[] {
  return lines.map((l) => ({
    label: l.label,
    quantity: String(l.quantity),
    unitPrice: String(l.unitPrice),
    vatRate: String(l.vatRate),
  }));
}

/** Contrôle et convertit les lignes à l'envoi ; renvoie la première erreur sinon. */
export function parseInvoiceLines(
  drafts: InvoiceLineDraft[]
): { ok: true; lines: InvoiceLineData[] } | { ok: false; error: InvoiceLineError } {
  const lines: InvoiceLineData[] = [];
  for (const [index, d] of drafts.entries()) {
    const n = index + 1;
    if (!d.label.trim()) {
      return { ok: false, error: { index, field: "label", message: `Ligne ${n} : la désignation est obligatoire.` } };
    }
    const quantity = parseNumberInput(d.quantity);
    if (quantity === null || Number.isNaN(quantity) || quantity < 0) {
      return { ok: false, error: { index, field: "quantity", message: `Ligne ${n} : saisissez une quantité positive (ex. 1 ou 0,5).` } };
    }
    const unitPrice = parseNumberInput(d.unitPrice);
    if (unitPrice === null || Number.isNaN(unitPrice)) {
      return { ok: false, error: { index, field: "unitPrice", message: `Ligne ${n} : saisissez un prix unitaire (ex. 850 ou 850,50).` } };
    }
    const vatRate = parseNumberInput(d.vatRate);
    if (vatRate === null || Number.isNaN(vatRate)) {
      return { ok: false, error: { index, field: "vatRate", message: `Ligne ${n} : choisissez un taux de TVA.` } };
    }
    lines.push({ label: d.label, quantity, unitPrice, vatRate });
  }
  return { ok: true, lines };
}

/** Totaux affichés pendant la saisie (une saisie invalide compte pour 0). */
export function computeInvoiceLineTotals(drafts: InvoiceLineDraft[]): { ht: number; vat: number; ttc: number } {
  return drafts.reduce(
    (acc, d) => {
      const q = parseNumberInput(d.quantity);
      const p = parseNumberInput(d.unitPrice);
      const r = parseNumberInput(d.vatRate);
      const ht = (q !== null && !Number.isNaN(q) ? q : 0) * (p !== null && !Number.isNaN(p) ? p : 0);
      const vat = ht * ((r !== null && !Number.isNaN(r) ? r : 0) / 100);
      return { ht: acc.ht + ht, vat: acc.vat + vat, ttc: acc.ttc + ht + vat };
    },
    { ht: 0, vat: 0, ttc: 0 }
  );
}

interface InvoiceLinesEditorProps {
  lines: InvoiceLineDraft[];
  onChange: (lines: InvoiceLineDraft[]) => void;
  /** Erreur à signaler sur un champ (aria-invalid). */
  error?: InvoiceLineError | null;
  labelPlaceholder?: string;
  /** Champs plus bas (h-8), pour l'édition dans la fiche facture. */
  compact?: boolean;
  disabled?: boolean;
}

export function InvoiceLinesEditor({
  lines,
  onChange,
  error,
  labelPlaceholder = "Ex : Loyer HT — janvier 2025",
  compact = false,
  disabled = false,
}: InvoiceLinesEditorProps) {
  const prefix = useId();
  const fieldClass = compact ? "h-8 text-sm" : undefined;

  function update(index: number, field: InvoiceLineField, value: string) {
    onChange(lines.map((l, i) => (i === index ? { ...l, [field]: value } : l)));
  }

  function remove(index: number) {
    if (lines.length === 1) return;
    onChange(lines.filter((_, i) => i !== index));
  }

  function isInvalid(index: number, field: InvoiceLineField): true | undefined {
    return error && error.index === index && error.field === field ? true : undefined;
  }

  return (
    <div className="space-y-3">
      {/* En-têtes de colonnes (écran large) : les champs gardent leur libellé pour les lecteurs d'écran. */}
      <div aria-hidden="true" className="hidden md:grid md:grid-cols-12 md:gap-2 text-xs text-muted-foreground">
        <div className="col-span-5">Désignation</div>
        <div className="col-span-2 text-right">Qté</div>
        <div className="col-span-2 text-right">PU HT (€)</div>
        <div className="col-span-2">TVA</div>
        <div className="col-span-1" />
      </div>

      {lines.map((line, index) => {
        const id = (field: InvoiceLineField) => `${prefix}-ligne-${index}-${field}`;
        const n = index + 1;
        return (
          <div
            key={index}
            role="group"
            aria-label={`Ligne ${n}`}
            className="grid grid-cols-6 gap-2 rounded-md border p-3 md:grid-cols-12 md:items-center md:rounded-none md:border-0 md:p-0"
          >
            <div className="col-span-6 space-y-1 md:col-span-5 md:space-y-0">
              <Label htmlFor={id("label")} className="text-xs md:sr-only">
                Désignation (ligne {n})
              </Label>
              <Input
                id={id("label")}
                value={line.label}
                onChange={(e) => update(index, "label", e.target.value)}
                placeholder={labelPlaceholder}
                className={fieldClass}
                aria-invalid={isInvalid(index, "label")}
                disabled={disabled}
                required
              />
            </div>
            <div className="col-span-2 space-y-1 md:space-y-0">
              <Label htmlFor={id("quantity")} className="text-xs md:sr-only">
                Quantité (ligne {n})
              </Label>
              <Input
                id={id("quantity")}
                type="text"
                inputMode="decimal"
                value={line.quantity}
                onChange={(e) => update(index, "quantity", e.target.value)}
                className={cn("text-right", fieldClass)}
                aria-invalid={isInvalid(index, "quantity")}
                disabled={disabled}
              />
            </div>
            <div className="col-span-2 space-y-1 md:space-y-0">
              <Label htmlFor={id("unitPrice")} className="text-xs md:sr-only">
                Prix unitaire HT en euros (ligne {n})
              </Label>
              <Input
                id={id("unitPrice")}
                type="text"
                inputMode="decimal"
                value={line.unitPrice}
                onChange={(e) => update(index, "unitPrice", e.target.value)}
                className={cn("text-right", fieldClass)}
                aria-invalid={isInvalid(index, "unitPrice")}
                disabled={disabled}
              />
            </div>
            <div className="col-span-2 space-y-1 md:space-y-0">
              <Label htmlFor={id("vatRate")} className="text-xs md:sr-only">
                Taux de TVA (ligne {n})
              </Label>
              <NativeSelect
                id={id("vatRate")}
                options={INVOICE_VAT_RATES}
                value={line.vatRate}
                onChange={(e) => update(index, "vatRate", e.target.value)}
                className={fieldClass}
                aria-invalid={isInvalid(index, "vatRate")}
                disabled={disabled}
              />
            </div>
            <div className="col-span-6 flex justify-end md:col-span-1 md:justify-center">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => remove(index)}
                disabled={disabled || lines.length === 1}
                aria-label="Supprimer la ligne"
                title="Supprimer la ligne"
              >
                <Trash2 className="h-4 w-4 text-muted-foreground" />
              </Button>
            </div>
          </div>
        );
      })}

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => onChange([...lines, emptyInvoiceLine()])}
        disabled={disabled}
      >
        <Plus className="h-4 w-4" />
        Ajouter une ligne
      </Button>
    </div>
  );
}
