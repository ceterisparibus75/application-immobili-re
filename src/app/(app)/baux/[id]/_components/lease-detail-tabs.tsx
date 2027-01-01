"use client";

import React from "react";
import { getCurrentLeasePdf } from "@/actions/lease-queries";
import { useRouter } from "next/navigation";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import Link from "next/link";
import {
  Building2,
  FileText,
  Receipt,
  TrendingUp,
  Wallet,
  FolderOpen,
  ExternalLink,
  ShieldAlert,
} from "lucide-react";
import { ChargeProvisions } from "./charge-provisions";
import { RentPreview } from "@/components/lease-projections";
import { CommercialReview } from "./commercial-review";
import { LeaseIndexationPanel, type IndexationClauses, type UpcomingRent } from "./lease-indexation-panel";
import { RentRevisions } from "./rent-revisions";
import { RentSteps } from "./rent-steps";
import { LeaseAmendments } from "./lease-amendments";
import { LeasePdfUpload } from "@/components/lease-pdf-upload";
import { LeaseSignaturePanel } from "@/components/lease-signature-panel";
import { LeaseStatusCard } from "./lease-status-card";
import { LeaseLotManagement } from "./lease-lot-management";
import type {
  PaymentFrequency,
  LeaseStatus,
  LeaseTenantTransferType,
  LegalEventStatus,
  LegalEventType,
  TenantEntityType,
} from "@/generated/prisma/client";
import type { LeaseIndexationOverview } from "@/actions/rent-revision";
import type { SocietyRevisionItem } from "@/actions/rent-revision-list";

// ─── Types inline (miroirs des types internes des sous-composants) ─────────────

type RentStepData = {
  id: string;
  label: string;
  startDate: string;
  endDate: string | null;
  rentHT: number;
  chargesHT: number | null;
  position: number;
};

type Provision = {
  id: string;
  label: string;
  monthlyAmount: number;
  vatRate: number;
  startDate: Date;
  endDate: Date | null;
  isActive: boolean;
};

type RevisionData = SocietyRevisionItem;

type AmendmentData = {
  id: string;
  amendmentNumber: number;
  effectiveDate: Date;
  description: string;
  amendmentType: string;
  previousRentHT: number | null;
  newRentHT: number | null;
  previousEndDate: Date | null;
  newEndDate: Date | null;
  createdAt: Date;
  documentId: string | null;
  document: { id: string; fileName: string; fileUrl: string; storagePath: string | null } | null;
  otherChanges: unknown;
};

type AmendmentDocument = {
  id: string;
  fileName: string;
  fileUrl: string;
  storagePath: string | null;
  description: string | null;
  createdAt: Date;
};

type InspectionRow = {
  id: string;
  type: string;
  performedAt: Date;
  performedBy: string | null;
};

type TenantOption = {
  id: string;
  entityType: TenantEntityType;
  companyName: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string;
};

type TenantHistoryRow = {
  id: string;
  startDate: Date;
  endDate: Date | null;
  transferType: LeaseTenantTransferType | null;
  transferReason: string | null;
  tenant: TenantOption;
  transferDocument: {
    id: string;
    fileName: string;
    storagePath: string | null;
    fileUrl: string;
  } | null;
};

type LegalEventRow = {
  id: string;
  type: LegalEventType;
  title: string;
  description: string | null;
  eventDate: Date;
  status: LegalEventStatus;
};

type LeaseDocument = {
  id: string;
  fileName: string;
  fileUrl: string;
  category: string | null;
  createdAt: Date;
  fileSize: number | null;
  storagePath: string | null;
};

type SerializedSignatureRequest = {
  id: string;
  status: string;
  signerEmail: string;
  signerName: string;
  documentName: string;
  createdAt: string;
  signedAt?: string | null;
  declinedAt?: string | null;
  voidedAt?: string | null;
  sendError?: string | null;
  envelopeAttached?: boolean;
  statusCheckAbandoned?: boolean;
  signedDocumentId?: string | null;
  signedDocumentUrl?: string | null;
  signedDocumentError?: string | null;
};

// ─── Props ─────────────────────────────────────────────────────────────────────

