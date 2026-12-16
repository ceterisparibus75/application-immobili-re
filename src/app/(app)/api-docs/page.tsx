import { getFullSession } from "@/lib/auth-session";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Code2, Key, Webhook, BookOpen, Zap, Shield } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { openApiSpec } from "@/lib/openapi";
import { WEBHOOK_DISABLE_THRESHOLD, WEBHOOK_EVENTS, WEBHOOK_EVENT_LABELS } from "@/lib/webhooks/events";
import { MAX_PAGE_SIZE } from "@/lib/public-api/responses";

/** Opérations lues dans la spécification OpenAPI (source unique, jamais recopiées). */
const ENDPOINTS = Object.entries(openApiSpec.paths).flatMap(([path, operations]) =>
  Object.entries(operations as Record<string, { summary: string; tags: string[] }>).map(([method, op]) => ({
    method: method.toUpperCase(),
    path: `/api/v1${path.replace(/\{(\w+)\}/g, ":$1")}`,
    description: op.summary,
    tag: op.tags[0] ?? "",
  }))
);

const METHOD_COLORS: Record<string, string> = {
  GET: "bg-success-soft text-success",
  POST: "bg-info-soft text-info",
  PUT: "bg-warning-soft text-warning",
  DELETE: "bg-danger-soft text-danger",
};

const SIGNATURE_EXAMPLE = `// Node.js — vérifier la signature d'un webhook
import { createHmac, timingSafeEqual } from "crypto";

function verifier(corpsBrut, entete, secret) {
  // entete = "t=1765900000,v1=5f2b…"
  const { t, v1 } = Object.fromEntries(entete.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // rejeu
  const attendu = createHmac("sha256", secret).update(\`\${t}.\${corpsBrut}\`).digest("hex");
  return attendu.length === v1.length && timingSafeEqual(Buffer.from(attendu), Buffer.from(v1));
}`;

