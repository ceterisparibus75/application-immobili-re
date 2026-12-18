import type { Metadata } from "next";
import { getFullSession } from "@/lib/auth-session";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import Link from "next/link";
import { ChevronRight, Plus, UserPlus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn, formatDate } from "@/lib/utils";
import type { CandidateStatus } from "@/generated/prisma/client";
import { CANDIDATE_STATUS_LABELS, CANDIDATE_STATUS_TONES } from "@/lib/labels/candidate-status";
import { STATUS_TONE_PANEL_CLASSES, STATUS_TONE_TEXT_CLASSES } from "@/lib/labels/status-tone";
import { CandidaturesEmptyState } from "./_components/candidatures-empty-state";
import { requirePageSocietyAccess } from "@/lib/active-society";
import {
  CANDIDATE_ACTIVE_STATUSES,
  acceptedOrConvertedCandidateWhere,
  activeCandidateWhere,
  averageCandidateScore,
} from "@/lib/candidate-status";

export const metadata: Metadata = { title: "Candidatures" };

// Colonnes du tableau : les étapes d'une candidature active (décision du
// 17/12/2026) — acceptées, converties, refusées et désistées n'y figurent pas.
const PIPELINE_STAGES: readonly CandidateStatus[] = CANDIDATE_ACTIVE_STATUSES;

