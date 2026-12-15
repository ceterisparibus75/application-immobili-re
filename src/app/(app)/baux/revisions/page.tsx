import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowRight, BarChart, TrendingUp } from "lucide-react";
import { getSocietyRevisions } from "@/actions/rent-revision-list";
import { Button } from "@/components/ui/button";
import { RevisionList, type RevisionStatusFilter } from "./_components/revision-list";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Révisions de loyer" };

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

export default async function RevisionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const filter = parseFilter((await searchParams).statut);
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
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <TrendingUp className="h-6 w-6 shrink-0 text-primary" />
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Révisions de loyer</h1>
            <p className="text-sm text-muted-foreground">
              Validez, rejetez ou notifiez les révisions calculées à partir des indices et des clauses des baux.
            </p>
          </div>
        </div>
        <Button variant="outline" size="sm" className="gap-1.5" asChild>
          <Link href="/indices">
            <BarChart className="h-3.5 w-3.5" />
            Indices INSEE
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </Button>
      </div>

      <nav aria-label="Filtrer par statut" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {FILTERS.map((f) => {
          const active = f.value === filter;
          return (
            <Link
              key={f.value}
              href={f.value === "PROPOSEE" ? "/baux/revisions" : `/baux/revisions?statut=${f.value}`}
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
