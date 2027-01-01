import { AccountHistory } from "@/components/portal/account-history";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, Clock, AlertTriangle, FileText } from "lucide-react";
import Link from "next/link";
import { formatCurrency, formatDate } from "@/lib/utils";
import { PORTAL_PAYMENT_STATUS_LABELS, PORTAL_PAYMENT_STATUS_TONES } from "@/lib/labels/portal-payment-status";
import { STATUS_TONE_TEXT_CLASSES, statusDisplay, type StatusTone } from "@/lib/labels/status-tone";
import { portalVisibleInvoiceWhere } from "@/lib/portal-invoices";
import { INVOICE_REMAINING_DUE_SELECT } from "@/lib/invoice-unpaid";
import { isPortalInvoiceOverdue, portalDisplayedInvoiceStatus, portalInvoiceRemainingDue } from "@/lib/portal-amount-due";

export const metadata = { title: "Historique des paiements" };

const TONE_ICONS: Partial<Record<StatusTone, typeof CheckCircle2>> = {
  success: CheckCircle2,
  danger: AlertTriangle,
};

export default async function PortalPaiementsPage() {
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
    select: { id: true },
  });
  const tenantIds = tenants.map((t) => t.id);

  const now = new Date();
  const since = new Date(now);
  since.setMonth(since.getMonth() - 24);

  const invoices = await prisma.invoice.findMany({
    where: {
      // Documents visibles par le locataire (jamais de brouillon) — prédicat commun.
      ...portalVisibleInvoiceWhere(portal.societyId, tenantIds),
      invoiceType: { in: ["QUITTANCE", "APPEL_LOYER"] },
      issueDate: { gte: since },
    },
    include: {
      // Reste dû (règle du montant dû) : « En retard » dès l'échéance passée.
      payments: INVOICE_REMAINING_DUE_SELECT.payments,
      creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
      lease: {
        include: {
          lot: {
            include: {
              building: { select: { name: true, addressLine1: true, city: true } },
            },
          },
          society: { select: { name: true } },
        },
      },
    },
    orderBy: { issueDate: "desc" },
  });

  function monthLabel(key: string): string {
    const [y, m] = key.split("-");
    return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("fr-FR", {
      month: "long",
      year: "numeric",
    });
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Historique des paiements</h1>
        <p className="text-muted-foreground">Appels de loyer et quittances émis sur les 24 derniers mois, regroupés par mois d’émission.</p>
      </div>

      {invoices.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <FileText className="h-12 w-12 text-muted-foreground mb-4" />
            <h3 className="text-lg font-semibold mb-2">Aucun mouvement enregistré</h3>
            <p className="text-sm text-muted-foreground text-center max-w-md">
              Vos appels de loyer et quittances apparaîtront ici au fil des mois.
            </p>
          </CardContent>
        </Card>
      ) : (
        <AccountHistory entries={invoices.map(inv => {
          const remaining = portalInvoiceRemainingDue(inv);
          const displayStatus = portalDisplayedInvoiceStatus(
            { status: inv.status, dueDate: inv.dueDate, remainingDue: remaining },
            now,
          );
          const cfg = statusDisplay(PORTAL_PAYMENT_STATUS_LABELS, PORTAL_PAYMENT_STATUS_TONES, displayStatus);
          const Icon = TONE_ICONS[cfg.tone] ?? Clock;
          const toneText = STATUS_TONE_TEXT_CLASSES[cfg.tone];
          const isQuittance = inv.invoiceType === "QUITTANCE";
          const address = inv.lease?.lot?.building
            ? `${inv.lease.lot.building.name}${inv.lease.lot.building.city ? ` · ${inv.lease.lot.building.city}` : ""}`
            : null;
          const group = inv.issueDate.toISOString().slice(0, 7);
          const kind = isQuittance ? "Quittance" : "Appel de loyer";
          return {
            group, period: monthLabel(group), kind, location: address ?? "Immeuble non renseigné",
            status: cfg.label, file: !!inv.fileUrl, remaining,
            due: remaining > 0 && inv.dueDate ? inv.dueDate.toISOString() : null,
            overdue: isPortalInvoiceOverdue({ dueDate: inv.dueDate, remainingDue: remaining }, now),
            search: [inv.invoiceNumber, inv.lease?.society?.name, formatDate(inv.issueDate)].join(" "),
            card: (
              <div
                key={inv.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-3 [overflow-wrap:anywhere] sm:gap-4"
              >
                <Icon className={`h-5 w-5 shrink-0 ${toneText}`} />
                <div className="min-w-0 flex-1 basis-40">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium">
                      {kind}
                    </span>
                    <Badge variant="outline" className="max-w-full whitespace-normal text-xs">
                      {inv.invoiceNumber}
                    </Badge>
                    {inv.fileUrl ? (
                      <a
                        href={`/api/portal/invoices/${inv.id}/pdf`}
                        className="text-xs text-primary hover:underline"
                        aria-label={`Ouvrir le PDF de la pièce ${inv.invoiceNumber} dans un nouvel onglet`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        PDF
                      </a>
                    ) : <span className="text-xs text-muted-foreground">PDF indisponible</span>}
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Émission le <time dateTime={inv.issueDate.toISOString()}>{formatDate(inv.issueDate)}</time>
                    {address && <> · {address}</>}
                    {inv.lease?.society?.name && <> · {inv.lease.society.name}</>}
                  </p>
                </div>
                <div className="ml-auto min-w-0 text-right">
                  <p className="text-sm font-semibold tabular-nums">
                    <span className="sr-only">Montant de la pièce </span>{formatCurrency(inv.totalTTC)}
                  </p>
                  {remaining > 0 && (
                    <div className="text-xs">
                      <p>Reste dû {formatCurrency(remaining)}</p>
                      {inv.dueDate && <p>Échéance le <time dateTime={inv.dueDate.toISOString()}>{formatDate(inv.dueDate)}</time></p>}
                    </div>
                  )}
                  <p className={`text-xs font-medium ${toneText}`}>{cfg.label}</p>
                </div>
              </div>
            ),
          };
        })} />
      )}

      <div className="text-center pt-2">
        <Link href="/portal/documents" className="text-sm text-primary hover:underline">
          Télécharger mes quittances en PDF →
        </Link>
      </div>
    </div>
  );
}
