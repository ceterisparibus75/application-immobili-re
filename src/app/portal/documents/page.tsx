import { isBankDocument, bankSelection } from "@/lib/bank-document";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { leaseHasFile, portalDocumentFileHref, portalLeaseFileHref } from "@/lib/portal-files";
import DocumentsTabs, { type DocumentsTab } from "./_components/documents-tabs";
import { portalUnpaidInvoiceWhere } from "@/lib/portal-amount-due";
import {
  buildPortalInvoiceRows,
  PORTAL_INVOICE_HISTORY_LIMIT,
  PORTAL_INVOICE_LIST_SELECT,
  portalArchivableQuittanceWhere,
  portalVisibleInvoiceWhere,
} from "@/lib/portal-invoices";

export const metadata = { title: "Mes documents" };

const TABS: readonly DocumentsTab[] = ["baux", "documents", "factures", "quittances"];

export default async function PortalDocumentsPage({
  searchParams,
}: { searchParams?: Promise<{ onglet?: string }> }) {
  const onglet = (await searchParams)?.onglet;
  const initialTab = TABS.find((tab) => tab === onglet) ?? "baux";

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

  const leases = await prisma.lease.findMany({
    where: { tenantId: { in: tenantIds }, societyId: portal.societyId, deletedAt: null },
    select: {
      id: true,
      status: true,
      startDate: true,
      leaseFileUrl: true,
      leaseFileStoragePath: true,
      lot: { select: { number: true, building: { select: { name: true, city: true } } } },
      society: { select: { name: true } },
    },
    orderBy: { startDate: "desc" },
  });

  const ownLeaseIds = leases.map((l) => l.id);

  // Documents GED : société du locataire uniquement, hors corbeille (deletedAt).
  const candidates = await prisma.document.findMany({
    where: {
      societyId: portal.societyId,
      deletedAt: null,
      // Documents originaux : la route du portail sert leur dernière version (A221).
      versionOf: null,
      AND: [{ OR: [{ storagePath: null }, { storagePath: { not: { contains: "/reprise-interne-" } } }] }],
      OR: [
        { tenantId: { in: tenantIds } },
        ...(ownLeaseIds.length > 0 ? [{ leaseId: { in: ownLeaseIds } }] : []),
      ],
    },
    select: {
      id: true, ...bankSelection,
      description: true, createdAt: true, leaseId: true,
    },
    orderBy: { createdAt: "desc" },
  });

  const gedDocuments = candidates.filter(doc => !isBankDocument(doc));

  // Factures et avoirs (A219) : toutes les factures dues (même règle que le « Montant dû »
  // du tableau de bord) + l'historique récent des autres documents, quittances à part.
  const [unpaidInvoices, invoiceHistory, quittanceRows] = await Promise.all([
    prisma.invoice.findMany({
      where: portalUnpaidInvoiceWhere(portal.societyId, tenantIds),
      select: PORTAL_INVOICE_LIST_SELECT,
    }),
    prisma.invoice.findMany({
      where: { ...portalVisibleInvoiceWhere(portal.societyId, tenantIds), invoiceType: { not: "QUITTANCE" } },
      select: PORTAL_INVOICE_LIST_SELECT,
      orderBy: { issueDate: "desc" },
      take: PORTAL_INVOICE_HISTORY_LIMIT,
    }),
    prisma.invoice.findMany({
      where: { ...portalVisibleInvoiceWhere(portal.societyId, tenantIds), invoiceType: "QUITTANCE" },
      select: {
        id: true, invoiceNumber: true, invoiceType: true, status: true,
        totalHT: true, totalTTC: true, issueDate: true, dueDate: true, fileUrl: true,
      },
      orderBy: { issueDate: "desc" },
      take: 100,
    }),
  ]);
  const invoiceRows = buildPortalInvoiceRows(unpaidInvoices, invoiceHistory);

  // Shape data — convert Date to ISO strings for Client Component serialisation
  const shapedLeases = leases.map((lease) => ({
    id: lease.id,
    status: lease.status,
    startDate: lease.startDate.toISOString(),
    // A221 : jamais l'URL signée enregistrée (24 h) — route du portail relue à chaque consultation.
    leaseFileHref: leaseHasFile(lease) ? portalLeaseFileHref(lease.id) : null,
    lotName: `${lease.lot.building.name} — Lot ${lease.lot.number}`,
    societyName: lease.society?.name ?? null,
    docs: gedDocuments
      .filter(
        (d) => d.leaseId === lease.id && !["facture", "quittance"].includes(d.category ?? "")
      )
      .map((d) => ({
        id: d.id, fileName: d.fileName, href: portalDocumentFileHref(d.id),
        category: d.category, description: d.description,
        createdAt: d.createdAt.toISOString(),
      })),
  }));

  const standaloneGedDocs = gedDocuments
    .filter((d) => !d.leaseId)
    .map((d) => ({
      id: d.id, fileName: d.fileName, href: portalDocumentFileHref(d.id),
      category: d.category, description: d.description,
      createdAt: d.createdAt.toISOString(),
    }));

  // Quittance : pas de paiement propre (15/12/2026) — sa date d'échéance est la date de
  // règlement constatée, posée à la génération.
  const quittances = quittanceRows
    .filter((inv) => inv.invoiceType === "QUITTANCE")
    .map((inv) => ({
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      status: inv.status,
      totalHT: inv.totalHT,
      totalTTC: inv.totalTTC,
      issueDate: inv.issueDate.toISOString(),
      dueDate: inv.dueDate?.toISOString() ?? null,
      fileUrl: inv.fileUrl ? `/api/portal/invoices/${inv.id}/pdf` : null,
      paidAt: inv.dueDate?.toISOString() ?? null,
    }));

  // « Télécharger tout » (A28) : nombre et années de TOUTES les quittances archivables (avec fichier,
  // ni brouillon ni annulée), mêmes critères que /api/portal/quittances/archive (la liste
  // ci-dessus est limitée à 100 pièces).
  const archivable = await prisma.invoice.findMany({
    where: portalArchivableQuittanceWhere(portal.societyId, portal.tenantId),
    select: { issueDate: true },
  });
  const quittanceArchive = {
    count: archivable.length,
    years: Array.from(new Set(archivable.map((q) => q.issueDate.getUTCFullYear()))).sort((a, b) => b - a),
  };

  return (
    <div className="space-y-4">
      <Link
        href="/portal/dashboard"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
      >
        <ChevronLeft className="h-4 w-4" />
        Accueil
      </Link>

      <div>
        <h1 className="text-2xl font-bold tracking-tight">Mes documents</h1>
        <p className="text-sm text-muted-foreground">
          Consultez vos baux, factures, avoirs et quittances
        </p>
      </div>

      <DocumentsTabs
        leases={shapedLeases}
        standaloneGedDocs={standaloneGedDocs}
        invoices={invoiceRows}
        quittances={quittances}
        initialTab={initialTab}
        quittanceArchive={quittanceArchive}
      />
    </div>
  );
}
