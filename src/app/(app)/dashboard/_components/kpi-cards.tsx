import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Calendar,
  Home,
  TrendingUp,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { valuationScopeLabel, type ValuationCoverage } from "@/lib/building-market-value";

function fmt(n: number) {
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  }).format(n);
}

/**
 * Accent d'une carte (bordure gauche, pastille et icône) : couleur de marque pour un indicateur
 * sans jugement, ton sémantique quand la valeur porte un sens (classes de jetons, aucun style inline).
 */
type KpiAccent = "brand-cyan" | "brand-blue" | "success" | "warning" | "danger";

const ACCENT_BORDER: Record<KpiAccent, string> = {
  "brand-cyan": "border-l-brand-cyan",
  "brand-blue": "border-l-brand-blue",
  success: "border-l-success",
  warning: "border-l-warning",
  danger: "border-l-danger",
};

const ACCENT_ICON: Record<KpiAccent, string> = {
  "brand-cyan": "bg-brand-cyan/12 text-brand-cyan",
  "brand-blue": "bg-brand-light text-brand-blue",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
};

const PILL = "inline-flex items-center gap-1 text-xs font-semibold px-1.5 py-0.5 rounded-full";

type KpiCardProps = {
  href: string;
  label: string;
  value: string;
  icon: React.ReactNode;
  /** Couleur de la pastille de l'icône. */
  iconAccent: KpiAccent;
  /** Couleur de la bordure gauche (par défaut celle de l'icône). */
  borderAccent?: KpiAccent;
  sub: React.ReactNode;
  trend?: number;
};

function KpiCard({ href, label, value, icon, iconAccent, borderAccent = iconAccent, sub, trend }: KpiCardProps) {
  return (
    <Link href={href} className="block group">
      <div
        className={`bg-card rounded-xl p-5 shadow-brand hover:shadow-brand-lg transition-shadow border-l-4 ${ACCENT_BORDER[borderAccent]}`}
      >
        <div className="flex items-start gap-3">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${ACCENT_ICON[iconAccent]}`}
          >
            {icon}
          </div>
          <div className="flex-1 min-w-0 pr-2">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-[0.09em]">
              {label}
            </p>
            <p className="text-[26px] font-bold tabular-nums text-brand-deep leading-tight mt-0.5">
              {value}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              {trend !== undefined &&
                (trend >= 0 ? (
                  <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-success bg-success-soft px-1.5 py-0.5 rounded-full">
                    <ArrowUp className="h-3 w-3" />+{trend}%
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-danger bg-danger-soft px-1.5 py-0.5 rounded-full">
                    <ArrowDown className="h-3 w-3" />
                    {trend}%
                  </span>
                ))}
              {sub}
            </div>
          </div>
          <ArrowRight className="h-4 w-4 text-muted-foreground/25 group-hover:text-muted-foreground/60 group-hover:translate-x-0.5 transition-all mt-1 shrink-0" />
        </div>
      </div>
    </Link>
  );
}

type KpiData = {
  currentMonthRevenue: number;
  revenueChange: number;
  occupancyRate: number;
  vacantLots: number;
  occupiedLots: number;
  totalOverdueAmount: number;
  unpaidInvoiceCount: number;
  grossYield: number | null;
  /** Périmètre de la valorisation (A348) : immeubles valorisés sur le total. */
  valuationCoverage?: ValuationCoverage;
  availableCash: number;
  expiringLeaseCount: number;
};

export function KpiCards({ kpis }: { kpis: KpiData }) {
  const hasOverdue = kpis.totalOverdueAmount > 0;
  const occupancyOk = kpis.occupancyRate >= 80;
  const totalLots = kpis.occupiedLots + kpis.vacantLots;
  const yieldScope = kpis.grossYield !== null ? valuationScopeLabel(kpis.valuationCoverage) : null;

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      {/* Revenus du mois */}
      <KpiCard
        href="/facturation"
        label="Revenus du mois"
        value={fmt(kpis.currentMonthRevenue)}
        icon={<TrendingUp className="h-5 w-5" aria-hidden="true" />}
        iconAccent="brand-cyan"
        trend={kpis.revenueChange}
        sub={<span className="text-xs text-muted-foreground">vs mois dernier</span>}
      />

      {/* Occupation */}
      <KpiCard
        href="/patrimoine"
        label="Occupation"
        value={`${kpis.occupancyRate}\u00a0%`}
        icon={<Home className="h-5 w-5" aria-hidden="true" />}
        iconAccent={occupancyOk ? "success" : "warning"}
        sub={
          <span className="text-xs text-muted-foreground">
            {kpis.vacantLots > 0
              ? `${kpis.vacantLots} lot${kpis.vacantLots > 1 ? "s" : ""} vacant${kpis.vacantLots > 1 ? "s" : ""} / ${totalLots}`
              : `${totalLots} lot${totalLots > 1 ? "s" : ""} — complet`}
          </span>
        }
      />

      {/* Impayés */}
      <KpiCard
        href="/facturation"
        label="Impayés"
        value={fmt(kpis.totalOverdueAmount)}
        icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
        iconAccent={hasOverdue ? "danger" : "success"}
        sub={
          kpis.unpaidInvoiceCount > 0 ? (
            <span className={`${PILL} bg-danger-soft text-danger`}>
              {kpis.unpaidInvoiceCount} facture{kpis.unpaidInvoiceCount > 1 ? "s" : ""}
            </span>
          ) : (
            <span className={`${PILL} bg-success-soft text-success`}>
              Aucun impayé
            </span>
          )
        }
      />

      {/* Rendement / Trésorerie */}
      <KpiCard
        href={kpis.grossYield !== null ? "/patrimoine/evaluations" : "/banque"}
        label={kpis.grossYield !== null ? "Rendement brut" : "Trésorerie"}
        value={
          kpis.grossYield !== null
            ? `${kpis.grossYield.toFixed(1)}\u00a0%`
            : fmt(kpis.availableCash)
        }
        icon={<Wallet className="h-5 w-5" aria-hidden="true" />}
        iconAccent="brand-blue"
        borderAccent={kpis.expiringLeaseCount > 0 ? "warning" : "brand-blue"}
        sub={
          <>
            {yieldScope && (
              <span className="block text-xs text-muted-foreground" title="Revenus et valeurs des seuls immeubles valorisés">
                {yieldScope}
              </span>
            )}
            {kpis.expiringLeaseCount > 0 ? (
              <span className={`${PILL} bg-warning-soft text-warning`}>
                <Calendar className="h-3 w-3" />
                {kpis.expiringLeaseCount}{" "}
                {kpis.expiringLeaseCount > 1 ? "baux expirent" : "bail expire"} bientôt
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">aucun bail expirant</span>
            )}
          </>
        }
      />
    </div>
  );
}
