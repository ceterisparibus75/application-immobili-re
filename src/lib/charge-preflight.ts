import type { Prisma } from "@/generated/prisma/client";
import { regularizationHolderShares } from "./regularization-holders";
import { chargeAmountForPeriod, regularizationAmounts, roundMoney } from "@/actions/charge-shared";
import { fingerprint, inspectClause, inspectExpense } from "./charge-content";
import { bankMetadata, bankSelection, isBankDocument } from "./bank-document";
import { chargeDeadlines } from "./charge-deadlines";
import { isResidentialLease, mobilityWarning } from "./charge-statement-rules";
import { isSafeStoragePath } from "./storage-paths";
import { addParisDays, toParisDayKey } from "./paris-date";
import { reportBuildings } from "./syndic-links";
import { z } from "zod";

export const controlSchema = z.object({
  version: z.number().int().nonnegative(),
  reviewed: z.array(z.string().length(64)).optional(),
  external: z.object({ day: z.string().date(), documentId: z.string().regex(/^[\w-]+$/).max(128) }).optional(),
  documents: z.array(z.object({ chargeId: z.string().min(1), documentId: z.string().regex(/^[\w-]+$/).max(128) })),
  renditions: z.array(z.object({ buildingId: z.string().min(1), day: z.string().date() })),
});
const category = z.object({
  categoryName: z.string().min(1), tenantShare: z.number().finite(), totalAmount: z.number().finite(),
  sourceIds: z.array(z.string()).optional(),
  allocationMethod: z.string().optional(), allocationRate: z.number().optional(),
});
const snapshot = z.object({
  buildingId: z.string().optional(), categories: z.array(category),
  buildings: z.array(z.object({ buildingId: z.string(), categories: z.array(category) })).optional(),
  control: controlSchema.optional(),
});
type Report = {
  id: string; leaseId: string; fiscalYear: number; details: unknown; totalCharges: number;
  balance: number; periodStart: Date; periodEnd: Date; finalizedAt: Date | null;
  lease: { leaseType: string; tenantId: string; lot: { building: { id: string } } };
};

export function localFile(path: string | null, society: string) {
  return isSafeStoragePath(path) && path.startsWith("documents/" + society + "/");
}
export function gedId(url: string) {
  return /(?:^|\/)documents\?documentId=([\w-]+)$/.exec(url)?.[1];
}

