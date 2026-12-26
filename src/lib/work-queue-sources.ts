import { loadOpenBankAmounts } from "./bank-open-amount";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/money-cents";
import { formatDateFr } from "@/lib/paris-date";
import { deliveryFailureStatuses, invoicesToSendWhere } from "@/lib/invoice-queue-filters";
import { GDPR_STALE_MS, GDPR_REQUEST_TYPE_LABELS } from "@/lib/labels/gdpr-request-status";
import type { WorkItem, WorkItemTypeConfig } from "@/lib/work-queue";

export const extraSources = {
  bank_reconcile: { label: "Rapprochement", sourceModule: "banque", urgency: "action" },
  charge_review: { label: "Décompte de charges", sourceModule: "charges", urgency: "action" },
  import_property: { label: "Import de patrimoine", sourceModule: "patrimoine", urgency: "action", minRole: "GESTIONNAIRE" },
  import_tenant: { label: "Import de locataires", sourceModule: "locataires", urgency: "action", minRole: "GESTIONNAIRE" },
  import_contact: { label: "Import de contacts", sourceModule: "contacts", urgency: "action", minRole: "GESTIONNAIRE" },
  import_journal: { label: "Import comptable", sourceModule: "comptabilite", urgency: "action", minRole: "COMPTABLE" },
  gdpr_request: { label: "Demande RGPD", sourceModule: "rgpd", urgency: "action", minRole: "ADMIN_SOCIETE" },
  invoice_draft: { label: "Brouillon", sourceModule: "facturation", urgency: "action" },
  invoice_send: { label: "Envoi en attente", sourceModule: "facturation", urgency: "action" },
  invoice_delivery: { label: "Échec de livraison", sourceModule: "facturation", urgency: "urgent" },
} as const satisfies Record<string, WorkItemTypeConfig>;

export type ExtraType = keyof typeof extraSources;
export const extraTypes = Object.keys(extraSources) as ExtraType[];

type Task = Pick<WorkItem, "title" | "subtitle" | "href"> &
  Partial<Pick<WorkItem, "amountCents" | "dueDate" | "urgency">>;
type Row = { id: string; stateId?: string; task: Task | null };
type Scope = { id?: string | { gt: string } };
type Page = { take: number; orderBy: { id: "asc" } };

type TenantNameSelect = {
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  entityType: string;
};

