import { INVOICE_REMAINING_DUE_SELECT, unpaidBalanceAdjustmentWhere, unpaidInvoiceWhere } from "@/lib/invoice-unpaid";
import { prisma } from "@/lib/prisma";
import type { ReportOptions, ReportResult, ColAlign } from "../types";
import { CW, CORAL, CHART_COLORS } from "../constants";
import { initPdf, drawCoverPage, pdfCur, contentStartY, minY } from "../pdf-core";
import {
  drawSectionHeader,
  drawTableHeader,
  drawTableRow,
  drawTotalsRow,
  drawKpiRow,
} from "../pdf-helpers";
import { drawPieChart } from "../pdf-charts";
import {
  getOutstandingAmount,
  REPORT_REVENUE_INVOICE_TYPES,
} from "../invoice-metrics";

const BUCKETS = ["+120j", "91-120j", "61-90j", "31-60j", "0-30j"] as const;

function ageBucket(dueDate: Date, today: Date): typeof BUCKETS[number] {
  const days = Math.max(0, Math.floor((today.getTime() - dueDate.getTime()) / 86400000));
  if (days > 120) return "+120j";
  if (days > 90) return "91-120j";
  if (days > 60) return "61-90j";
  if (days > 30) return "31-60j";
  return "0-30j";
}

export async function generateBalanceAgee(opts: ReportOptions): Promise<ReportResult> {
  const { societyId } = opts;
  const today = new Date();

  const [rawInvoices, balanceAdjustments] = await Promise.all([
    prisma.invoice.findMany({
      // Règle unique des impayés (src/lib/invoice-unpaid.ts), limitée aux types de revenus.
      where: unpaidInvoiceWhere({ societyId, overdueAt: today, invoiceTypes: REPORT_REVENUE_INVOICE_TYPES }),
      include: {
        tenant: true,
        building: { select: { name: true } },
        lease: { include: { lot: { include: { building: { select: { name: true } } } } } },
        payments: { select: { amount: true } },
        creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
      },
      orderBy: { dueDate: "asc" },
    }),
    prisma.tenantBalanceAdjustment.findMany({
      where: unpaidBalanceAdjustmentWhere(societyId, today),
      include: {
        tenant: true,
        lease: { include: { lot: { include: { building: { select: { name: true } } } } } },
      },
      orderBy: { dueDate: "asc" },
    }),
  ]);
  const invoices = rawInvoices
    .map((invoice) => ({ ...invoice, outstandingAmount: getOutstandingAmount(invoice) }))
    .filter((invoice) => invoice.outstandingAmount > 0.01);
  const receivables = [
    ...invoices,
    ...balanceAdjustments.map((adjustment) => ({
      ...adjustment,
      building: null,
      outstandingAmount: adjustment.amount,
    })),
  ];

  const ctx = await initPdf("Balance âgée", `Créances au ${today.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}`, opts.society);

  drawCoverPage(ctx, "Balance Âgée", "Analyse de l'ancienneté des créances", [
    `Société : ${opts.society?.name ?? ""}`,
    `Au ${today.toLocaleDateString("fr-FR")}`,
  ]);

  let p = ctx.np();
  let y = contentStartY();
  const total = receivables.reduce((s, i) => s + i.outstandingAmount, 0);

  // KPIs
  y = drawSectionHeader(p, ctx.serifBold, y, "Synthèse");
  y -= 4;
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, "Nombre de créances", String(receivables.length));
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, "Montant total des créances", pdfCur(total), CORAL);
  y -= 12;

  // Bucket totals
  const bucketTotals: Record<string, number> = {};
  for (const b of BUCKETS) bucketTotals[b] = 0;
  for (const inv of receivables) {
    bucketTotals[ageBucket(new Date(inv.dueDate), today)] += inv.outstandingAmount;
  }

  // Pie chart
  y = drawSectionHeader(p, ctx.serifBold, y, "Répartition par tranche");
  y -= 8;
  const slices = BUCKETS.map((b, i) => ({ value: bucketTotals[b], label: b, color: CHART_COLORS[i] }));
  y = drawPieChart(p, 150, y - 60, 55, slices, ctx.reg, ctx.bold);
  y -= 16;

  // Table
  const WS = [85, 90, 45, 45, 45, 45, 45, CW - 400];
  const WA: ColAlign[] = ["left", "left", "right", "right", "right", "right", "right", "right"];
  const hdr = ["Locataire", "Immeuble/Lot", ...BUCKETS.map(String), "Total"];

  // Group by building
  const byBuilding = new Map<string, { key: string; name: string; loc: string; buckets: Record<string, number>; total: number }[]>();
  for (const inv of receivables) {
    const bName = inv.lease?.lot?.building?.name ?? inv.building?.name ?? "Autre";
    if (!byBuilding.has(bName)) byBuilding.set(bName, []);
    const arr = byBuilding.get(bName)!;
    const tn = inv.tenant.entityType === "PERSONNE_MORALE"
      ? (inv.tenant.companyName ?? "-")
      : `${inv.tenant.firstName ?? ""} ${inv.tenant.lastName ?? ""}`.trim() || "-";
    const key = inv.tenantId ?? tn;
    let entry = arr.find((e) => e.key === key);
    if (!entry) {
      entry = {
        key,
        name: tn,
        loc: inv.lease?.lot ? `${bName}/${inv.lease.lot.number}` : inv.building?.name ?? "-",
        buckets: Object.fromEntries(BUCKETS.map((b) => [b, 0])),
        total: 0,
      };
      arr.push(entry);
    }
    const bucket = ageBucket(new Date(inv.dueDate), today);
    entry.buckets[bucket] += inv.outstandingAmount;
    entry.total += inv.outstandingAmount;
  }

  for (const [bName, tenants] of byBuilding) {
    if (y < 120) { p = ctx.np(); y = contentStartY(); }
    y = drawSectionHeader(p, ctx.serifBold, y, bName);
    y = drawTableHeader(p, ctx.bold, y, hdr, WS, WA);

    let ri = 0;
    let subTotal = 0;
    for (const t of tenants) {
      if (y < minY()) { p = ctx.np(); y = contentStartY(); y = drawTableHeader(p, ctx.bold, y, hdr, WS, WA); }
      subTotal += t.total;
      y = drawTableRow(p, ctx.reg, y, [
        t.name, t.loc,
        ...BUCKETS.map((b) => t.buckets[b] > 0 ? pdfCur(t.buckets[b]) : "-"),
        pdfCur(t.total),
      ], WS, WA, { rowIndex: ri++ });
    }
    y = drawTotalsRow(p, ctx.bold, y, [
      "SOUS-TOTAL", "",
      ...BUCKETS.map((b) => { const v = tenants.reduce((s, t) => s + t.buckets[b], 0); return v > 0 ? pdfCur(v) : "-"; }),
      pdfCur(subTotal),
    ], WS, WA);
    y -= 8;
  }

  // Grand total
  if (y < minY()) { p = ctx.np(); y = contentStartY(); }
  y = drawTotalsRow(p, ctx.bold, y, [
    "TOTAL GÉNÉRAL", "",
    ...BUCKETS.map((b) => bucketTotals[b] > 0 ? pdfCur(bucketTotals[b]) : "-"),
    pdfCur(total),
  ], WS, WA);

  return {
    buffer: await ctx.save(),
    filename: `balance-agee-${today.toISOString().slice(0, 10)}.pdf`,
    contentType: "application/pdf",
    // Décision du 17/12/2026 : aucune créance restant due (factures, reprises) = vide.
    isEmpty: receivables.length === 0,
  };
}
