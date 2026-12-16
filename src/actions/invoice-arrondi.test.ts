/**
 * Arrondi au centime appliqué aux pièces créées (audit A287, 18/12/2026) :
 * appel de loyer proratisé, facture saisie, quittance.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({ storage: { from: vi.fn() } })) }));
vi.mock("@/lib/encryption", () => ({ encrypt: vi.fn((v: string) => v), decrypt: vi.fn((v: string) => v) }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { buildRentCallLines, computeLines } from "./invoice-shared";
import { computeProratedPeriodRent } from "@/lib/rent-period";
import { hasSubCentFraction, invoiceTotalsFromLines } from "@/lib/invoice-rounding";

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

/** Bail de 1 000 € HT par mois, TVA 20 %, entrée le 08/01/2027 : 24/31 j. en janvier. */
const lease = {
  id: "lease-1",
  tenantId: "tenant-1",
  startDate: d("2027-01-08"),
  entryDate: d("2027-01-08"),
  endDate: null,
  exitDate: null,
  status: "EN_COURS",
  currentRentHT: 1000,
  progressiveRent: null,
  rentFreeMonths: 0,
  rentSteps: [],
  rentRevisions: [],
  amendments: [],
  paymentFrequency: "MENSUEL",
  vatApplicable: true,
  vatRate: 20,
  chargeProvisions: [],
};

describe("A287 — montants persistés arrondis au centime", () => {
  it("appel de loyer proratisé : 774,19 € HT, 154,84 € de TVA, 929,03 € TTC (plus de 929,028 €)", async () => {
    const prorated = computeProratedPeriodRent({ periodStart: d("2027-01-01"), periodEnd: d("2027-01-31"), lease });
    const { lines, rentHT } = await buildRentCallLines({
      lease, prorated, periodStart: d("2027-01-01"), periodEnd: d("2027-01-31"), lotLabel: "Lot 1", periodLabel: "janvier 2027",
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ totalHT: 774.19, totalVAT: 154.84, totalTTC: 929.03, unitPrice: 774.19 });
    expect(rentHT).toBe(774.19);
    expect(invoiceTotalsFromLines(lines)).toEqual({ totalHT: 774.19, totalVAT: 154.84, totalTTC: 929.03 });
  });

  it("cinq appels identiques : 4 645,15 € TTC au total, comme cinq règlements de 929,03 €", async () => {
    const prorated = computeProratedPeriodRent({ periodStart: d("2027-01-01"), periodEnd: d("2027-01-31"), lease });
    const pieces = [];
    for (let i = 0; i < 5; i++) {
      const { lines } = await buildRentCallLines({
        lease, prorated, periodStart: d("2027-01-01"), periodEnd: d("2027-01-31"), lotLabel: "Lot 1", periodLabel: "janvier 2027",
      });
      pieces.push(invoiceTotalsFromLines(lines));
    }
    const aggregate = invoiceTotalsFromLines(pieces);
    expect(aggregate.totalTTC).toBe(4645.15);
    expect(aggregate).toEqual({ totalHT: 3870.95, totalVAT: 774.2, totalTTC: 4645.15 });
  });

  it("facture saisie : chaque ligne arrondie, totaux = somme des lignes", () => {
    const lines = computeLines([
      { label: "Prestation", quantity: 3, unitPrice: 33.333, vatRate: 20 },
      { label: "Remise", quantity: 1, unitPrice: -10.005, vatRate: 20 },
    ]);
    expect(lines.map((l) => [l.totalHT, l.totalVAT, l.totalTTC])).toEqual([[100, 20, 120], [-10.01, -2, -12.01]]);
    const totals = invoiceTotalsFromLines(lines);
    expect(totals).toEqual({ totalHT: 89.99, totalVAT: 18, totalTTC: 107.99 });
    for (const v of Object.values(totals)) expect(hasSubCentFraction(v)).toBe(false);
  });
});
