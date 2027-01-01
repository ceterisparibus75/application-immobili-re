import { DueCalendar } from "./due-calendar";
import { dayOf, openItems } from "./agenda";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Building2, FileText, Shield, AlertTriangle, UserCheck, Clock, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { formatCurrency, formatDate } from "@/lib/utils";
import { TimelineSection } from "./timeline-section";
import { PORTAL_UNPAID_INVOICE_SELECT, portalAmountDue, portalUnpaidInvoiceWhere } from "@/lib/portal-amount-due";
import { portalRentSummary } from "@/lib/portal-rent";
import { leaseHasFile, portalLeaseFileHref } from "@/lib/portal-files";
import { rentAmendmentsInForceSelect, rentRevisionsInForceSelect } from "@/lib/rent-in-force";

export default async function PortalDashboardPage() {
  let session;
  try {
    session = await requirePortalAuth();
  } catch {
    redirect("/portal/login");
  }

  // Locataire de la session (tenantId du JWT) : actif, accès portail non révoqué —
  // jamais de recherche par email, qui traverserait les sociétés.
  const portal = await resolvePortalTenant(session);
  if (!portal) redirect("/api/portal/logout");

  const tenants = await prisma.tenant.findMany({
    where: { id: portal.tenantId, societyId: portal.societyId },
    include: {
      leases: {
        where: { status: "EN_COURS", societyId: portal.societyId, deletedAt: null },
        include: {
          lot: {
            include: {
              building: { select: { name: true, addressLine1: true, city: true } },
            },
          },
          society: { select: { name: true } },
          // Loyer en vigueur (A218) : révisions validées et avenants de loyer.
          rentRevisions: rentRevisionsInForceSelect,
          amendments: rentAmendmentsInForceSelect,
          managingContact: {
            select: { name: true, company: true, email: true, phone: true },
          },
        },
      },
    },
  });

  if (tenants.length === 0) redirect("/portal/login");

  const tenantIds = tenants.map((t: { id: string }) => t.id);

  // Montant dû : règle unique des impayés, paiements ET avoirs émis déduits (A99).
  const unpaidCandidates = await prisma.invoice.findMany({
    where: portalUnpaidInvoiceWhere(portal.societyId, tenantIds),
    select: { ...PORTAL_UNPAID_INVOICE_SELECT, invoiceNumber: true },
    orderBy: { dueDate: "asc" },
  });
  const { amountDue, invoiceCount: unpaidInvoiceCount } = portalAmountDue(unpaidCandidates);

  const firstTenant = tenants[0];
  const tenantName =
    firstTenant.entityType === "PERSONNE_MORALE"
      ? (firstTenant.companyName ?? "Locataire")
      : `${firstTenant.firstName ?? ""} ${firstTenant.lastName ?? ""}`.trim() || "Locataire";

  const allLeases = tenants.flatMap((t: typeof tenants[number]) => t.leases);
  const hasInsurance = tenants.some((t: typeof tenants[number]) => !!t.insuranceUploadedAt);

  return (
    <div className="space-y-6">
      {/* Welcome banner */}
      <div className="rounded-2xl bg-brand-gradient p-6 sm:p-8 text-white shadow-brand-lg">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
          Bonjour, {tenantName}
        </h1>
        <p className="text-white/80 mt-1">
          Bienvenue dans votre espace locataire — consultez vos documents et suivez vos démarches.
        </p>
        <div className="flex flex-wrap gap-3 mt-4">
          <Link
            href="/portal/documents"
            className="inline-flex items-center gap-1.5 bg-white/15 hover:bg-white/25 px-4 py-2 rounded-lg text-sm font-medium transition-colors"
          >
            <FileText className="h-3.5 w-3.5" />
            Mes documents
          </Link>
          <Link
            href="/portal/upload"
            className="inline-flex items-center gap-1.5 bg-white/15 hover:bg-white/25 px-4 py-2 rounded-lg text-sm font-medium transition-colors"
          >
            <Shield className="h-3.5 w-3.5" />
            Envoyer un document
          </Link>
        </div>
      </div>

      {/* Alerts */}
      {!hasInsurance && (
        <div className="rounded-xl border border-warning-border bg-warning-soft p-4 shadow-sm">
          <div className="flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 text-warning" />
            <div>
              <p className="text-sm font-medium text-warning">
                Attestation d&apos;assurance manquante
              </p>
              <p className="text-xs text-warning">
                Merci de déposer votre attestation dans la rubrique{" "}
                <Link href="/portal/assurance" className="underline font-medium">
                  Assurance
                </Link>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Montant dû */}
      <div
        className={
          amountDue > 0.005
            ? "rounded-xl border border-danger-border bg-danger-soft p-4 shadow-sm"
            : "rounded-xl border border-success-border bg-success-soft p-4 shadow-sm"
        }
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            {amountDue > 0.005 ? (
              <AlertTriangle className="h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
            )}
            <div>
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Montant dû</p>
              <p className="text-2xl font-bold tabular-nums [overflow-wrap:anywhere]">{formatCurrency(amountDue)}</p>
              {amountDue > 0.005 ? (
                <p className="text-xs text-danger">
                  {unpaidInvoiceCount} facture{unpaidInvoiceCount > 1 ? "s" : ""} en attente de règlement
                </p>
              ) : (
                <p className="text-xs text-success">Vous êtes à jour de vos règlements.</p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-3 text-sm">
            <Link href="/portal/paiements" className="font-medium text-primary underline-offset-4 hover:underline">
              Historique des paiements
            </Link>
            {amountDue > 0.005 && (
              <Link href="/portal/documents?onglet=factures" className="font-medium text-primary underline-offset-4 hover:underline">
                Voir les factures
              </Link>
            )}
          </div>
        </div>
      </div>

      {unpaidInvoiceCount > 0 && (
        <DueCalendar items={openItems(unpaidCandidates)} today={dayOf(new Date())} />
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Left column: Leases + Insurance */}
        <div className="lg:col-span-2 space-y-6">
          {/* Active leases */}
          <Card className="shadow-brand">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Building2 className="h-4 w-4 text-[var(--color-brand-blue)]" />
                Mes baux ({allLeases.length})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {allLeases.length === 0 ? (
                <p className="text-sm text-muted-foreground">Aucun bail actif</p>
              ) : (
                <div className="space-y-4">
                  {allLeases.map((lease: typeof allLeases[number]) => {
                    const rent = portalRentSummary(lease);
                    return (
                    <div key={lease.id} className="rounded-lg border p-4 hover:shadow-sm transition-shadow">
                      <p className="text-sm font-semibold text-[var(--color-brand-deep)]">
                        {lease.lot.building.name} — Lot {lease.lot.number}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {lease.lot.building.addressLine1}, {lease.lot.building.city}
                      </p>
                      <div className="grid grid-cols-2 gap-3 mt-3">
                        <div>
                          <p className="text-xs text-muted-foreground uppercase tracking-wider">Loyer</p>
                          <p className="text-sm font-semibold tabular-nums">
                            {formatCurrency(rent.rentPerPeriod)} HT par {rent.periodLabel}
                          </p>
                          {!rent.isMonthly && (
                            <p className="text-xs text-muted-foreground tabular-nums">
                              soit {formatCurrency(rent.monthlyRent)} HT par mois
                            </p>
                          )}
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground uppercase tracking-wider">Début du bail</p>
                          <p className="text-sm font-medium">{formatDate(lease.startDate)}</p>
                        </div>
                      </div>
                      {lease.society && (
                        <Badge variant="outline" className="text-xs mt-2">{lease.society.name}</Badge>
                      )}
                      {lease.isThirdPartyManaged && lease.managingContact && (
                        <div className="bg-info-soft border border-info-border p-2.5 rounded-lg text-xs mt-3">
                          <div className="flex items-center gap-1.5 font-medium text-info">
                            <UserCheck className="h-3.5 w-3.5" />
                            Géré par : {lease.managingContact.company ?? lease.managingContact.name}
                          </div>
                          {(lease.managingContact.phone || lease.managingContact.email) && (
                            <div className="mt-1 text-info space-y-0.5">
                              {lease.managingContact.phone && <p>Tél : {lease.managingContact.phone}</p>}
                              {lease.managingContact.email && <p>Email : {lease.managingContact.email}</p>}
                            </div>
                          )}
                        </div>
                      )}
                      {/* A221 : contrat relu par la route du portail, jamais l'URL signée enregistrée. */}
                      {leaseHasFile(lease) && (
                        <a
                          href={portalLeaseFileHref(lease.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline mt-2"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          Télécharger le bail
                        </a>
                      )}
                    </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Insurance */}
          <Card className="shadow-brand">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Shield className="h-4 w-4 text-highlight" />
                Assurance
              </CardTitle>
            </CardHeader>
            <CardContent>
              {hasInsurance ? (
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Badge variant="success">Attestation déposée</Badge>
                  </div>
                  <Link href="/portal/assurance" className="text-sm text-primary hover:underline">
                    Mettre à jour
                  </Link>
                </div>
              ) : (
                <div className="flex items-center justify-between">
                  <div>
                    <Badge variant="warning">Non fournie</Badge>
                    <p className="text-xs text-muted-foreground mt-1">
                      Veuillez déposer votre attestation
                    </p>
                  </div>
                  <Link
                    href="/portal/upload"
                    className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline font-medium"
                  >
                    Déposer maintenant
                  </Link>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right column: Timeline */}
        <div>
          <Card className="shadow-brand">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Clock className="h-4 w-4 text-[var(--color-brand-cyan)]" />
                Activité récente
              </CardTitle>
            </CardHeader>
            <CardContent>
              <TimelineSection />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