type ContractData = {
  commercial369?: boolean;
  leaseTypeLabel: string;
  destinationLabel: string;
  frequencyLabel: string;
  freqPeriodLabel: string;
  startDate: Date;
  endDate: Date | null;
  durationMonths: number;
  rentFreeMonths: number | null;
  entryFee: number | null;
  entryDate: Date | null;
  exitDate: Date | null;
  tenantWorksClauses: string | null;
  leaseNumber: string | null;
  leaseTemplateName: string | null;
  baseRentHT: number;
  currentRentHT: number;
  vatApplicable: boolean;
  vatRate: number;
  depositAmount: number;
  indexType: string | null;
  baseIndexValue: number | null;
  baseIndexQuarter: string | null;
  revisionFrequency: number;
};

type LoyerData = {
  rentSteps: RentStepData[];
  rentStepsCount: number;
  provisions: Provision[];
  revisions: RevisionData[];
  rentRevisionsCount: number;
  /** Révision validée à effet futur : loyer en vigueur vs loyer à venir */
  upcomingRent: UpcomingRent | null;
  leaseStartDate: string;
  leaseEndDate: string | null;
  leaseVatRate: number;
  leaseVatApplicable: boolean;
  paymentFrequency: PaymentFrequency;
  /** Clauses particulières d'indexation (hausse uniquement, plancher, plafond) */
  indexationClauses?: IndexationClauses | null;
};

type LeaseLotRow = {
  id: string;
  number: string;
  area: number;
  isPrimary: boolean;
  building: { id: string; name: string; city: string; postalCode: string | null };
};

type VieData = {
  currentStatus: LeaseStatus;
  tenants: TenantOption[];
  tenantHistories: TenantHistoryRow[];
  legalEvents: LegalEventRow[];
  legalEventsCount: number;
  inspections: InspectionRow[];
  inspectionsCount: number;
  leaseLots: LeaseLotRow[];
};

type DocumentsData = {
  leaseFileUrl: string | null;
  signatureRequests: SerializedSignatureRequest[];
  amendments: AmendmentData[];
  amendmentDocuments: AmendmentDocument[];
  amendmentsCount: number;
  leaseDocuments: LeaseDocument[];
};

export type LeaseDetailTabsProps = {
  splitStorage?: boolean;
  initialTab?: "contrat" | "loyer";
  leaseId: string;
  societyId: string;
  lotId: string;
  isActive: boolean;
  /** Droit de modification de l'utilisateur (GESTIONNAIRE et plus), indépendant de l'état du bail. */
  canEdit: boolean;
  tenantId: string;
  primaryLotId: string;
  currentRentHT: number;
  contrat: ContractData;
  loyer: LoyerData;
  vie: VieData;
  documents: DocumentsData;
  indexation: LeaseIndexationOverview | null;
  rentValuationSlot: React.ReactNode;
  /** Simulateur d'indexation (baux indexés) */
  simulationSlot?: React.ReactNode;
  /** Rappels d'indexation non facturés (information) */
  arrearsSlot?: React.ReactNode;
  /** Rôle GESTIONNAIRE ou plus : actions de signature électronique (envoi, vérification, récupération). */
  canManageSignatures?: boolean;
};

// ─── Constantes d'affichage ────────────────────────────────────────────────────

// ─── Sous-composants internes ──────────────────────────────────────────────────

function DataRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-sm font-medium">{value}</p>
    </div>
  );
}

// ─── Composant principal ───────────────────────────────────────────────────────

export function LeaseDetailTabs(props: LeaseDetailTabsProps) {
  return <LeaseTabs key={JSON.stringify([props.societyId, props.leaseId])} {...props} />;
}

