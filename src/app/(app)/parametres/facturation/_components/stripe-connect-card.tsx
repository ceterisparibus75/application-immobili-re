"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { PasswordPromptDialog } from "@/components/security/password-prompt-dialog";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StripeConnectStatusBadge } from "@/components/ui/status-badge";
import { STRIPE_CONNECT_STATUS_DESCRIPTIONS } from "@/lib/labels/stripe-connect-status";
import { CreditCard, CheckCircle2, AlertTriangle, Loader2, ExternalLink, Trash2 } from "lucide-react";
import {
  startStripeConnectOAuth,
  disconnectStripeConnect,
  cancelStripeRequest,
  type StripeConnectOverview,
} from "@/actions/tenant-payment";

interface Props {
  societyId: string;
  initial: StripeConnectOverview;
}

export function StripeConnectCard({ societyId, initial }: Props) {
  const overview = initial;
  const [isPending, startTransition] = useTransition();
  // Connexion et déconnexion confirmées par le mot de passe (revue de sécurité du 20/12/2026).
  const [prompt, setPrompt] = useState<"connect" | "disconnect" | "cancel" | null>(null);
  const isActive = overview.status === "active";
  const isConnected = Boolean(overview.accountId);

  function handleConnect() {
    setPrompt("connect");
  }

  function connectWithPassword(password: string) {
    startTransition(async () => {
      const res = await startStripeConnectOAuth(societyId, password);
      if (res.success && res.data?.url) {
        window.location.href = res.data.url;
      } else {
        toast.error(res.error ?? "Erreur");
      }
    });
  }

  function handleDisconnect() {
    setPrompt("disconnect");
  }

  function disconnectWithPassword(password: string) {
    startTransition(async () => {
      const res = await disconnectStripeConnect(societyId, password);
      if (res.success) {
        setPrompt(null);
        toast.success("Déconnexion programmée après 48 heures minimum");
        window.location.reload();
      } else {
        toast.error(res.error ?? "Erreur");
      }
    });
  }

  // Tant que Stripe Connect n'est pas configuré côté serveur
  // (STRIPE_CONNECT_CLIENT_ID + STRIPE_CONNECT_WEBHOOK_SECRET absents), on
  // n'affiche RIEN — pas de "Non disponible" qui pourrait dérouter les
  // utilisateurs pendant que la plateforme est en attente de validation Stripe.
  if (!overview.serviceConfigured) {
    return null;
  }

  return (
    <>
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <CreditCard className="h-4 w-4" />
              Paiement en ligne locataire
            </CardTitle>
            <CardDescription className="mt-1">
              Vos locataires peuvent payer leurs factures par carte via un lien Stripe. Les fonds arrivent
              <strong> directement sur votre compte Stripe</strong> — MyGestia n&apos;est que facilitateur.
            </CardDescription>
          </div>
          <StripeConnectStatusBadge
            status={overview.status}
            className="shrink-0 gap-1"
            icon={
              isActive ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : overview.status === "disabled" ? (
                <AlertTriangle className="h-3 w-3" />
              ) : null
            }
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p>Les connexions et déconnexions demandées ici prennent effet après 48 heures minimum.</p>
        {overview.pendingAt && <div role="status">Modification en attente jusqu’au {new Date(overview.pendingAt).toLocaleString("fr-FR")} au plus tôt.
          <Button variant="outline" disabled={isPending} onClick={() => setPrompt("cancel")}>Annuler la demande</Button></div>}
        <p className="text-xs text-muted-foreground">{STRIPE_CONNECT_STATUS_DESCRIPTIONS[overview.status]}</p>

        {isConnected && (
          <div className="rounded-md border bg-muted/40 p-3 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Compte Stripe</span>
              <code className="font-mono text-xs">{overview.accountId}</code>
            </div>
            {overview.connectedAt && (
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Connecté le</span>
                <span>{new Date(overview.connectedAt).toLocaleDateString("fr-FR")}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Paiements par carte</span>
              <span className={overview.chargesEnabled ? "text-success" : "text-warning"}>
                {overview.chargesEnabled ? "Activés" : "En attente"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Versements bancaires</span>
              <span className={overview.payoutsEnabled ? "text-success" : "text-warning"}>
                {overview.payoutsEnabled ? "Activés" : "En attente"}
              </span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {!isConnected ? (
            <Button onClick={handleConnect} disabled={isPending || !!overview.pendingAt}>
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-4 w-4" />}
              Connecter mon compte Stripe
            </Button>
          ) : (
            <>
              <Button asChild variant="outline" size="sm">
                <a href="https://dashboard.stripe.com/" target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-4 w-4" />
                  Ouvrir mon dashboard Stripe
                </a>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleDisconnect}
                disabled={isPending || !!overview.pendingAt}
                className="ml-auto text-destructive hover:text-destructive"
              >
                <Trash2 className="h-4 w-4" />
                Déconnecter
              </Button>
            </>
          )}
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed border-t pt-3">
          <strong>Sécurité et conformité :</strong> Stripe encaisse les paiements et vous les reverse selon
          votre calendrier Stripe. MyGestia ne détient jamais les fonds. Vous êtes le seul responsable de vos
          obligations fiscales et déclaratives sur ces encaissements.
        </p>
      </CardContent>
    </Card>
    <PasswordPromptDialog
      open={prompt !== null}
      title={prompt === "cancel" ? "Annuler la demande Stripe ?" : prompt === "disconnect" ? "Déconnecter Stripe ?" : "Connecter un compte Stripe"}
      description={
        prompt === "cancel" ? "Confirmez votre mot de passe pour conserver la configuration actuelle." : prompt === "disconnect"
          ? "Vos locataires ne pourront plus payer en ligne tant qu'un compte n'est pas reconnecté. Les administrateurs seront prévenus par courriel."
          : "Les paiements par carte des locataires seront versés sur ce compte. Les administrateurs seront prévenus par courriel."
      }
      confirmLabel={prompt === "cancel" ? "Annuler la demande" : prompt === "disconnect" ? "Déconnecter" : "Continuer vers Stripe"}
      pending={isPending}
      onCancel={() => setPrompt(null)}
      onSubmit={(password) => prompt === "cancel" ? startTransition(async () => {
        if (!await cancelStripeRequest(societyId, overview.pendingRequest!, password)) {
          toast.error("Annulation refusée. Vérifiez le mot de passe et la demande en cours.");
          return;
        }
        window.location.reload();
      }) : (prompt === "disconnect" ? disconnectWithPassword(password) : connectWithPassword(password))}
    />
    </>
  );
}
