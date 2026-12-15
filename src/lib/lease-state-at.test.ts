import { describe, expect, it } from "vitest";
import {
  holdersForPeriod,
  leaseStateAt,
  lotChangesOf,
  lotIdsAt,
  lotSegmentsForPeriod,
  provisionAmountForDays,
  provisionInForceOn,
  provisionsForRange,
  splitAmountByHolders,
  tenantAt,
} from "@/lib/lease-state-at";
import { computeBuildingRegularization } from "@/actions/charge-shared";
import { buildRentCallLines } from "@/actions/invoice-shared";
import { computeProratedPeriodRent } from "@/lib/rent-period";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

// Transfert enregistré le 22/12/2026 avec effet au 01/03/2027 (A88).
const transferredLease = {
  tenantId: "cedant",
  tenantHistories: [
    { tenantId: "cedant", startDate: d(2024, 1, 1), endDate: d(2027, 3, 1) },
    { tenantId: "cessionnaire", startDate: d(2027, 3, 1), endDate: null },
  ],
};

describe("lease-state-at — titulaires", () => {
  it("retient le titulaire en vigueur à la date (fin d'historique exclue)", () => {
    expect(tenantAt(transferredLease, d(2027, 1, 15))).toBe("cedant");
    expect(tenantAt(transferredLease, d(2027, 2, 28))).toBe("cedant");
    expect(tenantAt(transferredLease, d(2027, 3, 1))).toBe("cessionnaire");
  });

  it("se replie sur le titulaire du bail sans historique", () => {
    expect(tenantAt({ tenantId: "t1", tenantHistories: [] }, d(2027, 1, 1))).toBe("t1");
  });

  it("découpe une période à cheval sur la date d'effet", () => {
    const lease = {
      tenantId: "cessionnaire",
      tenantHistories: [
        { tenantId: "cedant", startDate: d(2024, 1, 1), endDate: d(2027, 1, 16) },
        { tenantId: "cessionnaire", startDate: d(2027, 1, 16), endDate: null },
      ],
    };
    const segments = holdersForPeriod(lease, d(2027, 1, 1), d(2027, 1, 31));
    expect(segments.map((s) => [s.tenantId, s.days])).toEqual([["cedant", 15], ["cessionnaire", 16]]);
    expect(holdersForPeriod(lease, d(2027, 2, 1), d(2027, 2, 28))).toHaveLength(1);
  });

  it("répartit un solde au prorata des jours de titularité (somme exacte)", () => {
    const segments = holdersForPeriod(
      {
        tenantId: "b",
        tenantHistories: [
          { tenantId: "a", startDate: d(2025, 1, 1), endDate: d(2025, 4, 1) },
          { tenantId: "b", startDate: d(2025, 4, 1), endDate: null },
        ],
      },
      d(2025, 1, 1),
      d(2025, 12, 31),
    );
    const split = splitAmountByHolders(-300, segments);
    expect(split.map((s) => s.tenantId)).toEqual(["a", "b"]);
    expect(split[0]!.amount).toBeCloseTo(-300 * 90 / 365, 2);
    expect(split.reduce((s, x) => s + x.amount, 0)).toBeCloseTo(-300, 2);
  });
});

describe("lease-state-at — lots", () => {
  // Lot B ajouté par avenant à effet du 01/03/2027 (A90).
  const lease = {
    lotId: "A",
    leaseLots: [{ lotId: "A" }, { lotId: "B" }],
    lotAmendments: [{ effectiveDate: d(2027, 3, 1), otherChanges: { lotsAdded: ["B"] } }],
  };

  it("lit les clés serveur et les clés historiques de l'écran des lots", () => {
    expect(lotChangesOf({ lotAdded: "X", lotsRemoved: ["Y"] })).toEqual({ added: ["X"], removed: ["Y"] });
    expect(lotChangesOf(null)).toEqual({ added: [], removed: [] });
  });

  it("n'inclut un lot ajouté qu'à compter de sa date d'effet", () => {
    expect(lotIdsAt(lease, d(2025, 6, 1))).toEqual(["A"]);
    expect(lotIdsAt(lease, d(2027, 3, 1)).sort()).toEqual(["A", "B"]);
  });

  it("garde un lot retiré jusqu'à la veille de sa date d'effet", () => {
    const removed = {
      lotId: "A",
      leaseLots: [{ lotId: "A" }],
      lotAmendments: [{ effectiveDate: d(2025, 7, 1), otherChanges: { lotRemoved: "C" } }],
    };
    expect(lotIdsAt(removed, d(2025, 6, 30)).sort()).toEqual(["A", "C"]);
    expect(lotIdsAt(removed, d(2025, 7, 1))).toEqual(["A"]);
    expect(lotSegmentsForPeriod(removed, d(2025, 1, 1), d(2025, 12, 31)).map((s) => [s.lotIds.sort().join(","), s.days]))
      .toEqual([["A,C", 181], ["A", 184]]);
  });

  it("A90 — régularisation 2025 : un lot ajouté en mars 2027 n'est pas imputé (1 000 € et non 2 000 €)", () => {
    const buildingLots = [
      { id: "A", area: 50, commonShares: 250 },
      { id: "B", area: 50, commonShares: 250 },
      { id: "C", area: 50, commonShares: 250 },
      { id: "D", area: 50, commonShares: 250 },
    ];
    const periodStart = d(2025, 1, 1);
    const periodEnd = d(2025, 12, 31);
    const { results } = computeBuildingRegularization({
      periodStart,
      periodEnd,
      charges: [{
        amount: 4000,
        date: d(2025, 6, 30),
        periodStart,
        periodEnd,
        category: { name: "Entretien", nature: "RECUPERABLE", allocationMethod: "TANTIEMES" },
      }],
      buildingLots,
      leases: [{
        id: "lease-1",
        startDate: d(2024, 1, 1),
        status: "EN_COURS",
        lotIds: ["A", "B"],
        lotSegments: lotSegmentsForPeriod(lease, periodStart, periodEnd),
        calledProvisions: 0,
      }],
    });
    expect(results[0]!.totalCharges).toBe(1000);
  });
});

