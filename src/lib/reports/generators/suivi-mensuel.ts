import { prisma } from "@/lib/prisma";
import { agencyDueAmount, toCents } from "@/lib/agency-payment";
import type { ReportOptions, ReportResult, ColAlign } from "../types";
import { LCW, LPW, CORAL, GREEN, ROW_HEIGHT, FONT_TABLE } from "../constants";
import { initPdf, drawCoverPage, pdfCur, contentStartY, minY } from "../pdf-core";
import {
  drawSectionHeader,
  drawSubText,
  drawTableHeader,
  drawTableRow,
  drawTotalsRow,
} from "../pdf-helpers";
import {
  invoiceRevenueAmount,
  invoiceRevenueDate,
  invoiceRevenueWhere,
  NOT_BILLED_INVOICE_STATUSES,
  REVENUE_INVOICE_TYPES,
} from "@/lib/invoice-revenue-scope";
import { invoiceOutstanding } from "@/lib/invoice-outstanding";
import { INVOICE_REMAINING_DUE_SELECT } from "@/lib/invoice-unpaid";

const MONTHS = ["Jan", "Fév", "Mar", "Avr", "Mai", "Jun", "Jul", "Aoû", "Sep", "Oct", "Nov", "Déc"];

type TenantName = { firstName?: string | null; lastName?: string | null; companyName?: string | null };
type LotRef = { id?: string | null; buildingId?: string | null; number?: string | null };

/** Libellé du titulaire ; jamais un « N/A » commun à plusieurs titulaires (A361). */
function tenantLabel(tenant: TenantName | null | undefined): string {
  if (tenant?.companyName) return tenant.companyName;
  return [tenant?.firstName, tenant?.lastName].filter(Boolean).join(" ") || "Locataire sans nom";
}

const centsEq = (a: number, b: number) => Math.abs(a - b) < 0.005;
const fmtMonth = (v: number) => (centsEq(v, 0) ? "-" : pdfCur(v));
/**
 * Montant mensuel du détail : euros arrondis, sans symbole (colonnes de 34 pt lisibles jusqu'à
 * 999 999). Relecture du 16/12/2026 : au-delà, « 1,2 M » (millions à une décimale) — avant,
 * `drawTableRow` coupait « 1 000 000 » en « 1 000 00 », montant faux sans « … ».
 */
const fmtMonthShort = (v: number) => {
  const rounded = Math.round(v);
  if (rounded === 0) return centsEq(v, 0) ? "-" : "0";
  if (Math.abs(rounded) >= 1_000_000) {
    return `${(rounded / 1_000_000).toFixed(1).replace(".", ",")} M`;
  }
  const digits = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return rounded < 0 ? `-${digits}` : digits;
};

type TextFont = { widthOfTextAtSize: (text: string, size: number) => number };

