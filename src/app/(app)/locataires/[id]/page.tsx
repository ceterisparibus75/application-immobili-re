import { requirePageSocietyContext } from "@/lib/active-society";
import { canManageModule } from "@/lib/permissions";
import { loadTenantDetail } from "@/lib/tenant-detail-server";
import { getTenantAccountStatement } from "@/actions/tenant";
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
  FileText,
  FileUp,
  FolderOpen,
  Mail,
  MapPin,
  Pencil,
  Phone,
  User,
  Wallet,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  LogIn,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";
import { TenantContactsSection } from "./contacts-section";
import { TenantAccount } from "./tenant-account";
import { signedBalance } from "@/lib/money-cents";
import { isInvoiceInBalance } from "@/lib/balance-invoice-scope";
import { DeleteTenantButton } from "./delete-tenant-button";
import { InviteTenantButton } from "./invite-tenant-button";
import { SendMagicLinkButton } from "./send-magic-link-button";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import type { RiskIndicator, TenantEntityType } from "@/generated/prisma/client";
import { LeaseStatusBadge } from "@/components/ui/status-badge";
import { TenantPaymentChart, type PaymentMonthData } from "./_components/tenant-payment-chart";
import { loadFutureValidatedRevisions, rentInForce } from "@/lib/rent-in-force";
import { insuranceStatus } from "@/lib/tenant-insurance";
import { TenantInsuranceCard } from "./_components/tenant-insurance-card";
import { ArchivedTenantView } from "./_components/archived-tenant-view";
import { getArchivedTenant } from "@/actions/tenant-restore";

// ── Mappings ────────────────────────────────────────────────────────────────

const RISK_LABELS: Record<RiskIndicator, string> = {
  VERT: "Fiable",
  ORANGE: "À surveiller",
  ROUGE: "Risque élevé",
};

const RISK_COLORS: Record<RiskIndicator, { bg: string; text: string; border: string }> = {
  VERT: { bg: "bg-success-soft", text: "text-success", border: "border-success-border" },
  ORANGE: { bg: "bg-warning-soft", text: "text-warning", border: "border-warning-border" },
  ROUGE: { bg: "bg-danger-soft", text: "text-danger", border: "border-danger-border" },
};

function tenantDisplayName(tenant: {
  entityType: TenantEntityType;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}) {
  return tenant.entityType === "PERSONNE_MORALE"
    ? (tenant.companyName ?? "—")
    : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "—";
}

function tenantInitials(tenant: {
  entityType: TenantEntityType;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}) {
  if (tenant.entityType === "PERSONNE_MORALE") {
    return (tenant.companyName ?? "?").slice(0, 2).toUpperCase();
  }
  const f = (tenant.firstName ?? "?")[0];
  const l = (tenant.lastName ?? "?")[0];
  return `${f}${l}`.toUpperCase();
}

