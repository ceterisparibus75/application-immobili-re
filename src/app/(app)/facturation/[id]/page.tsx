export const maxDuration = 30;

import { resolveInvoicePreviousBalance } from "@/lib/tenant-balances";
import { computeAccountSituation } from "@/lib/invoice-pdf-format";
import { invoiceOutstanding } from "@/lib/invoice-outstanding";
import { loadReceiptPayments } from "@/lib/receipt-payments";
import { AGENCY_QUITTANCE_REFUSAL } from "@/lib/agency-payment";
import { getInvoiceById } from "@/actions/invoice";
import { isPrivateIndividual, tenantSiren } from "@/lib/einvoicing-data";
import { InvoiceClearance } from "./_components/invoice-clearance";
import { inspectClearance, matchesInvoice } from "@/lib/invoice-clearance";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { paymentText } from "@/lib/late-payment-mentions";
import { prisma } from "@/lib/prisma";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { ArrowLeft, Building2, CreditCard, User, Eye, Download } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { InvoiceType, TenantEntityType } from "@/generated/prisma/client";
import { INVOICE_STATUS_LABELS, INVOICE_STATUS_VARIANTS } from "@/lib/labels/invoice-status";
import { resolveLogoStoragePath } from "@/lib/logo-path";

import { getLogoProxyUrl } from "@/lib/utils";
import { LogoImage } from "./_components/logo-image";
import PaymentForm from "./_components/payment-form";
import { SendInvoiceButton } from "./_components/send-invoice-button";
import { SepaButton } from "./_components/sepa-button";
import { PaStatusCard } from "./_components/pa-status-card";
import { SettleAvoirButton } from "./_components/settle-avoir-button";
import { GenerateQuittanceButton } from "./_components/generate-quittance-button";
import { NoteEditor } from "./_components/note-editor";
import { ValidateInvoiceButton } from "./_components/validate-invoice-button";
import { DatesEditor } from "./_components/dates-editor";
import { LinesEditor } from "./_components/lines-editor";
import { InvoiceMoreActionsMenu } from "./_components/invoice-more-actions-menu";
import { PdfHistory } from "./_components/pdf-history";
import { EmailDeliveryProofsCard } from "./_components/email-delivery-proofs-card";
import { isEInvoicingConfigured } from "@/lib/pa-client";
import { resolveActiveOwnership } from "@/lib/lot-ownership-resolver";
import { Crown } from "lucide-react";
import { EInvoicingBetaBanner } from "@/components/einvoicing-beta-banner";
import { requirePageSocietyAccess } from "@/lib/active-society";

