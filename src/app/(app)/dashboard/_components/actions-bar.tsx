import Link from "next/link";
import { AlertCircle, CheckCircle2, Receipt, TrendingUp } from "lucide-react";

type ActionsBarProps = {
  pendingRevisionCount: number;
  invoicesToIssueCount: number;
  unpaidInvoiceCount: number;
};

type Action = {
  href: string;
  icon: React.ReactNode;
  label: string;
  /** Classes de jetons : texte, fond doux, bordure. */
  className: string;
};

export function ActionsBar({
  pendingRevisionCount,
  invoicesToIssueCount,
  unpaidInvoiceCount,
}: ActionsBarProps) {
  const actions: Action[] = [
    ...(unpaidInvoiceCount > 0
      ? [
          {
            href: "/relances",
            icon: <AlertCircle className="h-3.5 w-3.5 shrink-0" />,
            label: `${unpaidInvoiceCount} facture${unpaidInvoiceCount > 1 ? "s" : ""} impayée${unpaidInvoiceCount > 1 ? "s" : ""}`,
            className: "text-danger bg-danger-soft border-danger/30",
          },
        ]
      : []),
    ...(pendingRevisionCount > 0
      ? [
          {
            href: "/baux/revisions",
            icon: <TrendingUp className="h-3.5 w-3.5 shrink-0" />,
            label: `${pendingRevisionCount} révision${pendingRevisionCount > 1 ? "s" : ""} à traiter`,
            className: "text-warning bg-warning-soft border-warning/30",
          },
        ]
      : []),
    ...(invoicesToIssueCount > 0
      ? [
          {
            href: "/facturation/generer",
            icon: <Receipt className="h-3.5 w-3.5 shrink-0" />,
            label: `${invoicesToIssueCount} appel${invoicesToIssueCount > 1 ? "s" : ""} de loyer à générer`,
            className: "text-brand-blue bg-brand-light border-brand-blue/25",
          },
        ]
      : []),
  ];

  if (actions.length === 0) {
    return (
      <div className="flex items-center gap-2 py-0.5">
        <CheckCircle2
          className="h-4 w-4 shrink-0 text-success"
        />
        <span
          className="text-sm font-medium text-success"
        >
          Tout est à jour — aucune action requise
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-muted-foreground uppercase tracking-[0.09em]">
        Actions
      </span>
      {actions.map((action, i) => (
        <Link
          key={i}
          href={action.href}
          className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border transition-colors hover:opacity-80 ${action.className}`}
        >
          {action.icon}
          {action.label}
        </Link>
      ))}
    </div>
  );
}
