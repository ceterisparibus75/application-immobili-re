/* eslint-disable @typescript-eslint/no-explicit-any */
import { prisma } from "@/lib/prisma";
import { agencyDueAmount, toCents } from "@/lib/agency-payment";
import type { ReportOptions, ReportResult, ColAlign } from "../types";
import { LCW, CORAL, GREEN } from "../constants";
import { initPdf, drawCoverPage, pdfCur, contentStartY } from "../pdf-core";
import {
  drawSectionHeader,
  drawSubText,
  drawTableHeader,
  drawTableRow,
  drawTotalsRow,
} from "../pdf-helpers";
import {
  REPORT_ACTIVE_INVOICE_STATUSES,
  REPORT_REVENUE_INVOICE_TYPES,
} from "../invoice-metrics";

const MONTHS = ["Jan", "Fév", "Mar", "Avr", "Mai", "Jun", "Jul", "Aoû", "Sep", "Oct", "Nov", "Déc"];

function tenantLabel(
  tenant: { firstName?: string | null; lastName?: string | null; companyName?: string | null } | null | undefined,
): string {
  if (!tenant) return "N/A";
  if (tenant.companyName) return tenant.companyName;
  return [tenant.firstName, tenant.lastName].filter(Boolean).join(" ") || "N/A";
}

