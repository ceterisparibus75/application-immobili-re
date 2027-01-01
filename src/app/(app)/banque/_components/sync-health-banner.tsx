import { AlertOctagon, AlertTriangle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { RenewConsentButton } from "./renew-consent-button";
import type { BankSyncHealthAlert } from "@/lib/bank-sync-health";

const stamp = (d: Date | null) => d
  ? d.toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" })
  : "non renseignée";

const KIND_LABELS: Record<BankSyncHealthAlert["kind"], string> = {
  expired: "Expiré",
  expiring: "Bientôt expiré",
  stale: "Solde à vérifier",
  error: "Erreur",
};

/**
 * Bandeau visible en tête de /banque qui liste les comptes dont la sync est
 * en défaut (consentement expiré/expirant, erreur, ou import à vérifier).
 * Renouveler le consentement se fait en un clic quand la connexion Powens
 * est encore identifiée.
 */
export function SyncHealthBanner({ alerts }: { alerts: BankSyncHealthAlert[] }) {
  if (alerts.length === 0) return null;

  const hasDanger = alerts.some((a) => a.severity === "danger");
  const toneClass = hasDanger
    ? "border-danger-border bg-danger-soft/40"
    : "border-warning-border bg-warning-soft/40";
  const Icon = hasDanger ? AlertOctagon : AlertTriangle;
  const iconClass = hasDanger
    ? "text-danger"
    : "text-warning";

  return (
    <Card className={toneClass}>
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <Icon className={`hidden h-5 w-5 shrink-0 sm:block ${iconClass}`} />
          <div className="min-w-0 flex-1 space-y-3 [overflow-wrap:anywhere]">
            <div>
              <p className="text-sm font-semibold">
                Synchronisation bancaire — {alerts.length} action{alerts.length > 1 ? "s" : ""} requise{alerts.length > 1 ? "s" : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                Vérifiez la dernière réussite. Une tentative récente ne garantit pas un solde à jour.
              </p>
            </div>
            <div className="space-y-2">
              {alerts.map((alert) => (
                <div
                  key={alert.bankAccountId}
                  className="flex flex-col gap-2 rounded-md border border-border/60 bg-background/60 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={alert.severity === "danger" ? "destructive" : "warning"}>
                        {KIND_LABELS[alert.kind]}
                      </Badge>
                      <span className="text-sm font-medium">
                        {alert.bankName} — {alert.accountName}
                      </span>
                      <Badge variant="secondary" className="text-xs">
                        {alert.provider}
                      </Badge>
                    </div>
                    <p className="text-sm">{alert.message}</p>
                    {alert.freshness && alert.kind !== "stale" && (
                      <p className="text-sm font-medium">{alert.freshness} · Vérifiez le solde.</p>
                    )}
                    {alert.detail && (
                      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{alert.detail}</p>
                    )}
                    <p className="flex flex-col gap-1 text-xs text-muted-foreground">
                      Dernière réussite {stamp(alert.lastSyncAt)}
                      <span>Tentative {stamp(alert.lastSyncAttemptAt)}</span>
                      {alert.expiresAt && <span>Fin du consentement {stamp(alert.expiresAt)}</span>}
                    </p>
                  </div>
                  {alert.connectionId && alert.provider === "POWENS" && alert.kind !== "stale" && (
                    <RenewConsentButton
                      connectionId={alert.connectionId}
                      variant={alert.severity === "danger" ? "default" : "outline"}
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
