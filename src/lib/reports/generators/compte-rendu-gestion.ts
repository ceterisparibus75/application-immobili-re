import {
  INVOICE_REMAINING_DUE_AS_OF_SELECT,
  isBalanceAdjustmentOpenAsOf,
  openBalanceAdjustmentAsOfWhere,
} from "@/lib/invoice-unpaid";
import { invoiceOutstanding, invoiceRecovery } from "@/lib/invoice-outstanding";
import { signedBalance } from "@/lib/money-cents";
import { calendarYearDateRange, parisMidnight } from "@/lib/accounting-dates";
import { prisma } from "@/lib/prisma";
import { agencyDueAmount, splitCollectedAmounts, toCents } from "@/lib/agency-payment";
import type { ReportOptions, ReportResult, ColAlign } from "../types";
import { CW } from "../constants";
import { initPdf, drawCoverPage, pdfCur, contentStartY, minY } from "../pdf-core";
import {
  drawSectionHeader,
  drawTableHeader,
  drawTableRow,
  drawTotalsRow,
  drawKpiRow,
  drawEmptyMessage,
} from "../pdf-helpers";
import { CORAL, GREEN } from "../constants";
import {
  REPORT_ACTIVE_INVOICE_STATUSES,
  REPORT_REVENUE_INVOICE_TYPES,
} from "../invoice-metrics";

