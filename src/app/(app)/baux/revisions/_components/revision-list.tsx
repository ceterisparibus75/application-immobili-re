"use client";

import Link from "next/link";
import { BarChart, Building2, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SocietyRevisionItem } from "@/actions/rent-revision-list";
import { RevisionCard } from "@/components/revisions/revision-card";

export type RevisionStatusFilter = "PROPOSEE" | "VALIDEE" | "REJETEE" | "RENONCEE" | "TOUTES";

const EMPTY_LABELS: Record<RevisionStatusFilter, string> = {
  PROPOSEE: "Aucune révision de loyer en attente de validation.",
  VALIDEE: "Aucune révision validée.",
  REJETEE: "Aucune révision rejetée.",
  RENONCEE: "Aucune renonciation enregistrée.",
  TOUTES: "Aucune révision enregistrée.",
};

/** Révisions regroupées par immeuble, avec les mêmes actions que la fiche bail. */
export function RevisionList({
  revisions,
  societyId,
  filter,
  canEdit,
}: {
  revisions: SocietyRevisionItem[];
  societyId: string;
  filter: RevisionStatusFilter;
  /** Droit de modification de l'utilisateur (GESTIONNAIRE et plus). */
  canEdit: boolean;
}) {
  if (revisions.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-success" />
          <p className="text-sm text-muted-foreground">{EMPTY_LABELS[filter]}</p>
          {filter === "PROPOSEE" && (
            <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
              Les révisions sont proposées automatiquement à chaque échéance, ou préparées depuis la fiche bail.
            </p>
          )}
          <Button variant="outline" size="sm" className="gap-1.5" asChild>
            <Link href="/baux/revisions?onglet=indices" className="mt-4 inline-block">
              <BarChart className="h-3.5 w-3.5" />
              Consulter les indices INSEE
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  const byBuilding = new Map<string, SocietyRevisionItem[]>();
  for (const rev of revisions) {
    const key = rev.lease.buildingName;
    byBuilding.set(key, [...(byBuilding.get(key) ?? []), rev]);
  }

  return (
    <div className="space-y-4">
      {[...byBuilding.entries()]
        .sort(([a], [b]) => a.localeCompare(b, "fr"))
        .map(([buildingName, revs]) => (
          <Card key={buildingName}>
            <CardHeader className="px-4 py-3">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{buildingName}</span>
                <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">
                  {revs.length} révision{revs.length > 1 ? "s" : ""}
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="divide-y px-4 pb-1 pt-0">
              {revs.map((rev) => (
                <RevisionCard key={rev.id} revision={rev} societyId={societyId} canEdit={canEdit} showLease />
              ))}
            </CardContent>
          </Card>
        ))}
    </div>
  );
}
