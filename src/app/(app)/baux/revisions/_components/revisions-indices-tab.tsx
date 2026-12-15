import { Calendar, TrendingUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/utils";
import { getEstimatedReleaseDate } from "@/lib/insee-release";
import type { IndexationRow } from "@/lib/indexation-dashboard";

/**
 * Onglet « Indices INSEE » de l'écran Révisions (/baux/revisions?onglet=indices) :
 * dernière valeur, évolutions, prochaine parution et historique de chaque
 * indice utilisé par les baux (ex-page /indices, fusionnée le 15/12/2026).
 */
const INDEX_INFO: Record<string, { name: string; color: string }> = {
  IRL: { name: "Indice de Référence des Loyers", color: "text-blue-600" },
  ILC: { name: "Indice des Loyers Commerciaux", color: "text-emerald-600" },
  ILAT: { name: "Indice des Loyers des Activités Tertiaires", color: "text-violet-600" },
  ICC: { name: "Indice du Coût de la Construction", color: "text-amber-600" },
};

export type IndexHistoryRow = { quarter: number; year: number; value: number; releasedAt: Date | null };

function evolution(current: IndexHistoryRow, previous: IndexHistoryRow | undefined): number | null {
  return previous ? ((current.value - previous.value) / previous.value) * 100 : null;
}

function EvolutionText({ value, suffix }: { value: number | null; suffix: string }) {
  if (value === null) return null;
  return (
    <span className={value >= 0 ? "text-[var(--color-status-positive)]" : "text-[var(--color-status-negative)]"}>
      {value >= 0 ? "+" : ""}
      {value.toFixed(2)} %{suffix}
    </span>
  );
}

export function RevisionsIndicesTab({
  rows,
  usedIndexTypes,
  historyByType,
  now,
}: {
  rows: IndexationRow[];
  usedIndexTypes: string[];
  historyByType: Map<string, IndexHistoryRow[]>;
  now: Date;
}) {
  if (usedIndexTypes.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <TrendingUp className="mx-auto mb-3 h-10 w-10 text-muted-foreground/30" />
          <p className="text-sm font-medium">Aucun indice suivi</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Les indices INSEE (IRL, ILC, ILAT, ICC) apparaissent ici dès qu&apos;un bail en cours y est indexé.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
        {/* Indices INSEE */}
        {usedIndexTypes.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {usedIndexTypes.map((type) => {
              const info = INDEX_INFO[type];
              const history = historyByType.get(type) ?? [];
              const latest = history[0];
              const leaseCount = rows.filter((r) => r.indexType === type).length;
              const nextQuarter = latest ? (latest.quarter === 4 ? 1 : latest.quarter + 1) : null;
              const nextYear = latest ? (latest.quarter === 4 ? latest.year + 1 : latest.year) : null;
              const nextRelease = nextQuarter && nextYear ? getEstimatedReleaseDate(type, nextYear, nextQuarter) : null;
              return (
                <Card key={type}>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between">
                      <CardTitle className="flex items-center gap-2 text-base">
                        <TrendingUp className={`h-4 w-4 ${info?.color ?? "text-primary"}`} />
                        {type}
                      </CardTitle>
                      <Badge variant="secondary" className="text-[10px]">
                        {leaseCount > 1 ? `${leaseCount} baux` : "1 bail"}
                      </Badge>
                    </div>
                    <CardDescription className="text-xs">{info?.name ?? type}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {latest ? (
                      <>
                        <div>
                          <p className="text-2xl font-bold tabular-nums">{latest.value.toFixed(2)}</p>
                          <p className="text-xs text-muted-foreground">
                            T{latest.quarter} {latest.year}
                            {latest.releasedAt ? ` · paru le ${formatDate(latest.releasedAt)}` : ""}
                          </p>
                        </div>
                        <div className="space-y-0.5 text-xs">
                          <p className="font-semibold">
                            <EvolutionText value={evolution(latest, history[4])} suffix=" sur un an" />
                          </p>
                          <p className="text-[11px]">
                            <EvolutionText value={evolution(latest, history[1])} suffix=" sur un trimestre" />
                          </p>
                        </div>
                        {nextRelease && (
                          <div className="flex items-center gap-1.5 border-t pt-1 text-[11px] text-muted-foreground">
                            <Calendar className="h-3 w-3 shrink-0" />
                            <span>
                              T{nextQuarter} {nextYear} :{" "}
                              {nextRelease.getTime() < now.getTime() ? (
                                <span className="font-medium text-amber-600">parution attendue (synchronisez)</span>
                              ) : (
                                <>parution estimée ~{formatDate(nextRelease)}</>
                              )}
                            </span>
                          </div>
                        )}
                      </>
                    ) : (
                      <div>
                        <p className="text-lg font-medium text-muted-foreground">Pas de données</p>
                        <p className="text-xs text-muted-foreground">Synchronisez les indices</p>
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {/* Historiques des indices */}
        {usedIndexTypes.map((type) => {
          const history = (historyByType.get(type) ?? []).slice(0, 16);
          if (history.length === 0) return null;
          const full = historyByType.get(type) ?? [];
          return (
            <Card key={`hist-${type}`}>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base">
                    Historique {type} — {INDEX_INFO[type]?.name ?? type}
                  </CardTitle>
                  <Badge variant="outline" className="shrink-0 text-[10px] font-normal">
                    {history.length} trimestres
                  </Badge>
                </div>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-xs text-muted-foreground">
                        <th className="pb-2 text-left font-medium">Période</th>
                        <th className="pb-2 text-right font-medium">Valeur</th>
                        <th className="pb-2 text-right font-medium">Trim.</th>
                        <th className="pb-2 text-right font-medium">Annuel</th>
                        <th className="hidden pb-2 text-right font-medium sm:table-cell">Parution</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {history.map((entry, i) => (
                        <tr key={`${entry.year}-${entry.quarter}`}>
                          <td className="py-2 font-medium">
                            T{entry.quarter} {entry.year}
                          </td>
                          <td className="py-2 text-right font-semibold tabular-nums">{entry.value.toFixed(2)}</td>
                          <td className="py-2 text-right tabular-nums">
                            <EvolutionText value={evolution(entry, full[i + 1])} suffix="" />
                          </td>
                          <td className="py-2 text-right tabular-nums">
                            <EvolutionText value={evolution(entry, full[i + 4])} suffix="" />
                          </td>
                          <td className="hidden py-2 text-right text-xs text-muted-foreground sm:table-cell">
                            {entry.releasedAt
                              ? formatDate(entry.releasedAt)
                              : `~${formatDate(getEstimatedReleaseDate(type, entry.year, entry.quarter))}`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          );
        })}
    </div>
  );
}