export function tenantName(t: TenantNameSelect | null | undefined): string {
  if (!t) return "Locataire";
  if (t.entityType === "PERSONNE_MORALE") return t.companyName ?? "Locataire";
  return `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || "Locataire";
}

export const TENANT_SELECT = {
  firstName: true,
  lastName: true,
  companyName: true,
  entityType: true,
} as const;


const imports = {
  import_property: ["lots", "buildings"],
  import_tenant: ["tenants"],
  import_contact: ["contacts"],
  import_journal: ["journal"],
} as const;
const importLabels: Record<string, string> = {
  lots: "Lots", buildings: "Immeubles", tenants: "Locataires", contacts: "Contacts", journal: "Écritures",
};

// Une preuve récente remplace l’erreur précédente. Ne charger ni le corps du
// courriel ni le destinataire. Une nouvelle tentative échouée a sa propre clé.
export async function failedProofs(societyId: string, invoiceId?: string) {
  const failed = new Map<string, string>();
  let cursor: string | undefined;
  for (;;) {
    const candidates = await prisma.emailDeliveryProof.groupBy({
      by: ["invoiceId"], orderBy: { invoiceId: "asc" }, take: 500,
      where: { societyId, invoiceId: invoiceId ?? (cursor ? { gt: cursor } : { not: null }),
        status: { in: [...deliveryFailureStatuses] } },
    });
    const ids: string[] = candidates.flatMap(row => row.invoiceId ? [row.invoiceId] : []);
    if (!ids.length) break;
    const proofs = await prisma.emailDeliveryProof.findMany({
      where: { societyId, invoiceId: { in: ids } },
      select: { id: true, invoiceId: true, status: true },
      distinct: ["invoiceId"], orderBy: [{ invoiceId: "asc" }, { createdAt: "desc" }, { id: "desc" }],
    });
    for (const proof of proofs) {
      if (proof.invoiceId && deliveryFailureStatuses.some(status => status === proof.status)) {
        failed.set(proof.invoiceId, proof.id);
      }
    }
    if (invoiceId || candidates.length < 500) break;
    cursor = ids.at(-1);
  }
  return failed;
}

// La preuve avant écriture passe par le même lecteur, borné à l'identifiant
// demandé. Les lignes non éligibles gardent leur curseur jusqu'au lot suivant.
export async function readExtraPage(
  type: ExtraType, societyId: string, now: Date, page: Page, scope: Scope,
  failures: ReadonlyMap<string, string>,
  deliveries = failures.entries(),
): Promise<Row[]> {
  switch (type) {
    case "bank_reconcile": {
      const rows = await prisma.bankTransaction.findMany({
        ...page, where: { ...scope, isReconciled: false, bankAccount: { societyId, isActive: true } },
        select: {
          id: true, bankAccountId: true, transactionDate: true, amount: true, label: true,
          bankAccount: { select: { accountName: true } }, reconciliations: { select: { amount: true } },
        },
      });
      const amounts = await loadOpenBankAmounts(societyId, rows);
      return rows.map(row => {
        const cents = amounts(row).remaining;
        return { id: row.id, task: {
          title: `${row.amount < 0 ? "Débit" : "Encaissement"} à rapprocher · ${row.label.slice(0, 80)}`,
          subtitle: `${row.bankAccount.accountName} · ${formatDateFr(row.transactionDate)} · Reste à affecter`,
          href: `/banque/${row.bankAccountId}/rapprochement?transaction=${row.id}`,
          amountCents: cents,
        } };
      });
    }
    case "charge_review": {
      const rows = await prisma.chargeRegularization.findMany({
        ...page, where: { ...scope, societyId, isFinalized: false, lease: { societyId, deletedAt: null } },
        select: { id: true, fiscalYear: true, balance: true, lease: { select: { lot: { select: { number: true, buildingId: true } } } } },
      });
      return rows.map(({ id, fiscalYear, balance, lease }) => ({ id, task: {
        title: `Décompte ${fiscalYear} à contrôler`,
        subtitle: `Lot ${lease.lot.number} · Solde provisoire`,
        amountCents: toCents(balance),
        href: `/charges/comptes-rendus?buildingId=${lease.lot.buildingId}&year=${fiscalYear}#rapport-${id}`,
      } }));
    }
    case "gdpr_request": {
      const rows = await prisma.gdprRequest.findMany({
        ...page, where: { ...scope, societyId, OR: [
          { status: { in: ["pending", "interrupted"] } },
          { status: "processing", updatedAt: { lt: new Date(now.getTime() - GDPR_STALE_MS) } },
        ] },
        select: { id: true, createdAt: true, updatedAt: true, status: true, requestType: true },
      });
      return rows.map(({ id, status, requestType, createdAt, updatedAt }) => ({ id,
        stateId: status === "pending" ? id : `${id}~${status}~${updatedAt.getTime()}`,
        task: {
        title: status === "pending" ? "Demande RGPD à examiner" : "Traitement RGPD à reprendre",
        subtitle: `${Object.hasOwn(GDPR_REQUEST_TYPE_LABELS, requestType) ? GDPR_REQUEST_TYPE_LABELS[requestType] : "Demande"} · Reçue le ${formatDateFr(createdAt)}`,
        urgency: status === "pending" ? "action" : "urgent",
        href: `/rgpd?demande=${id}#demande-${id}`,
      } }));
    }
    case "invoice_draft":
    case "invoice_send": {
      const draft = type === "invoice_draft";
      const rows = await prisma.invoice.findMany({
        ...page, where: { ...scope, ...(draft ? { societyId, status: "BROUILLON" as const } : invoicesToSendWhere(societyId)) },
        select: { id: true, invoiceNumber: true, invoiceType: true, totalTTC: true, dueDate: true, issueDate: true, tenant: { select: TENANT_SELECT } },
      });
      return rows.map(row => ({ id: row.id, task: !draft && failures.has(row.id) ? null : {
        title: draft ? "Brouillon à valider" : `${row.invoiceType === "AVOIR" ? "Avoir" : "Facture"} ${row.invoiceNumber ?? ""} à envoyer`,
        subtitle: `${tenantName(row.tenant)} · Émission du ${formatDateFr(row.issueDate)} · Total TTC`,
        amountCents: toCents(row.totalTTC), dueDate: row.dueDate,
        urgency: !draft && row.dueDate < now ? "urgent" : "action",
        href: `/facturation/${row.id}`,
      } }));
    }
    case "invoice_delivery": {
      if (!failures.size) return [];
      // Une seule traversée par lecture, dans l’ordre des factures déjà groupées.
      const proofs: { invoiceId: string; id: string }[] = [];
      while (proofs.length < page.take) {
        const entry = deliveries.next();
        if (entry.done) break;
        const [invoiceId, id] = entry.value;
        proofs.push({ invoiceId, id });
      }
      const ids = proofs.map(p => p.invoiceId);
      const invoices = ids.length ? await prisma.invoice.findMany({
        where: { societyId, id: { in: ids }, status: { notIn: ["ANNULEE", "BROUILLON"] } },
        select: { id: true, invoiceNumber: true },
      }) : [];
      const byId = new Map(invoices.map(i => [i.id, i]));
      return proofs.map(({ id, invoiceId }) => {
        const invoice = byId.get(invoiceId);
        return { id, task: invoice ? {
          title: `Envoi non délivré · ${invoice.invoiceNumber ?? "Pièce de facturation"}`,
          subtitle: "Vérifier la preuve et le destinataire avant tout nouvel envoi",
          href: `/facturation/${invoice.id}`,
        } : null };
      });
    }
    default: {
      const journal = type === "import_journal";
      const match: Prisma.AuditLogWhereInput = journal
        ? { entity: "JournalEntry", details: { path: ["action"], equals: "BULK_IMPORT_ECRITURES" } }
        : { entity: "BulkImport", OR: imports[type].map(value => ({ details: { path: ["entityType"], equals: value } })) };
      const rows = await prisma.auditLog.findMany({
        ...page, where: { ...scope, societyId, entityId: societyId, action: "CREATE", ...match,
          AND: [{ details: { path: ["errorCount"], gt: 0 } }] },
        select: { id: true, createdAt: true, details: true },
      });
      return rows.map(({ id, createdAt, details }) => {
        const data = details as { entityType?: unknown; errorCount?: unknown } | null;
        const kind = journal ? "journal" : data?.entityType;
        const count = data?.errorCount;
        if (typeof kind !== "string" || !imports[type].some(k => k === kind) ||
            typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) return { id, task: null };
        return { id, task: {
          title: `${importLabels[kind]} · ${count} ligne${count > 1 ? "s" : ""} en erreur`,
          subtitle: `Import du ${formatDateFr(createdAt)} · Reprendre uniquement les lignes rejetées`,
          href: journal ? "/comptabilite/grand-livre/importer" : `/import/en-masse?type=${kind}`,
        } };
      });
    }
  }
}
