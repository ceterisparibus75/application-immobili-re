import { LeaseReturn } from "@/components/baux/list-return";
import { splitStorageEnabled } from "@/lib/baux-trial";
import { requirePageSocietyContext } from "@/lib/active-society";
import { canManageModule } from "@/lib/permissions";
import { getLeaseById, getLeaseFinancialSummary, getLeaseDocuments } from "@/actions/lease";
import { getActiveTenants } from "@/actions/tenant";
import { getLeaseIndexationOverview } from "@/actions/rent-revision";
import { getLeaseRentSimulation } from "@/actions/rent-simulation";
import { getSocietyRevisions } from "@/actions/rent-revision-list";
import { getLeaseIndexationArrears } from "@/actions/indexation-arrears";
import { ARREARS_REGIMES } from "@/lib/indexation-arrears";
import { RentSimulator } from "@/components/revisions/rent-simulator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  Briefcase,
  Building2,
  CheckCircle2,
  Mail,
  Pencil,
  Phone,
  Receipt,
  User,
  AlertTriangle,
  ExternalLink,
} from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import type {
  LeaseType,
  LeaseDestination,
  PaymentFrequency,
  TenantEntityType,
} from "@/generated/prisma/client";
import { DeleteLeaseButton } from "./_components/delete-lease-button";
import { RentValuationPanelWrapper } from "./_components/rent-valuation-wrapper";
import { LeaseTimelineBar } from "./_components/lease-timeline-bar";
import { LotTimeline } from "@/components/lease-projections";
import { LeaseReceipt } from "./_components/lease-receipt";
import { LeaseDetailTabs } from "./_components/lease-detail-tabs";
import { LeaseIndexationArrearsCard } from "./_components/lease-indexation-arrears-card";
import { getLeaseTermStatus, naturalPersonLessorOf } from "@/lib/lease-term";
import {
  IS_FURNISHED_FILL_LINK_LABEL,
  IS_FURNISHED_MISSING_WARNING,
  isFurnishedFillHref,
  showFurnishedMissingBanner,
} from "@/lib/lease-furnished";
import { isLeaseRevisable } from "@/lib/rent-revision-proposal";
import { LEASE_STATUS_LABELS, LEASE_STATUS_VARIANTS } from "@/lib/labels/lease-status";
import { getLeaseExitSummary } from "@/actions/lease-exit";
import { exitEventDescriptionForDisplay } from "@/lib/lease-exit";
import { LeaseExitPanel } from "./_components/lease-exit-panel";

const TYPE_LABELS: Record<LeaseType, string> = {
  HABITATION: "Bail d'habitation (loi 1989)",
  MEUBLE: "Bail meublé (ALUR)",
  ETUDIANT: "Bail étudiant meublé (9 mois)",
  MOBILITE: "Bail mobilité (ELAN)",
  COLOCATION: "Bail colocation",
  SAISONNIER: "Location saisonnière",
  LOGEMENT_FONCTION: "Logement de fonction",
  ANAH: "Convention ANAH",
  CIVIL: "Bail civil (Code civil)",
  GLISSANT: "Bail glissant",
  SOUS_LOCATION: "Sous-location",
  COMMERCIAL_369: "Bail commercial 3/6/9",
  DEROGATOIRE: "Bail dérogatoire",
  PRECAIRE: "Convention d'occupation précaire",
  BAIL_PROFESSIONNEL: "Bail professionnel",
  MIXTE: "Bail mixte",
  EMPHYTEOTIQUE: "Bail emphytéotique",
  CONSTRUCTION: "Bail à construction",
  REHABILITATION: "Bail à réhabilitation",
  BRS: "Bail réel solidaire (OFS)",
  RURAL: "Bail rural",
};

const DESTINATION_LABELS: Record<LeaseDestination, string> = {
  HABITATION: "Habitation",
  BUREAU: "Bureau",
  COMMERCE: "Commerce",
  ACTIVITE: "Activité",
  ENTREPOT: "Entrepôt",
  INDUSTRIEL: "Industriel",
  PROFESSIONNEL: "Professionnel",
  MIXTE: "Mixte",
  PARKING: "Parking",
  TERRAIN: "Terrain",
  AGRICOLE: "Agricole",
  HOTELLERIE: "Hôtellerie",
  EQUIPEMENT: "Équipement",
  AUTRE: "Autre",
};

