import { describe, expect, it } from "vitest";
import {
  isOccupationRetentionExpired,
  lastOccupationEnd,
  tenantRetentionCutoff,
  tenantRetentionWhere,
} from "./tenant-retention";

const NOW = new Date("2026-12-15T03:00:00Z");
const CUTOFF = tenantRetentionCutoff(NOW);

describe("lastOccupationEnd", () => {
  it("retient la sortie effective la plus tardive, tous baux confondus", () => {
    expect(
      lastOccupationEnd([
        { status: "RESILIE", exitDate: new Date("2019-01-31") },
        { status: "RESILIE", exitDate: new Date("2026-03-01") },
      ]),
    ).toEqual(new Date("2026-03-01"));
  });

  it("renvoie null sans bail, avec un bail actif ou un bail résilié sans date de sortie", () => {
    expect(lastOccupationEnd([])).toBeNull();
    expect(lastOccupationEnd([{ status: "EN_COURS", exitDate: null }])).toBeNull();
    expect(lastOccupationEnd([{ status: "RENOUVELE", exitDate: new Date("2015-01-01") }])).toBeNull();
    expect(lastOccupationEnd([{ status: "RESILIE", exitDate: null }])).toBeNull();
    expect(
      lastOccupationEnd([
        { status: "RESILIE", exitDate: new Date("2015-01-01") },
        { status: "EN_COURS", exitDate: null },
      ]),
    ).toBeNull();
  });
});

describe("isOccupationRetentionExpired (scénario de l'audit A63)", () => {
  it("fin contractuelle 30/06/2020, sortie effective 01/03/2026, exécution le 15/12/2026 : non périmé", () => {
    expect(isOccupationRetentionExpired([{ status: "RESILIE", exitDate: new Date("2026-03-01") }], CUTOFF)).toBe(false);
  });

  it("sortie effective il y a plus de 5 ans : périmé", () => {
    expect(isOccupationRetentionExpired([{ status: "RESILIE", exitDate: new Date("2021-06-30") }], CUTOFF)).toBe(true);
  });

  it("un second bail sorti récemment exclut le locataire", () => {
    expect(
      isOccupationRetentionExpired(
        [
          { status: "RESILIE", exitDate: new Date("2018-06-30") },
          { status: "RESILIE", exitDate: new Date("2025-01-15") },
        ],
        CUTOFF,
      ),
    ).toBe(false);
  });
});

describe("tenantRetentionWhere", () => {
  it("n'utilise jamais la date de fin contractuelle", () => {
    expect(JSON.stringify(tenantRetentionWhere(CUTOFF))).not.toContain("endDate");
  });

  it("exclut factures non soldées, factures et paiements récents", () => {
    const where = tenantRetentionWhere(CUTOFF);
    expect(where.invoices.none.OR).toEqual(
      expect.arrayContaining([
        { status: { notIn: ["PAYE", "ANNULEE", "IRRECOUVRABLE"] } },
        { issueDate: { gte: CUTOFF } },
        { payments: { some: { OR: [{ paidAt: { gte: CUTOFF } }, { createdAt: { gte: CUTOFF } }] } } },
      ]),
    );
  });
});
