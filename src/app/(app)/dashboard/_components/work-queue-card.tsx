import Link from "next/link";
import { ArrowRight, CheckSquare } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getFullSession } from "@/lib/auth-session";
import { countOpenWorkItems } from "@/lib/work-queue";

/**
 * Carte « À traiter » du tableau de bord (26/12/2026, décision DSI) : remplace
 * les widgets « Actions du jour » (today-tasks) et « Échéances »
 * (echeances-panel), dont les requêtes sont reprises par la file unifiée
 * src/lib/work-queue.ts. Compteur calculé par la même fonction que la page
 * /a-traiter et le badge du header.
 */
export async function WorkQueueCard({ societyId }: { societyId: string }) {
  const session = await getFullSession();
  if (!session?.user) return null;

  const count = await countOpenWorkItems(societyId, session.user.id);

  return (
    <Card className="border-0 shadow-brand bg-card rounded-xl">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base font-semibold text-[var(--color-brand-deep)]">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-warning-soft">
            <CheckSquare className="h-4 w-4 text-warning" />
          </div>
          À traiter
          {count > 0 && (
            <span className="ml-auto inline-flex text-xs font-semibold px-2 py-0.5 rounded-full bg-warning-soft text-warning">
              {count}
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {count === 0
            ? "Rien à traiter pour le moment."
            : `${count} tâche${count > 1 ? "s" : ""} en attente dans cette société.`}
        </p>
        <Link
          href="/a-traiter"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-brand-blue)] hover:underline"
        >
          Consulter mes tâches
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </CardContent>
    </Card>
  );
}