export async function checkCharges(db: Prisma.TransactionClient, societyId: string, reports: Report[], now = new Date()) {
  const result = new Map<string, {
    errors: string[]; hold: string; notices: string[]; alerts: string[]; checked: number;
    buildings: { id: string; name: string; copro: boolean; rendition?: string }[];
    editable: { id: string; label: string; buildingId: string; documentId?: string }[];
    content: { label: string; doubts: string[]; blocks: string[]; key: string; resolved: boolean; pieces: string[] }[];
    contracts: string[];
    control?: z.infer<typeof controlSchema>;
  }>();
  if (!reports.length) return result;
  const ids = [...new Set(reports.flatMap(r => [...reportBuildings(r.details, r.lease.lot.building.id)]))];
  const start = new Date(Math.min(...reports.map(r => r.periodStart.getTime())));
  const end = new Date(Math.max(...reports.map(r => r.periodEnd.getTime())));
  const leases = [...new Set(reports.map(r => r.leaseId))];
  const [buildings, expenses, deliveries, amendments] = await Promise.all([
    db.building.findMany({ where: { societyId, id: { in: ids } },
      select: { id: true, name: true, coproprieteId: true, syndicSource: { select: { buildingId: true } } } }),
    db.charge.findMany({
      where: { societyId, buildingId: { in: ids }, periodStart: { lte: addParisDays(end, 1) }, periodEnd: { gte: addParisDays(start, -1) } },
      select: { id: true, buildingId: true, date: true, periodStart: true, periodEnd: true, amount: true,
        categoryId: true, supplierName: true, description: true, invoiceUrl: true, extraInvoiceUrls: true, category: { select: { name: true, nature: true } },
        supplierInvoice: { select: { societyId: true, status: true, storagePath: true, id: true,
          supplierName: true, periodStart: true, periodEnd: true, amountTTC: true, currency: true,
          buildingId: true, categoryId: true, invoiceNumber: true, invoiceDate: true } },
        statement: { select: { societyId: true, buildingId: true, type: true, status: true, documentId: true } } },
    }),
    db.chargeStatementDelivery.findMany({
      where: { societyId, regularizationId: { in: reports.map(r => r.id) }, status: "DELIVERED", deliveredAt: { lte: now } },
      select: { regularizationId: true, leaseId: true, tenantId: true, deliveredAt: true, createdAt: true, balance: true,
        periodStart: true, periodEnd: true, status: true },
    }),
    db.leaseAmendment.findMany({
      where: { leaseId: { in: leases }, lease: { societyId } },
      select: { id: true, documentId: true, leaseId: true, effectiveDate: true, updatedAt: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const parsed = reports.map(r => snapshot.safeParse(r.details).data);
  const references = (c: typeof expenses[number]) => [c.invoiceUrl, ...c.extraInvoiceUrls].filter((v): v is string => !!v);
  const docIds = new Set<string>();
  for (const d of parsed) if (d?.control?.external) docIds.add(d.control.external.documentId);
  for (const d of parsed) for (const link of d?.control?.documents ?? []) docIds.add(link.documentId);
  for (const c of expenses) {
    if (c.statement?.documentId) docIds.add(c.statement.documentId);
    for (const url of references(c)) {
      const id = gedId(url);
      if (id) docIds.add(id);
    }
  }
  for (const amendment of amendments) if (amendment.documentId) docIds.add(amendment.documentId);
  const fields = { id: true, fullText: true, versionNumber: true, ...bankMetadata } as const;
  const docs = await db.document.findMany({
    where: { societyId, deletedAt: null, versionOf: null, OR: [
      { id: { in: [...docIds] } },
      { leaseId: { in: leases }, category: { in: ["bail", "avenant"] } },
    ] },
    orderBy: { id: "asc" },
    select: { ...bankSelection, ...fields, buildingId: true, leaseId: true,
      versions: { where: { societyId, deletedAt: null }, orderBy: { versionNumber: "desc" }, take: 1, select: fields } },
  });
  const active = new Map(docs.flatMap(d => {
    const current = d.versions[0] ?? d;
    const leasePdf = d.leaseId && d.category === "bail" && isSafeStoragePath(current.storagePath) &&
      current.storagePath.startsWith("leases/" + societyId + "/");
    if ((!leasePdf && !localFile(current.storagePath, societyId)) || isBankDocument(d)) return [];
    return [[d.id, { id: d.id, buildingId: d.buildingId, leaseId: d.leaseId, category: d.category, leasePdf,
      text: current.fullText, stamp: fingerprint([d.id, current.id, current.versionNumber, current.storagePath, current.fullText]) }] as const];
  }));
  type ActiveDocument = NonNullable<ReturnType<typeof active.get>>;
  const contracts = new Map<string, ActiveDocument[]>();
  for (const doc of active.values()) {
    if (!doc.leaseId) continue;
    const pool = contracts.get(doc.leaseId) ?? [];
    pool.push(doc);
    contracts.set(doc.leaseId, pool);
  }
  function supported(c: typeof expenses[number], additional?: string) {
    const linked = (id: string) => {
      const d = active.get(id);
      return d && (!d.buildingId || d.buildingId === c.buildingId) && !d.leaseId;
    };
    if (additional && active.get(additional)?.buildingId === c.buildingId && linked(additional)) return true;
    const supplier = c.supplierInvoice;
    const statement = c.statement;
    const urls = references(c);
    // Après fusion, chaque original associé doit rester disponible.
    if (urls.length && urls.every(url => linked(gedId(url) ?? "") ||
      (localFile(url, societyId) && (url !== supplier?.storagePath ||
        (supplier.societyId === societyId && ["VALIDATED","PAID"].includes(supplier.status)))))) return true;
    if (c.extraInvoiceUrls.length) return false;
    if (supplier?.societyId === societyId && ["VALIDATED","PAID"].includes(supplier.status) && localFile(supplier.storagePath, societyId)) return true;
    return statement?.societyId === societyId && statement.buildingId === c.buildingId && statement.type === "DECOMPTE_CHARGES" &&
      !["BROUILLON","LITIGE"].includes(statement.status) && !!statement.documentId && !!linked(statement.documentId);
  }
  const grouped = new Map<string, typeof expenses>();
  for (const c of expenses) {
    const key = JSON.stringify([c.buildingId, c.category.name]);
    const list = grouped.get(key) ?? [];
    list.push(c);
    grouped.set(key, list);
  }
  const byReport = new Map<string, typeof deliveries>();
  for (const delivery of deliveries) {
    const list = byReport.get(delivery.regularizationId) ?? [];
    list.push(delivery);
    byReport.set(delivery.regularizationId, list);
  }
  reports.forEach((r, i) => {
    const data = parsed[i];
    const errors: string[] = [];
    const scope = reportBuildings(r.details, r.lease.lot.building.id);
    const locations = buildings.filter(b => scope.has(b.id)).map(b => ({
      id: b.id, name: b.name, copro: !!(b.coproprieteId || b.syndicSource),
      rendition: data?.control?.renditions.find(item => item.buildingId === b.id)?.day,
    }));
    if (r.lease.leaseType === "MOBILITE") errors.push(mobilityWarning);
    if (!data || !locations.length || locations.length !== scope.size) errors.push("Périmètre ou détail des charges incomplet. Vérifiez le décompte.");
    let checked = 0;
    const editable = [];
    const content = [];
    const effective = amendments.filter(a => a.leaseId === r.leaseId);
    const files = (contracts.get(r.leaseId) ?? []).flatMap(doc => {
      const change = effective.find(a => a.documentId === doc.id);
      if (!change && doc.category !== "bail" && doc.category !== "avenant") return [];
      const day = change && toParisDayKey(change.effectiveDate);
      if (day && day > toParisDayKey(r.periodEnd)) return [];
      return [{ ...doc, amendment: !!change || doc.category === "avenant", effective: day }];
    });
    const applicable = effective.filter(a => toParisDayKey(a.effectiveDate) <= toParisDayKey(r.periodEnd));
    const missingAmendment = applicable.some(a => !files.some(f => f.id === a.documentId));
    const basis = fingerprint(["content-v1", r.id, r.leaseId, r.lease.leaseType, r.periodStart, r.periodEnd,
      r.totalCharges, r.balance, files.map(f => [f.stamp, f.amendment]), applicable]);
    const reviewed = new Set(data?.control?.reviewed);
    const links = new Map(data?.control?.documents.map(d => [d.chargeId, d.documentId]));
    const uses = new Map<string, Set<string>>();
    const sources = (c: typeof expenses[number]) => {
      const replacement = links.get(c.id);
      if (replacement) return [replacement];
      const doc = c.statement?.societyId === societyId && c.statement.buildingId === c.buildingId ? c.statement.documentId : null;
      return [...new Set([...references(c).map(gedId), doc])].filter((v): v is string => !!v);
    };
    const parts = data?.buildings ?? [{ buildingId: data?.buildingId ?? r.lease.lot.building.id, categories: data?.categories ?? [] }];
    for (const part of parts) for (const line of part.categories) {
      if (!line.tenantShare) continue;
      for (const row of grouped.get(JSON.stringify([part.buildingId, line.categoryName])) ?? []) {
        if (row.category.nature === "PROPRIETAIRE" || !chargeAmountForPeriod(row, r.periodStart, r.periodEnd)) continue;
        for (const id of sources(row)) {
          const charges = uses.get(id) ?? new Set<string>();
          charges.add(row.id);
          uses.set(id, charges);
        }
      }
    }
    for (const part of parts) for (const line of part.categories) {
      if (!line.tenantShare) continue;
      const rows = (grouped.get(JSON.stringify([part.buildingId, line.categoryName])) ?? [])
        .filter(c => c.category.nature !== "PROPRIETAIRE" && chargeAmountForPeriod(c, r.periodStart, r.periodEnd) !== 0);
      const total = roundMoney(rows.reduce((sum,c) => sum + chargeAmountForPeriod(c, r.periodStart, r.periodEnd), 0));
      const expected = new Set(line.sourceIds);
      if (!rows.length || total !== line.totalAmount || (line.sourceIds && (expected.size !== rows.length || rows.some(c => !expected.has(c.id))))) {
        errors.push(line.categoryName + " · Dépenses absentes ou modifiées depuis le calcul.");
        continue;
      }
      const clause = inspectClause(files, r.lease.leaseType, toParisDayKey(r.periodStart), line.categoryName,
        line.allocationMethod, line.allocationRate);
      if (missingAmendment) clause.doubts.push("Un avenant applicable n’a pas de texte GED associé.");
      let missing = 0;
      for (const c of rows) {
        const documentId = links.get(c.id);
        if (!supported(c, documentId)) missing++;
        else {
          const supplier = c.supplierInvoice;
          const bill = supplier?.societyId === societyId && ["VALIDATED","PAID"].includes(supplier.status) &&
            localFile(supplier.storagePath, societyId) ? supplier : undefined;
          const statement = c.statement?.societyId === societyId && c.statement.buildingId === c.buildingId ? c.statement : null;
          const pieces = sources(c).flatMap(id => {
            const doc = active.get(id);
            return doc && !doc.leaseId && (!doc.buildingId || doc.buildingId === c.buildingId) ? [doc] : [];
          });
          const expense = inspectExpense(c, line.categoryName, pieces.map(d => d.text), bill);
          const doubts = [...clause.doubts, ...expense.doubts];
          const blocks = [...clause.blocks, ...expense.blocks];
          if (pieces.some(doc => (uses.get(doc.id)?.size ?? 0) > 1))
            doubts.push("Même pièce utilisée sur plusieurs dépenses. Vérifier la ventilation et l’absence de doublon.");
          if (c.extraInvoiceUrls.length) doubts.push("Contrôler tous les originaux de la fusion.");
          if (statement && (statement.type !== "DECOMPTE_CHARGES" || ["BROUILLON","LITIGE"].includes(statement.status)))
            blocks.push("Le relevé source n’est pas un décompte définitif.");
          const key = fingerprint([basis, line, c, pieces.map(d => [d.stamp, [...(uses.get(d.id) ?? [])].sort()]), doubts, blocks]);
          const label = [locations.find(b => b.id === part.buildingId)?.name, line.categoryName, toParisDayKey(c.date), c.amount.toLocaleString("fr-FR") + " €"].join(" · ");
          const resolved = !blocks.length && (!doubts.length || reviewed.has(key));
          content.push({ label, doubts, blocks, key, resolved, pieces: pieces.map(d => d.id) });
          if (!resolved) errors.push(label + " · " + (blocks[0] ?? "Relecture motivée requise."));
          if (!documentId && resolved) continue;
        }
        editable.push({
          documentId,
          id: c.id, buildingId: c.buildingId,
          label: [locations.find(b => b.id === c.buildingId)?.name, line.categoryName, toParisDayKey(c.date), c.amount.toLocaleString("fr-FR") + " €"].join(" · "),
        });
      }
      checked += rows.length;
      if (missing) errors.push(line.categoryName + " · " + missing + " dépense(s) sans justificatif vérifiable.");
    }
    if (!checked && r.totalCharges === 0 && r.balance !== 0 && !errors.length) {
      const { doubts, blocks } = inspectClause(files, r.lease.leaseType, toParisDayKey(r.periodStart), "charges locatives");
      doubts.push("Confirmer l’absence de dépenses et le remboursement des provisions.");
      const key = fingerprint([basis, doubts, blocks]);
      const resolved = !blocks.length && reviewed.has(key);
      content.push({ label: "Remboursement intégral", doubts, blocks, key, resolved, pieces: [] });
      if (!resolved) errors.push(blocks[0] ?? "Relecture du remboursement requise.");
    }
    if (!checked && r.totalCharges !== 0 && !errors.length) errors.push("Aucune dépense justifiée pour ce montant.");
    const receipts = (byReport.get(r.id) ?? []).filter(d => d.leaseId === r.leaseId && d.tenantId === r.lease.tenantId &&
      d.status === "DELIVERED" && d.deliveredAt && d.deliveredAt <= now && toParisDayKey(d.deliveredAt) >= toParisDayKey(d.createdAt) &&
      (!r.finalizedAt || d.createdAt >= r.finalizedAt) && d.balance === r.balance &&
      +d.periodStart === +r.periodStart && +d.periodEnd === +r.periodEnd)
      .map(d => ({ sent: toParisDayKey(d.createdAt), received: toParisDayKey(d.deliveredAt!) }));
    const proof = data?.control?.external;
    if (proof && !active.get(proof.documentId)?.leasePdf && active.get(proof.documentId)?.leaseId === r.leaseId && r.finalizedAt &&
        proof.day >= toParisDayKey(r.finalizedAt) && proof.day <= toParisDayKey(now)) {
      receipts.push({ sent: proof.day, received: proof.day });
    }
    const timing = chargeDeadlines(r.lease.leaseType, r.fiscalYear, receipts, locations, now);
    if (isResidentialLease(r.lease.leaseType) && data?.categories.some(c =>
      c.tenantShare && /chauffage|eau chaude|\becs\b/i.test(c.categoryName))) {
      timing.alerts.push("Chauffage ou eau chaude détecté. Si le service est collectif, communiquez la note de calcul et les consommations individuelles séparément. Le courriel automatique ne joint que le décompte.");
    }
    if (proof && active.get(proof.documentId)?.leaseId !== r.leaseId) timing.alerts.push("Preuve externe indisponible.");
    result.set(r.id, { errors, checked, editable, content, contracts: files.map(f => f.id), buildings: locations, control: data?.control, ...timing });
  });
  return result;
}

export async function chargeRefusal(db: Prisma.TransactionClient, societyId: string, report: Report, billing: boolean) {
  const check = (await checkCharges(db, societyId, [report])).get(report.id)!;
  return check.errors[0] || (billing ? check.hold : "");
}

export class ChargeIssueError extends Error {}

export async function checkChargeDraft(tx: Prisma.TransactionClient, societyId: string, id: string) {
  const draft = await tx.invoice.findFirst({
    where: { id, societyId, status: "BROUILLON" },
    select: { leaseId: true, periodStart: true, periodEnd: true, tenantId: true, invoiceType: true,
      totalHT: true, totalVAT: true, totalTTC: true },
  });
  if (!draft?.leaseId || !draft.periodStart || !draft.periodEnd) throw new ChargeIssueError("Bail ou période de régularisation manquants.");
  const reg = await tx.chargeRegularization.findFirst({
    where: { societyId, leaseId: draft.leaseId, periodStart: draft.periodStart, periodEnd: draft.periodEnd,
      isFinalized: true, lease: { societyId, deletedAt: null } },
    include: { lease: { select: {
      leaseType: true, tenantId: true, vatApplicable: true, vatRate: true,
      startDate: true, entryDate: true, endDate: true, exitDate: true, status: true,
      tenantHistories: { orderBy: { startDate: "asc" }, select: { tenantId: true, startDate: true, endDate: true } },
      lot: { select: { building: { select: { id: true } } } } } } },
  });
  if (!reg) throw new ChargeIssueError("Décompte finalisé introuvable pour ce bail et cette période.");
  const expectedType = reg.balance < 0 ? "AVOIR" : "REGULARISATION_CHARGES";
  const matches = regularizationHolderShares(reg).some(share => {
    if (share.tenantId !== draft.tenantId) return false;
    const amounts = regularizationAmounts(share.amount, reg.lease);
    return amounts.totalHT === roundMoney(draft.totalHT) && amounts.totalVAT === roundMoney(draft.totalVAT) &&
      amounts.totalTTC === roundMoney(draft.totalTTC);
  });
  if (!matches || draft.invoiceType !== expectedType || roundMoney(reg.balance) === 0)
    throw new ChargeIssueError("Le titulaire, le type ou les montants du brouillon ne correspondent pas au décompte finalisé.");
  const refusal = await chargeRefusal(tx, societyId, reg, true);
  if (refusal) throw new ChargeIssueError(refusal);
}
