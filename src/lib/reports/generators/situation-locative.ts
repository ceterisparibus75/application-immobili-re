/* eslint-disable @typescript-eslint/no-explicit-any */
import { prisma } from "@/lib/prisma";
import { rentInForce, rentRevisionsInForceSelect } from "@/lib/rent-in-force";
import { formatDate } from "@/lib/utils";
import type { PaymentFrequency } from "@/generated/prisma/client";
import type { ReportOptions, ReportResult, ColAlign } from "../types";
import { CW, CORAL, GREEN, CHART_COLORS } from "../constants";
import { initPdf, drawCoverPage, pdfCur, contentStartY, minY } from "../pdf-core";
import {
  drawSectionHeader,
  drawTableHeader,
  drawTableRow,
  drawTotalsRow,
  drawMoyennesRow,
  drawSubText,
  drawEmptyMessage,
} from "../pdf-helpers";

import { getOccupyingLeaseWhere, lotOccupancyAt, occupancyLeaseSelect } from "../lease-scope";

function periodsPerYear(freq: PaymentFrequency): number {
  switch (freq) {
    case "ANNUEL": return 1;
    case "SEMESTRIEL": return 2;
    case "TRIMESTRIEL": return 4;
    case "MENSUEL":
    default: return 12;
  }
}

// Colonnes du tableau principal (11 colonnes)
const HEADERS = ["Étage", "Lot", "Type", "m2", "Locataire", "Effet", "Loyer an. HT", "Évol.%", "Loyer/m2", "Valeur marché", "Prov. mens."];
const WIDTHS  = [28, 32, 45, 30, 90, 48, 60, 36, 42, 56, CW - 467];
const ALIGNS: ColAlign[] = ["left", "left", "left", "right", "left", "left", "right", "right", "right", "right", "right"];