export default async function ApiDocsPage() {
  const session = await getFullSession();
  if (!session?.user) redirect("/login");

  return (
    <div className="space-y-8">
      {/* En-tête */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Code2 className="h-6 w-6 text-[var(--color-brand-blue)]" />
            API publique
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Intégrez MyGestia à vos outils via l&apos;API REST. Réservée à l&apos;offre Enterprise.
          </p>
        </div>
        <Button asChild>
          <Link href="/parametres/api">Gérer les clés API et webhooks</Link>
        </Button>
      </div>

      {/* Démarrage rapide */}
      <div className="grid gap-6 md:grid-cols-3">
        <Card className="shadow-brand">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm flex items-center gap-2">
              <Key className="h-4 w-4 text-warning" />
              Authentification
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <p className="text-muted-foreground">
              Un administrateur crée une clé dans Documents et réglages › Clés API et webhooks. Elle n&apos;est affichée
              qu&apos;une fois et ne donne accès qu&apos;aux données de sa société.
            </p>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-xs">Bearer</Badge>
              <code className="bg-muted px-1 rounded">Authorization: Bearer mgk_…</code>
            </div>
            <p className="text-muted-foreground">
              Clé révoquée ou abonnement qui n&apos;est plus Enterprise : accès refusé (401 ou 403). Une clé créée en
              <strong> lecture seule</strong> est refusée (403 <code>READ_ONLY_API_KEY</code>) sur toute requête
              d&apos;écriture (POST, PUT, PATCH, DELETE).
            </p>
          </CardContent>
        </Card>

        <Card className="shadow-brand">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-info" />
              Format de réponse
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="bg-muted/50 rounded-lg p-3 font-mono text-xs leading-relaxed">
              <div className="text-muted-foreground">{"{"}</div>
              <div className="ml-2">&quot;data&quot;: [...],</div>
              <div className="ml-2">&quot;meta&quot;: {"{"} &quot;total&quot;, &quot;page&quot;, &quot;pageSize&quot;, &quot;totalPages&quot; {"}"}</div>
              <div className="text-muted-foreground">{"}"}</div>
            </div>
            <p className="text-xs text-muted-foreground">
              Pagination : <code>page</code> et <code>pageSize</code> ({MAX_PAGE_SIZE} au plus). Erreurs :{" "}
              <code>{"{ \"error\": { \"code\", \"message\" } }"}</code>, messages en français.
            </p>
          </CardContent>
        </Card>

        <Card className="shadow-brand">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm flex items-center gap-2">
              <Shield className="h-4 w-4 text-success" />
              Limites de débit
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-muted-foreground mb-3">Par clé API :</p>
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span>Lecture</span>
                <span className="font-mono tabular-nums">100 req/min</span>
              </div>
              <div className="flex justify-between">
                <span>Écriture (webhooks)</span>
                <span className="font-mono tabular-nums">30 req/min</span>
              </div>
            </div>
            <p className="text-xs text-muted-foreground mt-3">Au-delà : réponse 429 et en-tête Retry-After.</p>
          </CardContent>
        </Card>
      </div>

      {/* Spécification OpenAPI */}
      <Card className="border-[var(--color-brand-cyan)]/30 bg-[var(--color-brand-light)]/20">
        <CardContent className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <Zap className="h-5 w-5 text-[var(--color-brand-cyan)]" />
            <div>
              <p className="text-sm font-semibold">Spécification OpenAPI 3.1</p>
              <p className="text-xs text-muted-foreground">
                Importez-la dans Postman, Insomnia ou tout autre client API (session de l&apos;application ou clé API).
              </p>
            </div>
          </div>
          <code className="text-xs bg-muted px-3 py-1.5 rounded font-mono">/api/v1/openapi</code>
        </CardContent>
      </Card>

      {/* Opérations */}
      <Card className="shadow-brand">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Code2 className="h-4 w-4" />
            Opérations
          </CardTitle>
          <CardDescription>Toutes les opérations disponibles</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-1">
            {ENDPOINTS.map((ep) => (
              <div key={`${ep.method}-${ep.path}`} className="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-accent/50 transition-colors">
                <Badge className={`${METHOD_COLORS[ep.method]} text-xs font-mono w-16 justify-center`}>
                  {ep.method}
                </Badge>
                <code className="text-sm font-mono flex-1 break-all">{ep.path}</code>
                <span className="text-xs text-muted-foreground hidden sm:inline">{ep.description}</span>
                <Badge variant="outline" className="text-xs">{ep.tag}</Badge>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Webhooks */}
      <Card className="shadow-brand">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Webhook className="h-4 w-4" />
            Événements webhook
          </CardTitle>
          <CardDescription>
            Requête POST JSON signée vers votre URL HTTPS publique. Toute réponse 2xx vaut accusé de réception ; sinon
            six essais au plus (après 1 min, 5 min, 30 min, 2 h et 12 h).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2">
            {WEBHOOK_EVENTS.map((event) => (
              <div key={event} className="flex items-center gap-3 p-3 rounded-lg border">
                <code className="text-xs font-mono bg-highlight-soft text-highlight px-2 py-0.5 rounded">{event}</code>
                <span className="text-xs text-muted-foreground">{WEBHOOK_EVENT_LABELS[event]}</span>
              </div>
            ))}
          </div>
          <ul className="text-xs text-muted-foreground list-disc pl-5 space-y-1">
            <li>
              <code>invoice.created</code> : facture validée et numérotée (un brouillon n&apos;émet rien, une quittance
              non plus). <code>invoice.paid</code> : facture entièrement réglée (règlement, rapprochement bancaire,
              paiement en ligne, prélèvement SEPA ou avoir). <code>invoice.overdue</code> : facture passée en retard
              (échéance dépassée). Données : la facture, au format de <code>GET /invoices</code> ; ni avoirs ni
              quittances pour <code>invoice.paid</code> et <code>invoice.overdue</code>.
            </li>
            <li>
              <code>payment.received</code> : règlement enregistré (saisie, rapprochement, virement ventilé, décompte
              d&apos;agence, paiement en ligne, prélèvement). Données : le règlement (montant, date, mode) et sa facture.
              Le rapprochement bancaire d&apos;un règlement déjà saisi n&apos;émet rien de plus.
            </li>
            <li>
              <code>lease.terminated</code> : bail résilié à la sortie effective du locataire (le jour de la sortie
              pour une sortie programmée). Données : le bail, avec sa date de sortie <code>exitDate</code>.
            </li>
            <li>Un événement par changement réel, envoyé seulement une fois l&apos;opération enregistrée.</li>
          </ul>
          <p className="text-xs text-muted-foreground">
            Après {WEBHOOK_DISABLE_THRESHOLD} essais de livraison échoués d&apos;affilée, le webhook est désactivé
            automatiquement et les administrateurs de la société sont prévenus ; il se réactive depuis Paramètres ›
            Clés API et webhooks (le compteur repart à zéro).
          </p>
          <p className="text-xs text-muted-foreground">
            En-têtes : <code>X-MyGestia-Event</code>, <code>X-MyGestia-Delivery</code> (identifiant unique, pour ignorer
            un doublon) et <code>X-MyGestia-Signature: t=&lt;horodatage&gt;,v1=&lt;signature&gt;</code>, où la signature
            est le HMAC-SHA256 hexadécimal de <code>&lt;horodatage&gt;.&lt;corps brut&gt;</code> avec le secret du
            webhook (affiché une seule fois à la création).
          </p>
          <div className="bg-[#0B1120] rounded-xl p-4 overflow-x-auto">
            <pre className="text-sm font-mono text-success leading-relaxed">
              <code>{SIGNATURE_EXAMPLE}</code>
            </pre>
          </div>
        </CardContent>
      </Card>

      {/* Exemple */}
      <Card className="shadow-brand">
        <CardHeader>
          <CardTitle className="text-base">Exemple de requête</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="bg-[#0B1120] rounded-xl p-4 overflow-x-auto">
            <pre className="text-sm font-mono text-success leading-relaxed">
              <code>{`curl "https://app.mygestia.immo/api/v1/buildings?page=1&pageSize=50" \\
  -H "Authorization: Bearer mgk_xxxxxxxx_VOTRE_CLE"`}</code>
            </pre>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