const TYPE_LABELS: Record<InvoiceType, string> = {
  APPEL_LOYER: "Appel de loyer",
  QUITTANCE: "Quittance de loyer",
  REGULARISATION_CHARGES: "Régularisation de charges",
  DEPOT_DE_GARANTIE: "Dépôt de garantie",
  REFACTURATION: "Refacturation",
  AVOIR: "Avoir",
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

export default async function FactureDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));

  if (!societyId) redirect("/societes");

  // Lectures indépendantes lancées ensemble : elles s'enchaînaient (six allers-retours
  // vers la base l'un après l'autre après la facture).
  const [invoice, deliveryProofs] = await Promise.all([
    getInvoiceById(societyId, id),
    // Preuves filtrées par la société : vides si la facture n'est pas la sienne.
    prisma.emailDeliveryProof.findMany({
      where: { societyId, invoiceId: id },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        createdAt: true,
        status: true,
        recipientEmail: true,
        subject: true,
        providerMessageId: true,
        deliveredAt: true,
        bouncedAt: true,
        complainedAt: true,
        deliveryDelayedAt: true,
        htmlSha256: true,
        attachmentSha256: true,
        _count: { select: { events: true } },
      },
    }),
  ]);
  if (!invoice) notFound();

  const [review,writer] = await Promise.all([
    inspectClearance(societyId,id),
    getOptionalSocietyActionContext(societyId,{minRole:"COMPTABLE",module:"facturation",permission:"write"}),
  ]);
  if (review && !matchesInvoice(review,invoice)) return <p role="alert">Facture modifiée. Actualisez la page avant de décider.</p>;
  const paymentContext = {
    reviewedPayment:review?.mode,
    invoiceType: invoice.invoiceType,
    isAvoir: invoice.invoiceType === "AVOIR",
    leaseType: invoice.lease?.leaseType,
    buyer: { siren: tenantSiren(invoice.tenant), privateIndividual: isPrivateIndividual(invoice.tenant) },
  };
  const payment = paymentText(paymentContext);
  const isPaid = invoice.status === "PAYE";
  const isReceipt = invoice.invoiceType === "QUITTANCE";
  const isDraft = invoice.status === "BROUILLON";
  // Identifiant de flux PA (les chemins « invoices/… » sont des XML stockés, pas des flux transmis).
  const einvoiceFlowId =
    invoice.einvoiceXmlUrl && !invoice.einvoiceXmlUrl.startsWith("invoices/") ? invoice.einvoiceXmlUrl : null;

  const [buildingsForLink, ownershipAtIssue, previousBalance, existingQuittance, receiptPayments] = await Promise.all([
    // Immeubles disponibles pour rattachement (seulement si la facture n'est pas déjà liée via un bail)
    !invoice.leaseId
      ? prisma.building.findMany({
          where: { societyId },
          select: { id: true, name: true, addressLine1: true, postalCode: true, city: true },
          orderBy: { name: "asc" },
        })
      : [],
    // Régime de propriété actif à la date d'émission (démembrement éventuel)
    invoice.lease?.lot.id
      ? resolveActiveOwnership(societyId, invoice.lease.lot.id, invoice.issueDate)
      : null,
    // Solde figé au premier envoi, sinon solde du compte locataire du jour.
    isReceipt ? 0 : resolveInvoicePreviousBalance(societyId, invoice),
    // Appel de loyer payé sans quittance pour la période → bouton de rattrapage.
    invoice.invoiceType === "APPEL_LOYER" && isPaid
      ? prisma.invoice.findFirst({
          where: {
            societyId,
            leaseId: invoice.leaseId ?? null,
            status: { notIn: ["BROUILLON", "ANNULEE"] },
            tenantId: invoice.tenantId,
            invoiceType: "QUITTANCE",
            periodStart: invoice.periodStart,
            periodEnd: invoice.periodEnd,
          },
          select: { id: true },
        })
      : null,
    // Quittance : règlements de l'appel de loyer constaté (plus de paiement propre, 15/12/2026).
    isReceipt ? loadReceiptPayments(invoice) : null,
  ]);
  const shownPayments = receiptPayments
    ? receiptPayments.map((p, index) => ({ id: `reglement-${index}`, paidAt: p.paidAt, method: p.method, reference: null as string | null, amount: p.amount }))
    : invoice.payments;
  const totalPaid = shownPayments.reduce((s, p) => s + p.amount, 0);
  const situation = computeAccountSituation({
    invoiceType: invoice.invoiceType, isAvoir: invoice.invoiceType === "AVOIR",
    previousBalance, totalTTC: invoice.totalTTC, payments: shownPayments,
  });
  const remaining = isReceipt ? 0 : invoice.invoiceType === "AVOIR"
    ? invoice.totalTTC - totalPaid
    : invoiceOutstanding(invoice, { basis: "locataire" });
  // Loyer encaissé par l'agence de gestion : pas de quittance de l'application.
  const collectedByAgency = !isReceipt && invoice.payments.some((p) => p.collectedByAgency);
  const isMissingQuittance =
    invoice.invoiceType === "APPEL_LOYER" && isPaid && totalPaid > 0 && !existingQuittance && !collectedByAgency;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex items-center gap-4">
          <Button aria-label="Retour" variant="ghost" size="icon" asChild>
            <Link href="/facturation">
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
          <div>
            <div className="flex items-center gap-3">
              {invoice.society?.logoUrl && resolveLogoStoragePath(invoice.society.logoUrl, societyId) && (
                <LogoImage src={getLogoProxyUrl(invoice.society.logoUrl)!} className="h-10 object-contain" />
              )}
              <h1 className="text-2xl font-bold tracking-tight">
                {invoice.invoiceNumber}
              </h1>
              <Badge variant={INVOICE_STATUS_VARIANTS[invoice.status]}>
                {INVOICE_STATUS_LABELS[invoice.status]}
              </Badge>
              {invoice.invoiceType === "AVOIR" && (
                <Badge variant="secondary">Avoir</Badge>
              )}
            </div>
            <p className="text-muted-foreground">
              {TYPE_LABELS[invoice.invoiceType]} —{" "}
              {tenantName(invoice.tenant)}
            </p>
          </div>
        </div>
        {/* Barre d'actions : action principale du statut en variante pleine
            (Valider / Envoyer), 1-2 actions fréquentes visibles, le reste dans
            le menu « Plus » (mêmes conditions d'affichage qu'auparavant). */}
        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          {/* Consultation — toujours visible */}
          <Button variant="outline" size="sm" asChild>
            <Link href={`/facturation/${invoice.id}/apercu`}>
              <Eye className="h-4 w-4" />
              Aperçu
            </Link>
          </Button>

          {/* Export PDF — uniquement sur les factures finalisées */}
          {!isDraft && (
            <Button variant="outline" size="sm" asChild>
              <a href={`/api/invoices/${invoice.id}/pdf`} target="_blank" rel="noreferrer">
                <Download className="h-4 w-4" />
                PDF
              </a>
            </Button>
          )}

          {/* Actions liées à l'état, visibles car elles sont « à faire » */}
          {invoice.invoiceType === "AVOIR" && ["VALIDEE", "EN_ATTENTE", "ENVOYEE"].includes(invoice.status) && (
            <SettleAvoirButton invoiceId={invoice.id} societyId={societyId} />
          )}
          {isMissingQuittance && (
            <GenerateQuittanceButton invoiceId={invoice.id} societyId={societyId} />
          )}
          {invoice.invoiceType === "APPEL_LOYER" && isPaid && collectedByAgency && !existingQuittance && (
            <p className="max-w-xs text-xs text-muted-foreground">{AGENCY_QUITTANCE_REFUSAL}</p>
          )}

          {review?.required && <InvoiceClearance key={review.version} id={id} societyId={societyId}
            canWrite={!!writer} identified={!!review.kind} approvedAt={review.approvedAt}
            quality={review.decision?.quality} version={review.version}/>}
          {!isReceipt && !paymentContext.buyer.siren && !paymentContext.buyer.privateIndividual && (
            <p className="max-w-xs text-sm">Factur-X indisponible. Vérifiez le SIREN ou le SIRET du destinataire.</p>
          )}
          <InvoiceMoreActionsMenu
            invoiceId={invoice.id}
            societyId={societyId}
            showFacturX={!isDraft && !isReceipt && invoice.invoiceType !== "DEPOT_DE_GARANTIE" && !!(paymentContext.buyer.siren || paymentContext.buyer.privateIndividual)}
            einvoice={
              isEInvoicingConfigured() && !isDraft
                ? {
                    alreadySubmitted: !!einvoiceFlowId,
                    flowId: einvoiceFlowId,
                    missingSiret: !invoice.society?.siret,
                    missingEmail: !invoice.society?.email,
                  }
                : null
            }
            linkBuilding={
              !invoice.leaseId && buildingsForLink.length > 0
                ? { buildings: buildingsForLink, currentBuildingId: invoice.building?.id ?? null }
                : null
            }
            paymentLink={
              invoice.society.stripeConnectId &&
              invoice.society.stripeConnectStatus === "active" &&
              !["BROUILLON", "ANNULEE", "PAYE"].includes(invoice.status) &&
              remaining > 0.01 && !["AVOIR", "QUITTANCE"].includes(invoice.invoiceType)
                ? { initialUrl: null }
                : null
            }
            showDuplicate={invoice.invoiceType !== "AVOIR" && !["BROUILLON", "ANNULEE"].includes(invoice.status)}
            showCreditNote={
              invoice.invoiceType !== "AVOIR" &&
              invoice.creditNotes.length === 0 &&
              !["BROUILLON", "ANNULEE"].includes(invoice.status)
            }
            showRefreshDraft={isDraft && !!invoice.leaseId && invoice.invoiceType === "APPEL_LOYER"}
            showDeleteDraft={isDraft}
            draftAutoGenerated={isDraft && !!invoice.autoGeneratedAt}
          />

          {/* Action principale du statut, en dernier (à droite sur ordinateur) */}
          {isDraft && (
            <ValidateInvoiceButton invoiceId={invoice.id} societyId={societyId} />
          )}
          {!isDraft && (
            <SendInvoiceButton
              invoiceId={invoice.id}
              societyId={societyId}
              alreadySent={!!invoice.sentAt}
              primary={invoice.status === "VALIDEE" && !invoice.sentAt}
            />
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Colonne principale */}
        <div className="lg:col-span-2 space-y-6">
          {/* Dates */}
          <DatesEditor
            invoiceId={invoice.id}
            societyId={societyId}
            isDraft={invoice.status === "BROUILLON"}
            issueDate={invoice.issueDate.toISOString().slice(0, 10)}
            dueDate={invoice.dueDate.toISOString().slice(0, 10)}
            periodStart={invoice.periodStart ? invoice.periodStart.toISOString().slice(0, 10) : ""}
            periodEnd={invoice.periodEnd ? invoice.periodEnd.toISOString().slice(0, 10) : ""}
          />

          {/* Lignes */}
          <LinesEditor
            invoiceId={invoice.id}
            societyId={societyId}
            isDraft={invoice.status === "BROUILLON"}
            initialLines={invoice.lines.map((l) => ({
              label: l.label,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              vatRate: l.vatRate,
              totalHT: l.totalHT,
              totalVAT: l.totalVAT,
              totalTTC: l.totalTTC,
            }))}
            totalHT={invoice.totalHT}
            totalVAT={invoice.totalVAT}
            totalTTC={invoice.totalTTC}
          />

          {/* Liens avoir */}
          {invoice.creditNoteFor && (
            <div className="rounded-md border bg-muted/40 p-3 text-sm flex items-center justify-between">
              <span className="text-muted-foreground">Avoir de la facture</span>
              <Link href={`/facturation/${invoice.creditNoteFor.id}`} className="font-medium hover:underline">
                {invoice.creditNoteFor.invoiceNumber}
              </Link>
            </div>
          )}
          {invoice.creditNotes.length > 0 && (
            <div className="rounded-md border bg-muted/40 p-3 text-sm flex items-center justify-between">
              <span className="text-muted-foreground">Avoir émis</span>
              <Link href={`/facturation/${invoice.creditNotes[0]!.id}`} className="font-medium hover:underline">
                {invoice.creditNotes[0]!.invoiceNumber}
              </Link>
            </div>
          )}

          {/* Paiements */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CreditCard className="h-4 w-4" />
                {isReceipt ? "Règlement constaté (appel de loyer)" : "Paiements reçus"}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {shownPayments.length > 0 ? (
                <div className="divide-y">
                  {shownPayments.map((payment) => (
                    <div
                      key={payment.id}
                      className="flex items-center justify-between py-3"
                    >
                      <div>
                        <p className="text-sm font-medium">
                          {new Date(payment.paidAt).toLocaleDateString("fr-FR")}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {payment.method ?? "—"}
                          {payment.reference && ` — Réf: ${payment.reference}`}
                        </p>
                      </div>
                      <p className="text-sm font-medium text-success">
                        + {payment.amount.toLocaleString("fr-FR", {
                          maximumFractionDigits: 2,
                        })}{" "}
                        €
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Aucun paiement enregistré</p>
              )}

              {!isPaid && remaining > 0.01 && (
                <>
                  <Separator />
                  <div className="flex justify-between text-sm font-medium">
                    <span>Reste à payer</span>
                    <span className="text-destructive">
                      {remaining.toLocaleString("fr-FR", {
                        maximumFractionDigits: 2,
                      })}{" "}
                      €
                    </span>
                  </div>
                  <PaymentForm invoiceId={invoice.id} societyId={societyId} remaining={remaining} />
                  {invoice.tenant.sepaMandates?.[0] && (
                    <div className="pt-2">
                      <SepaButton
                        invoiceId={invoice.id}
                        societyId={societyId}
                        mandateId={invoice.tenant.sepaMandates[0].id}
                        mandateRef={invoice.tenant.sepaMandates[0].mandateReference}
                        ibanLast4={invoice.tenant.sepaMandates[0].ibanLast4}
                        remaining={remaining}
                      />
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
          {/* Mentions légales */}
          {invoice.society && (
            <Card>
              <CardContent className="pt-4 space-y-1 text-xs text-muted-foreground">
                {invoice.society.name && (
                  <p className="font-medium text-foreground">{invoice.society.name}</p>
                )}
                {invoice.society.addressLine1 && (
                  <p>{invoice.society.addressLine1}{invoice.society.addressLine2 ? `, ${invoice.society.addressLine2}` : ""}</p>
                )}
                {invoice.society.postalCode && invoice.society.city && (
                  <p>{invoice.society.postalCode} {invoice.society.city}</p>
                )}
                {invoice.society.siret && <p>SIRET : {invoice.society.siret}</p>}
                {invoice.society.vatNumber && <p>N° TVA : {invoice.society.vatNumber}</p>}
                {invoice.society.vatRegime === "FRANCHISE" && (
                  <p className="font-medium text-foreground">TVA non applicable — art. 293 B du CGI</p>
                )}
                {payment && <p>{payment}</p>}
                {invoice.society.legalMentions && (
                  <p className="whitespace-pre-wrap">{invoice.society.legalMentions}</p>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        {/* Colonne latérale */}
        <div className="space-y-6">
          {/* Locataire */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <User className="h-4 w-4" />
                Locataire
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <p className="text-sm font-medium">{tenantName(invoice.tenant)}</p>
              <p className="text-xs text-muted-foreground">{invoice.tenant.email}</p>
              {invoice.tenant.phone && (
                <p className="text-xs text-muted-foreground">{invoice.tenant.phone}</p>
              )}
              {invoice.tenant.mobile && (
                <p className="text-xs text-muted-foreground">{invoice.tenant.mobile}</p>
              )}
              <Button variant="outline" size="sm" className="w-full mt-2" asChild>
                <Link href={`/locataires/${invoice.tenant.id}`}>
                  Voir le locataire
                </Link>
              </Button>
            </CardContent>
          </Card>

          {/* Situation du compte */}
          {!isReceipt && (previousBalance !== 0 || !isPaid) && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                  Situation du compte
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {previousBalance !== 0 && (
                  <div className="flex justify-between text-muted-foreground">
                    <span>Solde précédent</span>
                    <span className={previousBalance < 0 ? "text-success" : "text-destructive"}>
                      {previousBalance.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-muted-foreground">
                  <span>{invoice.invoiceType === "AVOIR" ? "Cet avoir" : "Cette facture"}</span>
                  <span>{(invoice.invoiceType === "AVOIR" ? -Math.abs(invoice.totalTTC) : invoice.totalTTC).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</span>
                </div>
                {totalPaid > 0 && (
                  <div className="flex justify-between text-muted-foreground">
                    <span>Paiements reçus</span>
                    <span className="text-success">− {totalPaid.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</span>
                  </div>
                )}
                <div className="flex justify-between font-semibold border-t pt-2 mt-1">
                  <span>{situation.balance < 0 ? "Crédit du locataire" : "Total dû"}</span>
                  <span className={situation.balance > 0 ? "text-destructive" : "text-success"}>
                    {situation.displayAmount.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                  </span>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Bail associé */}
          {invoice.lease && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Building2 className="h-4 w-4" />
                  Bail associé
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <p className="text-sm font-medium">
                  {invoice.lease.lot.building.name}
                </p>
                <p className="text-xs text-muted-foreground">
                  Lot {invoice.lease.lot.number} —{" "}
                  {invoice.lease.lot.building.city}
                </p>
                <Button variant="outline" size="sm" className="w-full mt-2" asChild>
                  <Link href={`/baux/${invoice.lease.id}`}>
                    Voir le bail
                  </Link>
                </Button>

                {ownershipAtIssue?.snapshot.isDismembered && (
                  <div className="mt-3 rounded-md border bg-muted/30 p-2.5 space-y-1">
                    <p className="text-xs font-medium flex items-center gap-1.5">
                      <Crown className="h-3 w-3" />
                      Lot démembré au {invoice.issueDate.toLocaleDateString("fr-FR")}
                    </p>
                    {ownershipAtIssue.snapshot.usufruit.map((u) => (
                      <p key={u.proprietaireId} className="text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">Usufruitier&nbsp;:</span>{" "}
                        {ownershipAtIssue.proprietaires.get(u.proprietaireId)?.label ?? "—"}
                        {u.share < 1 && ` (${Math.round(u.share * 100)} %)`}
                      </p>
                    ))}
                    {ownershipAtIssue.snapshot.nuePropriete.map((n) => (
                      <p key={n.proprietaireId} className="text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">Nu-propriétaire&nbsp;:</span>{" "}
                        {ownershipAtIssue.proprietaires.get(n.proprietaireId)?.label ?? "—"}
                        {n.share < 1 && ` (${Math.round(n.share * 100)} %)`}
                      </p>
                    ))}
                    <p className="text-xs text-muted-foreground pt-0.5">
                      Bénéficiaire effectif du loyer : l&apos;usufruitier (art. 578 CC)
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Note */}
          {isDraft ? <NoteEditor
            invoiceId={invoice.id}
            societyId={societyId}
            initialNote={invoice.note ?? null}
          /> : invoice.note ? <p className="whitespace-pre-wrap">{invoice.note}</p> : null}

          <PdfHistory societyId={societyId} invoiceId={id} />
          <EmailDeliveryProofsCard
            proofs={deliveryProofs.map((proof) => ({
              id: proof.id,
              createdAt: proof.createdAt,
              status: proof.status,
              recipientEmail: proof.recipientEmail,
              subject: proof.subject,
              providerMessageId: proof.providerMessageId,
              deliveredAt: proof.deliveredAt,
              bouncedAt: proof.bouncedAt,
              complainedAt: proof.complainedAt,
              deliveryDelayedAt: proof.deliveryDelayedAt,
              htmlSha256: proof.htmlSha256,
              attachmentSha256: proof.attachmentSha256,
              eventsCount: proof._count.events,
            }))}
          />

          {/* Statut PA B2B */}
          {isEInvoicingConfigured() &&
            invoice.einvoiceXmlUrl &&
            !invoice.einvoiceXmlUrl.startsWith("invoices/") && (
              <>
                <EInvoicingBetaBanner variant="compact" />
                <PaStatusCard
                  invoiceId={invoice.id}
                  societyId={societyId}
                  flowId={invoice.einvoiceXmlUrl}
                  submittedAt={invoice.einvoiceGeneratedAt}
                />
                {invoice.einvoicePaymentReportedAt && (
                  <p className="text-xs text-muted-foreground">
                    Encaissement déclaré à la plateforme (statut « Encaissée ») le{" "}
                    {invoice.einvoicePaymentReportedAt.toLocaleDateString("fr-FR")}.
                  </p>
                )}
                {invoice.einvoicePaymentReportError && (
                  <p className="text-xs text-destructive">
                    Encaissement non déclaré : {invoice.einvoicePaymentReportError}
                  </p>
                )}
              </>
            )}
        </div>
      </div>
    </div>
  );
}