export async function generateSituationLocative(opts: ReportOptions): Promise<ReportResult> {
  const { societyId, buildingId } = opts;
  const asOf = new Date();

  const buildings = await prisma.building.findMany({
    where: { societyId, ...(buildingId ? { id: buildingId } : {}) },
    include: { lots: { orderBy: { number: "asc" } } },
    orderBy: { name: "asc" },
  });

  // Baux qui occupent un lot à la date du rapport (règle commune, A197 à A199) :
  // contentieux compris, lots secondaires reconnus, loyer en vigueur lu avec les
  // révisions validées ET les avenants de loyer (à effet futur exclus).
  const leases = await prisma.lease.findMany({
    where: { societyId, ...getOccupyingLeaseWhere(asOf) },
    select: {
      ...occupancyLeaseSelect,
      leaseLots: { select: { lotId: true, lot: { select: { number: true } } } },
      lot: { select: { number: true } },
      tenant: true,
      currentRentHT: true,
      baseRentHT: true,
      paymentFrequency: true,
      rentRevisions: rentRevisionsInForceSelect,
      chargeProvisions: {
        where: {
          isActive: true,
          startDate: { lte: asOf },
          OR: [{ endDate: null }, { endDate: { gte: asOf } }],
        },
      },
    },
    orderBy: { startDate: "desc" },
  });
  const occupancy = lotOccupancyAt(leases, asOf);
  const lotNumber = new Map<string, string>();
  for (const b of buildings) for (const lot of b.lots) lotNumber.set(lot.id, lot.number);
  const primaryLotLabel = (lease: (typeof leases)[number], lotId: string) =>
    lotNumber.get(lotId) ??
    (lease.lotId === lotId ? lease.lot?.number : lease.leaseLots?.find((l) => l.lotId === lotId)?.lot?.number) ??
    "principal";

  const ctx = await initPdf("Situation locative", "État des lots et baux actifs", opts.society);

  drawCoverPage(ctx, "Situation Locative", "État des lots et baux actifs", [
    `Société : ${opts.society?.name ?? ""}`,
    `Date : ${new Date().toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}`,
    buildingId ? `Immeuble filtré` : `Tous les immeubles`,
  ]);

  let p = ctx.np();
  let y = contentStartY();

  if (buildings.length === 0) {
    drawEmptyMessage(p, ctx.reg, y, "Aucun immeuble trouvé pour cette société.");
    // Décision du 17/12/2026 : aucun immeuble = rapport vide. Un patrimoine sans
    // mouvement (immeubles, lots, baux) n'est jamais vide.
    return { buffer: await ctx.save(), filename: `situation-locative-${new Date().toISOString().slice(0, 10)}.pdf`, contentType: "application/pdf", isEmpty: true };
  }

  // Synthèse globale par immeuble
  for (const b of buildings) {
    if (y < 160) { p = ctx.np(); y = contentStartY(); }

    y = drawSectionHeader(p, ctx.serifBold, y, `${b.name} — ${b.lots.length} lot(s)`);
    y -= 4;

    let totalLoyer = 0;
    let totalSurface = 0;
    let totalProvMonthly = 0;
    let totalMarket = 0;
    let lotCount = 0;
    let rentLotCount = 0;
    let loyerM2Sum = 0;
    let loyerM2Count = 0;
    let evolSum = 0;
    let evolCount = 0;

    // Pré-calcul occupation/loyer pour le sous-texte. Le loyer du bail n'est compté
    // que sur son lot principal à la date du rapport (jamais deux fois, A197).
    const occLots = b.lots.filter((lot) => occupancy.has(lot.id));
    for (const lot of occLots) {
      const occ = occupancy.get(lot.id)!;
      if (!occ.isPrimary) continue;
      // Loyer en vigueur à la date du rapport (révision validée ou avenant à effet futur exclu).
      totalLoyer += rentInForce(occ.lease, asOf) * periodsPerYear(occ.lease.paymentFrequency);
    }
    y = drawSubText(p, ctx.reg, y, `Occupation : ${occLots.length}/${b.lots.length} | Loyers annuels HC : ${pdfCur(totalLoyer)}`);

    // Reset accumulateurs pour parcourir et afficher
    totalLoyer = 0;

    y = drawTableHeader(p, ctx.bold, y, HEADERS, WIDTHS, ALIGNS);

    for (const lot of b.lots) {
      if (y < minY()) {
        p = ctx.np();
        y = contentStartY();
        y = drawTableHeader(p, ctx.bold, y, HEADERS, WIDTHS, ALIGNS);
      }

      const occ = occupancy.get(lot.id);
      const lease = occ?.lease;
      // Lot secondaire : occupé par le bail, loyer porté par le lot principal.
      const bearsRent = Boolean(occ?.isPrimary);
      const tenantName = lease?.tenant
        ? lease.tenant.entityType === "PERSONNE_MORALE"
          ? (lease.tenant.companyName ?? "-")
          : `${lease.tenant.firstName ?? ""} ${lease.tenant.lastName ?? ""}`.trim() || "-"
        : "Vacant";

      const area = lot.area ?? 0;
      const freq = lease?.paymentFrequency ?? "MENSUEL";
      const periods = periodsPerYear(freq);
      const rentHT = lease && bearsRent ? rentInForce(lease, asOf) : 0;
      const loyerAnnuel = rentHT * periods;
      const loyerMensuel = bearsRent ? rentHT * periods / 12 : 0;
      const loyerM2 = area > 0 && bearsRent ? loyerMensuel / area : 0;
      const provMonthly = bearsRent ? (lease?.chargeProvisions?.reduce((s: number, cp: any) => s + cp.monthlyAmount, 0) ?? 0) : 0;
      const marketRent = lot.marketRentValue ?? 0;
      const baseRent = lease?.baseRentHT ?? 0;
      const evolPct = bearsRent && baseRent > 0
        ? ((rentHT / baseRent) - 1) * 100
        : null;

      totalLoyer += loyerAnnuel;
      totalSurface += area;
      totalProvMonthly += provMonthly;
      totalMarket += marketRent;
      lotCount++;
      if (bearsRent) {
        rentLotCount++;
      }
      if (loyerM2 > 0) { loyerM2Sum += loyerM2; loyerM2Count++; }
      if (evolPct !== null) { evolSum += evolPct; evolCount++; }

      const rentCell = !lease
        ? "-"
        : bearsRent
          ? pdfCur(loyerAnnuel)
          : `inclus lot ${primaryLotLabel(lease, occ!.primaryLotId)}`;

      y = drawTableRow(p, ctx.reg, y, [
        lot.floor ?? "-",
        lot.number,
        lot.lotType.replace(/_/g, " "),
        area > 0 ? area.toFixed(0) : "-",
        tenantName,
        lease?.startDate ? formatDate(new Date(lease.startDate)) : "-",
        rentCell,
        evolPct !== null ? evolPct.toFixed(1) + "%" : "-",
        loyerM2 > 0 ? pdfCur(loyerM2) : "-",
        marketRent > 0 ? pdfCur(marketRent) : "-",
        provMonthly > 0 ? pdfCur(provMonthly) : "-",
      ], WIDTHS, ALIGNS, { rowIndex: lotCount - 1 });
    }

    if (y < minY() + 24) { p = ctx.np(); y = contentStartY(); }
    y = drawTotalsRow(p, ctx.bold, y, [
      "TOTAUX", "", "",
      totalSurface > 0 ? totalSurface.toFixed(0) : "",
      "", "",
      pdfCur(totalLoyer),
      "",
      "",
      totalMarket > 0 ? pdfCur(totalMarket) : "",
      totalProvMonthly > 0 ? pdfCur(totalProvMonthly) : "",
    ], WIDTHS, ALIGNS);

    if (y < minY() + 24) { p = ctx.np(); y = contentStartY(); }
    y = drawMoyennesRow(p, ctx.bold, y, [
      "MOYENNES", "", "", "", "", "",
      rentLotCount > 0 ? pdfCur(totalLoyer / rentLotCount) : "",
      evolCount > 0 ? (evolSum / evolCount).toFixed(1) + "%" : "-",
      loyerM2Count > 0 ? pdfCur(loyerM2Sum / loyerM2Count) : "-",
      "",
      "",
    ], WIDTHS, ALIGNS);

    y -= 14;
  }

  // Compute aggregate metrics (silently used for the (silenced) markers below)
  void GREEN; void CORAL; void CHART_COLORS;

  return {
    buffer: await ctx.save(),
    filename: `situation-locative-${new Date().toISOString().slice(0, 10)}.pdf`,
    contentType: "application/pdf",
  };
}