function fmtCurrency(v: number): string {
  return v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDate(d: Date | string): string {
  return new Date(d).toLocaleDateString("fr-FR");
}

// ── Page ────────────────────────────────────────────────────────────────────

export default async function LocataireDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const headersList = await headers();
  const { societyId, access, userId } = await requirePageSocietyContext(headersList.get("x-society-id"), { module: "locataires", permission: "read" });
  const canEdit = canManageModule(access, "locataires");
  const [tenant, accountData] = await Promise.all([
    loadTenantDetail(societyId, id),
    getTenantAccountStatement(societyId, id),
  ]);
  if (!tenant) {
    // Locataire archivé : fiche minimale avec restauration (16/12/2026).
    const archived = await getArchivedTenant(societyId, id);
    if (!archived) notFound();
    // Bouton « Restaurer » réservé aux rôles qui peuvent restaurer (GESTIONNAIRE).
    return <ArchivedTenantView societyId={societyId} tenant={archived} canEdit={canEdit} />;
  }

  // Loyer en vigueur : une révision validée en avance n'apparaît qu'à sa date d'effet.
  const futureRevisions = await loadFutureValidatedRevisions(
    societyId,
    new Date(),
    tenant.leases.map((l) => l.id),
  );
  const leaseRent = (lease: { id: string; currentRentHT: number }) =>
    rentInForce({ currentRentHT: lease.currentRentHT, rentRevisions: futureRevisions.get(lease.id) });

  const activeLease = tenant.leases.find((l) => l.status === "EN_COURS");
  const name = tenantDisplayName(tenant);
  const initials = tenantInitials(tenant);
  const risk = RISK_COLORS[tenant.riskIndicator];
  const balance = accountData?.balance ?? 0;

  // KPIs
  // Quittances écartées : un reçu ne facture rien et ne porte plus de paiement propre
  // (15/12/2026) — les compter doublait le facturé et, avant reprise, le payé.
  // Totaux en centimes (règle unique `signedBalance`) : chaque montant arrondi au centime.
  // Pièces comptées : règle unique `isInvoiceInBalance` (décision « Le relevé suit
  // la liste » : ni facture annulée, ni brouillon, ni quittance).
  const countedInvoices = (accountData?.invoices ?? []).filter(isInvoiceInBalance);
  const totalFacture = signedBalance(
    countedInvoices.filter((i) => i.invoiceType !== "AVOIR").map((i) => i.totalTTC),
  );
  const totalPaye = signedBalance(
    countedInvoices.flatMap((i) => i.payments.map((p) => p.amount)),
  );
  const unpaidCount = countedInvoices.filter(
    (i) => i.status !== "PAYE" && i.invoiceType !== "AVOIR"
  ).length;

  // Historique mensuel des paiements (12 derniers mois)
  const MONTH_LABELS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
  const now = new Date();
  const paymentHistory: PaymentMonthData[] = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (11 - i), 1);
    const year = d.getFullYear();
    const month = d.getMonth();
    const facture = countedInvoices
      .filter((inv) =>
        inv.invoiceType !== "AVOIR" &&
        new Date(inv.issueDate).getFullYear() === year &&
        new Date(inv.issueDate).getMonth() === month
      )
      .reduce((s, inv) => s + inv.totalTTC, 0);
    const paye = countedInvoices
      .flatMap((inv) => inv.payments)
      .filter((p) =>
        new Date(p.paidAt).getFullYear() === year &&
        new Date(p.paidAt).getMonth() === month
      )
      .reduce((s, p) => s + p.amount, 0);
    return { month: MONTH_LABELS[month], facture, paye };
  });

  return (
    <div className="space-y-6">
      {/* ── Header ─────────────────────────────────────────────────── */}
      <div className="flex items-center gap-3">
        <Button aria-label="Retour" variant="ghost" size="icon" className="shrink-0" asChild>
          <Link href="/locataires">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div className="flex items-center gap-4 flex-1 min-w-0">
          {/* Avatar */}
          <div className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl text-lg font-bold select-none ${
            tenant.entityType === "PERSONNE_MORALE"
              ? "bg-info-soft text-info dark:bg-info-soft dark:text-info"
              : "bg-primary/10 text-primary"
          }`}>
            {initials}
          </div>
          {/* Nom + meta */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl font-bold tracking-tight truncate">{name}</h1>
              {!tenant.isActive && <Badge variant="secondary">Inactif</Badge>}
            </div>
            <div className="flex items-center gap-3 mt-0.5 flex-wrap">
              <span className="text-sm text-muted-foreground">
                {tenant.entityType === "PERSONNE_MORALE" ? "Personne morale" : "Personne physique"}
              </span>
              {/* Indicateur risque */}
              <span className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full border ${risk.bg} ${risk.text} ${risk.border}`}>
                {tenant.riskIndicator === "VERT" && <CheckCircle2 className="h-3 w-3" />}
                {tenant.riskIndicator === "ORANGE" && <AlertTriangle className="h-3 w-3" />}
                {tenant.riskIndicator === "ROUGE" && <AlertTriangle className="h-3 w-3" />}
                {RISK_LABELS[tenant.riskIndicator]}
              </span>
            </div>
          </div>
        </div>
        {/* Actions */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
          {canEdit && (
            <>
              <InviteTenantButton tenantId={id} />
              <SendMagicLinkButton
                tenantId={id}
                tenantEmail={tenant.email ?? ""}
                tenantName={name}
              />
            </>
          )}
          {canManageModule(access, "baux") && (
            <Button variant="outline" className="gap-1.5" asChild>
              <Link href={`/baux/nouveau?tenantId=${id}`}>
                <FileText className="h-4 w-4" />
                Créer un bail
              </Link>
            </Button>
          )}
          {canEdit && (
            <Button variant="outline" className="gap-1.5" asChild>
              <Link href={`/locataires/${id}/modifier`}>
                <Pencil className="h-4 w-4" />
                Modifier
              </Link>
            </Button>
          )}
          {canManageModule(access, "locataires", "delete") && <DeleteTenantButton tenantId={id} />}
        </div>
      </div>

      {/* ── KPIs rapides ───────────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {/* Solde */}
        <div className={`rounded-xl p-4 border ${
          balance > 0
            ? "border-danger-border bg-danger-soft"
            : balance < 0
              ? "border-success-border bg-success-soft"
              : "border-border bg-card"
        }`}>
          <div className="flex items-center gap-2 mb-1">
            <Wallet className={`h-4 w-4 ${balance > 0 ? "text-danger" : balance < 0 ? "text-success" : "text-muted-foreground"}`} />
            <p className="text-xs text-muted-foreground">Solde du compte</p>
          </div>
          <p className={`text-2xl font-bold tabular-nums ${
            balance > 0 ? "text-danger" : balance < 0 ? "text-success" : ""
          }`}>
            {balance > 0 ? "+" : ""}{fmtCurrency(balance)} €
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {balance > 0 ? "Le locataire doit cette somme" : balance < 0 ? "Trop-perçu / crédit" : "Compte soldé"}
          </p>
        </div>

        {/* Loyer actuel */}
        <div className="rounded-xl p-4 border border-border bg-card">
          <div className="flex items-center gap-2 mb-1">
            <FileText className="h-4 w-4 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">Loyer mensuel</p>
          </div>
          <p className="text-2xl font-bold tabular-nums">
            {activeLease ? `${fmtCurrency(leaseRent(activeLease))} €` : "—"}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {activeLease ? "HT / mois" : "Aucun bail actif"}
          </p>
        </div>

        {/* Total facturé */}
        <div className="rounded-xl p-4 border border-border bg-card">
          <div className="flex items-center gap-2 mb-1">
            <Calendar className="h-4 w-4 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">Total facturé</p>
          </div>
          <p className="text-2xl font-bold tabular-nums">
            {fmtCurrency(totalFacture)} €
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            dont {fmtCurrency(totalPaye)} € réglés
          </p>
        </div>

        {/* Factures impayées */}
        <div className={`rounded-xl p-4 border ${
          unpaidCount > 0
            ? "border-warning-border bg-warning-soft"
            : "border-border bg-card"
        }`}>
          <div className="flex items-center gap-2 mb-1">
            <AlertTriangle className={`h-4 w-4 ${unpaidCount > 0 ? "text-warning" : "text-muted-foreground"}`} />
            <p className="text-xs text-muted-foreground">Factures en cours</p>
          </div>
          <p className={`text-2xl font-bold tabular-nums ${unpaidCount > 0 ? "text-warning" : ""}`}>
            {unpaidCount}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {unpaidCount > 0 ? "non soldées" : "Tout est réglé"}
          </p>
        </div>
      </div>

      {/* ── Bail actif (bandeau) ───────────────────────────────────── */}
      {activeLease ? (
        <div className="rounded-xl border border-success-border bg-success-soft/50 p-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-success-soft">
                <FileText className="h-5 w-5 text-success" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-success">
                  Bail actif — {activeLease.lot.building.name}, Lot {activeLease.lot.number}
                </p>
                <p className="text-xs text-success">
                  Depuis le {fmtDate(activeLease.startDate)}
                  {" · "}
                  {fmtCurrency(leaseRent(activeLease))} € HT/mois
                  {" · "}
                  Fin prévue : {fmtDate(activeLease.endDate)}
                </p>
              </div>
            </div>
            <Button size="sm" variant="outline" className="gap-1.5 shrink-0 border-success-border text-success hover:bg-success-soft" asChild>
              <Link href={`/baux/${activeLease.id}`}>
                <ExternalLink className="h-3.5 w-3.5" />
                Voir le bail
              </Link>
            </Button>
          </div>
        </div>
      ) : (
        tenant.isActive && (
          <div className="rounded-xl border border-dashed border-muted-foreground/30 p-5 text-center">
            <FileText className="h-8 w-8 text-muted-foreground/40 mx-auto mb-2" />
            <p className="text-sm text-muted-foreground mb-2">
              Aucun bail actif pour ce locataire
            </p>
            <Button size="sm" variant="outline" asChild>
              <Link href={`/baux/nouveau?tenantId=${id}`}>Créer un bail
              </Link>
            </Button>
          </div>
        )
      )}

      {/* ── Historique des paiements ───────────────────────────────── */}
      <TenantPaymentChart data={paymentHistory} />

      {/* ── Layout 2 colonnes : infos + contact ────────────────────── */}
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Colonne principale — 2/3 */}
        <div className="lg:col-span-2 space-y-6">
          {/* Compte locataire */}
          {accountData && (
            <TenantAccount
              viewer={JSON.stringify([userId, access.role])}
              tenantId={tenant.id}
              societyId={societyId}
              invoices={accountData.invoices.map((inv) => ({
                ...inv,
                issueDate: inv.issueDate.toISOString(),
                dueDate: inv.dueDate.toISOString(),
                periodStart: inv.periodStart?.toISOString() ?? null,
                periodEnd: inv.periodEnd?.toISOString() ?? null,
                payments: inv.payments.map((p) => ({
                  ...p,
                  paidAt: p.paidAt.toISOString(),
                })),
              }))}
              adjustments={accountData.adjustments.map((adjustment) => ({
                ...adjustment,
                dueDate: adjustment.dueDate.toISOString(),
                createdAt: adjustment.createdAt.toISOString(),
                periodStart: adjustment.periodStart?.toISOString() ?? null,
                periodEnd: adjustment.periodEnd?.toISOString() ?? null,
                reconciledAt: adjustment.reconciledAt?.toISOString() ?? null,
                bankTransaction: adjustment.bankTransaction
                  ? {
                      ...adjustment.bankTransaction,
                      transactionDate: adjustment.bankTransaction.transactionDate.toISOString(),
                    }
                  : null,
              }))}
              bankOverpayments={accountData.bankOverpayments.map((op) => ({
                ...op,
                transactionDate: op.transactionDate.toISOString(),
              }))}
              bankFlows={accountData.bankFlows.map((f) => ({
                ...f,
                transactionDate: f.transactionDate.toISOString(),
              }))}
              manualPayments={accountData.manualPayments.map((p) => ({
                ...p,
                paidAt: p.paidAt.toISOString(),
              }))}
              echoPayments={accountData.echoPayments.map((p) => ({
                ...p,
                paidAt: p.paidAt.toISOString(),
                echoOf: p.echoOf
                  ? { ...p.echoOf, transactionDate: p.echoOf.transactionDate.toISOString() }
                  : null,
              }))}
              excludedPayments={accountData.excludedPayments.map((p) => ({
                ...p,
                paidAt: p.paidAt.toISOString(),
                bankTransaction: p.bankTransaction
                  ? { ...p.bankTransaction, transactionDate: p.bankTransaction.transactionDate.toISOString() }
                  : null,
              }))}
              balance={accountData.balance}
              tenantName={name}
            />
          )}

          {/* Historique des baux */}
          {tenant.leases.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Historique des baux ({tenant._count.leases})</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <div className="divide-y">
                  {tenant.leases.map((lease) => (
                    <Link
                      key={lease.id}
                      href={`/baux/${lease.id}`}
                      className="flex items-center justify-between py-3 px-4 hover:bg-accent/50 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                          lease.status === "EN_COURS"
                            ? "bg-success-soft"
                            : "bg-muted"
                        }`}>
                          <FileText className={`h-4 w-4 ${
                            lease.status === "EN_COURS" ? "text-success" : "text-muted-foreground"
                          }`} />
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-medium truncate">
                            {lease.lot.building.name} — Lot {lease.lot.number}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            Depuis le {fmtDate(lease.startDate)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-sm font-mono tabular-nums text-muted-foreground">
                          {fmtCurrency(leaseRent(lease))} € HT
                        </span>
                        <LeaseStatusBadge status={lease.status} />
                      </div>
                    </Link>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Contacts secondaires */}
          <TenantContactsSection
            tenantId={tenant.id}
            contacts={tenant.secondaryContacts}
          />
        </div>

        {/* Colonne latérale — 1/3 */}
        <div className="space-y-6">
          {/* Coordonnées */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Mail className="h-4 w-4 text-muted-foreground" />
                Coordonnées
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {tenant.email && (
                <div className="flex items-start gap-3">
                  <Mail className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Email principal</p>
                    <a href={`mailto:${tenant.email}`} className="text-sm text-primary hover:underline break-all">
                      {tenant.email}
                    </a>
                  </div>
                </div>
              )}
              {tenant.billingEmail && tenant.billingEmail !== tenant.email && (
                <div className="flex items-start gap-3">
                  <Mail className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Email facturation</p>
                    <a href={`mailto:${tenant.billingEmail}`} className="text-sm text-primary hover:underline break-all">
                      {tenant.billingEmail}
                    </a>
                  </div>
                </div>
              )}
              {tenant.phone && (
                <div className="flex items-start gap-3">
                  <Phone className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground">Téléphone</p>
                    <a href={`tel:${tenant.phone}`} className="text-sm hover:underline">{tenant.phone}</a>
                  </div>
                </div>
              )}
              {tenant.mobile && (
                <div className="flex items-start gap-3">
                  <Phone className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground">Mobile</p>
                    <a href={`tel:${tenant.mobile}`} className="text-sm hover:underline">{tenant.mobile}</a>
                  </div>
                </div>
              )}
              {!tenant.email && !tenant.phone && !tenant.mobile && (
                <p className="text-sm text-muted-foreground text-center py-2">Aucune coordonnée</p>
              )}
            </CardContent>
          </Card>

          {/* Attestation d'assurance (déposée depuis le portail) */}
          <TenantInsuranceCard
            societyId={societyId}
            tenantId={tenant.id}
            status={insuranceStatus(tenant)}
            uploadedAtLabel={tenant.insuranceUploadedAt ? tenant.insuranceUploadedAt.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }) : null}
            expiresAtLabel={tenant.insuranceExpiresAt ? tenant.insuranceExpiresAt.toLocaleDateString("fr-FR", { timeZone: "UTC" }) : null}
            expiresAtValue={tenant.insuranceExpiresAt ? tenant.insuranceExpiresAt.toISOString().slice(0, 10) : ""}
            hasFile={!!tenant.insuranceStoragePath}
          />

          {/* Documents */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-muted-foreground" />
                Documents
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="rounded-lg border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">Pièces rattachées au locataire</p>
                <p className="mt-1 text-2xl font-bold tabular-nums">
                  {tenant._count.documents}
                </p>
              </div>
              <div className="grid gap-2">
                <Button asChild variant="outline" size="sm">
                  <Link href={`/documents?tenantId=${tenant.id}`}>
                    <FolderOpen className="h-4 w-4" />
                    Voir les documents
                  </Link>
                </Button>
                <Button asChild size="sm">
                  <Link href={`/documents/nouveau?tenantId=${tenant.id}`}>
                    <FileUp className="h-4 w-4" />
                    Ajouter une pièce
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Identité / Société */}
          {tenant.entityType === "PERSONNE_MORALE" ? (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-muted-foreground" />
                  Société
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <InfoBlock label="Raison sociale" value={tenant.companyName} />
                <InfoBlock label="Forme juridique" value={tenant.companyLegalForm} />
                <InfoBlock label="SIRET" value={tenant.siret} mono />
                <InfoBlock label="Code APE" value={tenant.codeAPE} mono />
                {tenant.shareCapital && (
                  <InfoBlock label="Capital social" value={`${tenant.shareCapital.toLocaleString("fr-FR")} €`} />
                )}
                {tenant.companyAddress && (
                  <div className="flex items-start gap-3">
                    <MapPin className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                    <div>
                      <p className="text-xs text-muted-foreground">Adresse siège</p>
                      <p className="text-sm">{tenant.companyAddress}</p>
                    </div>
                  </div>
                )}
                {(tenant.legalRepName || tenant.legalRepEmail) && (
                  <>
                    <div className="border-t pt-3 mt-3">
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Représentant légal</p>
                      <InfoBlock label="Nom" value={tenant.legalRepName} />
                      <InfoBlock label="Qualité" value={tenant.legalRepTitle} />
                      {tenant.legalRepEmail && (
                        <div className="mt-2">
                          <a href={`mailto:${tenant.legalRepEmail}`} className="text-xs text-primary hover:underline">
                            {tenant.legalRepEmail}
                          </a>
                        </div>
                      )}
                      {tenant.legalRepPhone && (
                        <div className="mt-1">
                          <a href={`tel:${tenant.legalRepPhone}`} className="text-xs text-muted-foreground hover:underline">
                            {tenant.legalRepPhone}
                          </a>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <User className="h-4 w-4 text-muted-foreground" />
                  Identité
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <InfoBlock label="Nom" value={tenant.lastName} />
                <InfoBlock label="Prénom" value={tenant.firstName} />
                {tenant.birthDate && (
                  <InfoBlock label="Date de naissance" value={fmtDate(tenant.birthDate)} />
                )}
                {tenant.birthPlace && (
                  <InfoBlock label="Lieu de naissance" value={tenant.birthPlace} />
                )}
                {tenant.personalAddress && (
                  <div className="flex items-start gap-3">
                    <MapPin className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                    <div>
                      <p className="text-xs text-muted-foreground">Adresse personnelle</p>
                      <p className="text-sm">{tenant.personalAddress}</p>
                    </div>
                  </div>
                )}
                {tenant.autoEntrepreneurSiret && (
                  <div className="border-t pt-3 mt-3">
                    <InfoBlock label="SIRET auto-entrepreneur" value={tenant.autoEntrepreneurSiret} mono />
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Portail locataire */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <LogIn className="h-4 w-4 text-muted-foreground" />
                Portail locataire
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {tenant.portalAccess ? (
                <>
                  <div className="flex items-center gap-2">
                    {tenant.portalAccess.isActive ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-full bg-success-soft text-success border border-success-border">
                        <ShieldCheck className="h-3 w-3" />
                        Accès actif
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground border">
                        <ShieldOff className="h-3 w-3" />
                        Accès désactivé
                      </span>
                    )}
                  </div>
                  <div className="space-y-2 text-sm">
                    <div className="flex items-start gap-3">
                      <Mail className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                      <div>
                        <p className="text-xs text-muted-foreground">Invitation envoyée le</p>
                        <p className="font-medium">{fmtDate(tenant.portalAccess.invitedAt)}</p>
                      </div>
                    </div>
                    <div className="flex items-start gap-3">
                      <LogIn className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                      <div>
                        <p className="text-xs text-muted-foreground">Dernière connexion</p>
                        {tenant.portalAccess.lastLoginAt ? (
                          <p className="font-medium">
                            {new Date(tenant.portalAccess.lastLoginAt).toLocaleString("fr-FR", {
                              day: "2-digit",
                              month: "2-digit",
                              year: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </p>
                        ) : (
                          <p className="text-muted-foreground italic">Jamais connecté</p>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground border">
                    <ShieldOff className="h-3 w-3" />
                    Non invité
                  </span>
                  <p className="text-xs text-muted-foreground">Le locataire n&apos;a pas encore accès au portail.</p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Notes */}
          {tenant.notes && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Notes</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground whitespace-pre-wrap">{tenant.notes}</p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Composant utilitaire ─────────────────────────────────────────────────────

function InfoBlock({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string | null | undefined;
  mono?: boolean;
}) {
  if (!value) return null;
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-sm font-medium ${mono ? "font-mono" : ""}`}>{value}</p>
    </div>
  );
}