const FREQUENCY_LABELS: Record<PaymentFrequency, string> = {
  MENSUEL: "Mensuel",
  TRIMESTRIEL: "Trimestriel",
  SEMESTRIEL: "Semestriel",
  ANNUEL: "Annuel",
};

const FREQ_PERIOD_LABELS: Record<string, string> = {
  MENSUEL: "mois",
  TRIMESTRIEL: "trimestre",
  SEMESTRIEL: "semestre",
  ANNUEL: "an",
};

function tenantName(t: {
  entityType: TenantEntityType;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}) {
  return t.entityType === "PERSONNE_MORALE"
    ? (t.companyName ?? "—")
    : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || "—";
}

export default async function BailDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ tab?: string | string[] }>;
}) {
  const { id } = await params;
  const initialTab = (await searchParams)?.tab === "loyer" ? "loyer" : "contrat";
  const headersList = await headers();
  const { societyId, access } = await requirePageSocietyContext(headersList.get("x-society-id"), { module: "baux", permission: "read" });
  // Signature électronique : envoi, vérification et récupération réservés au
  // rôle GESTIONNAIRE (mêmes droits que les actions serveur).
  const canManageSignatures = canManageModule(access, "documents");
  // Droit de modification (GESTIONNAIRE et plus), indépendant de l'état du bail : « Classer le
  // courrier » d'une révision reste possible sur un bail résilié (relecture R21).
  const canEditRevisions = canManageModule(access, "baux");

  const [lease, financialSummary, leaseDocuments, indexationResult, activeTenants, simulationResult, revisionsResult, arrearsResult, exitSummary] = await Promise.all([
    getLeaseById(societyId, id),
    getLeaseFinancialSummary(societyId, id),
    getLeaseDocuments(societyId, id),
    getLeaseIndexationOverview(societyId, id),
    getActiveTenants(societyId),
    getLeaseRentSimulation(societyId, { leaseId: id, years: 3 }),
    getSocietyRevisions(societyId, { leaseId: id, limit: 50 }),
    getLeaseIndexationArrears(societyId, id),
    getLeaseExitSummary(societyId, id),
  ]);
  if (!lease) notFound();

  const isActive = lease.status === "EN_COURS";
  // B11 : terme dépassé sans congé → reconduction / prolongation tacite.
  const term = getLeaseTermStatus({ ...lease, naturalPersonLessor: naturalPersonLessorOf(lease) });
  // eslint-disable-next-line react-hooks/purity
  const nowMs = Date.now();

  const leaseRevisions = revisionsResult.success && revisionsResult.data ? revisionsResult.data : [];
  // Révision validée à effet futur : le bail porte déjà le nouveau loyer
  // (currentRentHT), le loyer en vigueur reste l'ancien jusqu'à la date d'effet.
  const nextValidated = leaseRevisions
    .filter((r) => r.status === "VALIDEE" && r.effectiveDate.getTime() > nowMs)
    .sort((a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime())[0];
  const upcomingRent = nextValidated
    ? {
        inForceRentHT: nextValidated.previousRentHT,
        upcomingRentHT: nextValidated.newRentHT,
        effectiveDate: nextValidated.effectiveDate.toISOString(),
      }
    : null;

  const primaryLotId =
    lease.leaseLots.find((ll) => ll.isPrimary)?.lot.id ?? lease.lot.id;
  const attachedLeasePdf = leaseDocuments.find((doc) => doc.category === "bail");
  const leaseFileUrl =
    lease.leaseFileUrl ??
    (attachedLeasePdf?.storagePath
      ? `/api/storage/view?path=${encodeURIComponent(attachedLeasePdf.storagePath)}`
      : attachedLeasePdf?.fileUrl ?? null);

  return (
    <div className="space-y-6">
      <Link className="inline-block underline" href={`/baux/${lease.id}/controle`}>Contrôler le dossier, les loyers et la sortie</Link>
      {/* ── Header ────────────────────────────────────────────────────────── */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-4">
          <LeaseReturn societyId={societyId}/>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold tracking-tight">
                {tenantName(lease.tenant)}
              </h1>
              <Badge variant={LEASE_STATUS_VARIANTS[lease.status]}>
                {LEASE_STATUS_LABELS[lease.status]}
              </Badge>
              {term.shortLabel && (
                <Badge variant="outline" title={term.detail ?? undefined}>
                  {term.shortLabel}
                </Badge>
              )}
            </div>
            <p className="text-muted-foreground">
              {lease.lot.building.name} —{" "}
              {lease.leaseLots.length > 1
                ? `${lease.leaseLots.length} lots`
                : `Lot ${lease.lot.number}`}
              , {lease.lot.building.city}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isActive && (
            <Button variant="outline" asChild>
              <Link href={`/baux/${lease.id}/modifier`}>
                <Pencil className="h-4 w-4" />
                Modifier
              </Link>
            </Button>
          )}
          <DeleteLeaseButton
            societyId={societyId}
            leaseId={lease.id}
            leaseStatus={lease.status}
          />
        </div>
      </div>

      {term.detail && (
        <div className="rounded-md border border-info-border bg-info-soft p-3 text-sm text-info">
          {term.detail}
        </div>
      )}

      {/* Colocation / sous-location sans « Logement meublé » : règle antérieure appliquée,
          terme à vérifier (décision du 16/12/2026 « ancienne règle + avertissement ») ;
          rien sur un bail résilié ou terminé (relecture R14, showFurnishedMissingBanner). */}
      {showFurnishedMissingBanner(lease, term) && (
        <div role="alert" className="rounded-md border border-warning-border bg-warning-soft p-3 text-sm text-warning">
          {IS_FURNISHED_MISSING_WARNING}.{" "}
          <Link href={isFurnishedFillHref(lease.id)} className="underline">{IS_FURNISHED_FILL_LINK_LABEL}</Link>
        </div>
      )}

      {/* ── Timeline de progression ────────────────────────────────────────── */}
      {lease.endDate && (
        <LeaseTimelineBar
          startDate={lease.startDate}
          endDate={term.currentTermEnd ?? lease.endDate}
          now={nowMs}
          rentRevisions={(lease.rentRevisions ?? []).filter((r) => r.status === "VALIDEE").map((r) => ({
            effectiveDate: r.effectiveDate,
          }))}
          rentSteps={(lease.rentSteps ?? []).map((s) => ({
            startDate: s.startDate,
            amount: s.rentHT,
          }))}
        />
      )}

      {/* ── Contenu principal ─────────────────────────────────────────────── */}
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Onglets (2/3) */}
        <div className="lg:col-span-2">
          <LeaseDetailTabs
            initialTab={initialTab}
            splitStorage={splitStorageEnabled()}
            leaseId={lease.id}
            societyId={societyId}
            canManageSignatures={canManageSignatures}
            lotId={lease.lot.id}
            isActive={isActive}
            canEdit={canEditRevisions}
            tenantId={lease.tenant.id}
            primaryLotId={primaryLotId}
            currentRentHT={lease.currentRentHT}
            contrat={{
              commercial369: lease.leaseType === "COMMERCIAL_369",
              leaseTypeLabel: TYPE_LABELS[lease.leaseType],
              destinationLabel: lease.destination
                ? (DESTINATION_LABELS[lease.destination as LeaseDestination] ?? lease.destination)
                : "Non renseignée",
              frequencyLabel: FREQUENCY_LABELS[lease.paymentFrequency],
              freqPeriodLabel: FREQ_PERIOD_LABELS[lease.paymentFrequency] ?? "mois",
              startDate: lease.startDate,
              endDate: lease.endDate ?? null,
              durationMonths: lease.durationMonths,
              rentFreeMonths: lease.rentFreeMonths ?? null,
              entryFee: lease.entryFee ?? null,
              entryDate: lease.entryDate ?? null,
              exitDate: lease.exitDate ?? null,
              tenantWorksClauses: lease.tenantWorksClauses ?? null,
              leaseNumber: lease.leaseNumber ?? null,
              leaseTemplateName: lease.leaseTemplate?.name ?? null,
              baseRentHT: lease.baseRentHT,
              currentRentHT: lease.currentRentHT,
              vatApplicable: lease.vatApplicable,
              vatRate: lease.vatRate ?? 0,
              depositAmount: lease.depositAmount,
              indexType: lease.indexType ?? null,
              baseIndexValue: lease.baseIndexValue ?? null,
              baseIndexQuarter: lease.baseIndexQuarter ?? null,
              revisionFrequency: lease.revisionFrequency ?? 12,
            }}
            loyer={{
              rentSteps: lease.rentSteps.map((s) => ({
                ...s,
                startDate: s.startDate.toISOString(),
                endDate: s.endDate?.toISOString() ?? null,
              })),
              rentStepsCount: lease._count.rentSteps,
              provisions: lease.chargeProvisions,
              revisions: leaseRevisions,
              rentRevisionsCount: lease._count.rentRevisions,
              upcomingRent,
              leaseStartDate: lease.startDate.toISOString(),
              leaseEndDate: lease.endDate?.toISOString() ?? null,
              leaseVatRate: lease.vatRate ?? 20,
              leaseVatApplicable: lease.vatApplicable,
              paymentFrequency: lease.paymentFrequency,
              indexationClauses: lease.indexType
                ? {
                    upOnly: lease.indexationUpOnly,
                    floorPct: lease.indexationFloorPct,
                    capPct: lease.indexationCapPct,
                  }
                : null,
            }}
            vie={{
              currentStatus: lease.status,
              tenants: activeTenants,
              tenantHistories: lease.tenantHistories,
              // Sorties de sous-location enregistrées sous l'ancienne règle : art. 22 retiré à l'affichage.
              legalEvents: lease.legalEvents.map((event) => ({
                ...event,
                description: exitEventDescriptionForDisplay(lease.leaseType, event),
              })),
              legalEventsCount: lease._count.legalEvents,
              inspections: lease.inspections,
              inspectionsCount: lease._count.inspections,
              leaseLots: lease.leaseLots.map((ll) => ({
                id: ll.lot.id,
                number: ll.lot.number,
                area: ll.lot.area,
                isPrimary: ll.isPrimary,
                building: ll.lot.building,
              })),
            }}
            documents={{
              leaseFileUrl,
              // getLeaseById ne renvoie jamais l'identifiant d'enveloppe
              // DocuSign : seulement `envelopeAttached` (A557) et
              // `statusCheckAbandoned` (A558).
              signatureRequests: (lease.signatureRequests ?? []).map((sr) => ({
                ...sr,
                createdAt:
                  sr.createdAt instanceof Date
                    ? sr.createdAt.toISOString()
                    : String(sr.createdAt),
                signedAt:
                  sr.signedAt instanceof Date
                    ? sr.signedAt.toISOString()
                    : sr.signedAt
                      ? String(sr.signedAt)
                      : null,
                declinedAt:
                  sr.declinedAt instanceof Date
                    ? sr.declinedAt.toISOString()
                    : sr.declinedAt
                      ? String(sr.declinedAt)
                      : null,
                voidedAt:
                  sr.voidedAt instanceof Date
                    ? sr.voidedAt.toISOString()
                    : sr.voidedAt
                      ? String(sr.voidedAt)
                      : null,
              })),
              amendments: lease.amendments,
              amendmentDocuments: lease.documents,
              amendmentsCount: lease._count.amendments,
              leaseDocuments,
            }}
            indexation={indexationResult.success && indexationResult.data ? indexationResult.data : null}
            rentValuationSlot={
              <RentValuationPanelWrapper leaseId={lease.id} societyId={societyId} />
            }
            simulationSlot={
              !lease.indexType ? null : isLeaseRevisable(lease.status) ? (
                <RentSimulator
                  societyId={societyId}
                  leaseId={lease.id}
                  initial={simulationResult.success && simulationResult.data ? simulationResult.data : null}
                />
              ) : (
                // Bail inactif (motif LEASE_INACTIVE du moteur de révision) : ni simulation ni projection (A196).
                <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">
                  Simulation d&apos;indexation indisponible : le bail n&apos;est plus en cours.
                </p>
              )
            }
            arrearsSlot={
              arrearsResult.success && arrearsResult.data && ARREARS_REGIMES.has(arrearsResult.data.regime) ? (
                <LeaseIndexationArrearsCard arrears={arrearsResult.data} />
              ) : null
            }
          />
        </div>

        {/* ── Sidebar (1/3) ────────────────────────────────────────────────── */}
        <div className="space-y-6">
          {/* Sortie du locataire (B7) */}
          {exitSummary && (
            <LeaseExitPanel
              societyId={societyId}
              leaseId={lease.id}
              leaseType={lease.leaseType}
              isFurnished={lease.isFurnished}
              leaseStartDate={lease.startDate.toISOString()}
              currentTermEnd={term.currentTermEnd?.toISOString() ?? null}
              summary={exitSummary}
            />
          )}

          {/* Locataire */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <User className="h-4 w-4" />
                Locataire
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div>
                <p className="text-sm font-medium">{tenantName(lease.tenant)}</p>
                <p className="text-xs text-muted-foreground">
                  {lease.tenant.entityType === "PERSONNE_MORALE"
                    ? "Personne morale"
                    : "Personne physique"}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Email</p>
                <p className="text-sm">{lease.tenant.email}</p>
              </div>
              {lease.tenant.phone && (
                <div>
                  <p className="text-xs text-muted-foreground">Téléphone</p>
                  <p className="text-sm">{lease.tenant.phone}</p>
                </div>
              )}
              {lease.tenant.mobile && (
                <div>
                  <p className="text-xs text-muted-foreground">Mobile</p>
                  <p className="text-sm">{lease.tenant.mobile}</p>
                </div>
              )}
              <Button variant="outline" size="sm" className="w-full mt-2" asChild>
                <Link href={`/locataires/${lease.tenant.id}`}>
                  Voir la fiche locataire
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Bien(s) loué(s) */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Building2 className="h-4 w-4" />
                {lease.leaseLots.length > 1
                  ? `Biens loués (${lease.leaseLots.length})`
                  : "Bien loué"}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {lease.leaseLots.length > 1 && <LotTimeline key={JSON.stringify([societyId,lease.id])}
                lots={lease.leaseLots.map(({lot})=>({id:lot.id,number:String(lot.number)}))}
                start={lease.startDate.toISOString().slice(0,10)} end={lease.endDate?.toISOString().slice(0,10) ?? ""}/>}
              {lease.leaseLots.map((ll, idx) => (
                <div key={ll.lot.id} className={idx > 0 ? "border-t pt-3" : ""}>
                  <div className="flex items-center gap-2 mb-1">
                    <p className="text-sm font-medium">N° {ll.lot.number}</p>
                    {ll.isPrimary && lease.leaseLots.length > 1 && (
                      <Badge variant="outline" className="text-xs">
                        Principal
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {ll.lot.building.name} — {ll.lot.building.city}
                    {ll.lot.building.postalCode
                      ? ` (${ll.lot.building.postalCode})`
                      : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">{ll.lot.area} m²</p>
                  <Button
                      variant="ghost"
                      size="sm"
                      className="w-full mt-1 text-xs h-7" asChild>
                    <Link
                    href={`/patrimoine/immeubles/${ll.lot.building.id}/lots/${ll.lot.id}`}
                  >
                      Voir le lot
                    </Link>
                  </Button>
                </div>
              ))}
              {lease.leaseLots.length > 1 && (
                <div className="border-t pt-2">
                  <p className="text-xs text-muted-foreground">
                    Surface totale :{" "}
                    {lease.leaseLots.reduce((sum, ll) => sum + ll.lot.area, 0)} m²
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          <LeaseReceipt societyId={societyId} leaseId={lease.id} tenantId={lease.tenant.id} term={term} />

          {/* Récapitulatif financier */}
          {financialSummary && financialSummary.nbFactures > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Receipt className="h-4 w-4" />
                  Récapitulatif financier
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div>
                  <p className="text-xs text-muted-foreground">Total facturé TTC</p>
                  <p className="text-sm font-semibold">
                    {financialSummary.totalFactureTTC.toLocaleString("fr-FR", {
                      maximumFractionDigits: 2,
                    })}{" "}
                    €
                  </p>
                </div>
                {financialSummary.totalAvoir > 0 && (
                  <div>
                    <p className="text-xs text-muted-foreground">Total avoirs</p>
                    <p className="text-sm font-semibold text-success">
                      -{financialSummary.totalAvoir.toLocaleString("fr-FR", {
                        maximumFractionDigits: 2,
                      })}{" "}
                      €
                    </p>
                  </div>
                )}
                <div>
                  <p className="text-xs text-muted-foreground">Total encaissé</p>
                  <p className="text-sm font-semibold text-success">
                    {financialSummary.totalEncaisse.toLocaleString("fr-FR", {
                      maximumFractionDigits: 2,
                    })}{" "}
                    €
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground flex items-center gap-1">
                    {financialSummary.tenantBalance > 0 ? (
                      <AlertTriangle className="h-3 w-3 text-destructive" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3 text-success" />
                    )}
                    Solde du compte locataire
                  </p>
                  <p
                    className={`text-sm font-semibold ${
                      financialSummary.tenantBalance > 0
                        ? "text-destructive"
                        : financialSummary.tenantBalance < 0
                          ? "text-success"
                          : "text-foreground"
                    }`}
                  >
                    {financialSummary.tenantBalance > 0 ? "+" : ""}
                    {financialSummary.tenantBalance.toLocaleString("fr-FR", {
                      maximumFractionDigits: 2,
                    })}{" "}
                    €
                  </p>
                </div>
                <Separator />
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>{financialSummary.nbFactures} factures</span>
                  {financialSummary.nbImpayees > 0 && financialSummary.tenantBalance > 0 && (
                    <span className="text-destructive">
                      {financialSummary.nbImpayees} en retard
                    </span>
                  )}
                </div>
                <Button variant="outline" size="sm" className="w-full mt-1" asChild>
                  <Link href={`/locataires/${lease.tenant.id}#facturation`}>
                    Voir sur la fiche locataire
                  </Link>
                </Button>
              </CardContent>
            </Card>
          )}

          {/* Gestion tiers */}
          {lease.isThirdPartyManaged && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Briefcase className="h-4 w-4" />
                  Gestion tiers
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {lease.managingContact && (
                  <>
                    <div>
                      <p className="text-xs text-muted-foreground">Agence</p>
                      <p className="text-sm font-medium">
                        {lease.managingContact.name}
                      </p>
                      {lease.managingContact.company && (
                        <p className="text-xs text-muted-foreground">
                          {lease.managingContact.company}
                        </p>
                      )}
                    </div>
                    {lease.managingContact.email && (
                      <div className="flex items-center gap-2">
                        <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                        <p className="text-sm">{lease.managingContact.email}</p>
                      </div>
                    )}
                    {lease.managingContact.phone && (
                      <div className="flex items-center gap-2">
                        <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                        <p className="text-sm">{lease.managingContact.phone}</p>
                      </div>
                    )}
                    <Separator />
                  </>
                )}
                <div>
                  <p className="text-xs text-muted-foreground">Honoraires</p>
                  <p className="text-sm font-medium">
                    {lease.managementFeeType === "POURCENTAGE"
                      ? `${lease.managementFeeValue} % HT sur ${
                          lease.managementFeeBasis === "LOYER_CHARGES_HT"
                            ? "loyer + charges"
                            : lease.managementFeeBasis === "TOTAL_TTC"
                              ? "total TTC"
                              : "loyer HT"
                        }`
                      : `${(lease.managementFeeValue ?? 0).toLocaleString("fr-FR")} EUR/mois forfait`}
                  </p>
                  {(lease.managementFeeVatRate ?? 0) > 0 && (
                    <p className="text-xs text-muted-foreground">
                      TVA : {lease.managementFeeVatRate} %
                    </p>
                  )}
                </div>
                <Button variant="outline" size="sm" className="w-full mt-2" asChild>
                  <Link href={`/baux/${lease.id}/releves-gestion`}>
                    Décomptes de gestion
                  </Link>
                </Button>
              </CardContent>
            </Card>
          )}

          {/* Lien rapide documents */}
          {leaseDocuments.length > 0 && (
            <Card>
              <CardContent className="pt-4">
                <Button variant="ghost" size="sm" className="w-full gap-2" asChild>
                  <Link href="/documents">
                    <ExternalLink className="h-3.5 w-3.5" />
                    Gérer les documents ({leaseDocuments.length})
                  </Link>
                </Button>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