function LeaseTabs({
  initialTab = "contrat",
  splitStorage = false,
  leaseId,
  societyId,
  lotId,
  isActive,
  canEdit,
  tenantId,
  primaryLotId,
  currentRentHT,
  contrat,
  loyer,
  vie,
  documents,
  indexation,
  rentValuationSlot,
  simulationSlot,
  arrearsSlot,
  canManageSignatures = false,
}: LeaseDetailTabsProps) {
  const router = useRouter();
  const incoming = documents.leaseFileUrl;
  const [confirmed, setConfirmed] = React.useState<{ href: string | null } | null>(null);
  const latest = React.useRef<{ href: string | null } | null>(null);
  const [readFailed, setReadFailed] = React.useState(false);
  const pdfHref = confirmed ? confirmed.href : incoming;

  React.useEffect(() => {
    // Après un dépôt, la réponse d'un ancien router.refresh peut arriver en dernier.
    // Ne jamais afficher une référence contradictoire avant relecture en base.
    const expected = latest.current;
    if (!expected || expected.href === incoming) return;
    let active = true;
    getCurrentLeasePdf(societyId, leaseId).then(href => {
      if (!active || latest.current !== expected) return;
      latest.current = { href };
      setConfirmed(latest.current);
      setReadFailed(false);
    }).catch(() => {
      if (active && latest.current === expected) setReadFailed(true);
    });
    return () => { active = false; };
  }, [incoming, leaseId, societyId]);

  return (
    <Tabs key={initialTab} defaultValue={initialTab} className="w-full">
      <TabsList className="w-full grid grid-cols-4 mb-4">
        <TabsTrigger value="contrat" className="text-xs sm:text-sm">
          <FileText className="h-3.5 w-3.5 mr-1.5 hidden sm:inline" />
          Contrat
        </TabsTrigger>
        <TabsTrigger value="loyer" className="text-xs sm:text-sm">
          <TrendingUp className="h-3.5 w-3.5 mr-1.5 hidden sm:inline" />
          Loyer
        </TabsTrigger>
        <TabsTrigger value="vie" className="text-xs sm:text-sm">
          <ShieldAlert className="h-3.5 w-3.5 mr-1.5 hidden sm:inline" />
          Vie du bail
        </TabsTrigger>
        <TabsTrigger value="documents" className="text-xs sm:text-sm">
          <FolderOpen className="h-3.5 w-3.5 mr-1.5 hidden sm:inline" />
          Documents
        </TabsTrigger>
      </TabsList>

      {/* ── Onglet Contrat ─────────────────────────────────────────────────── */}
      <TabsContent value="contrat" className="space-y-4 mt-0">
        {/* Informations générales */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <FileText className="h-4 w-4 text-muted-foreground" />
              Informations générales
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <DataRow label="Type de bail" value={contrat.leaseTypeLabel} />
              <DataRow label="Destination" value={contrat.destinationLabel} />
              <DataRow label="Fréquence de paiement" value={contrat.frequencyLabel} />
              <DataRow
                label="Date de début"
                value={new Date(contrat.startDate).toLocaleDateString("fr-FR")}
              />
              {contrat.endDate && (
                <DataRow
                  label="Date de fin"
                  value={new Date(contrat.endDate).toLocaleDateString("fr-FR")}
                />
              )}
              <DataRow
                label="Durée"
                value={`${contrat.durationMonths} mois (${Math.floor(contrat.durationMonths / 12)} ans)`}
              />
              {(contrat.rentFreeMonths ?? 0) > 0 && (
                <DataRow label="Franchise de loyer" value={`${contrat.rentFreeMonths} mois`} />
              )}
              {(contrat.entryFee ?? 0) > 0 && (
                <DataRow
                  label="Pas-de-porte"
                  value={`${(contrat.entryFee ?? 0).toLocaleString("fr-FR")} €`}
                />
              )}
              {contrat.entryDate && (
                <DataRow
                  label="Date d'entrée effective"
                  value={new Date(contrat.entryDate).toLocaleDateString("fr-FR")}
                />
              )}
              {contrat.exitDate && (
                <DataRow
                  label="Date de sortie"
                  value={new Date(contrat.exitDate).toLocaleDateString("fr-FR")}
                />
              )}
            </div>

            {contrat.tenantWorksClauses && (
              <>
                <Separator />
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Clauses travaux</p>
                  <p className="text-sm whitespace-pre-wrap">{contrat.tenantWorksClauses}</p>
                </div>
              </>
            )}

            {(contrat.leaseNumber || contrat.leaseTemplateName) && (
              <>
                <Separator />
                <div className="grid gap-4 sm:grid-cols-2">
                  {contrat.leaseNumber && (
                    <DataRow
                      label="Numéro de bail"
                      value={<span className="font-mono">{contrat.leaseNumber}</span>}
                    />
                  )}
                  {contrat.leaseTemplateName && (
                    <DataRow label="Modèle utilisé" value={contrat.leaseTemplateName} />
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* Conditions financières */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Receipt className="h-4 w-4 text-muted-foreground" />
              Conditions financières
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <p className="text-xs text-muted-foreground">Loyer de base HT</p>
                <p className="text-lg font-semibold">
                  {contrat.baseRentHT.toLocaleString("fr-FR")} € / {contrat.freqPeriodLabel}
                </p>
              </div>
              {contrat.currentRentHT !== contrat.baseRentHT && (
                <div>
                  <p className="text-xs text-muted-foreground">Loyer actuel HT</p>
                  <p className="text-lg font-semibold text-primary">
                    {contrat.currentRentHT.toLocaleString("fr-FR")} € / {contrat.freqPeriodLabel}
                  </p>
                </div>
              )}
              <DataRow
                label="TVA"
                value={
                  contrat.vatApplicable
                    ? `Applicable — ${contrat.vatRate} %`
                    : "Non applicable"
                }
              />
              {contrat.vatApplicable && (
                <DataRow
                  label="Loyer actuel TTC"
                  value={`${(contrat.currentRentHT * (1 + contrat.vatRate / 100)).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} € / ${contrat.freqPeriodLabel}`}
                />
              )}
              <DataRow
                label="Dépôt de garantie"
                value={`${contrat.depositAmount.toLocaleString("fr-FR")} €`}
              />
            </div>

            {contrat.indexType && (
              <>
                <Separator />
                <div className="grid gap-4 sm:grid-cols-3">
                  <DataRow label="Indice de révision" value={contrat.indexType} />
                  {contrat.baseIndexValue !== null && (
                    <DataRow label="Valeur de référence" value={String(contrat.baseIndexValue)} />
                  )}
                  {contrat.baseIndexQuarter && (
                    <DataRow label="Trimestre de référence" value={contrat.baseIndexQuarter} />
                  )}
                  <DataRow
                    label="Fréquence de révision"
                    value={`Tous les ${contrat.revisionFrequency} mois`}
                  />
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </TabsContent>

      {/* ── Onglet Loyer ───────────────────────────────────────────────────── */}
      <TabsContent value="loyer" className="space-y-4 mt-0">
        <LeaseIndexationPanel
          leaseId={leaseId}
          societyId={societyId}
          indexation={indexation}
          isActive={isActive}
          canEdit={canEdit}
          revisions={loyer.revisions}
          upcomingRent={loyer.upcomingRent}
          clauses={loyer.indexationClauses ?? null}
        />

        {arrearsSlot}

        {simulationSlot}

        {/* Paliers de loyer */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-muted-foreground" />
              Paliers de loyer{loyer.rentStepsCount > 0 && ` (${loyer.rentStepsCount})`}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <RentSteps
              leaseId={leaseId}
              societyId={societyId}
              steps={loyer.rentSteps}
              isActive={isActive}
              leaseStartDate={loyer.leaseStartDate}
              leaseEndDate={loyer.leaseEndDate}
            />
          </CardContent>
        </Card>

        {/* Provisions sur charges */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Wallet className="h-4 w-4 text-muted-foreground" />
              Provisions sur charges et taxes
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ChargeProvisions
              leaseId={leaseId}
              leaseStartDate={contrat.startDate}
              lotId={lotId}
              societyId={societyId}
              provisions={loyer.provisions}
              isActive={isActive}
              leaseVatRate={loyer.leaseVatRate}
              leaseVatApplicable={loyer.leaseVatApplicable}
              paymentFrequency={loyer.paymentFrequency}
            />
          </CardContent>
        </Card>

        <RentPreview key={JSON.stringify([societyId,leaseId,contrat.currentRentHT])} initial={contrat.currentRentHT} period={contrat.freqPeriodLabel}/>
        {contrat.commercial369 && (
          <CommercialReview trial={splitStorage ? {societyId,leaseId} : undefined} key={JSON.stringify([societyId, leaseId])} contract={contrat} />
        )}

        {/* Révisions de loyer */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-muted-foreground" />
                Révisions de loyer ({loyer.rentRevisionsCount})
              </CardTitle>
              <Button variant="outline" size="sm" className="text-xs gap-1" asChild>
                <Link href="/baux/revisions?onglet=indices">
                  <TrendingUp className="h-3 w-3" />
                  Indices IRL/ILC
                </Link>
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <RentRevisions
              revisions={loyer.revisions}
              societyId={societyId}
              canEdit={canEdit}
            />
          </CardContent>
        </Card>

        {/* Évaluation des loyers IA */}
        <Card>
          <CardContent className="pt-6">{rentValuationSlot}</CardContent>
        </Card>
      </TabsContent>

      {/* ── Onglet Vie du bail ─────────────────────────────────────────────── */}
      <TabsContent value="vie" className="space-y-4 mt-0">
        <LeaseStatusCard
          leaseId={leaseId}
          societyId={societyId}
          currentStatus={vie.currentStatus}
          tenants={vie.tenants}
          tenantHistories={vie.tenantHistories}
          legalEvents={vie.legalEvents}
          legalEventsCount={vie.legalEventsCount}
          inspections={vie.inspections}
          inspectionsCount={vie.inspectionsCount}
        />
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              Lots du bail
            </CardTitle>
          </CardHeader>
          <CardContent>
            <LeaseLotManagement
              leaseId={leaseId}
              societyId={societyId}
              isActive={isActive}
              leaseLots={vie.leaseLots}
              leaseDocuments={documents.leaseDocuments}
            />
          </CardContent>
        </Card>
      </TabsContent>

      {/* ── Onglet Documents ───────────────────────────────────────────────── */}
      <TabsContent value="documents" className="space-y-4 mt-0">
        {/* PDF du bail */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <FileText className="h-4 w-4 text-muted-foreground" />
              Document du bail
            </CardTitle>
          </CardHeader>
          <CardContent>
            {readFailed && pdfHref !== incoming && (
              <p role="alert" className="text-sm text-destructive">
                Actualisation du PDF impossible. Rechargez la fiche avant de signer.
              </p>
            )}
            <LeasePdfUpload
              societyId={societyId}
              leaseId={leaseId}
              currentFileUrl={pdfHref}
              onRegistered={(href) => {
                latest.current = { href };
                setConfirmed(latest.current);
                setReadFailed(false);
                router.refresh();
              }}
            />
          </CardContent>
        </Card>

        {/* Signature électronique */}
        <div>
          <LeaseSignaturePanel
            leaseId={leaseId}
            key={pdfHref}
            leaseFileUrl={pdfHref}
            signatureRequests={documents.signatureRequests}
            societyId={societyId}
            canManage={canManageSignatures}
          />
        </div>

        {/* Avenants */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <FileText className="h-4 w-4 text-muted-foreground" />
              Avenants ({documents.amendmentsCount})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <LeaseAmendments
              amendments={documents.amendments}
              amendmentDocuments={documents.amendmentDocuments}
              leaseDocuments={documents.leaseDocuments}
              leaseId={leaseId}
              societyId={societyId}
              isActive={isActive}
              currentRentHT={currentRentHT}
              tenantId={tenantId}
              primaryLotId={primaryLotId}
            />
          </CardContent>
        </Card>

        {/* Documents associés */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-muted-foreground" />
                Documents ({documents.leaseDocuments.length})
              </CardTitle>
              <Button variant="outline" size="sm" className="text-xs" asChild>
                <Link href="/documents">
                  Gérer
                </Link>
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {documents.leaseDocuments.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">
                Aucun document rattaché à ce bail
              </p>
            ) : (
              <div className="divide-y">
                {documents.leaseDocuments.map((doc) => (
                  <div key={doc.id} className="flex items-center justify-between py-2.5">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{doc.fileName}</p>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        {doc.category && (
                          <Badge variant="outline" className="text-xs">
                            {doc.category}
                          </Badge>
                        )}
                        <span>{new Date(doc.createdAt).toLocaleDateString("fr-FR")}</span>
                        {doc.fileSize && (
                          <span>
                            {doc.fileSize >= 1024 * 1024
                              ? `${(doc.fileSize / (1024 * 1024)).toFixed(1)} Mo`
                              : `${Math.round(doc.fileSize / 1024)} Ko`}
                          </span>
                        )}
                      </div>
                    </div>
                    {doc.fileUrl && (
                      <Button aria-label="Ouvrir le document dans un nouvel onglet" variant="ghost" size="sm" className="h-7 w-7 p-0" asChild>
                        <Link
                        href={doc.fileUrl}
                        target="_blank"
                      >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </Link>
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  );
}

// ─── Export du type pour la page ───────────────────────────────────────────────
export type { ContractData, LoyerData, VieData, DocumentsData };