export default async function CandidaturesPage() {
  const session = await getFullSession();
  if (!session?.user) redirect("/login");

  const cookieStore = await cookies();
  const societyId = await requirePageSocietyAccess(cookieStore.get("active-society-id")?.value);
  if (!societyId) redirect("/");

  const [candidates, acceptedOrConverted] = await Promise.all([
    prisma.candidate.findMany({
      // A567 : même définition « active » que le parcours Mise en location.
      where: activeCandidateWhere(societyId),
      orderBy: [{ score: "desc" }, { createdAt: "desc" }],
    }),
    // Bloc repliable « Acceptées / converties » (décision du 17/12/2026),
    // hors compteurs : seul accès aux fiches des candidatures converties.
    prisma.candidate.findMany({
      where: acceptedOrConvertedCandidateWhere(societyId),
      orderBy: [{ convertedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      select: { id: true, firstName: true, lastName: true, status: true, convertedAt: true },
    }),
  ]);

  // Group by status
  const grouped = new Map<string, typeof candidates>();
  for (const stage of PIPELINE_STAGES) {
    grouped.set(stage, []);
  }
  for (const c of candidates) {
    const list = grouped.get(c.status);
    if (list) list.push(c);
  }

  // Indicateurs. A568 : moyenne des seuls dossiers notés (une note absente
  // n'est pas un zéro ; une moyenne de 0 s'affiche).
  const totalActive = candidates.length;
  const { average: avgScore, scoredCount } = averageCandidateScore(candidates);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Users className="h-6 w-6 text-[var(--color-brand-blue)]" />
            Pipeline candidatures
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            {totalActive} candidature{totalActive > 1 ? "s" : ""} active{totalActive > 1 ? "s" : ""}
            {totalActive > 0 && (avgScore !== null
              ? ` · Score moyen : ${avgScore}/100 (${scoredCount} dossier${scoredCount > 1 ? "s" : ""} noté${scoredCount > 1 ? "s" : ""} sur ${totalActive})`
              : " · Aucun dossier noté")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="gap-1.5">
            <Link href="/location/mise-en-location">
              <Users className="h-4 w-4" />
              Parcours complet
            </Link>
          </Button>
          <Button asChild className="gap-1.5 bg-brand-gradient-soft text-white hover:opacity-90">
            <Link href="/candidatures/nouvelle">
              <Plus className="h-4 w-4" />
              Nouvelle candidature
            </Link>
          </Button>
          <Button asChild variant="outline" className="gap-1.5">
            <Link href="/locataires/nouveau">
              <UserPlus className="h-4 w-4" />
              Créer un locataire
            </Link>
          </Button>
        </div>
      </div>

      {totalActive === 0 && acceptedOrConverted.length === 0 ? (
        <CandidaturesEmptyState />
      ) : totalActive === 0 ? null : (
        /* Pipeline board */
        <div className="overflow-x-auto pb-4">
          <div className="flex gap-4 min-w-max">
            {PIPELINE_STAGES.map((stage) => {
              const tone = CANDIDATE_STATUS_TONES[stage];
              const stageCards = grouped.get(stage) ?? [];

              return (
                <div key={stage} className="w-72 shrink-0">
                  {/* Column header */}
                  <div className={cn("rounded-t-lg px-3 py-2 border-b-2 flex items-center justify-between", STATUS_TONE_PANEL_CLASSES[tone])}>
                    <span className={cn("text-sm font-semibold", STATUS_TONE_TEXT_CLASSES[tone])}>
                      {CANDIDATE_STATUS_LABELS[stage]}
                    </span>
                    <Badge variant="outline" className="text-xs tabular-nums">
                      {stageCards.length}
                    </Badge>
                  </div>

                  {/* Cards */}
                  <div className="space-y-2 mt-2 min-h-[100px]">
                    {stageCards.map((candidate) => {
                      const tags = (candidate.tags as string[]) ?? [];
                      return (
                        <Link
                          key={candidate.id}
                          href={`/candidatures/${candidate.id}`}
                          className="rounded-lg border bg-card p-3 shadow-sm hover:shadow-brand transition-shadow cursor-pointer"
                        >
                          <div className="flex items-start justify-between">
                            <div>
                              <p className="text-sm font-medium">
                                {candidate.firstName} {candidate.lastName}
                              </p>
                              {candidate.company && (
                                <p className="text-xs text-muted-foreground">{candidate.company}</p>
                              )}
                            </div>
                            {candidate.score !== null && (
                              <div className={cn(
                                "text-xs font-bold tabular-nums px-1.5 py-0.5 rounded",
                                candidate.score >= 70 ? "bg-success-soft text-success" :
                                candidate.score >= 40 ? "bg-warning-soft text-warning" :
                                "bg-danger-soft text-danger"
                              )}>
                                {candidate.score}
                              </div>
                            )}
                          </div>

                          {candidate.email && (
                            <p className="text-xs text-muted-foreground mt-1 truncate">{candidate.email}</p>
                          )}

                          {candidate.source && (
                            <Badge variant="outline" className="text-xs mt-1.5">{candidate.source}</Badge>
                          )}

                          {candidate.monthlyIncome && (
                            <p className="text-xs text-muted-foreground mt-1">
                              Revenus : {candidate.monthlyIncome.toLocaleString("fr-FR")} &euro;/mois
                            </p>
                          )}

                          {tags.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-2">
                              {tags.slice(0, 3).map((tag) => (
                                <span key={tag} className="text-xs bg-muted px-1.5 py-0.5 rounded-full">{tag}</span>
                              ))}
                            </div>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {acceptedOrConverted.length > 0 && (
        <details className="group rounded-lg border">
          <summary className="flex cursor-pointer select-none list-none items-center gap-2 px-4 py-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 transition-transform group-open:rotate-90" />
            Acceptées / converties ({acceptedOrConverted.length})
          </summary>
          <div className="space-y-2 px-4 pb-4">
            <p className="text-xs text-muted-foreground">
              Hors suivi actif et hors compteurs : candidatures acceptées ou dont le locataire a été créé.
            </p>
            <ul className="divide-y rounded-md border">
              {acceptedOrConverted.map((candidate) => (
                <li key={candidate.id}>
                  <Link
                    href={`/candidatures/${candidate.id}`}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-muted/40"
                  >
                    <span className="font-medium">{candidate.firstName} {candidate.lastName}</span>
                    <span className="text-xs text-muted-foreground">
                      {candidate.convertedAt
                        ? `Locataire créé le ${formatDate(candidate.convertedAt)}`
                        : CANDIDATE_STATUS_LABELS[candidate.status]}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}
    </div>
  );
}
