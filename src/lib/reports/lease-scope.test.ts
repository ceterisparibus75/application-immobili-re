import { describe, expect, it } from "vitest";

import { getLeaseOverlapWhere, getOccupyingLeaseWhere, isLeaseOccupyingAt, lotOccupancyAt, lotOccupancyPredicate, lotOccupancyRelationsSelect } from "./lease-scope";

describe("lease-scope", () => {
  it("définit le périmètre d'un bail qui chevauche un exercice financier", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    const to = new Date("2026-12-31T23:59:59.000Z");

    // Le filtre OR couvre 4 cas :
    //   1. endDate dans la période, pas encore sorti
    //   2. endDate dans la période, sorti pendant la période
    //   3. statut actif (tacite reconduction), pas encore sorti
    //   4. statut actif (tacite reconduction), sorti pendant la période
    expect(getLeaseOverlapWhere(from, to)).toEqual({
      deletedAt: null,
      status: { in: ["EN_COURS", "RENOUVELE", "RESILIE", "CONTENTIEUX"] },
      startDate: { lte: to },
      OR: [
        { endDate: { gte: from }, exitDate: null },
        { endDate: { gte: from }, exitDate: { gte: from } },
        { status: { in: ["EN_COURS", "RENOUVELE", "CONTENTIEUX"] }, exitDate: null },
        { status: { in: ["EN_COURS", "RENOUVELE", "CONTENTIEUX"] }, exitDate: { gte: from } },
      ],
    });
  });

  // Évaluateur minimal du filtre Prisma (opérateurs utilisés par getOccupyingLeaseWhere).
  function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, cond]) => {
      if (key === "AND") return (cond as Record<string, unknown>[]).every((w) => matches(row, w));
      if (key === "OR") return (cond as Record<string, unknown>[]).some((w) => matches(row, w));
      const value = row[key] as Date | string | null | undefined;
      if (cond === null) return value == null;
      if (typeof cond === "object" && !(cond instanceof Date)) {
        const c = cond as { in?: string[]; lte?: Date; gte?: Date };
        if (c.in && !c.in.includes(value as string)) return false;
        if (c.lte && (value == null || new Date(value).getTime() > c.lte.getTime())) return false;
        if (c.gte && (value == null || new Date(value).getTime() < c.gte.getTime())) return false;
        return true;
      }
      return value === cond;
    });
  }

  it("A198 — le filtre en requête et isLeaseOccupyingAt donnent la même réponse (contentieux compris)", () => {
    const asOf = new Date("2026-12-16T10:00:00.000Z");
    const d = (s: string) => new Date(s);
    const cases = [
      { status: "EN_COURS", startDate: d("2024-01-01"), endDate: d("2033-01-01"), exitDate: null, deletedAt: null },
      { status: "EN_COURS", startDate: d("2027-01-01"), endDate: d("2036-01-01"), exitDate: null, deletedAt: null },
      { status: "RENOUVELE", startDate: d("2015-01-01"), endDate: d("2024-01-01"), exitDate: null, deletedAt: null },
      { status: "CONTENTIEUX", startDate: d("2020-01-01"), endDate: d("2023-01-01"), exitDate: null, deletedAt: null },
      { status: "CONTENTIEUX", startDate: d("2020-01-01"), endDate: d("2029-01-01"), exitDate: d("2026-11-30"), deletedAt: null },
      { status: "CONTENTIEUX", startDate: d("2020-01-01"), endDate: d("2029-01-01"), exitDate: d("2027-01-31"), deletedAt: null },
      { status: "RESILIE", startDate: d("2020-01-01"), endDate: d("2027-06-30"), exitDate: null, deletedAt: null },
      { status: "RESILIE", startDate: d("2020-01-01"), endDate: d("2029-01-01"), exitDate: d("2026-12-01"), deletedAt: null },
      { status: "RESILIE", startDate: d("2020-01-01"), endDate: d("2029-01-01"), exitDate: d("2026-12-31"), deletedAt: null },
      { status: "EN_NEGOCIATION", startDate: d("2026-01-01"), endDate: d("2035-01-01"), exitDate: null, deletedAt: null },
      { status: "EN_COURS", startDate: d("2024-01-01"), endDate: d("2033-01-01"), exitDate: null, deletedAt: d("2026-10-01") },
    ];
    const where = getOccupyingLeaseWhere(asOf) as Record<string, unknown>;
    for (const lease of cases) {
      expect(matches(lease, where), JSON.stringify(lease)).toBe(isLeaseOccupyingAt(lease, asOf));
    }
    expect(isLeaseOccupyingAt(cases[3]!, asOf)).toBe(true);
  });

  it("A197 — un bail sur deux lots occupe ses deux lots, le loyer reste sur le lot principal", () => {
    const asOf = new Date("2026-12-16T10:00:00.000Z");
    const lease = {
      id: "l1",
      lotId: "A1",
      status: "EN_COURS",
      startDate: new Date("2024-01-01"),
      endDate: new Date("2033-01-01"),
      leaseLots: [{ lotId: "A1" }, { lotId: "A2" }],
      amendments: [],
    };
    const occ = lotOccupancyAt([lease], asOf);
    expect([...occ.keys()].sort()).toEqual(["A1", "A2"]);
    expect(occ.get("A1")!.isPrimary).toBe(true);
    expect(occ.get("A2")!.isPrimary).toBe(false);
    expect(occ.get("A2")!.primaryLotId).toBe("A1");
  });

  it("A197 — lot principal changé par avenant après la date du rapport : l'ancien lot principal porte le loyer", () => {
    const lease = {
      id: "l1",
      lotId: "A2",
      status: "EN_COURS",
      startDate: new Date("2024-01-01"),
      endDate: new Date("2033-01-01"),
      leaseLots: [{ lotId: "A1" }, { lotId: "A2" }],
      amendments: [
        { effectiveDate: new Date("2027-01-01"), amendmentType: "AVENANT_LOT", otherChanges: { newPrimaryLot: "A2", previousPrimaryLot: "A1" } },
      ],
    };
    const before = lotOccupancyAt([lease], new Date("2026-12-16"));
    expect(before.get("A1")!.isPrimary).toBe(true);
    expect(before.get("A2")!.isPrimary).toBe(false);
    const after = lotOccupancyAt([lease], new Date("2027-01-02"));
    expect(after.get("A2")!.isPrimary).toBe(true);
  });
});

