import { prisma } from "@/lib/prisma";
import type { ChatContext } from "@/lib/ai-chatbot";
import { fromCents, toCents } from "@/lib/money-cents";
import { INVOICE_REMAINING_DUE_SELECT, UNPAID_EPSILON, invoiceRemainingDue, unpaidInvoiceWhere } from "@/lib/invoice-unpaid";

/**
 * Contexte de l'assistant IA (audit A261 du 16/12/2026) : juste, borné et limité à
 * la société active.
 *
 * - immeubles (10 au plus, par nom) avec leur VRAI nombre de lots, plus les totaux ;
 * - totaux de locataires actifs non supprimés et de baux en cours non supprimés ;
 * - impayés ÉCHUS au reste dû commun (`unpaidInvoiceWhere` + `invoiceRemainingDue` :
 *   règlements et avoirs déduits, dépôts de garantie exclus), total et 10 locataires
 *   les plus exposés ;
 * - activité récente : 5 derniers règlements reçus, 3 derniers baux débutés.
 *
 * Aucune donnée sensible inutile : seuls les noms des locataires, villes et codes
 * postaux des immeubles et montants sont transmis — jamais d'IBAN, de courriel, de
 * téléphone ni d'adresse complète.
 */
export const CHAT_CONTEXT_MAX_BUILDINGS = 10;
export const CHAT_CONTEXT_MAX_UNPAID_TENANTS = 10;
const CHAT_CONTEXT_MAX_UNPAID_INVOICES = 2000;
const CHAT_CONTEXT_RECENT_PAYMENTS = 5;
const CHAT_CONTEXT_RECENT_LEASES = 3;

const TENANT_NAME_SELECT = {
  id: true,
  entityType: true,
  firstName: true,
  lastName: true,
  companyName: true,
  displayName: true,
} as const;

type TenantName = {
  entityType: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  displayName: string | null;
};

function tenantName(tenant: TenantName): string {
  if (tenant.displayName?.trim()) return tenant.displayName.trim();
  if (tenant.entityType === "PERSONNE_MORALE") return tenant.companyName ?? "Société";
  return [tenant.firstName, tenant.lastName].filter(Boolean).join(" ") || "Locataire";
}

const euros = (amount: number) => amount.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const frDate = (date: Date) => date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });

export async function buildChatContext(
  { societyId, userId }: { societyId: string; userId: string },
  now: Date = new Date(),
): Promise<ChatContext> {
  const [society, user, buildings, buildingCount, lotCount, tenantCount, activeLeaseCount, unpaid, payments, leases] =
    await Promise.all([
      prisma.society.findUnique({ where: { id: societyId }, select: { name: true } }),
      prisma.user.findUnique({ where: { id: userId }, select: { name: true } }),
      prisma.building.findMany({
        where: { societyId },
        select: { name: true, city: true, postalCode: true, _count: { select: { lots: true } } },
        orderBy: { name: "asc" },
        take: CHAT_CONTEXT_MAX_BUILDINGS,
      }),
      prisma.building.count({ where: { societyId } }),
      prisma.lot.count({ where: { building: { societyId } } }),
      prisma.tenant.count({ where: { societyId, deletedAt: null, isActive: true } }),
      prisma.lease.count({ where: { societyId, deletedAt: null, status: "EN_COURS" } }),
      prisma.invoice.findMany({
        where: { ...unpaidInvoiceWhere({ societyId, overdueAt: now }), tenant: { deletedAt: null } },
        select: {
          ...INVOICE_REMAINING_DUE_SELECT,
          invoiceType: true,
          status: true,
          dueDate: true,
          tenant: { select: TENANT_NAME_SELECT },
        },
        orderBy: { dueDate: "asc" },
        take: CHAT_CONTEXT_MAX_UNPAID_INVOICES,
      }),
      prisma.payment.findMany({
        where: { invoice: { societyId, tenant: { deletedAt: null } } },
        select: { amount: true, paidAt: true, collectedByAgency: true, invoice: { select: { tenant: { select: TENANT_NAME_SELECT } } } },
        orderBy: { paidAt: "desc" },
        take: CHAT_CONTEXT_RECENT_PAYMENTS,
      }),
      prisma.lease.findMany({
        where: { societyId, deletedAt: null, tenant: { deletedAt: null } },
        select: {
          startDate: true,
          tenant: { select: TENANT_NAME_SELECT },
          lot: { select: { number: true, description: true } },
        },
        orderBy: { startDate: "desc" },
        take: CHAT_CONTEXT_RECENT_LEASES,
      }),
    ]);

  // Impayés échus au reste dû commun, regroupés par locataire (centimes).
  const byTenant = new Map<string, { name: string; cents: number }>();
  let overdueCents = 0;
  let overdueInvoices = 0;
  for (const invoice of unpaid) {
    const remaining = invoiceRemainingDue(invoice);
    if (remaining <= UNPAID_EPSILON) continue;
    const cents = toCents(remaining);
    overdueCents += cents;
    overdueInvoices += 1;
    const entry = byTenant.get(invoice.tenant.id) ?? { name: tenantName(invoice.tenant), cents: 0 };
    entry.cents += cents;
    byTenant.set(invoice.tenant.id, entry);
  }
  const unpaidTenants = [...byTenant.values()]
    .sort((a, b) => b.cents - a.cents)
    .slice(0, CHAT_CONTEXT_MAX_UNPAID_TENANTS)
    .map((t) => ({ name: t.name, unpaidAmount: fromCents(t.cents) }));

  const recentActivity = [
    ...payments.map((p) =>
      p.collectedByAgency
        ? `Règlement de ${euros(p.amount)} encaissé par l'agence de gestion le ${frDate(p.paidAt)}, non viré (${tenantName(p.invoice.tenant)})`
        : `Règlement de ${euros(p.amount)} reçu le ${frDate(p.paidAt)} (${tenantName(p.invoice.tenant)})`),
    ...leases.map((l) => `Bail débuté le ${frDate(l.startDate)} (${tenantName(l.tenant)} — lot ${l.lot.description || l.lot.number})`),
  ];

  return {
    societyName: society?.name ?? "Société",
    userName: user?.name ?? "Utilisateur",
    scope: {
      buildings: buildings.map((b) => ({
        name: b.name,
        address: [b.postalCode, b.city].filter(Boolean).join(" "),
        lotsCount: b._count.lots,
      })),
      tenants: unpaidTenants,
      recentActivity,
      totals: {
        asOf: frDate(now),
        buildings: buildingCount,
        lots: lotCount,
        tenants: tenantCount,
        activeLeases: activeLeaseCount,
        overdueAmount: fromCents(overdueCents),
        overdueInvoices,
        tenantsWithOverdue: byTenant.size,
        overdueTruncated: unpaid.length >= CHAT_CONTEXT_MAX_UNPAID_INVOICES,
      },
    },
  };
}
