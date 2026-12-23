import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { getEffectivePermissions, type Module } from "@/lib/permissions";
import { rankByRelevance } from "@/lib/search-ranking";
import { createConcurrencyLimiter } from "@/lib/concurrency-limit";
import { escapeLikeWildcards } from "@/lib/prisma-like";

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
/** Correspondances exactes lues à part, par champ, avant toute troncature (contre-audit A271). */
const EXACT = 3;
/** Débuts de texte lus à part, par champ, triés sur ce champ (A271). */
const PREFIX = 3;
/**
 * Requêtes simultanées d'une recherche (revue adverse du 16/12/2026) : le pool pg
 * compte 5 connexions par instance (attente 5 s, `src/lib/prisma.ts`) ; une frappe
 * n'en occupe jamais plus de 4. Limiteur propre à chaque requête HTTP : une requête
 * SQL bloquée ne fige pas les recherches des autres utilisateurs de l'instance.
 */
const SEARCH_CONCURRENCY = 4;

const SEARCH_MODULES = {
  building: "patrimoine", lot: "patrimoine", tenant: "locataires", lease: "baux",
  invoice: "facturation", contact: "contacts", document: "documents", bankAccount: "banque",
  charge: "charges", supplierInvoice: "charges", ticket: "patrimoine", reportSchedule: "rapports",
} as const satisfies Record<SearchResult["type"], Module>;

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
 * Pertinence (A271) : chaque catégorie lit jusqu'à `CANDIDATES` résultats « contient ».
 * Contre-audit A271 : les correspondances EXACTES sont interrogées à part, champ par champ
 * (`equals` sans casse, `EXACT` lignes), avant toute troncature — numéros de lot, de facture,
 * de bail et de lot du bail, références et numéros fournisseurs, numéros de ticket, noms de
 * document, et noms d'immeuble, de locataire (nom, raison sociale, courriel) et de contact.
 * Les catégories à identifiant ajoutent une requête « début du texte » PAR CHAMP, triée sur ce
 * champ (auparavant une seule requête sur deux champs, triée sur le premier : 20 lots
 * « BAIL-12… » de baux « ABC » masquaient le bail BAIL-12). Le tout est classé par
 * `rankByRelevance` (exact, début, contient) puis tronqué. Chaque requête garde le filtre
 * société et l'exclusion des supprimés.
 *
 * Revue adverse du 16/12/2026 :
 * - charge : les requêtes passent par un limiteur (`SEARCH_CONCURRENCY` = 4 à la fois par
 *   recherche, au lieu de 31 d'un coup pour un pool de 5 connexions) ; les correspondances
 *   exactes d'une même catégorie sont regroupées en une requête (bail : numéro OU lot ;
 *   facture fournisseur : référence OU numéro) — 29 requêtes par frappe sans filtre de type ;
 * - jokers : Prisma 7.6 traduit `equals` / `startsWith` / `contains` sans casse en ILIKE sans
 *   échapper `%` et `_` (SQL relevé) ; la saisie est échappée (`escapeLikeWildcards`) pour
 *   ces filtres, le classement en mémoire utilise la saisie brute.
 */
