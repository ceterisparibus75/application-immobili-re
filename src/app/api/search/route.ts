import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { rankByRelevance } from "@/lib/search-ranking";

export interface SearchResult {
  id: string;
  type:
    | "building"
    | "lot"
    | "tenant"
    | "lease"
    | "invoice"
    | "contact"
    | "document"
    | "bankAccount"
    | "charge"
    | "supplierInvoice"
    | "ticket"
    | "reportSchedule";
  title: string;
  subtitle?: string;
  href: string;
  meta?: string;
}

/** Candidats lus par catégorie avant classement en mémoire (A271). */
const CANDIDATES = 20;

function currency(amount: number): string {
  return amount.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
}

function personName(t: { companyName: string | null; firstName: string | null; lastName: string | null }): string {
  return t.companyName ?? [t.firstName, t.lastName].filter(Boolean).join(" ");
}

/**
 * Recherche globale. Les entités supprimées logiquement (`deletedAt` : Tenant,
 * Lease, Document — seules à porter ce champ) n'apparaissent jamais (A206,
 * audit Codex du 16/12/2026). Les factures, tickets et baux d'un locataire
 * supprimé non plus : filtre par la relation `tenant: { deletedAt: null }`.
 *
 * Pertinence (A271) : chaque catégorie lit jusqu'à `CANDIDATES` résultats « contient » ;
 * les catégories à identifiant (lots, factures, baux, factures fournisseurs, tickets) et les
 * documents ajoutent une requête dédiée « début du texte » triée par identifiant, qui ramène
 * toujours la correspondance exacte. Le tout est classé par `rankByRelevance` (exact, début,
 * contient) puis tronqué. Parallélisme (A272) : toutes les requêtes partent ensemble
 * (`Promise.all`) ; chacune garde le filtre société et l'exclusion des supprimés.
 */
