"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle } from "lucide-react";

// ─── Types (miroir du overdueData du serveur) ─────────────────────────────────

type OverdueInvoice = {
  id: string;
  invoiceNumber: string | null;
  totalTTC: number;
  dueDate: string;
  status: string;
  paid: number;
  tenantName: string;
  tenantEmail: string | null;
};

// ─── Constantes ───────────────────────────────────────────────────────────────

// Classes de jetons par colonne : `text` (texte), `bg` (fond d'en-tête et de total),
// `count` (pastille du nombre), `badge` (texte et bordure du badge J+n).
const COLUMNS: { key: string; label: string; min: number; max: number; text: string; bg: string; count: string; badge: string }[] = [
  // Gradation attention → danger par jetons sémantiques (lisibles en clair et en sombre).
  { key: "0-30", label: "0 – 30 jours", min: 0, max: 30, text: "text-warning", bg: "bg-warning-soft", count: "bg-warning text-warning-foreground", badge: "text-warning border-warning" },
  { key: "31-60", label: "31 – 60 jours", min: 31, max: 60, text: "text-warning", bg: "bg-[color-mix(in_oklab,var(--color-warning-soft)_70%,var(--color-warning-border))]", count: "bg-warning text-warning-foreground", badge: "text-warning border-warning" },
  { key: "61-90", label: "61 – 90 jours", min: 61, max: 90, text: "text-danger", bg: "bg-danger-soft", count: "bg-danger text-danger-foreground", badge: "text-danger border-danger" },
  { key: "90+", label: "90 jours +", min: 91, max: Infinity, text: "text-danger", bg: "bg-[color-mix(in_oklab,var(--color-danger-soft)_70%,var(--color-danger-border))]", count: "bg-danger text-danger-foreground", badge: "text-danger border-danger" },
];

function fmt(v: number) {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(v);
}

function daysOverdue(dueDateStr: string): number {
  return Math.floor((Date.now() - new Date(dueDateStr).getTime()) / 86400000);
}

// ─── Composant ────────────────────────────────────────────────────────────────

export function RelancesKanban({ overdueInvoices }: { overdueInvoices: OverdueInvoice[] }) {
  const columns = COLUMNS.map((col) => ({
    ...col,
    invoices: overdueInvoices.filter((inv) => {
      const days = daysOverdue(inv.dueDate);
      return days >= col.min && days <= col.max;
    }),
  }));

  const total = overdueInvoices.reduce((s, inv) => s + (inv.totalTTC - inv.paid), 0);

  return (
    <div className="space-y-3">
      {/* Récap total */}
      {total > 0 && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <AlertTriangle className="h-4 w-4 text-danger" />
          <span>
            <span className="font-semibold text-danger">{fmt(total)}</span>{" "}
            au total sur {overdueInvoices.length} facture{overdueInvoices.length > 1 ? "s" : ""}
          </span>
        </div>
      )}

      {/* Colonnes Kanban */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {columns.map((col) => (
          <div key={col.key} className="rounded-xl border bg-card overflow-hidden">
            {/* En-tête colonne */}
            <div
              className={`px-3 py-2.5 flex items-center justify-between ${col.bg}`}
            >
              <span className={`text-xs font-semibold ${col.text}`}>
                {col.label}
              </span>
              <span
                className={`text-xs font-bold px-1.5 py-0.5 rounded-full ${col.count}`}
              >
                {col.invoices.length}
              </span>
            </div>

            {/* Cartes */}
            <div className="divide-y">
              {col.invoices.length === 0 ? (
                <p className="px-3 py-6 text-xs text-muted-foreground text-center">
                  Aucune facture
                </p>
              ) : (
                col.invoices.map((inv) => {
                  const remaining = inv.totalTTC - inv.paid;
                  const days = daysOverdue(inv.dueDate);
                  return (
                    <Link
                      key={inv.id}
                      href={`/facturation/${inv.id}`}
                      className="block px-3 py-3 hover:bg-muted transition-colors"
                    >
                      <div className="flex items-start justify-between gap-2 mb-1">
                        <p className="text-sm font-medium truncate">{inv.tenantName}</p>
                        <Badge
                          variant="outline"
                          className={`text-xs shrink-0 font-semibold ${col.badge}`}
                        >
                          J+{days}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground truncate mb-1.5">
                        {inv.invoiceNumber ?? "—"}
                      </p>
                      <p className={`text-sm font-semibold tabular-nums ${col.text}`}>
                        {fmt(remaining)}
                      </p>
                      {inv.paid > 0 && (
                        <p className="text-xs text-muted-foreground tabular-nums">
                          Payé : {fmt(inv.paid)} / {fmt(inv.totalTTC)}
                        </p>
                      )}
                    </Link>
                  );
                })
              )}
            </div>

            {/* Total colonne */}
            {col.invoices.length > 0 && (
              <div
                className={`px-3 py-2 border-t ${col.bg}`}
              >
                <p className={`text-xs font-semibold tabular-nums ${col.text}`}>
                  Total :{" "}
                  {fmt(col.invoices.reduce((s, inv) => s + (inv.totalTTC - inv.paid), 0))}
                </p>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
