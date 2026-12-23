"use server";

/**
 * Diagnostic de la facturation (page /administration/diagnostic-facturation) :
 * pour un mois, un appel de loyer a-t-il été créé, validé, envoyé et reçu pour
 * chaque bail actif ? Lecture seule, réservé aux administrateurs, sur le même
 * modèle que le contrôle de cohérence (src/actions/billing-consistency.ts) :
 * seulement les sociétés où l'utilisateur est ADMIN_SOCIETE ou SUPER_ADMIN, rôle
 * revérifié par `requireSocietyActionContext(id, "ADMIN_SOCIETE")`, chaque
 * société lue séparément (aucune requête inter-sociétés).
 *
 * Avant le 15/12/2026, la page lisait directement toute société « accessible »
 * (propriétaire, détenteur du propriétaire ou simple membre, LECTURE compris).
 */

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";

export type BillingDiagnosticRow = {
  leaseId: string;
  societyId: string;
  societyName: string;
  tenantName: string;
  tenantEmail: string | null;
  tenantBillingEmail: string | null;
  lotLabel: string;
  expectedRentHT: number;
  invoice: {
    id: string;
    invoiceNumber: string | null;
    status: string;
    sentAt: Date | null;
    sentBy: string | null;
    totalTTC: number;
    emailDeliveryStatus: string | null;
    resendEmailId: string | null;
  } | null;
  proofs: { status: string; recipientEmail: string; sentAt: Date }[];
  reminders: number;
};

export type BillingDiagnostic = {
  month: string;
  /** Sociétés administrées (sélecteur), même quand un filtre est actif. */
  societies: { id: string; name: string }[];
  /** Filtre appliqué (null = toutes les sociétés administrées). */
  societyId: string | null;
  rows: BillingDiagnosticRow[];
};

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** Mois « AAAA-MM » ; une valeur mal formée retombe sur le mois courant. */
function normalizeMonth(month: string | null | undefined): string {
  return month && MONTH_RE.test(month) ? month : currentMonth();
}

function monthRange(monthStr: string): { start: Date; end: Date } {
  const [y, m] = monthStr.split("-").map(Number) as [number, number];
  return { start: new Date(y, m - 1, 1), end: new Date(y, m, 0, 23, 59, 59, 999) };
}

async function diagnoseSociety(
  society: { id: string; name: string },
  start: Date,
  end: Date,
): Promise<BillingDiagnosticRow[]> {
  const societyId = society.id;
  // Baux EN_COURS sur la période (au moins partiellement)
  const leases = await prisma.lease.findMany({
    where: {
      societyId,
      status: "EN_COURS",
      startDate: { lte: end },
      // Pas de filtre sur endDate : un bail EN_COURS dont le terme est dépassé
      // est reconduit / prolongé tacitement (art. 10 loi 1989, L145-9 C. com.).
      // La sortie effective (exitDate) borne seule la période facturable.
      OR: [{ exitDate: null }, { exitDate: { gte: start } }],
    },
    select: {
      id: true,
      currentRentHT: true,
      tenant: {
        select: { firstName: true, lastName: true, companyName: true, entityType: true, email: true, billingEmail: true },
      },
      lot: { select: { number: true, building: { select: { name: true } } } },
    },
  });
  if (leases.length === 0) return [];

  const invoices = await prisma.invoice.findMany({
    where: {
      societyId,
      invoiceType: "APPEL_LOYER",
      OR: [{ periodStart: { gte: start, lte: end } }, { periodStart: null, issueDate: { gte: start, lte: end } }],
    },
    select: {
      id: true,
      leaseId: true,
      invoiceNumber: true,
      status: true,
      sentAt: true,
      sentBy: true,
      totalTTC: true,
      emailDeliveryStatus: true,
      resendEmailId: true,
    },
  });
  const invoiceByLease = new Map(invoices.map((i) => [i.leaseId ?? "", i]));

  const invoiceIds = invoices.map((i) => i.id);
  const proofs = invoiceIds.length
    ? await prisma.emailDeliveryProof.findMany({
        where: { invoiceId: { in: invoiceIds } },
        select: { invoiceId: true, status: true, recipientEmail: true, sentAt: true },
      })
    : [];
  const proofsByInvoice = new Map<string, BillingDiagnosticRow["proofs"]>();
  for (const p of proofs) {
    if (!p.invoiceId) continue;
    const arr = proofsByInvoice.get(p.invoiceId) ?? [];
    arr.push({ status: p.status, recipientEmail: p.recipientEmail, sentAt: p.sentAt });
    proofsByInvoice.set(p.invoiceId, arr);
  }

  const reminders = await prisma.reminder.findMany({
    where: { lease: { societyId }, sentAt: { gte: start, lte: end } },
    select: { leaseId: true },
  });
  const reminderCountByLease = new Map<string, number>();
  for (const r of reminders) reminderCountByLease.set(r.leaseId, (reminderCountByLease.get(r.leaseId) ?? 0) + 1);

  return leases.map((l) => {
    const tenantName =
      l.tenant.entityType === "PERSONNE_MORALE"
        ? l.tenant.companyName ?? "—"
        : `${l.tenant.firstName ?? ""} ${l.tenant.lastName ?? ""}`.trim() || "—";
    const inv = invoiceByLease.get(l.id) ?? null;
    return {
      leaseId: l.id,
      societyId,
      societyName: society.name,
      tenantName,
      tenantEmail: l.tenant.email,
      tenantBillingEmail: l.tenant.billingEmail,
      lotLabel: l.lot ? `${l.lot.building.name} — Lot ${l.lot.number}` : "—",
      expectedRentHT: l.currentRentHT,
      invoice: inv,
      proofs: inv ? proofsByInvoice.get(inv.id) ?? [] : [],
      reminders: reminderCountByLease.get(l.id) ?? 0,
    };
  });
}

export async function getBillingDiagnostic(input: {
  month?: string | null;
  societyId?: string | null;
}): Promise<ActionResult<BillingDiagnostic>> {
  try {
    const context = await requireAuthenticatedActionContext();
    const month = normalizeMonth(input.month);
    const memberships = await prisma.userSociety.findMany({
      where: { userId: context.userId, role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } },
      select: { societyId: true, society: { select: { name: true } } },
      orderBy: { society: { name: "asc" } },
    });

    // Rôle revérifié société par société (même règle que la cohérence de la facturation).
    const societies: { id: string; name: string }[] = [];
    for (const membership of memberships) {
      try {
        await requireSocietyActionContext(membership.societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "read" });
      } catch (error) {
        if (error instanceof ForbiddenError) continue;
        throw error;
      }
      societies.push({ id: membership.societyId, name: membership.society?.name ?? "—" });
    }

    // Un filtre ne peut viser qu'une société administrée : sinon, aucune ligne.
    const filter = input.societyId || null;
    const targets = filter ? societies.filter((s) => s.id === filter) : societies;

    const { start, end } = monthRange(month);
    const rows: BillingDiagnosticRow[] = [];
    for (const society of targets) rows.push(...(await diagnoseSociety(society, start, end)));

    return { success: true, data: { month, societies, societyId: filter, rows } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getBillingDiagnostic]", error);
    return { success: false, error: "Erreur lors du diagnostic de la facturation" };
  }
}