export async function generateCompteRenduGestion(opts: ReportOptions): Promise<ReportResult> {
  const { societyId } = opts;
  const year = opts.year ?? new Date().getFullYear();
  // Exercice civil en heure de Paris, arrêté au 31 décembre (audit A279) : tous les
  // soldes sont calculés À CETTE DATE — paiements, avoirs et rapprochements
  // postérieurs exclus. Une facture de décembre réglée le 3 janvier suivant reste
  // « en attente » dans le compte rendu de l'exercice.
  const yearRange = calendarYearDateRange(year);
  const asOf = parisMidnight(year, 12, 31);
  const outstandingAsOf = (invoice: Parameters<typeof invoiceOutstanding>[0]) => invoiceOutstanding(invoice, { asOf });

  const [society, invoices, payments, charges, loadedAdjustments, buildings] = await Promise.all([
    prisma.society.findUnique({ where: { id: societyId } }),
    prisma.invoice.findMany({
      where: {
        societyId,
        issueDate: yearRange,
        invoiceType: { in: [...REPORT_REVENUE_INVOICE_TYPES] },
        status: { in: [...REPORT_ACTIVE_INVOICE_STATUSES] },
      },
      include: {
        tenant: true,
        lease: { include: { lot: { select: { buildingId: true, number: true } } } },
        payments: { select: { amount: true, paidAt: true } },
        // Avoirs émis rattachés, avec leur date : déduits du reste dû s'ils sont émis
        // au plus tard à l'arrêté (règle unique, src/lib/invoice-outstanding.ts).
        creditNotes: INVOICE_REMAINING_DUE_AS_OF_SELECT.creditNotes,
      },
    }),
    prisma.payment.findMany({
      where: {
        paidAt: yearRange,
        invoice: {
          societyId,
          invoiceType: { in: [...REPORT_REVENUE_INVOICE_TYPES] },
          status: { in: [...REPORT_ACTIVE_INVOICE_STATUSES] },
        },
      },
      select: {
        amount: true,
        // Part gardée par l'agence de gestion (src/lib/agency-payment.ts) :
        // encaissée pour le compte du propriétaire mais jamais virée.
        collectedByAgency: true,
        invoice: {
          select: {
            buildingId: true,
            // Net attendu négatif : somme due à l'agence, déduite du résultat.
            expectedNetAmount: true,
            tenantId: true,
            tenant: true,
            lease: { select: { lot: { select: { buildingId: true, number: true } } } },
          },
        },
      },
    }),
    prisma.charge.findMany({
      where: { societyId, date: yearRange },
    }),
    prisma.tenantBalanceAdjustment.findMany({
      // Reprises ouvertes à l'arrêté (A278) : même périmètre que l'état des impayés
      // et la balance âgée — une reprise rapprochée n'est plus en attente, ni dans
      // la synthèse, ni par immeuble, ni par locataire.
      where: openBalanceAdjustmentAsOfWhere(societyId, asOf),
      include: {
        tenant: true,
        lease: { include: { lot: { select: { buildingId: true, number: true } } } },
      },
      orderBy: { dueDate: "asc" },
    }),
    prisma.building.findMany({
      where: { societyId },
      include: { lots: { select: { id: true } } },
    }),
  ]);

  if (!society) throw new Error("Société introuvable");
  // Revérifié en mémoire : un seul périmètre de reprises ouvertes à tous les niveaux.
  const balanceAdjustments = loadedAdjustments.filter((adjustment) => isBalanceAdjustmentOpenAsOf(adjustment, asOf));

  const getInvoiceBuildingId = (invoice: { buildingId?: string | null; lease?: { lot?: { buildingId: string | null } | null } | null }) =>
    invoice.lease?.lot?.buildingId ?? invoice.buildingId ?? null;
  const getPaymentBuildingId = (payment: typeof payments[number]) =>
    payment.invoice.lease?.lot?.buildingId ?? payment.invoice.buildingId ?? null;
  const getAdjustmentBuildingId = (adjustment: typeof balanceAdjustments[number]) =>
    adjustment.lease?.lot?.buildingId ?? null;

  const paid = payments.reduce((s, p) => s + (p.amount ?? 0), 0);
  // Deux colonnes : « Encaissé par l'agence » (honoraires et autres retenues de
  // l'agence de gestion) et « Viré au propriétaire » (le reste). Le résultat net
  // part du viré : les honoraires de l'agence, absents de la table des charges,
  // ne le surévaluent pas.
  const { owner: paidToOwner, agency: paidByAgency } = splitCollectedAmounts(payments);
  const dueToAgency = agencyDueAmount(payments);
  const adjustmentBalance = balanceAdjustments.reduce((s, adjustment) => s + adjustment.amount, 0);
  const pend = invoices.reduce((s, i) => s + outstandingAsOf(i), 0) + adjustmentBalance;
  const totalInv = invoices.reduce((s, i) => s + i.totalTTC, 0);
  // Taux de recouvrement (A280), convention unique : factures de l'exercice,
  // recouvré à l'arrêté ÷ exigible net des avoirs émis à l'arrêté.
  const recovery = invoiceRecovery(invoices, { asOf });
  const tchg = charges.reduce((s, c) => s + c.amount, 0);

  const ctx = await initPdf(`Compte-rendu de gestion ${year}`, society.name, opts.society);

  // Cover page
  drawCoverPage(ctx, "Compte Rendu de Gestion", `Exercice ${year}`, [
    `Société : ${society.name}`,
    `Période : 01/01/${year} au 31/12/${year}`,
    `Soldes arrêtés au 31/12/${year}`,
  ]);

  // Page 1: Summary KPIs
  let p = ctx.np();
  let y = contentStartY();

  if (invoices.length === 0 && charges.length === 0 && balanceAdjustments.length === 0) {
    drawEmptyMessage(p, ctx.reg, y, `Aucune donnée financière trouvée pour l'année ${year}.`);
  }

  y = drawSectionHeader(p, ctx.serifBold, y, `Synthèse ${year}`);
  y -= 4;
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, "Total facturé", pdfCur(totalInv));
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, "Net exigible (facturé - avoirs)", pdfCur(recovery.netDue));
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, `Loyers encaissés en ${year}`, pdfCur(paid), GREEN);
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, "dont viré au propriétaire", pdfCur(paidToOwner));
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, "dont encaissé par l'agence", pdfCur(paidByAgency));
  if (dueToAgency > 0) {
    y = drawKpiRow(p, ctx.bold, ctx.reg, y, "Dû à l'agence (virement net négatif)", pdfCur(dueToAgency), CORAL);
  }
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, `En attente / retard au 31/12/${year}`, pdfCur(pend), pend > 0 ? CORAL : undefined);
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, "Total des charges", pdfCur(tchg));
  y = drawKpiRow(
    p, ctx.bold, ctx.reg, y,
    "Résultat net (viré au propriétaire - dû à l'agence - charges)",
    pdfCur((toCents(paidToOwner) - toCents(dueToAgency) - toCents(tchg)) / 100),
  );
  const recov = recovery.rate === null ? "N/A" : (recovery.rate * 100).toFixed(1) + "%";
  y = drawKpiRow(p, ctx.bold, ctx.reg, y, "Taux de recouvrement (net des avoirs)", recov);
  y -= 16;

  // Per-building summary
  y = drawSectionHeader(p, ctx.serifBold, y, "Détail par immeuble");
  const BW = [95, 30, 65, 70, 70, 65, CW - 395];
  const BA: ColAlign[] = ["left", "right", "right", "right", "right", "right", "right"];
  const buildingHeaders = ["Immeuble", "Lots", "Facturé", "Viré au propriétaire", "Encaissé par l'agence", "Charges", "En attente"];
  y = drawTableHeader(p, ctx.bold, y, buildingHeaders, BW, BA);

  let ri = 0;
  for (const b of buildings) {
    if (y < minY()) {
      p = ctx.np();
      y = contentStartY();
      y = drawTableHeader(p, ctx.bold, y, buildingHeaders, BW, BA);
    }
    const bi = invoices.filter((i) => getInvoiceBuildingId(i) === b.id);
    const bp = payments.filter((payment) => getPaymentBuildingId(payment) === b.id);
    const bc = charges.filter((c) => c.buildingId === b.id);
    const ba = balanceAdjustments.filter((adjustment) => getAdjustmentBuildingId(adjustment) === b.id);
    const bF = bi.reduce((s, i) => s + i.totalTTC, 0);
    const bP = splitCollectedAmounts(bp);
    const bC = bc.reduce((s, c) => s + c.amount, 0);
    const bOutstanding = bi.reduce((s, i) => s + outstandingAsOf(i), 0)
      + ba.reduce((s, adjustment) => s + adjustment.amount, 0);
    y = drawTableRow(p, ctx.reg, y, [
      b.name, String(b.lots.length), pdfCur(bF), pdfCur(bP.owner), pdfCur(bP.agency), pdfCur(bC), pdfCur(bOutstanding),
    ], BW, BA, { rowIndex: ri++ });
  }
  y = drawTotalsRow(p, ctx.bold, y, [
    "TOTAL", "", pdfCur(totalInv), pdfCur(paidToOwner), pdfCur(paidByAgency), pdfCur(tchg), pdfCur(pend),
  ], BW, BA);

  // Page 2+: Per-building per-tenant detail
  for (const b of buildings) {
    const bi = invoices.filter((i) => getInvoiceBuildingId(i) === b.id);
    const bp = payments.filter((payment) => getPaymentBuildingId(payment) === b.id);
    const ba = balanceAdjustments.filter((adjustment) => getAdjustmentBuildingId(adjustment) === b.id);
    if (bi.length === 0 && bp.length === 0 && ba.length === 0) continue;

    if (y < 160) { p = ctx.np(); y = contentStartY(); }
    y = drawSectionHeader(p, ctx.serifBold, y, b.name);

    const DW = [100, 50, 80, 80, 80, CW - 390];
    const DA: ColAlign[] = ["left", "left", "right", "right", "right", "right"];
    y = drawTableHeader(p, ctx.bold, y, ["Locataire", "Lot", "Quittance", "Réglé", "Solde", "Statut"], DW, DA);

    // Group by tenant/building so yearly invoicing and cash receipts can differ cleanly.
    const byTenant = new Map<string, { invoices: typeof bi; payments: typeof bp; adjustments: typeof ba }>();
    for (const inv of bi) {
      const tid = inv.tenantId;
      if (!byTenant.has(tid)) byTenant.set(tid, { invoices: [], payments: [], adjustments: [] });
      byTenant.get(tid)!.invoices.push(inv);
    }
    for (const payment of bp) {
      const tid = payment.invoice.tenantId;
      if (!byTenant.has(tid)) byTenant.set(tid, { invoices: [], payments: [], adjustments: [] });
      byTenant.get(tid)!.payments.push(payment);
    }
    for (const adjustment of ba) {
      const tid = adjustment.tenantId;
      if (!byTenant.has(tid)) byTenant.set(tid, { invoices: [], payments: [], adjustments: [] });
      byTenant.get(tid)!.adjustments.push(adjustment);
    }

    let dri = 0;
    let bTotal = 0, bPaid = 0, bOutstanding = 0;
    for (const [, tenantActivity] of byTenant) {
      const tInvoices = tenantActivity.invoices;
      const tPayments = tenantActivity.payments;
      const tAdjustments = tenantActivity.adjustments;
      const firstInvoice = tInvoices[0];
      const firstPayment = tPayments[0];
      const firstAdjustment = tAdjustments[0];
      const tenant = firstInvoice?.tenant ?? firstPayment?.invoice.tenant ?? firstAdjustment?.tenant;
      const tn = tenant.entityType === "PERSONNE_MORALE"
        ? (tenant.companyName ?? "-")
        : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "-";
      const lotNum = firstInvoice?.lease?.lot?.number ?? firstPayment?.invoice.lease?.lot?.number ?? firstAdjustment?.lease?.lot?.number ?? "-";
      // Une reprise rapprochée est soldée par un virement hors Payment : elle est
      // déjà écartée de `balanceAdjustments` (périmètre unique, A278 ; incident
      // APRIS 62 : solde affiché 7 971,50 € au lieu de 3 696,21 €).
      // Centimes (règle unique `signedBalance`) : chaque montant arrondi au centime.
      const quittance = signedBalance(tInvoices.map((i) => i.totalTTC));
      const regle = signedBalance(tPayments.map((payment) => payment.amount ?? 0));
      const solde = signedBalance([
        ...tInvoices.map((i) => outstandingAsOf(i)),
        ...tAdjustments.map((a) => a.amount),
      ]);
      bTotal += quittance;
      bPaid += regle;
      bOutstanding += solde;

      if (y < minY()) {
        p = ctx.np();
        y = contentStartY();
        y = drawTableHeader(p, ctx.bold, y, ["Locataire", "Lot", "Quittance", "Réglé", "Solde", "Statut"], DW, DA);
      }

      y = drawTableRow(p, ctx.reg, y, [
        tn, lotNum, pdfCur(quittance), pdfCur(regle), pdfCur(solde),
        solde > 0 ? "Impayé" : "Soldé",
      ], DW, DA, {
        rowIndex: dri++,
        cellColors: [null, null, null, null, solde > 0 ? CORAL : GREEN, solde > 0 ? CORAL : GREEN],
      });
    }
    y = drawTotalsRow(p, ctx.bold, y, [
      "SOUS-TOTAL", "", pdfCur(bTotal), pdfCur(bPaid), pdfCur(bOutstanding), "",
    ], DW, DA);
    y -= 10;
  }

  return {
    buffer: await ctx.save(),
    filename: `compte-rendu-gestion-${year}.pdf`,
    contentType: "application/pdf",
    // Décision du 17/12/2026 : aucune opération dans l'exercice (facture, règlement,
    // charge) et aucune reprise de solde ouverte à l'arrêté = vide.
    isEmpty: invoices.length === 0 && payments.length === 0 && charges.length === 0 && balanceAdjustments.length === 0,
  };
}
