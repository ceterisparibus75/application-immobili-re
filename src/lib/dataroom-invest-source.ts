import type { Prisma } from "@/generated/prisma/client";
import { ownerBornAmount } from "@/lib/charge-allocation";
import { annualAmount } from "@/lib/lease-periodicity";
import { getAccountingDateParts, parisMidnight, startOfNextAccountingDay } from "@/lib/accounting-dates";
import { rentInForce, rentRevisionsInForceSelect } from "@/lib/rent-in-force";
import { getOccupyingLeaseWhere, lotOccupancyAt, occupancyLeaseSelect } from "@/lib/reports/lease-scope";
import { outstandingFromLineInForce } from "@/lib/loan-outstanding";
import { isBankDocument, bankSelection } from "@/lib/bank-document";
import { suggestSection } from "@/lib/dataroom-preparation";
import { roundCents } from "@/lib/invoice-rounding";
import { summarySchema } from "./dataroom-invest";

const limit = 10000;
function check<T>(rows: T[], max = limit) {
  if (rows.length > max) throw RangeError("Périmètre trop volumineux. Réduisez la sélection.");
  return rows;
}
const sum = <T>(rows: T[], amount: (item: T) => number) =>
  roundCents(rows.reduce((t, v) => t + roundCents(amount(v)), 0));

