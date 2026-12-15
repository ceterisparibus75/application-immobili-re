"use client";

import { useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createInvoice } from "@/actions/invoice";
import { getTenantById } from "@/actions/tenant-queries";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ArrowLeft, Loader2 } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { useSociety } from "@/providers/society-provider";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import {
  InvoiceLinesEditor,
  computeInvoiceLineTotals,
  emptyInvoiceLine,
  parseInvoiceLines,
  type InvoiceLineDraft,
  type InvoiceLineError,
} from "../_components/invoice-lines-editor";

// ── Types ──────────────────────────────────────────────────────────────────

type TenantOption = {
  id: string;
  entityType: string;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email: string;
};

type LeaseOption = {
  id: string;
  status: string;
  startDate: string;
  lotNumber: string;
  buildingName: string;
};

// ── Constantes ────────────────────────────────────────────────────────────

const INVOICE_TYPES = [
  { value: "REGULARISATION_CHARGES", label: "Régularisation de charges" },
  { value: "DEPOT_DE_GARANTIE", label: "Dépôt de garantie" },
  { value: "REFACTURATION", label: "Refacturation" },
  { value: "AVOIR", label: "Avoir" },
];

// ── Helpers ───────────────────────────────────────────────────────────────

function tenantLabel(t: { entityType: string; companyName?: string | null; firstName?: string | null; lastName?: string | null; email?: string }) {
  return t.entityType === "PERSONNE_MORALE"
    ? (t.companyName ?? t.email ?? "—")
    : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || (t.email ?? "—");
}

