import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, DatabaseZap, TrendingUp } from "lucide-react";
import { getFullSession } from "@/lib/auth-session";
import { hasMinRole, requireSocietyAccess, requireSuperAdmin } from "@/lib/permissions";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadIndexationDashboard } from "@/lib/indexation-dashboard";
import { categoryFromSlug } from "@/lib/indexation-labels";
import { getSocietyRevisions } from "@/actions/rent-revision-list";
import { getLastInseeSyncAnomalies } from "@/actions/insee-index";
import type { IndexType } from "@/generated/prisma/client";
import { cn } from "@/lib/utils";
import { REVISIONS_TABS, resolveRevisionsTab, revisionsHref } from "@/lib/revisions-tabs";
import { RevisionList, type RevisionStatusFilter } from "./_components/revision-list";
import { IndexationTracker } from "./_components/indexation-tracker";
import { RevisionCalendarCard } from "./_components/revision-calendar";
import { GapAnalysisCard } from "./_components/gap-analysis";
import { SyncIndicesButton } from "./_components/sync-indices-button";
import { RevisionsIndicesTab, type IndexHistoryRow } from "./_components/revisions-indices-tab";

export const metadata = { title: "Révisions" };

const FILTERS: Array<{ value: RevisionStatusFilter; label: string }> = [
  { value: "PROPOSEE", label: "En attente" },
  { value: "VALIDEE", label: "Validées" },
  { value: "REJETEE", label: "Rejetées" },
  { value: "RENONCEE", label: "Renoncées" },
  { value: "TOUTES", label: "Toutes" },
];

function parseFilter(value: string | string[] | undefined): RevisionStatusFilter {
  const v = Array.isArray(value) ? value[0] : value;
  return FILTERS.some((f) => f.value === v) ? (v as RevisionStatusFilter) : "PROPOSEE"; // valeur contrôlée par FILTERS
}

/**
 * Écran unique « Révisions » (décision du propriétaire, 15/12/2026) :
 * - Suivi des révisions : tableau de suivi, calendrier, analyse des écarts ;
 * - Historique : révisions par statut (validées, rejetées, renoncées…) ;
 * - Indices INSEE : valeurs, évolutions et historiques des indices utilisés.
 * L'ancienne page /indices redirige ici (next.config.ts, src/lib/revisions-tabs.ts).
 */
export default async function RevisionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");
  const access = await requireSocietyAccess(session.user.id, societyId);
  const canEdit = hasMinRole(access.role, "GESTIONNAIRE");
  // ADMIN_SOCIETE / SUPER_ADMIN : anomalies de synchro INSEE visibles.
  const isAdmin = hasMinRole(access.role, "ADMIN_SOCIETE");

  const params = await searchParams;
  const tab = resolveRevisionsTab(params);

  return (
    <div className="space-y-6">
      <RevisionsHeader />
      <nav aria-label="Sections des révisions" className="-mx-1 flex gap-1 overflow-x-auto border-b px-1">
        {REVISIONS_TABS.map((t) => {
          const active = t.id === tab;
          return (
            <Link
              key={t.id}
              href={revisionsHref(t.id)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "-mb-px inline-flex shrink-0 items-center border-b-2 px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground",
              )}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>

      {tab === "historique" ? (
        <HistoryTab societyId={societyId} statut={params.statut} />
      ) : (
        <IndexationTabs
          societyId={societyId}
          userId={session.user.id}
          tab={tab}
          canEdit={canEdit}
          isAdmin={isAdmin}
          filtre={params.filtre}
        />
      )}
    </div>
  );
}

function RevisionsHeader() {
  return (
    <div className="flex items-center gap-3">
      <TrendingUp className="h-6 w-6 shrink-0 text-primary" />
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Révisions</h1>
        <p className="text-sm text-muted-foreground">
          Suivez, validez et notifiez les révisions de loyer calculées à partir des indices INSEE et des clauses des baux.
        </p>
      </div>
    </div>
  );
}

async function HistoryTab({ societyId, statut }: { societyId: string; statut: string | string[] | undefined }) {
  const filter = parseFilter(statut);
  const result = await getSocietyRevisions(societyId, { limit: 500 });
  const all = result.success && result.data ? result.data : [];
  const counts: Record<RevisionStatusFilter, number> = {
    PROPOSEE: all.filter((r) => r.status === "PROPOSEE").length,
    VALIDEE: all.filter((r) => r.status === "VALIDEE").length,
    REJETEE: all.filter((r) => r.status === "REJETEE").length,
    RENONCEE: all.filter((r) => r.status === "RENONCEE").length,
    TOUTES: all.length,
  };
  const revisions = filter === "TOUTES" ? all : all.filter((r) => r.status === filter);

  return (
    <div className="space-y-4">
      <nav aria-label="Filtrer par statut" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {FILTERS.map((f) => {
          const active = f.value === filter;
          return (
            <Link
              key={f.value}
              href={revisionsHref("historique", f.value === "PROPOSEE" ? {} : { statut: f.value })}
              aria-current={active ? "page" : undefined}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                active ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted"
              }`}
            >
              {f.label}
              <span className={active ? "opacity-80" : "text-muted-foreground"}>{counts[f.value]}</span>
            </Link>
          );
        })}
      </nav>

      {!result.success && <p className="text-sm text-destructive">{result.error}</p>}

      <RevisionList revisions={revisions} societyId={societyId} filter={filter} />
    </div>
  );
}

async function IndexationTabs({
  societyId,
  userId,
  tab,
  canEdit,
  isAdmin,
  filtre,
}: {
  societyId: string;
  userId: string;
  tab: "suivi" | "indices";
  canEdit: boolean;
  isAdmin: boolean;
  filtre: string | string[] | undefined;
}) {
  // Acceptation forcée : indices communs à toutes les sociétés → super-administrateur uniquement.
  const isSuperAdmin = isAdmin && (await requireSuperAdmin(userId).then(() => true, () => false));
  const initialFilter = categoryFromSlug(Array.isArray(filtre) ? filtre[0] : filtre);

  const now = new Date();
  const data = await loadIndexationDashboard(societyId, { now });
  const { rows, counts, calendar } = data;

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

  // Révisions traitables depuis le suivi (propositions, validées à notifier),
  // chargées au format des composants partagés RevisionCard / RevisionActions.
  const actionableRevisionIds =
    tab === "suivi"
      ? rows.flatMap((r) =>
          r.pending
            ? [r.pending.id]
            : r.categories.includes("VALIDATED_UNNOTIFIED") && r.lastValidated
              ? [r.lastValidated.id]
              : [],
        )
      : [];
  const revisionsResult =
    actionableRevisionIds.length > 0
      ? await getSocietyRevisions(societyId, { ids: actionableRevisionIds.slice(0, 500), limit: 500 })
      : null;
  const actionableRevisions = revisionsResult?.success ? (revisionsResult.data ?? []) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          {rows.length} {rows.length > 1 ? "baux indexés" : "bail indexé"}
          {tab === "suivi" ? " · suivi des révisions, calendrier et analyse des écarts" : " · indices INSEE utilisés par vos baux"}
        </p>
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

      {tab === "indices" ? (
        <RevisionsIndicesTab rows={rows} usedIndexTypes={usedIndexTypes} historyByType={historyByType} now={now} />
      ) : rows.length === 0 ? (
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
    </div>
  );
}