export async function generateSuiviMensuel(opts: ReportOptions): Promise<ReportResult> {
  const { societyId } = opts;
  const year = opts.year ?? new Date().getFullYear();
  const from = new Date(year, 0, 1);
  const to = new Date(year, 11, 31, 23, 59, 59);

  const [buildings, invoices, payments, charges] = await Promise.all([
    prisma.building.findMany({ where: { societyId }, orderBy: { name: "asc" } }),
    prisma.invoice.findMany({
      // Le suivi mensuel groupe les facturations par date d'émission (`issueDate`),
      // pas par date d'échéance — c'est l'activité de l'exercice qui compte,
      // pas la fenêtre d'encaissement.
      where: {
        societyId,
        issueDate: { gte: from, lte: to },
        invoiceType: { in: [...REPORT_REVENUE_INVOICE_TYPES] },
        status: { in: [...REPORT_ACTIVE_INVOICE_STATUSES] },
      },
      include: {
        lease: {
          include: {
            lot: { select: { buildingId: true, number: true } },
            tenant: { select: { firstName: true, lastName: true, companyName: true } },
          },
        },
      },
    }),
    prisma.payment.findMany({
      where: {
        paidAt: { gte: from, lte: to },
        invoice: {
          societyId,
          invoiceType: { in: [...REPORT_REVENUE_INVOICE_TYPES] },
          status: { in: [...REPORT_ACTIVE_INVOICE_STATUSES] },
        },
      },
      select: {
        amount: true,
        paidAt: true,
        // Part gardée par l'agence de gestion (src/lib/agency-payment.ts).
        collectedByAgency: true,
        invoice: {
          select: {
            buildingId: true,
            // Net attendu négatif : somme due à l'agence, déduite du résultat.
            expectedNetAmount: true,
            lease: {
              select: {
                lot: { select: { buildingId: true, number: true } },
                tenant: { select: { firstName: true, lastName: true, companyName: true } },
              },
            },
          },
        },
      },
    }),
    prisma.charge.findMany({
      where: { societyId, date: { gte: from, lte: to } },
    }),
  ]);

  const ctx = await initPdf(`Suivi mensuel ${year}`, "Tableau de suivi par immeuble", opts.society);

  drawCoverPage(ctx, "Tableau de Suivi Mensuel", `Exercice ${year}`, [
    `Société : ${opts.society?.name ?? ""}`,
    `Période : 01/01/${year} au 31/12/${year}`,
    "Note : les dépôts de garantie sont exclus des montants présentés.",
  ]);

  // Level 1 — résumé par immeuble (label + 12 mois + année)
  const colW = 38;
  const labelW = LCW - 12 * colW - colW;
  const WIDTHS = [labelW, ...Array(12).fill(colW), colW];
  const ALIGNS: ColAlign[] = ["left", ...Array(13).fill("right") as ColAlign[]];
  const HDR = ["", ...MONTHS, "Année"];

  // Level 2 — détail par locataire (label + 12 mois + facturé + encaissé + solde)
  const tLabelW = LCW - 12 * 30 - 3 * 52;
  const WIDTHS_T = [tLabelW, ...Array(12).fill(30), 52, 52, 52];
  const ALIGNS_T: ColAlign[] = ["left", ...Array(15).fill("right") as ColAlign[]];
  const HDR_T = ["Locataire — Lot", ...MONTHS, "Facturé", "Encaissé", "Solde"];

  const getInvoiceBuildingId = (invoice: { buildingId?: string | null; lease?: { lot?: { buildingId: string | null } | null } | null }) =>
    invoice.lease?.lot?.buildingId ?? invoice.buildingId ?? null;
  const getPaymentBuildingId = (pay: typeof payments[number]) =>
    pay.invoice.lease?.lot?.buildingId ?? pay.invoice.buildingId ?? null;

  for (const building of buildings) {
    const p = ctx.np(true);
    let y = contentStartY(true);

    y = drawSectionHeader(p, ctx.serifBold, y, building.name, 841.89);

    const bInvoices = invoices.filter((i) => getInvoiceBuildingId(i) === building.id);
    const bPayments = payments.filter((pay) => getPaymentBuildingId(pay) === building.id);
    const bCharges = charges.filter((c) => (c as any).buildingId === building.id);

    // ── Level 1 : agrégats mensuels ──────────────────────────────────────────
    const monthlyFact: number[] = Array(12).fill(0);
    const monthlyEnc: number[] = Array(12).fill(0);
    // Centimes : « dont encaissé par l'agence » (jamais viré au propriétaire).
    const monthlyAgencyCents: number[] = Array(12).fill(0);
    // Centimes : somme due à l'agence (virement net négatif), déduite du résultat.
    const monthlyDueCents: number[] = Array(12).fill(0);
    const monthlyChg: number[] = Array(12).fill(0);

    for (const inv of bInvoices) {
      const m = new Date(inv.issueDate).getMonth();
      monthlyFact[m] += inv.totalTTC;
    }
    for (const payment of bPayments) {
      const m = new Date(payment.paidAt).getMonth();
      monthlyEnc[m] += payment.amount ?? 0;
      if (payment.collectedByAgency) monthlyAgencyCents[m] += toCents(payment.amount ?? 0);
      monthlyDueCents[m] += toCents(agencyDueAmount([payment]));
    }
    const monthlyAgency = monthlyAgencyCents.map((c) => c / 100);
    const monthlyOwner = monthlyEnc.map((e, i) => (toCents(e) - monthlyAgencyCents[i]) / 100);
    for (const ch of bCharges) {
      const m = new Date(ch.date).getMonth();
      monthlyChg[m] += ch.amount;
    }

    const annFact = monthlyFact.reduce((a, b) => a + b, 0);
    const annEnc = monthlyEnc.reduce((a, b) => a + b, 0);
    const annChg = monthlyChg.reduce((a, b) => a + b, 0);
    const annAgency = monthlyAgencyCents.reduce((a, b) => a + b, 0) / 100;
    const annOwner = (toCents(annEnc) - toCents(annAgency)) / 100;

    y = drawTableHeader(p, ctx.bold, y, HDR, WIDTHS, ALIGNS, 841.89);

    y = drawTableRow(p, ctx.reg, y, [
      "Loyers facturés",
      ...monthlyFact.map((v) => v > 0 ? pdfCur(v) : "-"),
      pdfCur(annFact),
    ], WIDTHS, ALIGNS, { rowIndex: 0 }, 841.89);

    y = drawTableRow(p, ctx.reg, y, [
      "Loyers encaissés",
      ...monthlyEnc.map((v) => v > 0 ? pdfCur(v) : "-"),
      pdfCur(annEnc),
    ], WIDTHS, ALIGNS, { rowIndex: 1 }, 841.89);

    y = drawTableRow(p, ctx.reg, y, [
      "dont viré au propriétaire",
      ...monthlyOwner.map((v) => v > 0 ? pdfCur(v) : "-"),
      pdfCur(annOwner),
    ], WIDTHS, ALIGNS, { rowIndex: 2 }, 841.89);

    y = drawTableRow(p, ctx.reg, y, [
      "dont encaissé par l'agence",
      ...monthlyAgency.map((v) => v > 0 ? pdfCur(v) : "-"),
      pdfCur(annAgency),
    ], WIDTHS, ALIGNS, { rowIndex: 3 }, 841.89);

    y = drawTableRow(p, ctx.reg, y, [
      "Charges",
      ...monthlyChg.map((v) => v > 0 ? pdfCur(v) : "-"),
      pdfCur(annChg),
    ], WIDTHS, ALIGNS, { rowIndex: 4 }, 841.89);

    // Taux de recouvrement MENSUEL (pas cumulé) : encaissé[m] / facturé[m].
    // Permet d'identifier les mois à problème indépendamment des suivants.
    // null = pas de données affichables (rien encaissé ou rien facturé).
    const monthlyRec = monthlyFact.map((f, i) =>
      f > 0 && monthlyEnc[i] > 0 ? (monthlyEnc[i] / f) * 100 : null,
    );
    const annRec = annFact > 0 && annEnc > 0 ? (annEnc / annFact) * 100 : null;

    y = drawTableRow(p, ctx.reg, y, [
      "Taux recouvrement",
      ...monthlyRec.map((v) => v !== null ? v.toFixed(1) + "%" : "-"),
      annRec !== null ? annRec.toFixed(1) + "%" : "-",
    ], WIDTHS, ALIGNS, {
      rowIndex: 5,
      cellColors: [
        null,
        ...monthlyRec.map((v) => v === null ? null : v < 80 ? CORAL : v >= 95 ? GREEN : null),
        annRec === null ? null : annRec < 80 ? CORAL : annRec >= 95 ? GREEN : null,
      ],
    }, 841.89);

    // Résultat net = viré au propriétaire - charges (vision cash-flow). Le
    // facturé non encaissé n'entre pas dans le net du mois, ni la part gardée
    // par l'agence (ses honoraires, absents de la table des charges).
    const monthlyNet = monthlyOwner.map((e, i) => (toCents(e) - monthlyDueCents[i] - toCents(monthlyChg[i])) / 100);
    const annDueCents = monthlyDueCents.reduce((a, b) => a + b, 0);
    const annNet = (toCents(annOwner) - annDueCents - toCents(annChg)) / 100;
    if (annDueCents > 0) {
      y = drawTableRow(p, ctx.reg, y, [
        "Dû à l'agence (virement négatif)",
        ...monthlyDueCents.map((c) => c > 0 ? pdfCur(c / 100) : "-"),
        pdfCur(annDueCents / 100),
      ], WIDTHS, ALIGNS, { rowIndex: 6 }, 841.89);
    }
    y = drawTotalsRow(p, ctx.bold, y, [
      "Résultat net",
      ...monthlyNet.map((v) => pdfCur(v)),
      pdfCur(annNet),
    ], WIDTHS, ALIGNS, 841.89);

    // ── Level 2 : détail par locataire ─────────────────────────────────────
    if (bInvoices.length === 0) continue;

    const tenantFact = new Map<string, { monthly: number[]; total: number }>();
    for (const inv of bInvoices) {
      const key = `${tenantLabel(inv.lease?.tenant)} — ${inv.lease?.lot?.number ?? ""}`;
      if (!tenantFact.has(key)) tenantFact.set(key, { monthly: Array(12).fill(0), total: 0 });
      const entry = tenantFact.get(key)!;
      const m = new Date(inv.issueDate).getMonth();
      entry.monthly[m] += inv.totalTTC;
      entry.total += inv.totalTTC;
    }

    const tenantEnc = new Map<string, number>();
    for (const payment of bPayments) {
      const key = `${tenantLabel(payment.invoice.lease?.tenant)} — ${payment.invoice.lease?.lot?.number ?? ""}`;
      tenantEnc.set(key, (tenantEnc.get(key) ?? 0) + (payment.amount ?? 0));
    }

    const tenantKeys = [...tenantFact.keys()].sort();
    const ROW_H = 18;
    const HDR_H = 24;
    const BOTTOM_M = 40;
    const needed = HDR_H + Math.min(tenantKeys.length, 3) * ROW_H;

    let curP = p;
    let curY = y + 10;

    if (curY + needed > 841.89 - BOTTOM_M) {
      curP = ctx.np(true);
      curY = contentStartY(true);
    }

    curY = drawTableHeader(curP, ctx.bold, curY, HDR_T, WIDTHS_T, ALIGNS_T, 841.89);

    for (let ri = 0; ri < tenantKeys.length; ri++) {
      if (curY + ROW_H > 841.89 - BOTTOM_M) {
        curP = ctx.np(true);
        curY = contentStartY(true);
        curY = drawTableHeader(curP, ctx.bold, curY, HDR_T, WIDTHS_T, ALIGNS_T, 841.89);
      }
      const key = tenantKeys[ri];
      const fact = tenantFact.get(key)!;
      const enc = tenantEnc.get(key) ?? 0;
      const solde = enc - fact.total;
      const soldeColor = solde < -0.005 ? CORAL : solde > 0.005 ? GREEN : null;
      curY = drawTableRow(curP, ctx.reg, curY, [
        key,
        ...fact.monthly.map((v) => v > 0 ? pdfCur(v) : "-"),
        pdfCur(fact.total),
        pdfCur(enc),
        pdfCur(solde),
      ], WIDTHS_T, ALIGNS_T, {
        rowIndex: ri,
        cellColors: [null, ...Array(12).fill(null), null, null, soldeColor],
      }, 841.89);
    }

    if (curY + ROW_H > 841.89 - BOTTOM_M) {
      curP = ctx.np(true);
      curY = contentStartY(true);
    }
    const totMonthly = Array(12).fill(0).map((_: unknown, m: number) =>
      [...tenantFact.values()].reduce((s, e) => s + e.monthly[m], 0),
    );
    const totFact = [...tenantFact.values()].reduce((s, e) => s + e.total, 0);
    const totEnc = [...tenantEnc.values()].reduce((s, v) => s + v, 0);
    const totSolde = totEnc - totFact;
    curY = drawTotalsRow(curP, ctx.bold, curY, [
      "TOTAL",
      ...totMonthly.map((v: number) => v > 0 ? pdfCur(v) : ""),
      pdfCur(totFact),
      pdfCur(totEnc),
      pdfCur(totSolde),
    ], WIDTHS_T, ALIGNS_T, 841.89);
    void curY;
  }

  return {
    buffer: await ctx.save(),
    filename: `suivi-mensuel-${year}.pdf`,
    contentType: "application/pdf",
  };
}