"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, KeyRound, Loader2, Pause, Play, Trash2, Webhook } from "lucide-react";
import {
  createApiKey,
  createWebhook,
  deleteWebhook,
  revokeApiKey,
  setWebhookActive,
  type PublicApiOverview,
} from "@/actions/public-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import { formatDateTime } from "@/lib/utils";
import { webhookStateLabel } from "@/lib/webhooks/state-label";

type Props = {
  societyId: string;
  overview: PublicApiOverview;
  events: Array<{ event: string; label: string }>;
  /** Essais échoués d'affilée avant désactivation automatique d'un webhook. */
  disableThreshold: number;
};

type WebhookItem = PublicApiOverview["webhooks"][number];



const DELIVERY_STATUS: Record<string, { label: string; variant: "success" | "warning" | "danger" }> = {
  SUCCEEDED: { label: "Livrée", variant: "success" },
  PENDING: { label: "En attente", variant: "warning" },
  FAILED: { label: "Échec", variant: "danger" },
};

/** Secret affiché une seule fois, avec copie dans le presse-papiers. */
function OneTimeSecret({ title, value, onClose }: { title: string; value: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div role="status" className="rounded-lg border border-warning-border bg-warning-soft p-4 space-y-2">
      <p className="text-sm font-semibold">{title}</p>
      <p className="text-xs">Copiez-la maintenant : elle ne sera plus jamais affichée. En cas de perte, créez-en une nouvelle.</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all rounded bg-card px-2 py-1.5 font-mono text-xs">{value}</code>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Copier"
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
          }}
        >
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        </Button>
      </div>
      <Button type="button" size="sm" variant="secondary" onClick={onClose}>
        J&apos;ai copié la valeur
      </Button>
    </div>
  );
}

