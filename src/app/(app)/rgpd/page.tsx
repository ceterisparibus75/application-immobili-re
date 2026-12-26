import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getFullSession } from "@/lib/auth-session";
import { hasMinRole, requireSocietyAccess } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Badge } from "@/components/ui/badge";
import { Shield, FileText, UserCheck, Plus, Download } from "lucide-react";
import Link from "next/link";
import { GdprRequestStatusBadge } from "@/components/ui/status-badge";
import { GDPR_STALE_MS, GDPR_INTERRUPTED_STATUS, GDPR_REQUEST_TYPE_LABELS } from "@/lib/labels/gdpr-request-status";
import { GdprRequestActions } from "./gdpr-request-actions";

import { attestRequester } from "@/actions/rgpd-identity";
export const metadata = { title: "RGPD" };

/** Une prise en charge « En cours » plus ancienne est reprenable (même délai que la route). */
function staleProcessingCutoff(): number {
  return Date.now() - GDPR_STALE_MS;
}

export default async function RgpdPage({ searchParams }: { searchParams: Promise<{ verification?: string; demande?: string; unique?: string }> }) {
  const { verification, demande, unique } = await searchParams;
  const h = await headers();
  const societyId = h.get("x-society-id");
  const session = await getFullSession();

  let requests: Awaited<ReturnType<typeof prisma.gdprRequest.findMany>> = [];
  let records: Awaited<ReturnType<typeof prisma.dataProcessingRecord.findMany>> = [];
  let consents = 0;
  // Comptés sur TOUTES les demandes de la société, pas sur les 20 affichées (A255).
  let pendingCount = 0;
  let filesPendingCount = 0;
  let interruptedCount = 0;
  // Demandes commencées et non terminées (revue adverse du 16/12/2026) :
  // affichées en tête quel que soit leur âge, sinon une demande interrompue
  // sortie des 20 plus récentes devenait invisible.
  let startedRequests: typeof requests = [];
  let canProcess = false;
  let focused: (typeof requests)[number] | null = null;

  if (societyId && session?.user?.id) {
    try {
      const access = await requireSocietyAccess(session.user.id, societyId, { minRole: "ADMIN_SOCIETE", module: "rgpd", permission: "read" });
      // Même rôle que la route de traitement (/api/rgpd/requests/[id]/process).
      canProcess = hasMinRole(access.role, "ADMIN_SOCIETE");
      if (typeof demande === "string" && demande.length > 0 && demande.length <= 128) {
        focused = await prisma.gdprRequest.findFirst({ where: { id: demande, societyId } });
      }
      [requests, startedRequests, records, consents, pendingCount, filesPendingCount, interruptedCount] = await Promise.all([
        prisma.gdprRequest.findMany({
          where: { societyId },
          orderBy: { createdAt: "desc" },
          take: 20,
        }),
        prisma.gdprRequest.findMany({
          where: { societyId, status: { in: [GDPR_INTERRUPTED_STATUS, "files_pending", "processing"] } },
          orderBy: { createdAt: "asc" },
          take: 100,
        }),
        prisma.dataProcessingRecord.findMany({
          where: { isActive: true },
          orderBy: { purpose: "asc" },
        }),
        prisma.consent.count({ where: { isGranted: true, revokedAt: null } }),
        prisma.gdprRequest.count({ where: { societyId, status: "pending" } }),
        prisma.gdprRequest.count({ where: { societyId, status: "files_pending" } }),
        prisma.gdprRequest.count({ where: { societyId, status: GDPR_INTERRUPTED_STATUS } }),
      ]);
    } catch {
      // permission denied
    }
  }

  // Interrompues d'abord, puis les autres demandes commencées, puis les plus récentes (sans doublon).
  const startedIds = new Set(startedRequests.map((r) => r.id));
  const displayed = unique === "1" ? (focused ? [focused] : []) : [
    ...startedRequests.filter((r) => r.status === GDPR_INTERRUPTED_STATUS),
    ...startedRequests.filter((r) => r.status !== GDPR_INTERRUPTED_STATUS),
    ...requests.filter((r) => !startedIds.has(r.id)),
  ];
  if (focused && !displayed.some(r => r.id === focused?.id)) displayed.unshift(focused);
  const pendingDetail = [
    interruptedCount > 0 ? `${interruptedCount} demande(s) interrompue(s) à reprendre ou à clôturer` : null,
    filesPendingCount > 0 ? `${filesPendingCount} effacement(s) : fichiers en cours de suppression` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const staleBefore = staleProcessingCutoff();
  const isActionable = (r: (typeof requests)[number]) =>
    r.status === "pending" ||
    r.status === "interrupted" ||
    (r.status === "processing" && new Date(r.updatedAt).getTime() < staleBefore);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">RGPD</h1>
          {verification === "refusee" && <p role="alert">Attestation refusée. Vérifiez votre mot de passe ou réessayez plus tard.</p>}
          <p className="text-muted-foreground">
            Registre des traitements, droits des personnes et consentements
          </p>
        </div>
        <Button asChild size="sm">
          <Link href="/rgpd/demandes/nouvelle">
            <Plus className="h-4 w-4" />
            Enregistrer une demande
          </Link>
        </Button>
      </div>

      {/* KPIs */}
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Demandes en attente"
          value={pendingCount}
          icon={UserCheck}
          tone="warning"
          detail={pendingDetail || undefined}
        />
        <StatCard label="Traitements actifs" value={records.length} icon={FileText} tone="info" />
        <StatCard label="Consentements actifs" value={consents} icon={Shield} tone="success" />
      </div>

      {/* Demandes de droits */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              <UserCheck className="h-4 w-4" />
              Demandes d&apos;exercice des droits
            </CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          {displayed.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">
              Aucune demande enregistrée
            </p>
          ) : (
            <div className="divide-y">
              {displayed.map((r) => (
                <div
                  key={r.id}
                  id={`demande-${r.id}`}
                  className="flex scroll-mt-24 items-center justify-between gap-4 py-3 target:bg-muted"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{r.requesterName}</span>
                      <Badge variant="outline" className="text-xs">
                        {GDPR_REQUEST_TYPE_LABELS[r.requestType] ?? r.requestType}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {r.requesterEmail}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {canProcess && societyId && !r.identityVerifiedAt && r.status !== "refused" &&
                      <form action={attestRequester.bind(null, societyId, r.id)} className="space-y-1">
                        <label className="text-sm"><input type="checkbox" required name="verified" /> Identité vérifiée par un canal indépendant</label>
                        <label className="block text-sm">Votre mot de passe <input className="rounded border p-1" type="password" autoComplete="current-password" name="currentPassword" required /></label>
                        <button className="block underline">Consigner ma vérification</button>
                      </form>}
                    {r.identityVerifiedAt && canProcess && (r.requestType === "access" ||
                      r.requestType === "portability") && (
                      <a
                        href={`/api/rgpd/requests/${r.id}/export`}
                        className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-muted transition-colors"
                        title="Exporter les données du locataire"
                      >
                        <Download className="h-3 w-3" />
                        Exporter
                      </a>
                    )}
                    {canProcess && isActionable(r) ? (
                      <GdprRequestActions
                        requestId={r.id}
                        requestType={r.requestType}
                        requesterName={r.requesterName}
                        // Traitement commencé (interrompu ou prise en charge
                        // périmée) : reprise seule, refus impossible (A253).
                        canRefuse={r.status === "pending"}
                        // Issue d'une reprise impossible (même adresse, bail
                        // en cours) : clôture manuelle motivée, interrompues seules.
                        canCloseManually={r.status === GDPR_INTERRUPTED_STATUS}
                      />
                    ) : null}
                    <GdprRequestStatusBadge status={r.status} />
                    <span className="text-xs text-muted-foreground">
                      {new Date(r.createdAt).toLocaleDateString("fr-FR")}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Registre des traitements */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileText className="h-4 w-4" />
            Registre des traitements
          </CardTitle>
        </CardHeader>
        <CardContent>
          {records.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">
              Registre vide
            </p>
          ) : (
            <div className="divide-y">
              {records.map((record) => (
                <div key={record.id} className="py-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-medium">{record.purpose}</p>
                    <Badge variant="outline" className="text-xs">
                      {record.retentionDays} jours
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Base légale : {record.legalBasis}
                  </p>
                  {record.dataCategories.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {record.dataCategories.map((cat) => (
                        <Badge key={cat} variant="secondary" className="text-xs">
                          {cat}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Durées de conservation */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-4 w-4" />
            Durées de conservation légales
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2 text-sm">
            {[
              { label: "Locataire actif", value: "Conservation illimitée" },
              { label: "Locataire archivé", value: "5 ans après fin de bail" },
              { label: "Document d'identité", value: "3 ans après fin de relation" },
              { label: "Donnée bancaire", value: "10 ans (obligation légale)" },
              { label: "Journal d'audit", value: "1 an" },
              { label: "Consentement", value: "3 ans après révocation" },
            ].map((row) => (
              <div key={row.label} className="flex items-center justify-between border-b pb-2 last:border-0">
                <span className="text-muted-foreground">{row.label}</span>
                <span className="font-medium">{row.value}</span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