export async function GET(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext();
  if (context instanceof NextResponse) return context;

  const { societyId } = context;

  const url = new URL(req.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  if (q.length < 2) return NextResponse.json({ data: [] });

  const typeFilter = url.searchParams.get("type")?.trim() ?? "";
  const wants = (type: SearchResult["type"]) => !typeFilter || typeFilter === type;
  const contains = { contains: q, mode: "insensitive" as const };
  const startsWith = { startsWith: q, mode: "insensitive" as const };
  const searches: Array<Promise<SearchResult[]>> = [];

  // Immeubles
  if (wants("building")) searches.push((async () => {
    const buildings = await prisma.building.findMany({
      where: {
        societyId,
        OR: [{ name: contains }, { addressLine1: contains }, { city: contains }],
      },
      take: CANDIDATES,
      select: { id: true, name: true, addressLine1: true, city: true },
    });
    return rankByRelevance([buildings], q, {
      limit: 3, fields: (b) => [b.name, b.addressLine1, b.city], label: (b) => b.name,
    }).map((b) => ({
      id: b.id, type: "building" as const,
      title: b.name, subtitle: [b.addressLine1, b.city].filter(Boolean).join(", "),
      href: `/patrimoine/immeubles/${b.id}`,
    }));
  })());

  // Lots
  if (wants("lot")) searches.push((async () => {
    const select = { id: true, number: true, buildingId: true, building: { select: { name: true } } } as const;
    const [prefix, broad] = await Promise.all([
      prisma.lot.findMany({
        where: { building: { societyId }, number: startsWith },
        orderBy: { number: "asc" },
        take: 3,
        select,
      }),
      prisma.lot.findMany({
        where: { building: { societyId }, OR: [{ number: contains }, { description: contains }] },
        take: CANDIDATES,
        select,
      }),
    ]);
    return rankByRelevance([prefix, broad], q, {
      limit: 3, fields: (l) => [l.number], label: (l) => l.number ?? l.id,
    }).map((l) => ({
      id: l.id, type: "lot" as const,
      title: l.number ?? l.id,
      subtitle: l.building.name,
      href: `/patrimoine/immeubles/${l.buildingId}/lots/${l.id}`,
    }));
  })());

  // Locataires
  if (wants("tenant")) searches.push((async () => {
    const tenants = await prisma.tenant.findMany({
      where: {
        societyId,
        isActive: true,
        deletedAt: null,
        OR: [{ firstName: contains }, { lastName: contains }, { email: contains }, { companyName: contains }],
      },
      take: CANDIDATES,
      select: { id: true, entityType: true, companyName: true, firstName: true, lastName: true, email: true },
    });
    const title = (t: (typeof tenants)[number]) => t.entityType === "PERSONNE_MORALE"
      ? (t.companyName ?? t.id)
      : [t.firstName, t.lastName].filter(Boolean).join(" ");
    return rankByRelevance([tenants], q, {
      limit: 4, fields: (t) => [title(t), t.companyName, t.lastName, t.firstName, t.email], label: title,
    }).map((t) => ({
      id: t.id, type: "tenant" as const,
      title: title(t),
      subtitle: t.email ?? undefined,
      href: `/locataires/${t.id}`,
    }));
  })());

  // Factures
  if (wants("invoice")) searches.push((async () => {
    const select = {
      id: true, invoiceNumber: true, totalTTC: true,
      tenant: { select: { firstName: true, lastName: true, companyName: true } },
    } as const;
    const [prefix, broad] = await Promise.all([
      prisma.invoice.findMany({
        where: { societyId, tenant: { deletedAt: null }, invoiceNumber: startsWith },
        orderBy: { invoiceNumber: "asc" },
        take: 3,
        select,
      }),
      prisma.invoice.findMany({
        where: {
          societyId,
          tenant: { deletedAt: null },
          OR: [
            { invoiceNumber: contains },
            { tenant: { firstName: contains } },
            { tenant: { lastName: contains } },
            { tenant: { companyName: contains } },
          ],
        },
        take: CANDIDATES,
        select,
      }),
    ]);
    return rankByRelevance([prefix, broad], q, {
      limit: 3, fields: (inv) => [inv.invoiceNumber, personName(inv.tenant)], label: (inv) => inv.invoiceNumber ?? "",
    }).map((inv) => ({
      id: inv.id, type: "invoice" as const,
      title: inv.invoiceNumber ?? "Brouillon",
      subtitle: personName(inv.tenant),
      href: `/facturation/${inv.id}`,
      meta: currency(inv.totalTTC),
    }));
  })());

  // Baux
  if (wants("lease")) searches.push((async () => {
    const select = {
      id: true, leaseNumber: true,
      tenant: { select: { firstName: true, lastName: true, companyName: true } },
      lot: { select: { number: true, building: { select: { name: true } } } },
    } as const;
    const [prefix, broad] = await Promise.all([
      prisma.lease.findMany({
        where: { societyId, deletedAt: null, tenant: { deletedAt: null }, OR: [{ leaseNumber: startsWith }, { lot: { number: startsWith } }] },
        orderBy: { leaseNumber: "asc" },
        take: 3,
        select,
      }),
      prisma.lease.findMany({
        where: {
          societyId,
          deletedAt: null,
          tenant: { deletedAt: null },
          OR: [
            { leaseNumber: contains },
            { tenant: { firstName: contains } },
            { tenant: { lastName: contains } },
            { tenant: { companyName: contains } },
            { lot: { number: contains } },
            { lot: { building: { name: contains } } },
          ],
        },
        take: CANDIDATES,
        select,
      }),
    ]);
    const title = (lease: (typeof broad)[number]) => lease.leaseNumber ?? `Bail ${lease.lot.number ?? lease.id}`;
    return rankByRelevance([prefix, broad], q, {
      limit: 3,
      fields: (lease) => [lease.leaseNumber, lease.lot.number, personName(lease.tenant), lease.lot.building.name],
      label: title,
    }).map((lease) => ({
      id: lease.id,
      type: "lease" as const,
      title: title(lease),
      subtitle: [personName(lease.tenant), lease.lot.building.name].filter(Boolean).join(" - "),
      href: `/baux/${lease.id}`,
    }));
  })());

  // Contacts
  if (wants("contact")) searches.push((async () => {
    const contacts = await prisma.contact.findMany({
      where: { societyId, OR: [{ name: contains }, { email: contains }, { company: contains }] },
      take: CANDIDATES,
      select: { id: true, name: true, email: true, company: true },
    });
    return rankByRelevance([contacts], q, {
      limit: 3, fields: (c) => [c.name, c.company, c.email], label: (c) => c.name,
    }).map((c) => ({
      id: c.id, type: "contact" as const,
      title: c.name, subtitle: c.company ?? c.email ?? undefined,
      href: `/contacts/${c.id}`,
    }));
  })());

  // Documents
  if (wants("document")) searches.push((async () => {
    const select = { id: true, fileName: true, category: true, description: true } as const;
    const [prefix, broad] = await Promise.all([
      prisma.document.findMany({
        where: { societyId, deletedAt: null, fileName: startsWith },
        orderBy: { fileName: "asc" },
        take: 3,
        select,
      }),
      prisma.document.findMany({
        where: {
          societyId,
          deletedAt: null,
          OR: [{ fileName: contains }, { description: contains }, { category: contains }],
        },
        take: CANDIDATES,
        select,
      }),
    ]);
    return rankByRelevance([prefix, broad], q, {
      limit: 3, fields: (doc) => [doc.fileName, doc.description, doc.category], label: (doc) => doc.fileName,
    }).map((doc) => ({
      id: doc.id,
      type: "document" as const,
      title: doc.fileName,
      subtitle: doc.category ?? doc.description ?? undefined,
      href: `/documents?documentId=${encodeURIComponent(doc.id)}`,
    }));
  })());

  // Comptes bancaires
  if (wants("bankAccount")) searches.push((async () => {
    const bankAccounts = await prisma.bankAccount.findMany({
      where: { societyId, OR: [{ accountName: contains }, { bankName: contains }] },
      take: CANDIDATES,
      select: { id: true, accountName: true, bankName: true, currentBalance: true },
    });
    return rankByRelevance([bankAccounts], q, {
      limit: 3, fields: (a) => [a.accountName, a.bankName], label: (a) => a.accountName,
    }).map((account) => ({
      id: account.id,
      type: "bankAccount" as const,
      title: account.accountName,
      subtitle: account.bankName,
      href: `/banque/${account.id}`,
      meta: currency(account.currentBalance),
    }));
  })());

  // Charges
  if (wants("charge")) searches.push((async () => {
    const charges = await prisma.charge.findMany({
      where: {
        societyId,
        OR: [
          { description: contains },
          { supplierName: contains },
          { category: { name: contains } },
          { building: { name: contains } },
        ],
      },
      take: CANDIDATES,
      select: {
        id: true,
        description: true,
        amount: true,
        supplierName: true,
        building: { select: { name: true } },
        category: { select: { name: true } },
      },
    });
    return rankByRelevance([charges], q, {
      limit: 3,
      fields: (c) => [c.description, c.supplierName, c.category.name, c.building.name],
      label: (c) => c.description,
    }).map((charge) => ({
      id: charge.id,
      type: "charge" as const,
      title: charge.description,
      subtitle: [charge.supplierName, charge.building.name, charge.category.name].filter(Boolean).join(" - "),
      href: `/charges/${charge.id}`,
      meta: currency(charge.amount),
    }));
  })());

  // Factures fournisseurs
  if (wants("supplierInvoice")) searches.push((async () => {
    const select = {
      id: true, reference: true, fileName: true, supplierName: true,
      invoiceNumber: true, amountTTC: true, status: true,
    } as const;
    const [prefix, broad] = await Promise.all([
      prisma.supplierInvoice.findMany({
        where: { societyId, OR: [{ reference: startsWith }, { invoiceNumber: startsWith }] },
        orderBy: { reference: "asc" },
        take: 3,
        select,
      }),
      prisma.supplierInvoice.findMany({
        where: {
          societyId,
          OR: [
            { reference: contains },
            { fileName: contains },
            { supplierName: contains },
            { invoiceNumber: contains },
            { emailSubject: contains },
          ],
        },
        take: CANDIDATES,
        select,
      }),
    ]);
    const title = (invoice: (typeof broad)[number]) => invoice.reference ?? invoice.invoiceNumber ?? invoice.fileName;
    return rankByRelevance([prefix, broad], q, {
      limit: 3,
      fields: (invoice) => [invoice.reference, invoice.invoiceNumber, invoice.supplierName, invoice.fileName],
      label: title,
    }).map((invoice) => ({
      id: invoice.id,
      type: "supplierInvoice" as const,
      title: title(invoice),
      subtitle: invoice.supplierName ?? invoice.fileName,
      href: `/banque/factures-fournisseurs/${invoice.id}`,
      meta: invoice.amountTTC != null ? currency(invoice.amountTTC) : invoice.status,
    }));
  })());

  // Tickets locataires
  if (wants("ticket")) searches.push((async () => {
    const select = {
      id: true,
      ticketNumber: true,
      subject: true,
      status: true,
      priority: true,
      tenant: { select: { firstName: true, lastName: true, companyName: true } },
    } as const;
    const [prefix, broad] = await Promise.all([
      prisma.ticket.findMany({
        where: { societyId, tenant: { deletedAt: null }, ticketNumber: startsWith },
        orderBy: { ticketNumber: "asc" },
        take: 3,
        select,
      }),
      prisma.ticket.findMany({
        where: {
          societyId,
          tenant: { deletedAt: null },
          OR: [
            { ticketNumber: contains },
            { subject: contains },
            { description: contains },
            { location: contains },
            { tenant: { firstName: contains } },
            { tenant: { lastName: contains } },
            { tenant: { companyName: contains } },
          ],
        },
        take: CANDIDATES,
        select,
      }),
    ]);
    return rankByRelevance([prefix, broad], q, {
      limit: 3,
      fields: (t) => [t.ticketNumber, t.subject, personName(t.tenant)],
      label: (t) => t.ticketNumber,
    }).map((ticket) => ({
      id: ticket.id,
      type: "ticket" as const,
      title: `${ticket.ticketNumber} - ${ticket.subject}`,
      subtitle: personName(ticket.tenant) || undefined,
      href: `/tickets/${ticket.id}`,
      meta: ticket.status,
    }));
  })());

  // Planifications de rapports
  if (wants("reportSchedule")) searches.push((async () => {
    const schedules = await prisma.reportSchedule.findMany({
      where: { societyId, name: contains },
      take: CANDIDATES,
      select: { id: true, name: true, frequency: true, isActive: true },
    });
    return rankByRelevance([schedules], q, {
      limit: 3, fields: (s) => [s.name], label: (s) => s.name,
    }).map((schedule) => ({
      id: schedule.id,
      type: "reportSchedule" as const,
      title: schedule.name,
      subtitle: `Rapport ${schedule.frequency.toLowerCase()}`,
      href: "/rapports/planification",
      meta: schedule.isActive ? "Actif" : "Inactif",
    }));
  })());

  const groups = await Promise.all(searches);
  return NextResponse.json({ data: groups.flat() });
}
