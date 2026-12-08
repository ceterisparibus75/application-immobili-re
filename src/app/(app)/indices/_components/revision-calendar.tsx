import Link from "next/link";
import { CalendarRange, Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { CALENDAR_STATUS_LABELS, type CalendarEventStatus } from "@/lib/indexation-labels";
import type { CalendarEvent, RevisionCalendar } from "@/lib/indexation-tracking";

const STATUS_VARIANT: Record<CalendarEventStatus, "default" | "secondary" | "outline" | "destructive" | "warning"> = {
  PENDING: "warning",
  INDEX_KNOWN: "default",
  INDEX_EXPECTED: "secondary",
  NO_CHANGE: "outline",
  BLOCKED: "destructive",
};

function signedCurrency(n: number | null): string {
  if (n === null) return "—";
  return `${n > 0 ? "+" : ""}${formatCurrency(n)}`;
}

function releaseText(e: CalendarEvent): string | null {
  if (!e.releaseDate) return null;
  const past = e.releaseDate.getTime() <= Date.now();
  if (e.releaseSource === "observed") return `paru le ${formatDate(e.releaseDate)}`;
  return past ? `parution estimée ${formatDate(e.releaseDate)}` : `parution prévue ~${formatDate(e.releaseDate)}`;
}

export function RevisionCalendarCard({ calendar }: { calendar: RevisionCalendar }) {
  const monthsWithEvents = calendar.months.filter((m) => m.events.length > 0);
  const endLabel = new Date(calendar.end.getFullYear(), calendar.end.getMonth() - 1, 1).toLocaleDateString("fr-FR", {
    month: "long",
    year: "numeric",
  });

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <CalendarRange className="h-4 w-4 text-primary" />
              Calendrier prévisionnel des révisions
            </CardTitle>
            <CardDescription>
              Échéances jusqu&apos;à {endLabel} · indice attendu, parution constatée ou estimée, loyer estimé dès que
              l&apos;indice est connu
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-start gap-4">
            <div className="text-right">
              <p className="text-xs text-muted-foreground">Impact annuel connu</p>
              <p
                className={cn(
                  "text-xl font-bold tabular-nums",
                  calendar.annualImpactHT > 0 ? "text-[var(--color-status-positive)]" : "",
                )}
              >
                {signedCurrency(calendar.annualImpactHT)}
              </p>
              <p className="text-[11px] tabular-nums text-muted-foreground">
                {signedCurrency(calendar.windowImpactHT)} sur la période
                {calendar.unknownCount > 0 ? ` · ${calendar.unknownCount} à chiffrer` : ""}
              </p>
            </div>
            <Button variant="outline" size="sm" asChild className="gap-1.5">
              <Link href="/api/indices/calendar.csv" prefetch={false}>
                <Download className="h-3.5 w-3.5" />
                CSV
              </Link>
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Vue d'ensemble des 12 mois */}
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-12">
          {calendar.months.map((m) => (
            <a
              key={m.key}
              href={m.events.length > 0 ? `#revisions-${m.key}` : undefined}
              className={cn(
                "rounded-md border px-2 py-1.5 text-center",
                m.events.length > 0 ? "bg-primary/5 hover:bg-primary/10" : "text-muted-foreground opacity-60",
              )}
            >
              <p className="text-[10px] uppercase tracking-wide">
                {new Date(`${m.key}-01T12:00:00`).toLocaleDateString("fr-FR", { month: "short" })}
              </p>
              <p className="text-sm font-semibold tabular-nums">{m.events.length}</p>
            </a>
          ))}
        </div>

        {monthsWithEvents.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Aucune échéance de révision sur les 12 prochains mois.</p>
        ) : (
          <div className="space-y-3">
            {monthsWithEvents.map((month) => (
              <details key={month.key} id={`revisions-${month.key}`} open className="group rounded-lg border">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
                  <span className="font-medium capitalize">
                    {month.label}{" "}
                    <span className="text-xs font-normal text-muted-foreground">
                      · {month.events.length} échéance{month.events.length > 1 ? "s" : ""}
                    </span>
                  </span>
                  <span className="text-sm tabular-nums text-muted-foreground">{signedCurrency(month.annualImpactHT)}/an</span>
                </summary>

                {/* Tableau ≥ 640px */}
                <div className="hidden overflow-x-auto border-t sm:block">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-xs text-muted-foreground">
                        <th className="px-3 py-2 text-left font-medium">Bail</th>
                        <th className="py-2 text-left font-medium">Échéance</th>
                        <th className="py-2 text-left font-medium">Indice attendu</th>
                        <th className="py-2 text-right font-medium">Loyer HT</th>
                        <th className="py-2 text-right font-medium">Impact annuel</th>
                        <th className="px-3 py-2 text-left font-medium">Statut</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {month.events.map((e, i) => (
                        <tr key={`${e.leaseId}-${i}`} className="align-top">
                          <td className="px-3 py-2">
                            <Link href={`/baux/${e.leaseId}`} className="font-medium hover:underline">
                              {e.tenantName}
                            </Link>
                            <p className="text-xs text-muted-foreground">{e.lotLabel}</p>
                          </td>
                          <td className="py-2 tabular-nums">
                            {formatDate(e.scheduledDate)}
                            {e.overdue && <p className="text-[11px] text-[var(--color-status-negative)]">en retard</p>}
                            {e.effectiveDate.getTime() !== e.scheduledDate.getTime() && (
                              <p className="text-[11px] text-muted-foreground">effet {formatDate(e.effectiveDate)}</p>
                            )}
                          </td>
                          <td className="py-2">
                            {e.indexLabel ?? "—"}
                            {releaseText(e) && <p className="text-[11px] text-muted-foreground">{releaseText(e)}</p>}
                          </td>
                          <td className="py-2 text-right tabular-nums">
                            <p className="text-xs text-muted-foreground">{formatCurrency(e.currentRentHT)}</p>
                            <p className="font-medium">{e.estimatedRentHT !== null ? formatCurrency(e.estimatedRentHT) : "à chiffrer"}</p>
                          </td>
                          <td className="py-2 text-right tabular-nums">{signedCurrency(e.annualImpactHT)}</td>
                          <td className="px-3 py-2">
                            <Badge variant={STATUS_VARIANT[e.status]} className="text-[10px]">
                              {CALENDAR_STATUS_LABELS[e.status]}
                            </Badge>
                            {e.note && <p className="mt-1 max-w-56 text-[11px] text-muted-foreground">{e.note}</p>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Cartes < 640px */}
                <ul className="divide-y border-t sm:hidden">
                  {month.events.map((e, i) => (
                    <li key={`${e.leaseId}-${i}`} className="space-y-1.5 px-3 py-2.5 text-sm">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <Link href={`/baux/${e.leaseId}`} className="font-medium hover:underline">
                            {e.tenantName}
                          </Link>
                          <p className="text-xs text-muted-foreground">{e.lotLabel}</p>
                        </div>
                        <Badge variant={STATUS_VARIANT[e.status]} className="shrink-0 text-[10px]">
                          {CALENDAR_STATUS_LABELS[e.status]}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {formatDate(e.scheduledDate)}
                        {e.overdue ? " (en retard)" : ""} · {e.indexLabel ?? "—"}
                        {releaseText(e) ? ` · ${releaseText(e)}` : ""}
                      </p>
                      <p className="tabular-nums">
                        {formatCurrency(e.currentRentHT)} → {e.estimatedRentHT !== null ? formatCurrency(e.estimatedRentHT) : "à chiffrer"}
                        <span className="ml-2 text-xs text-muted-foreground">{signedCurrency(e.annualImpactHT)}/an</span>
                      </p>
                      {e.note && <p className="text-[11px] text-muted-foreground">{e.note}</p>}
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </div>
        )}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Calcul identique à la préparation des révisions (même service). Impact annuel = (loyer estimé − loyer actuel) ×
          nombre d&apos;échéances de loyer par an ; impact sur la période = part restant à courir jusqu&apos;à {endLabel}.
          Les échéances déjà dues et non traitées sont rattachées au mois en cours.
        </p>
      </CardContent>
    </Card>
  );
}