export async function GET(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "dashboard", permission: "read" } });
  if (context instanceof NextResponse) return context;

  const { societyId } = context;

  const url = new URL(req.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  if (q.length < 2) return NextResponse.json({ data: [] });

  const typeFilter = url.searchParams.get("type")?.trim() ?? "";
  const access = await getEffectivePermissions(context.userId, societyId);
  if (!access) return NextResponse.json({ data: [] });
  const wants = (type: SearchResult["type"]) => {
    const rights = access.permissions[SEARCH_MODULES[type]];
    return (!typeFilter || typeFilter === type) && Array.isArray(rights) && rights.includes("read");
  };
  const db = createConcurrencyLimiter(SEARCH_CONCURRENCY);
  const pattern = escapeLikeWildcards(q);
  const contains = { contains: pattern, mode: "insensitive" as const };
  const startsWith = { startsWith: pattern, mode: "insensitive" as const };
  const equals = { equals: pattern, mode: "insensitive" as const };
  const searches: Array<Promise<SearchResult[]>> = [];

  // Immeubles
  if (wants("building")) searches.push((async () => {
    const select = { id: true, name: true, addressLine1: true, city: true } as const;
    const [exact, buildings] = await Promise.all([
      db(() => prisma.building.findMany({ where: { societyId, name: equals }, take: EXACT, select })),
      db(() => prisma.building.findMany({
        where: {
          societyId,
          OR: [{ name: contains }, { addressLine1: contains }, { city: contains }],
        },
        take: CANDIDATES,
        select,
      })),
    ]);
    return rankByRelevance([exact, buildings], q, {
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
    const [exact, prefix, broad] = await Promise.all([
      db(() => prisma.lot.findMany({ where: { building: { societyId }, number: equals }, take: EXACT, select })),
      db(() => prisma.lot.findMany({
        where: { building: { societyId }, number: startsWith },
        orderBy: { number: "asc" },
        take: PREFIX,
        select,
      })),
      db(() => prisma.lot.findMany({
        where: { building: { societyId }, OR: [{ number: contains }, { description: contains }] },
        take: CANDIDATES,
        select,
      })),
    ]);
    return rankByRelevance([exact, prefix, broad], q, {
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
    const select = { id: true, entityType: true, companyName: true, firstName: true, lastName: true, email: true } as const;
    const base = { societyId, isActive: true, deletedAt: null } as const;
    const [exact, tenants] = await Promise.all([
      db(() => prisma.tenant.findMany({
        where: { ...base, OR: [{ lastName: equals }, { companyName: equals }, { email: equals }] },
        take: EXACT,
        select,
      })),
      db(() => prisma.tenant.findMany({
        where: {
          ...base,
          OR: [{ firstName: contains }, { lastName: contains }, { email: contains }, { companyName: contains }],
        },
        take: CANDIDATES,
        select,
      })),
    ]);
    const title = (t: (typeof tenants)[number]) => t.entityType === "PERSONNE_MORALE"
      ? (t.companyName ?? t.id)
      : [t.firstName, t.lastName].filter(Boolean).join(" ");
    return rankByRelevance([exact, tenants], q, {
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
    const [exact, prefix, broad] = await Promise.all([
      db(() => prisma.invoice.findMany({
        where: { societyId, tenant: { deletedAt: null }, invoiceNumber: equals },
        take: EXACT,
        select,
      })),
      db(() => prisma.invoice.findMany({
        where: { societyId, tenant: { deletedAt: null }, invoiceNumber: startsWith },
        orderBy: { invoiceNumber: "asc" },
        take: PREFIX,
        select,
      })),
      db(() => prisma.invoice.findMany({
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
      })),
    ]);
    return rankByRelevance([exact, prefix, broad], q, {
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
    const base = { societyId, deletedAt: null, tenant: { deletedAt: null } } as const;
    // Une requête par champ et par mode : le numéro de bail exact n'est jamais
    // évincé par des lots dont le numéro commence par la recherche (contre-audit A271).
    // Correspondances exactes (numéro de bail OU numéro de lot) en une requête : seules
    // des égalités y répondent, `2 × EXACT` lignes suffisent.
    const [exact, prefixNumber, prefixLot, broad] = await Promise.all([
      db(() => prisma.lease.findMany({
        where: { ...base, OR: [{ leaseNumber: equals }, { lot: { number: equals } }] },
        take: 2 * EXACT,
        select,
      })),
      db(() => prisma.lease.findMany({
        where: { ...base, leaseNumber: startsWith },
        orderBy: { leaseNumber: "asc" },
        take: PREFIX,
        select,
      })),
      db(() => prisma.lease.findMany({
        where: { ...base, lot: { number: startsWith } },
        orderBy: { lot: { number: "asc" } },
        take: PREFIX,
        select,
      })),
      db(() => prisma.lease.findMany({
        where: {
          ...base,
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
      })),
    ]);
    const title = (lease: (typeof broad)[number]) => lease.leaseNumber ?? `Bail ${lease.lot.number ?? lease.id}`;
    return rankByRelevance([exact, prefixNumber, prefixLot, broad], q, {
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
    const select = { id: true, name: true, email: true, company: true } as const;
    const [exact, contacts] = await Promise.all([
      db(() => prisma.contact.findMany({ where: { societyId, OR: [{ name: equals }, { email: equals }] }, take: EXACT, select })),
      db(() => prisma.contact.findMany({
        where: { societyId, OR: [{ name: contains }, { email: contains }, { company: contains }] },
        take: CANDIDATES,
        select,
      })),
    ]);
    return rankByRelevance([exact, contacts], q, {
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
    const [exact, prefix, broad] = await Promise.all([
      db(() => prisma.document.findMany({ where: { societyId, deletedAt: null, fileName: equals }, take: EXACT, select })),
      db(() => prisma.document.findMany({
        where: { societyId, deletedAt: null, fileName: startsWith },
        orderBy: { fileName: "asc" },
        take: PREFIX,
        select,
      })),
      db(() => prisma.document.findMany({
        where: {
          societyId,
          deletedAt: null,
          OR: [{ fileName: contains }, { description: contains }, { category: contains }],
        },
        take: CANDIDATES,
        select,
      })),
    ]);
    return rankByRelevance([exact, prefix, broad], q, {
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
    const bankAccounts = await db(() => prisma.bankAccount.findMany({
      where: { societyId, OR: [{ accountName: contains }, { bankName: contains }] },
      take: CANDIDATES,
      select: { id: true, accountName: true, bankName: true, currentBalance: true },
    }));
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
    const charges = await db(() => prisma.charge.findMany({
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
    }));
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
    const [exact, prefixReference, prefixNumber, broad] = await Promise.all([
      db(() => prisma.supplierInvoice.findMany({
        where: { societyId, OR: [{ reference: equals }, { invoiceNumber: equals }] },
        take: 2 * EXACT,
        select,
      })),
      db(() => prisma.supplierInvoice.findMany({
        where: { societyId, reference: startsWith },
        orderBy: { reference: "asc" },
        take: PREFIX,
        select,
      })),
      db(() => prisma.supplierInvoice.findMany({
        where: { societyId, invoiceNumber: startsWith },
        orderBy: { invoiceNumber: "asc" },
        take: PREFIX,
        select,
      })),
      db(() => prisma.supplierInvoice.findMany({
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
      })),
    ]);
    const title = (invoice: (typeof broad)[number]) => invoice.reference ?? invoice.invoiceNumber ?? invoice.fileName;
    return rankByRelevance([exact, prefixReference, prefixNumber, broad], q, {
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
    const [exact, prefix, broad] = await Promise.all([
      db(() => prisma.ticket.findMany({
        where: { societyId, tenant: { deletedAt: null }, ticketNumber: equals },
        take: EXACT,
        select,
      })),
      db(() => prisma.ticket.findMany({
        where: { societyId, tenant: { deletedAt: null }, ticketNumber: startsWith },
        orderBy: { ticketNumber: "asc" },
        take: PREFIX,
        select,
      })),
      db(() => prisma.ticket.findMany({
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
      })),
    ]);
    return rankByRelevance([exact, prefix, broad], q, {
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
    const schedules = await db(() => prisma.reportSchedule.findMany({
      where: { societyId, name: contains },
      take: CANDIDATES,
      select: { id: true, name: true, frequency: true, isActive: true },
    }));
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