/** Date au format YYYY-MM-DD (compatible <input type="date">), fuseau local. */
function toDateInputValue(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const TODAY_INPUT = toDateInputValue(new Date());
const DEFAULT_DUE_INPUT = toDateInputValue(
  new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
);

// ── Composant ─────────────────────────────────────────────────────────────

export default function NouvelleFacturePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { activeSociety } = useSociety();
  const initialTenantId = searchParams.get("tenantId") ?? "";

  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState(initialTenantId);
  const [leases, setLeases] = useState<LeaseOption[]>([]);
  const [selectedLeaseId, setSelectedLeaseId] = useState("");
  const [lines, setLines] = useState<InvoiceLineDraft[]>([emptyInvoiceLine()]);
  const [lineError, setLineError] = useState<InvoiceLineError | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState("");
  const errorRef = useScrollToError(error);

  // Chargement des locataires actifs
  useEffect(() => {
    if (!activeSociety) return;
    void fetch("/api/tenants/active")
      .then((r) => r.ok ? r.json() : { data: [] })
      .then((j: { data: TenantOption[] }) => setTenants(j.data));
  }, [activeSociety]);

  // Chargement des baux du locataire sélectionné
  useEffect(() => {
    async function loadLeases() {
      if (!activeSociety || !selectedTenantId) {
        setLeases([]);
        setSelectedLeaseId("");
        return;
      }
      const tenant = await getTenantById(activeSociety.id, selectedTenantId);
      if (!tenant) { setLeases([]); setSelectedLeaseId(""); return; }
      const opts: LeaseOption[] = (tenant.leases ?? []).map((l) => ({
        id: l.id,
        status: l.status,
        startDate: new Date(l.startDate).toLocaleDateString("fr-FR", { month: "short", year: "numeric" }),
        lotNumber: l.lot.number,
        buildingName: l.lot.building.name,
      }));
      setLeases(opts);
      setSelectedLeaseId(opts.length === 1 ? opts[0].id : "");
    }
    void loadLeases();
  }, [activeSociety, selectedTenantId]);

  const totals = computeInvoiceLineTotals(lines);

  async function handleManualSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeSociety) {
      setError("Aucune société sélectionnée");
      return;
    }
    const parsed = parseInvoiceLines(lines);
    if (!parsed.ok) {
      setLineError(parsed.error);
      setError(parsed.error.message);
      return;
    }
    setLineError(null);
    setError("");
    setIsCreating(true);

    const formData = new FormData(e.currentTarget);
    const data = Object.fromEntries(formData.entries()) as Record<string, string>;

    // Garde-fou : la date d'échéance ne peut pas être antérieure à aujourd'hui
    // (la date d'émission est fixée côté serveur à new Date(), donc = aujourd'hui).
    if (data.dueDate && data.dueDate < TODAY_INPUT) {
      setError("La date d'échéance ne peut pas être antérieure à la date d'émission (aujourd'hui).");
      setIsCreating(false);
      return;
    }

    const result = await createInvoice(activeSociety.id, {
      tenantId: data.tenantId!,
      leaseId: data.leaseId || null,
      invoiceType: data.invoiceType as "REGULARISATION_CHARGES" | "REFACTURATION" | "AVOIR" | "DEPOT_DE_GARANTIE",
      dueDate: data.dueDate!,
      periodStart: data.periodStart || null,
      periodEnd: data.periodEnd || null,
      lines: parsed.lines,
    });

    setIsCreating(false);

    if (result.success && result.data) {
      toast.success("Facture créée");
      router.push(`/facturation/${result.data.id}`);
    } else {
      setError(result.error ?? "Erreur inconnue");
    }
  }

  return (
    <div className="space-y-6 max-w-3xl">
      {/* En-tête */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/facturation" aria-label="Retour à la facturation">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Facture ponctuelle</h1>
          <p className="text-muted-foreground">
            Saisir une facture exceptionnelle hors génération de loyers.
          </p>
        </div>
      </div>

      <form onSubmit={handleManualSubmit} className="space-y-6">
          {error && (
            <div ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
              {error}
            </div>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Informations générales</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="tenantId">Locataire *</Label>
                  <select
                    id="tenantId"
                    name="tenantId"
                    value={selectedTenantId}
                    onChange={(event) => setSelectedTenantId(event.target.value)}
                    required
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">Sélectionner un locataire...</option>
                    {tenants.map((t) => (
                      <option key={t.id} value={t.id}>
                        {tenantLabel(t)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="invoiceType">Type de facture *</Label>
                  <NativeSelect
                    id="invoiceType"
                    name="invoiceType"
                    options={INVOICE_TYPES}
                    defaultValue="REFACTURATION"
                    required
                  />
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="dueDate">Date d&apos;échéance *</Label>
                  <Input
                    id="dueDate"
                    name="dueDate"
                    type="date"
                    defaultValue={DEFAULT_DUE_INPUT}
                    min={TODAY_INPUT}
                    required
                  />
                  <p className="text-xs text-muted-foreground">
                    Par défaut : aujourd&apos;hui + 30 jours. Ne peut pas être antérieure à l&apos;émission.
                  </p>
                </div>
                {leases.length > 0 && (
                  <div className="space-y-2">
                    <Label htmlFor="leaseId">Bail rattaché</Label>
                    <select
                      id="leaseId"
                      name="leaseId"
                      value={selectedLeaseId}
                      onChange={(e) => setSelectedLeaseId(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <option value="">Aucun bail (facture sans bail)</option>
                      {leases.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.status === "EN_COURS" ? "\u2713 " : "Ancien \u00B7 "}Lot {l.lotNumber} — {l.buildingName} · depuis {l.startDate}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="periodStart">Début de période</Label>
                  <Input id="periodStart" name="periodStart" type="date" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="periodEnd">Fin de période</Label>
                  <Input id="periodEnd" name="periodEnd" type="date" />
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
              <InvoiceLinesEditor
                lines={lines}
                onChange={setLines}
                error={lineError}
                labelPlaceholder="Ex : Loyer HT janvier 2025"
              />

              <div className="border-t pt-4 space-y-1 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Total HT</span>
                  <span className="font-medium">
                    {totals.ht.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">TVA</span>
                  <span className="font-medium">
                    {totals.vat.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €
                  </span>
                </div>
                <div className="flex justify-between text-base font-semibold">
                  <span>Total TTC</span>
                  <span>
                    {totals.ttc.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="flex justify-end gap-3">
            <Button variant="outline" asChild>
              <Link href="/facturation">Annuler</Link>
            </Button>
            <Button type="submit" disabled={isCreating}>
              {isCreating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Création...
                </>
              ) : (
                "Créer la facture"
              )}
            </Button>
          </div>
      </form>
    </div>
  );
}
