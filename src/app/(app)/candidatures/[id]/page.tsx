import type { Metadata } from "next";
import type React from "react";
import { getFullSession } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { hasMinRole, requireSocietyAccess } from "@/lib/permissions";
import { formatCurrency, formatDate } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ArrowLeft,
  Building2,
  Calendar,
  CheckCircle2,
  CircleDollarSign,
  FileText,
  Mail,
  Phone,
  User,
} from "lucide-react";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { CandidateStatusBadge } from "@/components/ui/status-badge";
import { CandidateActions } from "./candidate-actions";
import { candidateLeaseHref } from "./candidate-lease-href";
import { ANONYMIZED_LABEL, isAnonymizedEmail } from "@/lib/rgpd-anonymize";
import { isCandidateClosed } from "@/lib/candidate-status";

export const metadata: Metadata = { title: "Candidature" };

function scoreClass(score: number | null) {
  if (score === null) return "border-border bg-muted text-foreground";
  if (score >= 70) return "border-success-border bg-success-soft text-success";
  if (score >= 40) return "border-warning-border bg-warning-soft text-warning";
  return "border-danger-border bg-danger-soft text-danger";
}

function jsonStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export default async function CandidatureDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");

  const cookieStore = await cookies();
  const societyId = cookieStore.get("active-society-id")?.value;
  if (!societyId) redirect("/");

  const access = await requireSocietyAccess(session.user.id, societyId, "GESTIONNAIRE");
  // Restauration d'un locataire archivé et réouverture d'un dossier clos :
  // même niveau que les actions (GESTIONNAIRE).
  const canEdit = Boolean(access?.role && hasMinRole(access.role, "GESTIONNAIRE"));

  const { id } = await params;
  const candidate = await prisma.candidate.findFirst({
    where: { id, societyId },
    include: {
      activities: { orderBy: { createdAt: "desc" } },
    },
  });

  if (!candidate) notFound();

  const lot = candidate.lotId
    ? await prisma.lot.findFirst({
        where: { id: candidate.lotId, building: { societyId } },
        select: {
          id: true,
          number: true,
          lotType: true,
          area: true,
          currentRent: true,
          building: { select: { id: true, name: true, city: true } },
        },
      })
    : null;

  // A369 : état du locataire créé — une fiche archivée n'est plus accessible.
  const convertedTenant = candidate.convertedTenantId
    ? await prisma.tenant.findFirst({
        where: { id: candidate.convertedTenantId, societyId },
        select: { id: true, deletedAt: true, email: true, displayName: true },
      })
    : null;
  const activeTenantId = convertedTenant && !convertedTenant.deletedAt ? convertedTenant.id : null;
  const convertedTenantArchivedAt = candidate.convertedTenantId && !activeTenantId
    ? (convertedTenant?.deletedAt ?? null)
    : null;
  // Fiche introuvable (supprimée ou hors société) : libellé distinct de l'archivage.
  const convertedTenantMissing = Boolean(candidate.convertedTenantId && !convertedTenant);
  const convertedTenantArchived = Boolean(convertedTenant?.deletedAt);
  // Restauration proposée seulement pour une fiche archivée encore présente et
  // non anonymisée (RGPD) ; l'action refait tous les contrôles sous verrou.
  const restorableTenantId = convertedTenant?.deletedAt
    && !isAnonymizedEmail(convertedTenant.email)
    && convertedTenant.displayName !== ANONYMIZED_LABEL
    ? convertedTenant.id
    : null;

  // A370 : le bail complet est prérempli avec le lot visé et le locataire créé.
  const leaseHref = candidateLeaseHref({ lotId: lot?.id ?? null, tenantId: activeTenantId });

  // A566 : dossier refusé ou désisté — conversion masquée, réouverture proposée.
  const closedStatus = isCandidateClosed(candidate.status)
    ? (candidate.status as "REJECTED" | "WITHDRAWN")
    : null;

  const tags = jsonStringArray(candidate.tags);
  const documents = jsonStringArray(candidate.documents);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="flex items-start gap-3">
          <Button aria-label="Retour" asChild variant="ghost" size="icon" className="shrink-0">
            <Link href="/candidatures">
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">
                {candidate.firstName} {candidate.lastName}
              </h1>
              <CandidateStatusBadge status={candidate.status} />
            </div>
            <div className="flex flex-wrap gap-3 text-sm text-muted-foreground">
              {candidate.email && (
                <span className="inline-flex items-center gap-1.5">
                  <Mail className="h-4 w-4" />
                  {candidate.email}
                </span>
              )}
              {candidate.phone && (
                <span className="inline-flex items-center gap-1.5">
                  <Phone className="h-4 w-4" />
                  {candidate.phone}
                </span>
              )}
              {candidate.source && <span>Source : {candidate.source}</span>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="gap-1.5">
            <Link href="/location/mise-en-location">
              <CheckCircle2 className="h-4 w-4" />
              Parcours location
            </Link>
          </Button>
          <Button asChild variant="outline" className="gap-1.5">
            <Link href={leaseHref}>
              <FileText className="h-4 w-4" />
              Préparer un bail
            </Link>
          </Button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Dossier candidat</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Info label="Nom complet" value={`${candidate.firstName} ${candidate.lastName}`} icon={User} />
              <Info label="Entreprise" value={candidate.company ?? "—"} icon={Building2} />
              <Info
                label="Revenus mensuels"
                value={candidate.monthlyIncome ? formatCurrency(candidate.monthlyIncome) : "Non renseigné"}
                icon={CircleDollarSign}
              />
              <Info label="Garant" value={candidate.guarantorName ?? "Non renseigné"} icon={User} />
              <Info
                label="Emménagement souhaité"
                value={candidate.desiredMoveIn ? formatDate(candidate.desiredMoveIn) : "Non renseigné"}
                icon={Calendar}
              />
              <div className="space-y-1.5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Score</p>
                <Badge variant="outline" className={scoreClass(candidate.score)}>
                  {candidate.score !== null ? `${candidate.score}/100` : "Non scoré"}
                </Badge>
              </div>
            </CardContent>
          </Card>

          {lot && (
            <Card>
              <CardHeader>
                <CardTitle>Lot visé</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <Info label="Immeuble" value={`${lot.building.name} · ${lot.building.city}`} icon={Building2} />
                <Info label="Lot" value={`Lot ${lot.number} · ${lot.area} m²`} icon={FileText} />
                <Info
                  label="Loyer actuel"
                  value={lot.currentRent ? formatCurrency(lot.currentRent) : "Non renseigné"}
                  icon={CircleDollarSign}
                />
                <div className="flex items-end">
                  <Button asChild variant="outline" className="w-full">
                    <Link href={`/patrimoine/immeubles/${lot.building.id}`}>Ouvrir l&apos;immeuble</Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Notes et pièces</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Notes internes</p>
                <p className="mt-1 whitespace-pre-wrap text-sm">{candidate.notes || "Aucune note pour l'instant."}</p>
              </div>
              {tags.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {tags.map((tag) => (
                    <Badge key={tag} variant="secondary">{tag}</Badge>
                  ))}
                </div>
              )}
              <p className="text-sm text-muted-foreground">
                {documents.length} document{documents.length > 1 ? "s" : ""} référencé{documents.length > 1 ? "s" : ""} dans le dossier.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Historique</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {candidate.activities.length === 0 ? (
                <p className="text-sm text-muted-foreground">Aucune activité enregistrée.</p>
              ) : (
                candidate.activities.map((activity) => (
                  <div key={activity.id} className="rounded-lg border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Badge variant="outline">{activity.type.replaceAll("_", " ")}</Badge>
                      <span className="text-xs text-muted-foreground">{formatDate(activity.createdAt)}</span>
                    </div>
                    {activity.content && <p className="mt-2 text-sm">{activity.content}</p>}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Suite opérationnelle</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Une fois le dossier validé, créez le locataire avec ses coordonnées et son score de risque, puis finalisez le bail depuis le module baux.
              </p>
              <CandidateActions
                societyId={societyId}
                candidateId={candidate.id}
                contact={{
                  firstName: candidate.firstName,
                  lastName: candidate.lastName,
                  email: candidate.email,
                  phone: candidate.phone,
                  company: candidate.company,
                }}
                convertedTenantId={activeTenantId}
                convertedTenantArchived={convertedTenantArchived}
                convertedTenantMissing={convertedTenantMissing}
                convertedTenantArchivedAt={convertedTenantArchivedAt ? formatDate(convertedTenantArchivedAt) : null}
                restorableTenantId={restorableTenantId}
                canEdit={canEdit}
                closedStatus={closedStatus}
              />
              <Button asChild variant="outline" className="w-full">
                <Link href={leaseHref}>Créer un bail complet</Link>
              </Button>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function Info({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="rounded-lg border bg-muted/20 p-3">
      <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>
      <p className="mt-1 text-sm font-medium">{value}</p>
    </div>
  );
}