/** Tronque `text` (avec « … ») pour tenir dans `maxWidth` à la taille du tableau. */
function fitText(font: TextFont, text: string, maxWidth: number): string {
  if (font.widthOfTextAtSize(text, FONT_TABLE) <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && font.widthOfTextAtSize(`${cut}…`, FONT_TABLE) > maxWidth) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** Découpe un texte en lignes de largeur `maxWidth` (mots entiers). */
function wrapText(font: TextFont, text: string, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Tableau de suivi mensuel par immeuble (audit A356 à A361, 16/12/2026).
 *
 * - Facturé = périmètre revenu commun (`invoice-revenue-scope.ts`) : appels de
 *   loyer, régularisations et refacturations émises, IRRECOUVRABLE comprises,
 *   MOINS les avoirs émis (montant négatif) — un mois peut être négatif. Les
 *   lignes sont rangées au mois de la période louée (`periodStart`, à défaut
 *   `issueDate`, décision du 16/12/2026) ; un avoir reprend la période de sa
 *   facture d'origine et se déduit du même mois.
 * - Encaissé = règlements datés dans l'exercice sur ces mêmes factures de
 *   revenu, quel que soit le statut actuel de la facture (une facture passée
 *   en irrécouvrable garde ses encaissements, A358).
 * - Détail par titulaire : le titulaire porté par la facture (`Invoice.tenantId`),
 *   jamais le titulaire actuel du bail (A356) ni un « N/A » commun aux factures
 *   sans bail (A361) ; le lot est celui du bail de la facture. Les lignes sont
 *   la réunion des titulaires facturés ET encaissés (A360) : la somme des lignes
 *   est égale au total.
 * - La perte sur créances irrécouvrables (reste non encaissé des factures
 *   IRRECOUVRABLE) est indiquée à part ; elle reste comprise dans le facturé.
 */
export async function generateSuiviMensuel(opts: ReportOptions): Promise<ReportResult> {
  const { societyId } = opts;
  const year = opts.year ?? new Date().getFullYear();
  const from = new Date(year, 0, 1);
  const to = new Date(year, 11, 31, 23, 59, 59);
  const period = { from, to };
  // Mois de rattachement : `periodStart`, à défaut `issueDate` (périmètre revenu).
  const revenueMonth = (inv: { periodStart?: Date | string | null; issueDate?: Date | string | null }) =>
    (invoiceRevenueDate(inv) ?? new Date(inv.issueDate ?? from)).getMonth();

  const lotSelect = { select: { id: true, buildingId: true, number: true } } as const;
  const tenantSelect = { select: { firstName: true, lastName: true, companyName: true } } as const;

  const [buildings, invoices, payments, charges] = await Promise.all([
    prisma.building.findMany({ where: { societyId }, orderBy: { name: "asc" } }),
    prisma.invoice.findMany({
      // Décision du 16/12/2026 : chaque facture est rangée au mois de la période
      // louée (`periodStart`, à défaut `issueDate`), règle commune du revenu.
      where: invoiceRevenueWhere({ societyId, period }),
      select: {
        id: true,
        invoiceType: true,
        status: true,
        totalTTC: true,
        issueDate: true,
        periodStart: true,
        buildingId: true,
        tenantId: true,
        tenant: tenantSelect,
        lease: { select: { lot: lotSelect } },
        creditNoteFor: {
          select: { invoiceType: true, status: true, buildingId: true, lease: { select: { lot: lotSelect } } },
        },
        payments: INVOICE_REMAINING_DUE_SELECT.payments,
        creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
      },
      // Ordre stable : les lignes et le suffixe des homonymes ne changent pas d'un rapport à l'autre.
      orderBy: [{ issueDate: "asc" }, { id: "asc" }],
    }),
    prisma.payment.findMany({
      // A358 : statut actuel de la facture indifférent, sauf brouillon / annulée
      // (non émise) — une facture passée en irrécouvrable garde ses encaissements.
      where: {
        paidAt: { gte: from, lte: to },
        invoice: {
          societyId,
          invoiceType: { in: [...REVENUE_INVOICE_TYPES] },
          status: { notIn: [...NOT_BILLED_INVOICE_STATUSES] },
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
            tenantId: true,
            tenant: tenantSelect,
            lease: { select: { lot: lotSelect } },
            expectedNetAmount: true,
          },
        },
      },
      orderBy: [{ paidAt: "asc" }, { id: "asc" }],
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
  const tLabelW = LCW - 12 * 34 - 3 * 52;
  const WIDTHS_T = [tLabelW, ...Array(12).fill(34), 52, 52, 52];
  const ALIGNS_T: ColAlign[] = ["left", ...Array(15).fill("right") as ColAlign[]];
  const HDR_T = ["Locataire — Lot · mois €", ...MONTHS, "Facturé", "Encaissé", "Solde"];

  type InvoiceRow = (typeof invoices)[number];
  type PaymentRow = (typeof payments)[number];

  // Immeuble et lot : ceux du bail de la facture (lot historique), à défaut le
  // rattachement direct ; un avoir sans bail reprend ceux de sa facture d'origine.
  const invoiceLot = (inv: InvoiceRow): LotRef | null =>
    inv.lease?.lot ?? inv.creditNoteFor?.lease?.lot ?? null;
  const getInvoiceBuildingId = (inv: InvoiceRow) =>
    inv.lease?.lot?.buildingId ?? inv.buildingId ?? inv.creditNoteFor?.lease?.lot?.buildingId ?? inv.creditNoteFor?.buildingId ?? null;
  const getPaymentBuildingId = (pay: PaymentRow) =>
    pay.invoice.lease?.lot?.buildingId ?? pay.invoice.buildingId ?? null;

  // Clé stable du détail : titulaire porté par la facture + lot (A356, A361).
  const rowKey = (tenantId: string | null | undefined, lot: LotRef | null | undefined) =>
    `${tenantId ?? "?"}|${lot?.id ?? lot?.number ?? ""}`;
  const lotSuffix = (lot: LotRef | null | undefined) => (lot?.number ? ` — ${lot.number}` : "");

  const LOW = minY();
  const TOTAL_H = ROW_HEIGHT + 2;

  for (const building of buildings) {
    const p = ctx.np(true);
    let y = contentStartY(true);

    y = drawSectionHeader(p, ctx.serifBold, y, building.name, LPW);

    const bInvoices = invoices.filter((i) => getInvoiceBuildingId(i) === building.id);
    const bPayments = payments.filter((pay) => getPaymentBuildingId(pay) === building.id);
    const bCharges = charges.filter((c) => (c as { buildingId?: string | null }).buildingId === building.id);

    // ── Level 1 : agrégats mensuels ──────────────────────────────────────────
    const monthlyFact: number[] = Array(12).fill(0);
    const monthlyEnc: number[] = Array(12).fill(0);
    // Centimes : « dont encaissé par l'agence » (jamais viré au propriétaire).
    const monthlyAgencyCents: number[] = Array(12).fill(0);
    // Centimes : somme due à l'agence (virement net négatif), déduite du résultat.
    const monthlyDueCents: number[] = Array(12).fill(0);
    const monthlyChg: number[] = Array(12).fill(0);

    for (const inv of bInvoices) {
      const m = revenueMonth(inv);
      // A357 : avoirs émis déduits (montant négatif), règle unique du périmètre revenu.
      monthlyFact[m] += invoiceRevenueAmount(inv, period);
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

    y = drawTableHeader(p, ctx.bold, y, HDR, WIDTHS, ALIGNS, LPW);

    y = drawTableRow(p, ctx.reg, y, [
      "Facturé net des avoirs",
      ...monthlyFact.map(fmtMonth),
      pdfCur(annFact),
    ], WIDTHS, ALIGNS, { rowIndex: 0 }, LPW);

    y = drawTableRow(p, ctx.reg, y, [
      "Loyers encaissés",
      ...monthlyEnc.map(fmtMonth),
      pdfCur(annEnc),
    ], WIDTHS, ALIGNS, { rowIndex: 1 }, LPW);

    y = drawTableRow(p, ctx.reg, y, [
      "dont viré au propriétaire",
      ...monthlyOwner.map((v) => v > 0 ? pdfCur(v) : "-"),
      pdfCur(annOwner),
    ], WIDTHS, ALIGNS, { rowIndex: 2 }, LPW);

    y = drawTableRow(p, ctx.reg, y, [
      "dont encaissé par l'agence",
      ...monthlyAgency.map((v) => v > 0 ? pdfCur(v) : "-"),
      pdfCur(annAgency),
    ], WIDTHS, ALIGNS, { rowIndex: 3 }, LPW);

    y = drawTableRow(p, ctx.reg, y, [
      "Charges",
      ...monthlyChg.map(fmtMonth),
      pdfCur(annChg),
    ], WIDTHS, ALIGNS, { rowIndex: 4 }, LPW);

    // Taux de recouvrement MENSUEL (pas cumulé) : encaissé[m] / facturé net[m].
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
    }, LPW);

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
      ], WIDTHS, ALIGNS, { rowIndex: 6 }, LPW);
    }
    y = drawTotalsRow(p, ctx.bold, y, [
      "Résultat net",
      ...monthlyNet.map((v) => pdfCur(v)),
      pdfCur(annNet),
    ], WIDTHS, ALIGNS, LPW);

    // A358 : perte constatée = reste non encaissé des factures irrécouvrables
    // (TTC − règlements − avoirs émis), comprise dans le facturé.
    const lossByKey = new Map<string, number>();
    for (const inv of bInvoices) {
      if (inv.status !== "IRRECOUVRABLE") continue;
      const loss = invoiceOutstanding(inv, { basis: "locataire" });
      if (loss <= 0) continue;
      const key = rowKey(inv.tenantId, invoiceLot(inv));
      lossByKey.set(key, (lossByKey.get(key) ?? 0) + loss);
    }
    const buildingLoss = [...lossByKey.values()].reduce((s, v) => s + v, 0);
    if (buildingLoss > 0.005) {
      y = drawSubText(p, ctx.reg, y - 12,
        `Dont créances passées en irrécouvrable (perte, reste non encaissé) : ${pdfCur(buildingLoss)}`);
    }

    // ── Level 2 : détail par titulaire ─────────────────────────────────────
    type TenantRow = { key: string; name: string; suffix: string; label: string; monthly: number[]; total: number; enc: number };
    const rows = new Map<string, TenantRow>();
    const rowFor = (key: string, tenant: TenantName | null | undefined, lot: LotRef | null | undefined): TenantRow => {
      let row = rows.get(key);
      if (!row) {
        const name = tenantLabel(tenant);
        const suffix = lotSuffix(lot);
        row = { key, name, suffix, label: `${name}${suffix}`, monthly: Array(12).fill(0), total: 0, enc: 0 };
        rows.set(key, row);
      }
      return row;
    };
    for (const inv of bInvoices) {
      const lot = invoiceLot(inv);
      const row = rowFor(rowKey(inv.tenantId, lot), inv.tenant, lot);
      const amount = invoiceRevenueAmount(inv, period);
      row.monthly[revenueMonth(inv)] += amount;
      row.total += amount;
    }
    // A360 : un titulaire encaissé sans facturation dans l'exercice a sa ligne.
    for (const payment of bPayments) {
      const lot = payment.invoice.lease?.lot ?? null;
      const row = rowFor(rowKey(payment.invoice.tenantId, lot), payment.invoice.tenant, lot);
      row.enc += payment.amount ?? 0;
    }
    if (rows.size === 0) continue;

    // Deux titulaires distincts de même nom (et même lot) : suffixe « (n) ». Seul le nom
    // est tronqué pour tenir dans la colonne : « — lot » et « (n) » restent lisibles.
    const seen = new Map<string, number>();
    const tenantRows = [...rows.values()].sort((a, b) =>
      a.label.localeCompare(b.label, "fr") || a.key.localeCompare(b.key));
    const labelWidth = WIDTHS_T[0] - 6;
    for (const row of tenantRows) {
      const n = (seen.get(row.label) ?? 0) + 1;
      seen.set(row.label, n);
      const tail = `${row.suffix}${n > 1 ? ` (${n})` : ""}`;
      const room = labelWidth - ctx.reg.widthOfTextAtSize(tail, FONT_TABLE);
      row.label = `${fitText(ctx.reg, row.name, room)}${tail}`;
    }

    // A359 : la page est en paysage (hauteur LPH) et les ordonnées décroissent :
    // contrôle de la marge basse (`minY`) avant l'en-tête, chaque ligne et le
    // total ; l'en-tête du tableau est répété sur chaque nouvelle page.
    let curP = p;
    let curY = y - 10;
    const newPageWithHeader = () => {
      curP = ctx.np(true);
      curY = drawTableHeader(curP, ctx.bold, contentStartY(true), HDR_T, WIDTHS_T, ALIGNS_T, LPW);
    };
    if (curY - ROW_HEIGHT * (1 + Math.min(tenantRows.length, 3)) < LOW) {
      newPageWithHeader();
    } else {
      curY = drawTableHeader(curP, ctx.bold, curY, HDR_T, WIDTHS_T, ALIGNS_T, LPW);
    }

    for (let ri = 0; ri < tenantRows.length; ri++) {
      if (curY - ROW_HEIGHT < LOW) newPageWithHeader();
      const row = tenantRows[ri];
      const solde = row.enc - row.total;
      const soldeColor = solde < -0.005 ? CORAL : solde > 0.005 ? GREEN : null;
      curY = drawTableRow(curP, ctx.reg, curY, [
        row.label,
        ...row.monthly.map(fmtMonthShort),
        pdfCur(row.total),
        pdfCur(row.enc),
        pdfCur(solde),
      ], WIDTHS_T, ALIGNS_T, {
        rowIndex: ri,
        cellColors: [null, ...Array(12).fill(null), null, null, soldeColor],
      }, LPW);
    }

    if (curY - TOTAL_H < LOW) newPageWithHeader();
    // Total = somme des lignes affichées (A360).
    const totMonthly = Array.from({ length: 12 }, (_, m) =>
      tenantRows.reduce((s, r) => s + r.monthly[m], 0),
    );
    const totFact = tenantRows.reduce((s, r) => s + r.total, 0);
    const totEnc = tenantRows.reduce((s, r) => s + r.enc, 0);
    const totSolde = totEnc - totFact;
    curY = drawTotalsRow(curP, ctx.bold, curY, [
      "TOTAL",
      ...totMonthly.map((v) => (centsEq(v, 0) ? "" : fmtMonthShort(v))),
      pdfCur(totFact),
      pdfCur(totEnc),
      pdfCur(totSolde),
    ], WIDTHS_T, ALIGNS_T, LPW);

    if (lossByKey.size > 0) {
      // Mention complète, sur autant de lignes que nécessaire (aucune coupure).
      const lossLabels = [...lossByKey.entries()].map(([key, v]) => `${rows.get(key)?.label ?? ""} : ${pdfCur(v)}`);
      const lossText = `Soldes comprenant une perte sur créance irrécouvrable : ${lossLabels.join(" ; ")}`;
      curY -= 12;
      for (const line of wrapText(ctx.reg, lossText, 8, LCW - 12)) {
        if (curY - 14 < LOW) {
          curP = ctx.np(true);
          curY = contentStartY(true);
        }
        curY = drawSubText(curP, ctx.reg, curY, line);
      }
    }
  }

  return {
    buffer: await ctx.save(),
    filename: `suivi-mensuel-${year}.pdf`,
    contentType: "application/pdf",
    // Décision du 17/12/2026 : ni facture de revenu, ni règlement, ni charge dans
    // l'exercice = vide (les immeubles seuls donneraient un tableau de zéros).
    isEmpty: invoices.length === 0 && payments.length === 0 && charges.length === 0,
  };
}