describe("lease-state-at — provisions", () => {
  const provision = { monthlyAmount: 120, vatRate: 0, label: "Provision sur charges", startDate: d(2027, 4, 1), endDate: null };

  it("une provision n'est pas en vigueur avant sa date d'effet", () => {
    expect(provisionInForceOn(provision, d(2027, 1, 1))).toBe(false);
    expect(provisionInForceOn(provision, d(2027, 4, 1))).toBe(true);
    expect(provisionsForRange([provision], d(2027, 1, 1), d(2027, 1, 31))).toEqual([]);
  });

  it("proratise une provision dont l'effet tombe en cours de période", () => {
    const mid = { ...provision, startDate: d(2027, 4, 16) };
    const [inRange] = provisionsForRange([mid], d(2027, 4, 1), d(2027, 4, 30));
    expect(inRange!.days).toBe(15);
    expect(provisionAmountForDays(120, 1, inRange!.days, 30)).toBe(60);
  });

  it("A93 — janvier 2027 : loyer 1 000 €, provision de 120 € applicable en avril → 1 000 € facturés", async () => {
    const lease = {
      id: "lease-1",
      paymentFrequency: "MENSUEL",
      vatApplicable: false,
      vatRate: 0,
      startDate: d(2024, 1, 1),
      currentRentHT: 1000,
      progressiveRent: null,
      rentFreeMonths: 0,
      rentRevisions: [],
      amendments: [],
      chargeProvisions: [provision],
    };
    const periodStart = d(2027, 1, 1);
    const periodEnd = d(2027, 1, 31);
    const prorated = computeProratedPeriodRent({ periodStart, periodEnd, lease });
    const { lines } = await buildRentCallLines({
      lease, prorated, periodStart, periodEnd, lotLabel: "Lot 1", periodLabel: "janvier 2027", revisionsFromLease: true,
    });
    expect(lines.reduce((s, l) => s + l.totalHT, 0)).toBe(1000);

    const april = computeProratedPeriodRent({ periodStart: d(2027, 4, 1), periodEnd: d(2027, 4, 30), lease });
    const aprilLines = await buildRentCallLines({
      lease, prorated: april, periodStart: d(2027, 4, 1), periodEnd: d(2027, 4, 30), lotLabel: "Lot 1", periodLabel: "avril 2027", revisionsFromLease: true,
    });
    expect(aprilLines.lines.reduce((s, l) => s + l.totalHT, 0)).toBe(1120);
  });
});

describe("leaseStateAt", () => {
  it("renvoie titulaire, lots, loyer et provisions en vigueur", () => {
    const state = leaseStateAt({
      ...transferredLease,
      lotId: "A",
      leaseLots: [{ lotId: "A" }, { lotId: "B" }],
      lotAmendments: [{ effectiveDate: d(2027, 3, 1), otherChanges: { lotsAdded: ["B"] } }],
      startDate: d(2024, 1, 1),
      currentRentHT: 1200,
      rentRevisions: [{ effectiveDate: d(2027, 1, 1), previousRentHT: 1000, newRentHT: 1200 }],
      chargeProvisions: [{ monthlyAmount: 120, vatRate: 0, label: "Provision", startDate: d(2027, 4, 1), endDate: null }],
    }, d(2026, 12, 15));
    expect(state).toEqual({ tenantId: "cedant", lotIds: ["A"], rentHT: 1000, provisions: [] });
  });
});
