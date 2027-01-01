import {paymentRisk} from "@/lib/supplier-payment-check";
import {getOptionalSocietyActionContext} from "@/lib/action-society";
import { headers } from "next/headers";
import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { getSupplierInvoiceById } from "@/actions/supplier-invoice";
import { prisma } from "@/lib/prisma";
import { SupplierInvoiceForm } from "./_components/supplier-invoice-form";
import { IbanMismatchAlert } from "./_components/iban-mismatch-alert";
import { checkSupplierInvoiceIban } from "@/lib/supplier-iban-check";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { SupplierInvoiceStatusBadge } from "@/components/ui/status-badge";

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function SupplierInvoiceDetailPage({ params }: PageProps) {
  const { id } = await params;
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"), "GESTIONNAIRE");
  if (!societyId) redirect("/societes");

  const [invoice, buildings, bankAccounts, categories, tenants, accountingAccounts] = await Promise.all([
    getSupplierInvoiceById(societyId, id),
    prisma.building.findMany({
      where: { societyId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.bankAccount.findMany({
      where: { societyId, isActive: true },
      select: { id: true, bankName: true, accountName: true, qontoAccountId: true },
      orderBy: { accountName: "asc" },
    }),
    prisma.chargeCategory.findMany({
      where: { societyId },
      select: { id: true, name: true, nature: true, buildingId: true },
      orderBy: { name: "asc" },
    }),
    prisma.tenant.findMany({
      where: { societyId, isActive: true },
      select: { id: true, firstName: true, lastName: true, companyName: true, entityType: true },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    }),
    prisma.accountingAccount.findMany({
      where: { societyId, isActive: true, type: { in: ["2", "6"] } },
      select: { id: true, code: true, label: true },
      orderBy: { code: "asc" },
    }),
  ]);

  if (!invoice) notFound();

  // Vérifier si un IBAN est présent (sans l'exposer côté client)
  const bank = await prisma.supplierInvoice.findFirst({
    where: { id, societyId },
    select: { storagePath: true, supplierIbanEncrypted: true, pendingBankRequestId: true, pendingBankEffectiveAt: true, pendingBankAlertSentAt: true },
  });
  const hasIban = !!bank?.supplierIbanEncrypted;

  // Contrôle « changement de RIB » (IBAN masqué seulement)
  const ibanCheck = hasIban ? await checkSupplierInvoiceIban(societyId, id) : null;

  // Construire l'objet sûr à passer au client (sans IBAN chiffré)
  const risk=invoice.status==="VALIDATED" && await getOptionalSocietyActionContext(societyId,{minRole:"COMPTABLE",module:"banque",permission:"write"})
    ? await paymentRisk(prisma,societyId,invoice) : null;
  const safeInvoice = {
    risk,
    id: invoice.id,
    status: invoice.status,
    reference: invoice.reference,
    source: invoice.source,
    senderEmail: invoice.senderEmail,
    emailSubject: invoice.emailSubject,
    receivedAt: invoice.receivedAt?.toISOString() ?? null,
    fileName: invoice.fileName,
    fileSize: invoice.fileSize,
    supplierName: invoice.supplierName,
    supplierSiret: invoice.supplierSiret,
    supplierAddress: invoice.supplierAddress,
    supplierBic: invoice.supplierBic,
    hasIban,
    bankRequest: bank?.pendingBankRequestId ?? null,
    bankDate: bank?.pendingBankAlertSentAt ? bank.pendingBankEffectiveAt?.toLocaleString("fr-FR", { timeZone: "Europe/Paris" }) : null,
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate?.toISOString() ?? null,
    dueDate: invoice.dueDate?.toISOString() ?? null,
    amountHT: invoice.amountHT,
    amountVAT: invoice.amountVAT,
    amountTTC: invoice.amountTTC,
    vatRate: invoice.vatRate,
    currency: invoice.currency,
    description: invoice.description,
    periodStart: invoice.periodStart?.toISOString() ?? null,
    periodEnd: invoice.periodEnd?.toISOString() ?? null,
    aiConfidence: invoice.aiConfidence,
    aiStatus: invoice.aiStatus,
    buildingId: invoice.buildingId,
    leaseId: invoice.leaseId,
    tenantId: invoice.tenantId,
    categoryId: invoice.categoryId,
    accountingAccountId: invoice.accountingAccountId,
    chargeId: invoice.chargeId,
    chargePaid: invoice.charge?.isPaid,
    paymentMethod: invoice.paymentMethod,
    paymentStatus: invoice.paymentStatus,
    paymentScheduledAt: invoice.paymentScheduledAt?.toISOString() ?? null,
    paymentExecutedAt: invoice.paymentExecutedAt?.toISOString() ?? null,
    paymentReference: invoice.paymentReference,
    bankAccountId: invoice.bankAccountId,
    qontoTransferId: invoice.qontoTransferId,
    rejectedAt: invoice.rejectedAt?.toISOString() ?? null,
    rejectionReason: invoice.rejectionReason,
    validatedAt: invoice.validatedAt?.toISOString() ?? null,
    createdAt: invoice.createdAt.toISOString(),
  };

  const supplierLabel = invoice.supplierName ?? invoice.fileName ?? `Facture ${invoice.reference}`;

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <Button asChild aria-label="Retour" variant="ghost" size="icon">
            <Link href="/banque/factures-fournisseurs">
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
          <div>
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
                {supplierLabel}
              </h1>
              <SupplierInvoiceStatusBadge status={invoice.status} />
            </div>
            <p className="text-muted-foreground text-sm mt-0.5">
              {invoice.source === "email"
                ? `Reçue par email${invoice.senderEmail ? ` de ${invoice.senderEmail}` : ""}`
                : "Upload manuel"}
              {invoice.invoiceNumber ? ` · N° ${invoice.invoiceNumber}` : ""}
            </p>
          </div>
        </div>
        {bank?.storagePath && (
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <a
            href={`/api/storage/view?path=${encodeURIComponent(bank?.storagePath)}`}
            target="_blank"
            rel="noopener noreferrer"
          >
              <ExternalLink className="h-4 w-4" />
              Ouvrir dans un onglet
            </a>
          </Button>
        )}
      </div>

      {ibanCheck?.status === "MISMATCH" && ibanCheck.currentMasked && (
        <IbanMismatchAlert
          societyId={societyId}
          invoiceId={invoice.id}
          currentMasked={ibanCheck.currentMasked}
          knownMasked={ibanCheck.knownMasked}
          acknowledged={ibanCheck.acknowledged}
        />
      )}

      {/* Grille 2 colonnes — hauteur fixe, formulaire défilant à droite */}
      <div
        className="grid gap-6 lg:grid-cols-5"
        style={{ height: "calc(100vh - 140px)" }}
      >
        {/* Visionneuse PDF (60%) — hauteur 100% de la grille */}
        <div className="lg:col-span-3 h-full">
          {bank?.storagePath ? (
            <div className="rounded-xl border border-border/60 overflow-hidden bg-muted/30 h-full">
              <iframe
                src={`/api/storage/view?path=${encodeURIComponent(bank?.storagePath)}`}
                className="w-full h-full"
                title="Aperçu de la facture"
              />
            </div>
          ) : (
            <div className="rounded-xl border border-border/60 bg-muted/20 flex flex-col items-center justify-center text-center p-12 h-full">
              <p className="text-muted-foreground text-sm">Aucun fichier PDF disponible</p>
              <p className="text-xs text-muted-foreground mt-1">{invoice.fileName}</p>
            </div>
          )}
        </div>

        {/* Formulaire (40%) — défile dans sa colonne */}
        <div className="lg:col-span-2 h-full overflow-y-auto pb-4">
          <SupplierInvoiceForm
            key={JSON.stringify([societyId, invoice.id, invoice.updatedAt.getTime()])}
            invoice={safeInvoice}
            societyId={societyId}
            buildings={buildings}
            categories={categories.map((c) => ({
              id: c.id,
              name: c.name,
              nature: c.nature,
              buildingId: c.buildingId ?? null,
            }))}
            bankAccounts={bankAccounts.map((ba) => ({
              id: ba.id,
              bankName: ba.bankName,
              accountName: ba.accountName,
              qontoAccountId: ba.qontoAccountId,
            }))}
            tenants={tenants.map((t) => ({
              id: t.id,
              label: t.entityType === "PERSONNE_MORALE"
                ? (t.companyName ?? "")
                : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim(),
            }))}
            accountingAccounts={accountingAccounts.map((a) => ({
              id: a.id,
              code: a.code,
              label: a.label,
            }))}
          />
        </div>
      </div>
    </div>
  );
}
