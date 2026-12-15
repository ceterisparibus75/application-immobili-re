import Link from "next/link";
import type { LeaseTimelineItem } from "@/actions/analytics";

function DaysBadge({ days }: { days: number }) {
  if (days <= 0) return <span className="inline-flex text-[10px] font-semibold px-2 py-0.5 rounded-full bg-danger-soft text-danger">Expiré</span>;
  if (days <= 30) return <span className="inline-flex text-[10px] font-semibold px-2 py-0.5 rounded-full bg-danger-soft text-danger">J-{days}</span>;
  if (days <= 90) return <span className="inline-flex text-[10px] font-semibold px-2 py-0.5 rounded-full bg-warning-soft text-warning">J-{days}</span>;
  return <span className="inline-flex text-[10px] font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary">J-{days}</span>;
}

export function LeaseTimeline({ data }: { data: LeaseTimelineItem[] }) {
  if (data.length === 0) {
    return (
      <div className="flex items-center justify-center h-[200px] text-sm text-muted-foreground">
        Aucun bail actif
      </div>
    );
  }

  return (
    <div className="space-y-3 overflow-y-auto max-h-[260px] pr-1">
      {data.map((lease) => (
        <Link
          key={lease.id}
          href={`/baux/${lease.id}`}
          className="block group"
        >
          <div className="flex items-center justify-between mb-1">
            <div className="min-w-0">
              <p className="text-sm font-medium truncate text-foreground group-hover:text-primary transition-colors">
                {lease.tenantName}
              </p>
              <p className="text-xs text-muted-foreground truncate">{lease.lotRef}</p>
            </div>
            <DaysBadge days={lease.daysRemaining} />
          </div>
          {/* Barre de progression du bail */}
          <div className="relative h-1.5 bg-muted rounded-full overflow-hidden">
            <div
              className="absolute left-0 top-0 h-full rounded-full transition-all"
              style={{
                width: `${lease.progressPct}%`,
                background:
                  lease.daysRemaining <= 30
                    ? "var(--color-danger)"
                    : lease.daysRemaining <= 90
                    ? "var(--color-warning)"
                    : "linear-gradient(90deg, var(--color-chart-1), var(--color-chart-2))",
              }}
            />
          </div>
          <div className="flex justify-between mt-0.5">
            <span className="text-xs text-muted-foreground">{lease.startDate}</span>
            <span className="text-xs text-muted-foreground">{lease.endDate}</span>
          </div>
        </Link>
      ))}
    </div>
  );
}
