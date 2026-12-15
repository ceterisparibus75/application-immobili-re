import ExcelJS from "exceljs";
import { prisma } from "@/lib/prisma";
import { rentInForce, rentRevisionsInForceSelect } from "@/lib/rent-in-force";
import type { ReportOptions, ReportResult } from "../types";
import { INVOICE_REVENUE_SELECT, invoiceRevenueAmount, invoiceRevenueWhere, type RevenuePeriod } from "@/lib/invoice-revenue-scope";
import { getLeaseOverlapWhere, getOccupyingLeaseWhere, lotOccupancyAt, occupancyLeaseSelect } from "../lease-scope";
const FREQ_PERIODS: Record<string, number> = {
  MENSUEL: 12, TRIMESTRIEL: 4, SEMESTRIEL: 2, ANNUEL: 1,
};

export async function generateRentabiliteLot(opts: ReportOptions): Promise<ReportResult> {
  const { societyId, buildingId } = opts;
  const year = opts.year ?? new Date().getFullYear();
  const from = new Date(year, 0, 1);
  const to = new Date(year, 11, 31, 23, 59, 59);
  const period: RevenuePeriod = { from, to };
  // Date de référence de l'occupation, du loyer et du statut : fin de l'exercice, ou
  // aujourd'hui pour l'exercice en cours. Indiquée dans les en-têtes du classeur.
  const now = new Date();
  const refDate = new Date(Math.min(to.getTime(), now.getTime()));
  const refIsToday = refDate.getTime() === now.getTime();
  const fmtDate = (d: Date) => d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });

  const lots = await prisma.lot.findMany({
    where: { building: { societyId }, ...(buildingId ? { buildingId } : {}) },
    include: {
      building: true,
      leases: {
        where: getLeaseOverlapWhere(from, to),
        include: {
          // Revenus de l'exercice : règle unique du périmètre revenu (src/lib/invoice-revenue-scope.ts),
          // avoirs émis compris (déduits), ni brouillon, ni annulée, ni quittance.
          invoices: {
            where: invoiceRevenueWhere({ societyId, period }),
            select: INVOICE_REVENUE_SELECT,
          },
        },
        orderBy: { startDate: "desc" },
      },
    },
    orderBy: [{ building: { name: "asc" } }, { number: "asc" }],
  });

  // Occupation et loyer à la date de référence, règle commune (A197 à A199) : contentieux
  // compris, lots secondaires reconnus (sans loyer : il reste sur le lot principal),
  // loyer en vigueur lu avec les révisions validées ET les avenants de loyer.
  const occupyingLeases = await prisma.lease.findMany({
    where: { societyId, ...getOccupyingLeaseWhere(refDate) },
    select: {
      ...occupancyLeaseSelect,
      leaseLots: { select: { lotId: true, lot: { select: { number: true } } } },
      lot: { select: { number: true } },
      currentRentHT: true,
      paymentFrequency: true,
      rentRevisions: rentRevisionsInForceSelect,
    },
    orderBy: { startDate: "desc" },
  });
  const occupancy = lotOccupancyAt(occupyingLeases, refDate);
  const lotNumber = new Map(lots.map((l) => [l.id, l.number] as const));

  const wb = new ExcelJS.Workbook();
  wb.creator = "MyGestia";
  wb.created = new Date();
  const ws = wb.addWorksheet("Rentabilité par lot");
  const hFill: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0C2340" } };
  const hFont: Partial<ExcelJS.Font> = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
  const tFill: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0F7FA" } };

  ws.mergeCells("A1:H1");
  const tc = ws.getCell("A1");
  tc.value = opts.society?.name
    ? `${opts.society.name} - Tableau de rentabilité par lot - ${year}`
    : `Tableau de rentabilité par lot - ${year}`;
  tc.font = { bold: true, size: 13, color: { argb: "FF0C2340" } };
  tc.alignment = { horizontal: "center" };
  ws.getRow(1).height = 28;

  const hdrs = [
    "Immeuble",
    "Lot",
    "Type",
    `Occupation au ${fmtDate(refDate)}`,
    `Loyer mensuel HC au ${fmtDate(refDate)}`,
    `Revenus nets ${year}`,
    "Valeur locative marché",
    `Statut du lot au ${fmtDate(now)}`,
  ];
  const cw = [25, 12, 18, 14, 18, 18, 22, 18];
  const hr = ws.addRow(hdrs);
  hr.eachCell((c) => { c.fill = hFill; c.font = hFont; c.alignment = { horizontal: "center", vertical: "middle" }; c.border = { bottom: { style: "thin", color: { argb: "FF0C2340" } } }; });
  ws.getRow(2).height = 22;
  hdrs.forEach((_, i) => { ws.getColumn(i + 1).width = cw[i]; });
  const EUR = '#,##0.00 "€"';

  // Loyer en vigueur à la date de référence : une révision validée en avance n'apparaît
  // qu'à sa date d'effet ; un bail résilié avant cette date ne compte plus (lot vacant).
  let totRev = 0;
  for (const lot of lots) {
    const occ = occupancy.get(lot.id);
    const lease = occ?.isPrimary ? occ.lease : undefined;
    // Revenus nets des avoirs émis, tous baux de l'exercice confondus.
    const rev = Math.round(
      lot.leases.reduce(
        (sum, leaseItem) => sum + leaseItem.invoices.reduce((s, inv) => s + invoiceRevenueAmount(inv, period), 0),
        0,
      ) * 100,
    ) / 100;
    totRev += rev;
    const monthlyRent = lease
      ? (rentInForce(lease, refDate) * (FREQ_PERIODS[lease.paymentFrequency] ?? 12)) / 12
      : 0;
    const occupied = Boolean(occ);
    const primaryLabel = occ && !occ.isPrimary
      ? (lotNumber.get(occ.primaryLotId)
        ?? (occ.lease.lotId === occ.primaryLotId ? occ.lease.lot?.number : occ.lease.leaseLots?.find((l) => l.lotId === occ.primaryLotId)?.lot?.number)
        ?? "principal")
      : null;
    let lotStatus = lot.status ? String(lot.status).replace(/_/g, " ") : "";
    // Même date de référence : le statut du lot doit dire la même chose que les baux.
    if (refIsToday && lot.status && (lot.status === "OCCUPE") !== occupied && (lot.status === "OCCUPE" || lot.status === "VACANT")) {
      lotStatus = `${lotStatus} (à vérifier : ${occupied ? "bail en cours" : "aucun bail en cours"})`;
    }
    const row = ws.addRow([
      lot.building.name,
      lot.number,
      lot.lotType,
      occupied ? (primaryLabel ? `Occupé (avec le lot ${primaryLabel})` : "Occupé") : "Vacant",
      monthlyRent,
      rev,
      lot.marketRentValue ?? null,
      lotStatus,
    ]);
    [5, 6, 7].forEach((ci) => { row.getCell(ci).numFmt = EUR; });
    row.getCell(4).font = { color: { argb: occupied ? "FF187B46" : "FFC8302E" } };
  }
  totRev = Math.round(totRev * 100) / 100;

  const tRow = ws.addRow(["TOTAL", "", "", "", "", totRev, null, ""]);
  tRow.eachCell((c, ci) => { c.fill = tFill; c.font = { bold: true }; if (ci === 6) c.numFmt = EUR; });

  ws.addRow([]);
  ws.addRow([
    `Occupation et loyer évalués au ${fmtDate(refDate)} (${refIsToday ? "date d'édition, exercice en cours" : "fin de l'exercice"}). ` +
      "Revenus nets : factures de loyer, de régularisation et de refacturation émises sur l'exercice, " +
      "avoirs émis déduits ; brouillons, factures annulées, quittances et dépôts de garantie exclus. " +
      "Bail sur plusieurs lots : loyer et revenus portés par le lot principal, lots secondaires « Occupé (avec le lot …) » sans loyer.",
  ]);

  if (lots.length > 0) {
    ws.addConditionalFormatting({
      ref: `D3:D${lots.length + 2}`,
      rules: [{
        type: "containsText",
        operator: "containsText",
        text: "Vacant",
        priority: 1,
        style: { fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FFFCE8E8" } } },
      }],
    });
  }

  const buf = Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer);
  return {
    buffer: buf,
    filename: `rentabilite-lots-${year}.xlsx`,
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
}