export async function collectSummary(
  tx: Prisma.TransactionClient,
  societyId: string,
  ids: string[],
  bank: boolean,
  at: Date,
) {
  const end = startOfNextAccountingDay(at);
  const { year, month, day } = getAccountingDateParts(end);
  const from = parisMidnight(year, month, day - 365);
  const until = parisMidnight(year, month, day + 365);
  const period = { gte: from, lt: end };
  const scope = { buildingId: { in: ids } };
  const buildings = await tx.building.findMany({
    where: { societyId, id: { in: ids } },
    orderBy: { id: "asc" },
    select: { id: true, name: true, city: true },
  });
  if (!ids.length || ids.length !== buildings.length) throw RangeError("Périmètre invalide.");
  const lots = check(
    await tx.lot.findMany({
      where: { ...scope, building: { societyId } },
      take: limit + 1,
      select: { id: true, buildingId: true, area: true },
    }),
  );
  const leases = check(
    await tx.lease.findMany({
      where: { societyId, ...getOccupyingLeaseWhere(at), lot: { building: { societyId } } },
      orderBy: { id: "asc" },
      take: limit + 1,
      select: {
        ...occupancyLeaseSelect,
        paymentFrequency: true,
        currentRentHT: true,
        rentRevisions: rentRevisionsInForceSelect,
      },
    }),
  );
  const occupancy = lotOccupancyAt(leases, at);
  const charges = check(
    await tx.charge.findMany({
      where: { ...scope, societyId, date: period, category: { societyId } },
      take: limit + 1,
      select: {
        buildingId: true,
        amount: true,
        category: { select: { nature: true, recoverableRate: true } },
      },
    }),
  );
  const works = check(
    await tx.maintenance.findMany({
      where: {
        ...scope,
        building: { societyId },
        OR: [{ completedAt: period }, { completedAt: null, scheduledAt: { gte: end, lt: until } }],
      },
      take: limit + 1,
      select: { buildingId: true, completedAt: true, cost: true },
    }),
  );
  const diagnostics = check(
    await tx.diagnostic.findMany({
      where: { ...scope, building: { societyId }, performedAt: { lt: end } },
      take: limit + 1,
      select: { buildingId: true, expiresAt: true },
    }),
  );
  const calls = {
    societyId,
    invoiceType: "APPEL_LOYER",
    status: { notIn: ["ANNULEE", "BROUILLON"] },
    cancelledAt: null,
    lease: { societyId, lot: { ...scope, building: { societyId } } },
  } satisfies Prisma.InvoiceWhereInput;
  const billed = await tx.invoice.aggregate({
    where: { ...calls, issueDate: period },
    _sum: { totalTTC: true },
  });
  const receipts = await tx.payment.aggregate({
    where: { invoice: calls, paidAt: period },
    _sum: { amount: true },
  });
  let debt = null;
  if (bank) {
    const pool = {
      ...scope,
      societyId,
      status: "EN_COURS",
      startDate: { lte: at },
      loanType: { not: "COMPTE_COURANT" },
    } satisfies Prisma.LoanWhereInput;
    const loans = check(
      await tx.loan.findMany({
        where: pool,
        take: limit + 1,
        select: {
          amount: true,
          amortizationLines: {
            where: { dueDate: { lte: at } },
            orderBy: { period: "desc" },
            take: 1,
            select: { remainingBalance: true },
          },
        },
      }),
    );
    const service = await tx.loanAmortizationLine.aggregate({
      where: { loan: pool, dueDate: { gte: end, lt: until } },
      _sum: { totalPayment: true },
    });
    debt = {
      loans: loans.length,
      outstanding: sum(loans, (l) => outstandingFromLineInForce(l.amount, l.amortizationLines[0])),
      payments: roundCents(service._sum.totalPayment ?? 0),
    };
  }
  const expiry = new Map<number, { year: number; leases: number; rent: number }>();
  const assets = buildings.map((b) => {
    const units = lots.filter((l) => l.buildingId === b.id);
    const occupied = units.filter((l) => occupancy.has(l.id));
    const primary = occupied.flatMap((l) => {
      const o = occupancy.get(l.id);
      if (!o?.isPrimary) return [];
      const lease = o.lease;
      const rent = roundCents(annualAmount(rentInForce(lease, at), lease.paymentFrequency));
      const date = lease.exitDate ?? lease.endDate;
      const y = getAccountingDateParts(date).year;
      const x = expiry.get(y) ?? { year: y, leases: 0, rent: 0 };
      x.leases++;
      x.rent = roundCents(x.rent + rent);
      expiry.set(y, x);
      return [{ rent, date }];
    });
    const diags = diagnostics.filter((d) => d.buildingId === b.id);
    return {
      name: b.name,
      city: b.city,
      lots: units.length,
      occupied: occupied.length,
      area: sum(units, (u) => u.area),
      rent: sum(primary, (l) => l.rent),
      activeLeases: primary.length,
      expiring: primary.filter((l) => l.date >= at && l.date < until).length,
      ownerCosts: sum(
        charges.filter((c) => c.buildingId === b.id),
        (c) => ownerBornAmount(c.amount, c.category),
      ),
      completedWorks: sum(
        works.filter((w) => w.buildingId === b.id && w.completedAt),
        (w) => w.cost ?? 0,
      ),
      futureWorks: sum(
        works.filter((w) => w.buildingId === b.id && !w.completedAt),
        (w) => w.cost ?? 0,
      ),
      diagnostics: diags.length,
      expired: diags.filter((d) => d.expiresAt && d.expiresAt < at).length,
    };
  });
  return summarySchema.parse({
    at: at.toISOString(),
    from: from.toISOString(),
    buildings: assets,
    debt,
    invoiced: roundCents(billed._sum.totalTTC ?? 0),
    collected: roundCents(receipts._sum.amount ?? 0),
    expiry: [...expiry.values()].sort((a, b) => a.year - b.year),
  });
}

export async function suggestedFiles(
  tx: Prisma.TransactionClient,
  societyId: string,
  dataroomId: string,
  ids: string[],
) {
  const lot = { buildingId: { in: ids }, building: { societyId } };
  const rows = check(
    await tx.document.findMany({
      where: {
        societyId,
        deletedAt: null,
        versionOf: null,
        OR: [{ buildingId: { in: ids } }, { lot }, { lease: { societyId, deletedAt: null, lot } }],
        dataroomDocuments: { none: { dataroomId } },
      },
      select: { id: true, expiresAt: true, ...bankSelection },
      orderBy: { id: "asc" },
      take: limit + 1,
    }),
  );
  return rows
    .filter((d) => !isBankDocument(d))
    .map((d) => ({
      id: d.id,
      name: d.fileName,
      section: suggestSection(d).slice(0, 120),
      expired: !!d.expiresAt && d.expiresAt < new Date(),
    }));
}
