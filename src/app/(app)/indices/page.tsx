import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Calendar, DatabaseZap, TrendingUp } from "lucide-react";
import { getFullSession } from "@/lib/auth-session";
import { hasMinRole, requireSocietyAccess, requireSuperAdmin } from "@/lib/permissions";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/utils";
import { loadIndexationDashboard } from "@/lib/indexation-dashboard";
import { categoryFromSlug } from "@/lib/indexation-labels";
import { getEstimatedReleaseDate } from "@/lib/insee-release";
import { getSocietyRevisions } from "@/actions/rent-revision-list";
import { getLastInseeSyncAnomalies } from "@/actions/insee-index";
import type { IndexType } from "@/generated/prisma/client";
import { IndexationTracker } from "./_components/indexation-tracker";
import { RevisionCalendarCard } from "./_components/revision-calendar";
import { GapAnalysisCard } from "./_components/gap-analysis";
import { SyncIndicesButton } from "./_components/sync-indices-button";

export const metadata = { title: "Indices INSEE" };

const INDEX_INFO: Record<string, { name: string; color: string }> = {
  IRL: { name: "Indice de Référence des Loyers", color: "text-blue-600" },
  ILC: { name: "Indice des Loyers Commerciaux", color: "text-emerald-600" },
  ILAT: { name: "Indice des Loyers des Activités Tertiaires", color: "text-violet-600" },
  ICC: { name: "Indice du Coût de la Construction", color: "text-amber-600" },
};

type IndexHistoryRow = { quarter: number; year: number; value: number; releasedAt: Date | null };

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

export default async function IndicesPage({
  searchParams,
}: {
  searchParams: Promise<{ filtre?: string | string[] }>;
}) {
  const headersList = await headers();
  const societyId = headersList.get("x-society-id");
  if (!societyId) redirect("/societes");

  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");
  const access = await requireSocietyAccess(session.user.id, societyId);
  const canEdit = hasMinRole(access.role, "GESTIONNAIRE");
  // ADMIN_SOCIETE / SUPER_ADMIN : anomalies de synchro INSEE visibles.
  const isAdmin = hasMinRole(access.role, "ADMIN_SOCIETE");
  // Acceptation forcée : indices communs à toutes les sociétés → super-administrateur uniquement.
  const isSuperAdmin = isAdmin && (await requireSuperAdmin(session.user.id).then(() => true, () => false));

  const params = await searchParams;
  const initialFilter = categoryFromSlug(Array.isArray(params.filtre) ? params.filtre[0] : params.filtre);

  const now = new Date();
  const data = await loadIndexationDashboard(societyId, { now });
  const { rows, counts, calendar } = data;

  // Révisions traitables depuis le suivi (propositions, validées à notifier),
  // chargées au format des composants partagés RevisionCard / RevisionActions.
  const actionableRevisionIds = rows.flatMap((r) =>
    r.pending
      ? [r.pending.id]
      : r.categories.includes("VALIDATED_UNNOTIFIED") && r.lastValidated
        ? [r.lastValidated.id]
        : [],
  );
  const revisionsResult =
    actionableRevisionIds.length > 0
      ? await getSocietyRevisions(societyId, { ids: actionableRevisionIds.slice(0, 500), limit: 500 })
      : null;
  const actionableRevisions = revisionsResult?.success ? (revisionsResult.data ?? []) : [];

  const inseeAnomalies = isAdmin ? await getLastInseeSyncAnomalies(societyId) : null;
  const lastSync = inseeAnomalies?.success ? (inseeAnomalies.data ?? null) : null;

  // Indices INSEE utilisés par les baux (lus une seule fois par le chargement).
  const usedIndexTypes = [...new Set(rows.map((r) => r.indexType))].filter((t) => t !== "POURCENTAGE_FIXE");
  const historyByType = new Map<string, IndexHistoryRow[]>(
    usedIndexTypes.map((type) => {
      const asc = data.indexCache.get(type as IndexType) ?? [];
      return [type, [...asc].reverse()];
    }),
  );
  const missingTypes = usedIndexTypes.filter((t) => (historyByType.get(t)?.length ?? 0) === 0);
  const hasNoData = usedIndexTypes.length > 0 && missingTypes.length === usedIndexTypes.length;

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Indices et révisions</h1>
          <p className="text-muted-foreground">
            {rows.length} {rows.length > 1 ? "baux indexés" : "bail indexé"} · suivi des révisions, calendrier et indices INSEE
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {counts.PENDING > 0 && (
            <Button variant="outline" size="sm" asChild className="gap-1.5">
              <Link href="/baux/revisions">
                <TrendingUp className="h-3.5 w-3.5" />
                Historique des révisions
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          )}
          {usedIndexTypes.length > 0 && (
            <SyncIndicesButton
              societyId={societyId}
              indexTypes={usedIndexTypes}
              canForceAnomalies={isSuperAdmin}
              lastAnomalies={lastSync?.anomalies ?? []}
              lastSyncAt={lastSync?.syncedAt.toISOString() ?? null}
            />
          )}
        </div>
      </div>

      {hasNoData && (
        <Card className="border-amber-200 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20">
          <CardContent className="flex flex-col gap-4 py-4 sm:flex-row sm:items-center">
            <DatabaseZap className="h-8 w-8 shrink-0 text-amber-600" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">Indices non synchronisés</p>
              <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">
                Synchronisez l&apos;historique des indices {usedIndexTypes.join(", ")} depuis l&apos;INSEE : les révisions
                ne peuvent pas être calculées sans eux.
              </p>
            </div>
            <SyncIndicesButton societyId={societyId} indexTypes={usedIndexTypes} variant="default" size="default" />
          </CardContent>
        </Card>
      )}
      {!hasNoData && missingTypes.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/50 px-4 py-2.5 dark:border-amber-800 dark:bg-amber-950/20">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
          <span className="text-sm text-amber-700 dark:text-amber-400">
            Indices manquants pour : <strong>{missingTypes.join(", ")}</strong>. Lancez une synchronisation.
          </span>
        </div>
      )}

      {rows.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <TrendingUp className="mx-auto mb-3 h-10 w-10 text-muted-foreground/30" />
            <p className="text-sm font-medium">Aucun bail avec indexation</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Les baux en cours avec une clause d&apos;indexation (IRL, ILC, ILAT, ICC ou taux fixe) apparaîtront ici.
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Tableau de bord de suivi */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Suivi des révisions</CardTitle>
              <CardDescription>
                Chaque ligne est calculée par le même service que la préparation et le contrôle automatique · cliquez
                sur un compteur pour filtrer · le loyer n&apos;est modifié qu&apos;après validation
              </CardDescription>
            </CardHeader>
            <CardContent>
              <IndexationTracker
                key={initialFilter ?? "all"}
                societyId={societyId}
                rows={rows}
                revisions={actionableRevisions}
                counts={counts}
                canEdit={canEdit}
                initialFilter={initialFilter}
              />
            </CardContent>
          </Card>

          <RevisionCalendarCard calendar={calendar} now={now} />

          <GapAnalysisCard rows={rows} />
        </>
      )}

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
