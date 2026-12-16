import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { loadLeaseRevisionProposal } from "@/lib/rent-revision-loader";
import { getLeaseRentSimulation } from "./rent-simulation";

// A350 (audit du 15/12/2026) : moteur de révision et simulation réels, Prisma simulé.
// Loyer en vigueur 1 200 € ; proposition 1 000 € → 1 020 € préparée sur un ancien loyer.

const S = "clh3x2z4k0000qh8g7z1y2v3t";
const LEASE_ID = "clh3x2z4k0001qh8g7z1y2v3t";
const TODAY = new Date(2026, 11, 15);
const DATE = new Date(2027, 0, 1);

const baseLease = {
  id: LEASE_ID, status: "EN_COURS", leaseType: "COMMERCIAL_369", indexationRegime: "ECHELLE_MOBILE",
  indexType: "POURCENTAGE_FIXE", fixedAnnualIndexationRate: 2, revisionFrequency: 12, revisionDateBasis: "DATE_SIGNATURE",
  paymentFrequency: "MENSUEL", startDate: new Date(2026, 0, 1), currentRentHT: 1200, baseRentHT: 1000,
};
const staleRevision = { id: "R", status: "PROPOSEE", previousRentHT: 1000, newRentHT: 1020, scheduledDate: DATE, effectiveDate: DATE };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(TODAY);
  mockAuthSession("GESTIONNAIRE", S);
});
afterEach(() => vi.useRealTimers());

describe("simulation de loyer sur une proposition périmée (A350)", () => {
  it("le moteur déclare la proposition périmée ; la simulation l'ignore et part du loyer en vigueur", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({ ...baseLease, rentRevisions: [staleRevision] } as never);
    const loaded = await loadLeaseRevisionProposal(prismaMock as never, S, LEASE_ID, { now: TODAY });
    expect(loaded?.proposal.blockReason?.code).toBe("RENT_CHANGED");

    const sim = await getLeaseRentSimulation(S, { leaseId: LEASE_ID, years: 2 });
    expect(sim.success).toBe(true);
    expect(sim.data?.staleProposal).toBe(true);
    expect(sim.data?.startRentHT).toBe(1200); // et non 1 020 €
    expect(sim.data?.result.finalRentHT).toBe(1248.48); // et non 1 040,40 €

    // Témoin : même bail sans la proposition périmée → même résultat.
    prismaMock.lease.findFirst.mockResolvedValue({ ...baseLease, rentRevisions: [] } as never);
    const control = await getLeaseRentSimulation(S, { leaseId: LEASE_ID, years: 2 });
    expect(control.data?.staleProposal).toBe(false);
    expect(control.data?.result).toEqual(sim.data?.result);
  });
});