export function PublicApiManager({ societyId, overview, events, disableThreshold }: Props) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();

  const [keyName, setKeyName] = useState("");
  const [keyReadOnly, setKeyReadOnly] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const keyErrorRef = useScrollToError(keyError);

  const [hookUrl, setHookUrl] = useState("");
  const [hookEvents, setHookEvents] = useState<string[]>([]);
  const [hookError, setHookError] = useState<string | null>(null);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const hookErrorRef = useScrollToError(hookError);

  function handleCreateKey(e: React.FormEvent) {
    e.preventDefault();
    setKeyError(null);
    startTransition(async () => {
      const result = await createApiKey(societyId, keyName, { readOnly: keyReadOnly });
      if (!result.success || !result.data) {
        setKeyError(result.error ?? "Erreur lors de la création de la clé API.");
        return;
      }
      setNewKey(result.data.key);
      setKeyName("");
      setKeyReadOnly(false);
      toast.success(keyReadOnly ? "Clé API en lecture seule créée" : "Clé API créée");
      router.refresh();
    });
  }

  async function handleRevoke(id: string, name: string) {
    const ok = await confirm({
      title: "Révoquer cette clé ?",
      description: `La clé « ${name} » cessera immédiatement de fonctionner. Cette action est définitive.`,
      confirmLabel: "Révoquer",
      destructive: true,
    });
    if (!ok) return;
    startTransition(async () => {
      const result = await revokeApiKey(societyId, id);
      if (!result.success) toast.error(result.error ?? "Erreur lors de la révocation.");
      else toast.success("Clé révoquée");
      router.refresh();
    });
  }

  function handleCreateWebhook(e: React.FormEvent) {
    e.preventDefault();
    setHookError(null);
    if (hookEvents.length === 0) {
      setHookError("Cochez au moins un événement.");
      return;
    }
    startTransition(async () => {
      const result = await createWebhook(societyId, { url: hookUrl, events: hookEvents });
      if (!result.success || !result.data) {
        setHookError(result.error ?? "Erreur lors de la création du webhook.");
        return;
      }
      setNewSecret(result.data.secret);
      setHookUrl("");
      setHookEvents([]);
      toast.success("Webhook créé");
      router.refresh();
    });
  }

  async function handleToggleWebhook(w: WebhookItem) {
    const activate = !w.isActive;
    if (!activate) {
      const ok = await confirm({
        title: "Désactiver ce webhook ?",
        description: `Plus aucun événement ne sera envoyé à ${w.url} tant qu'il restera désactivé. Les livraisons en attente seront abandonnées.`,
        confirmLabel: "Désactiver",
      });
      if (!ok) return;
    }
    startTransition(async () => {
      const result = await setWebhookActive(societyId, w.id, activate);
      if (!result.success) toast.error(result.error ?? "Erreur lors du changement d'état du webhook.");
      else toast.success(activate ? "Webhook réactivé (compteur d'échecs remis à zéro)" : "Webhook désactivé");
      router.refresh();
    });
  }

  async function handleDeleteWebhook(id: string, url: string) {
    const ok = await confirm({
      title: "Supprimer ce webhook ?",
      description: `Plus aucun événement ne sera envoyé à ${url}.`,
      confirmLabel: "Supprimer",
      destructive: true,
    });
    if (!ok) return;
    startTransition(async () => {
      const result = await deleteWebhook(societyId, id);
      if (!result.success) toast.error(result.error ?? "Erreur lors de la suppression.");
      else toast.success("Webhook supprimé");
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <Card className="shadow-brand">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <KeyRound className="h-4 w-4" />
            Clés API
          </CardTitle>
          <CardDescription>
            Chaque clé donne accès en lecture aux données de cette seule société et à la gestion de ses webhooks.
            Une clé en <strong>lecture seule</strong> ne peut rien créer, modifier ni supprimer (refus 403).
            Transmettez-la dans l&apos;en-tête <code className="bg-muted px-1 rounded">Authorization: Bearer &lt;clé&gt;</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {newKey && <OneTimeSecret title="Nouvelle clé API" value={newKey} onClose={() => setNewKey(null)} />}

          <form onSubmit={handleCreateKey} className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1">
              <Label htmlFor="api-key-name">Nom de la clé</Label>
              <Input
                id="api-key-name"
                value={keyName}
                maxLength={80}
                placeholder="Ex. Logiciel comptable"
                onChange={(e) => setKeyName(e.target.value)}
                aria-invalid={keyError ? true : undefined}
              />
            </div>
            <div className="flex items-center gap-2 sm:pb-2">
              <Checkbox
                id="api-key-read-only"
                checked={keyReadOnly}
                onCheckedChange={(checked) => setKeyReadOnly(checked === true)}
              />
              <Label htmlFor="api-key-read-only" className="text-sm font-normal">
                Lecture seule
              </Label>
            </div>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              Créer une clé
            </Button>
          </form>
          {keyError && (
            <div ref={keyErrorRef} role="alert" tabIndex={-1} className="rounded-lg bg-danger-soft border border-danger-border text-danger p-3 text-sm">
              {keyError}
            </div>
          )}

          {overview.apiKeys.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune clé pour le moment.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {overview.apiKeys.map((k) => (
                <li key={k.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium">
                      {k.name}{" "}
                      {k.revokedAt ? <Badge variant="neutral">Révoquée</Badge> : <Badge variant="success">Active</Badge>}{" "}
                      {k.readOnly ? <Badge variant="neutral">Lecture seule</Badge> : <Badge variant="neutral">Lecture et écriture</Badge>}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <code className="font-mono">{k.prefix}_…</code> · créée le {formatDateTime(k.createdAt)}
                      {k.createdBy ? ` par ${k.createdBy}` : ""} ·{" "}
                      {k.lastUsedAt ? `dernière utilisation le ${formatDateTime(k.lastUsedAt)}` : "jamais utilisée"}
                      {k.revokedAt ? ` · révoquée le ${formatDateTime(k.revokedAt)}` : ""}
                    </p>
                  </div>
                  {!k.revokedAt && (
                    <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => handleRevoke(k.id, k.name)}>
                      Révoquer
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="shadow-brand">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Webhook className="h-4 w-4" />
            Webhooks
          </CardTitle>
          <CardDescription>
            Recevez une requête POST signée (HMAC-SHA256) à chaque événement. URL HTTPS publique obligatoire.
            Après {disableThreshold} essais de livraison échoués d&apos;affilée, un webhook est désactivé automatiquement
            et les administrateurs sont prévenus ; la réactivation remet le compteur à zéro.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {newSecret && <OneTimeSecret title="Secret de signature du webhook" value={newSecret} onClose={() => setNewSecret(null)} />}

          <form onSubmit={handleCreateWebhook} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="webhook-url">URL de réception</Label>
              <Input
                id="webhook-url"
                type="url"
                value={hookUrl}
                maxLength={2048}
                placeholder="https://hooks.exemple.fr/mygestia"
                onChange={(e) => setHookUrl(e.target.value)}
                aria-invalid={hookError ? true : undefined}
              />
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Événements</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {events.map(({ event, label }) => {
                  const id = `webhook-event-${event}`;
                  return (
                    <div key={event} className="flex items-center gap-2">
                      <Checkbox
                        id={id}
                        checked={hookEvents.includes(event)}
                        onCheckedChange={(checked) =>
                          setHookEvents((prev) => (checked ? [...prev, event] : prev.filter((x) => x !== event)))
                        }
                      />
                      <Label htmlFor={id} className="text-sm font-normal">
                        <code className="font-mono text-xs">{event}</code> — {label}
                      </Label>
                    </div>
                  );
                })}
              </div>
            </fieldset>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              Ajouter le webhook
            </Button>
          </form>
          {hookError && (
            <div ref={hookErrorRef} role="alert" tabIndex={-1} className="rounded-lg bg-danger-soft border border-danger-border text-danger p-3 text-sm">
              {hookError}
            </div>
          )}

          {overview.webhooks.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucun webhook pour le moment.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {overview.webhooks.map((w) => {
                const state = webhookStateLabel(w);
                return (
                <li key={w.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium break-all">
                      {w.url} <Badge variant={state.variant}>{state.label}</Badge>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {w.events.join(", ")} · créé le {formatDateTime(w.createdAt)}
                      {w.via === "api" ? " par l'API" : ""}
                      {w.isActive && w.consecutiveFailures > 0
                        ? ` · ${w.consecutiveFailures} échec${w.consecutiveFailures > 1 ? "s" : ""} d'affilée sur ${disableThreshold} avant désactivation`
                        : ""}
                    </p>
                    {state.detail && <p className="text-xs text-muted-foreground mt-1">{state.detail}</p>}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => handleToggleWebhook(w)}
                  >
                    {w.isActive ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    {w.isActive ? "Désactiver" : "Réactiver"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="Supprimer le webhook"
                    disabled={pending}
                    onClick={() => handleDeleteWebhook(w.id, w.url)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="shadow-brand">
        <CardHeader>
          <CardTitle className="text-base">Journal des livraisons</CardTitle>
          <CardDescription>Les 30 dernières livraisons (conservées 30 jours). Six essais au plus par livraison.</CardDescription>
        </CardHeader>
        <CardContent>
          {overview.deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune livraison pour le moment.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {overview.deliveries.map((d) => {
                const status = DELIVERY_STATUS[d.status];
                return (
                  <li key={d.id} className="p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={status.variant}>{status.label}</Badge>
                      <code className="font-mono text-xs">{d.event}</code>
                      <span className="text-xs text-muted-foreground break-all">{d.webhookUrl}</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      {formatDateTime(d.createdAt)} · {d.attempts} essai{d.attempts > 1 ? "s" : ""}
                      {d.responseStatus ? ` · réponse ${d.responseStatus}` : ""}
                      {d.lastError ? ` · ${d.lastError}` : ""}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
