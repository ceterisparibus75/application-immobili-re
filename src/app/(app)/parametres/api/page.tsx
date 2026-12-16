import { headers } from "next/headers";
import Link from "next/link";
import { KeyRound } from "lucide-react";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { checkApiAccess } from "@/lib/plan-limits";
import { getPublicApiOverview } from "@/actions/public-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { WEBHOOK_DISABLE_THRESHOLD, WEBHOOK_EVENTS, WEBHOOK_EVENT_LABELS } from "@/lib/webhooks/events";
import { PublicApiManager } from "./_components/public-api-manager";

export const metadata = { title: "Clés API et webhooks" };

/**
 * Paramètres › Clés API et webhooks (API publique v1, offre Enterprise).
 * Réservé aux administrateurs de la société (ADMIN_SOCIETE, super-administrateur).
 */
export default async function ParametresApiPage() {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"), "ADMIN_SOCIETE");
  const access = await checkApiAccess(societyId);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <KeyRound className="h-6 w-6 text-[var(--color-brand-blue)]" />
          Clés API et webhooks
        </h1>
        <p className="text-muted-foreground text-sm mt-1">
          Donnez à vos outils un accès en lecture aux données de cette société et recevez ses événements.{" "}
          <Link href="/api-docs" className="underline underline-offset-2">
            Documentation de l&apos;API
          </Link>
        </p>
      </div>

      {access.allowed ? (
        <OverviewSection societyId={societyId} />
      ) : (
        <Card className="shadow-brand">
          <CardHeader>
            <CardTitle className="text-base">API non disponible pour cette société</CardTitle>
            <CardDescription>{access.message}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link href="/compte/abonnement">Voir les offres</Link>
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

async function OverviewSection({ societyId }: { societyId: string }) {
  const overview = await getPublicApiOverview(societyId);
  if (!overview.success || !overview.data) {
    return (
      <div role="alert" className="rounded-lg bg-danger-soft border border-danger-border text-danger p-4 text-sm">
        {overview.error ?? "Impossible de charger les clés API et les webhooks."}
      </div>
    );
  }
  return (
    <PublicApiManager
      societyId={societyId}
      overview={overview.data}
      events={WEBHOOK_EVENTS.map((event) => ({ event, label: WEBHOOK_EVENT_LABELS[event] }))}
      disableThreshold={WEBHOOK_DISABLE_THRESHOLD}
    />
  );
}