describe("lotOccupancyPredicate — lots occupés à une date (A349)", () => {
  const asOf = new Date(2026, 11, 15);
  const lease = (id: string, lotId: string, startDate: Date, leaseLots: string[] = [lotId]) => ({
    id, lotId, status: "EN_COURS", startDate, endDate: null, exitDate: null, deletedAt: null,
    leaseLots: leaseLots.map((l) => ({ lotId: l })), amendments: [],
  });

  it("bail futur : lot non occupé malgré le statut OCCUPE ; bail en cours : lots principal et secondaire occupés", () => {
    const current = lease("b1", "lot-1", new Date(2020, 0, 1), ["lot-1", "lot-2"]);
    const lots = [
      { id: "lot-1", status: "OCCUPE", leases: [current], leaseLots: [{ lease: current }], _count: { leases: 1, leaseLots: 1 } },
      { id: "lot-2", status: "OCCUPE", leases: [], leaseLots: [{ lease: current }], _count: { leases: 0, leaseLots: 1 } },
      // Bail du 01/01/2027 : la requête ne le renvoie pas (non commencé), mais il est compté rattaché.
      { id: "lot-3", status: "OCCUPE", leases: [], leaseLots: [], _count: { leases: 1, leaseLots: 1 } },
      { id: "lot-4", status: "OCCUPE", leases: [], leaseLots: [], _count: { leases: 0, leaseLots: 0 } },
      { id: "lot-5", status: "VACANT", leases: [lease("b5", "lot-5", new Date(2027, 0, 1))], leaseLots: [], _count: { leases: 1, leaseLots: 1 } },
    ];
    const isOccupied = lotOccupancyPredicate(lots, asOf);
    expect(lots.map(isOccupied)).toEqual([true, true, false, true, false]);
  });

  it("relations à charger : baux qui occupent à la date (non supprimés, commencés)", () => {
    const select = lotOccupancyRelationsSelect(asOf);
    expect(select.leases.where).toMatchObject({ deletedAt: null, startDate: { lte: asOf } });
    expect(select.leaseLots.where.lease).toMatchObject({ deletedAt: null, startDate: { lte: asOf } });
  });
});
