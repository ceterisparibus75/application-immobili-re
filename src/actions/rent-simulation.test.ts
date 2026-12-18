import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserRole } from "@/generated/prisma/client";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";

const loaderMocks = vi.hoisted(() => ({
  loadLeaseRevisionProposal: vi.fn(),
  getIndicesForType: vi.fn(),
  computeProposalForLeaseRecord: vi.fn(),
}));
vi.mock("@/lib/rent-revision-loader", async (original) => ({
  renewalDatesOf: (await original<typeof import("@/lib/rent-revision-loader")>()).renewalDatesOf,
  ...loaderMocks,
}));

import { getLeaseRentSimulation } from "./rent-simulation";

const SOCIETY_ID = "society-1";
const LEASE_ID = "clh3x2z4k0001qh8g7z1y2v3t";
const NOW = new Date(2026, 11, 8, 10, 0);
const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day);

function lease(overrides: Record<string, unknown> = {}) {
  return {
    id: LEASE_ID,
    status: "EN_COURS",
    startDate: d(2023, 4, 1),
    entryDate: null,
    revisionDateBasis: "DATE_SIGNATURE",
    revisionCustomMonth: null,
    revisionCustomDay: null,
    indexType: "ILC",
    baseIndexQuarter: "T2 2023",
    fixedAnnualIndexationRate: null,
    currentRentHT: 2000,
    baseRentHT: 1800,
    tenantIsSme: false,
    lot: { building: { postalCode: "69003" } },
    ...overrides,
  };
}

function proposal(overrides: Record<string, unknown> = {}) {
  return {
    regime: "ECHELLE_MOBILE",
    frequencyMonths: 12,
    isDue: false,
    scheduledDate: null,
    nextScheduledDate: d(2027, 4, 1),
    pendingRevision: null,
    blockReason: null,
    ...overrides,
  };
}

/** Indices ILC au T2 : +3 %, +2 %, +4 % sur les trois dernières années. */
const ILC_T2 = [
  { quarter: 2, year: 2022, value: 100 },
  { quarter: 2, year: 2023, value: 103 },
  { quarter: 2, year: 2024, value: 105.06 },
  { quarter: 2, year: 2025, value: 109.2624 },
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  loaderMocks.loadLeaseRevisionProposal.mockReset();
  loaderMocks.getIndicesForType.mockReset();
  loaderMocks.getIndicesForType.mockResolvedValue(ILC_T2);
  loaderMocks.computeProposalForLeaseRecord.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("getLeaseRentSimulation", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID });
    expect(r.success).toBe(false);
    expect(loaderMocks.loadLeaseRevisionProposal).not.toHaveBeenCalled();
  });

  it("valide la saisie (années hors bornes, identifiant)", async () => {
    mockAuthSession(UserRole.LECTURE);
    expect((await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 12 })).error).toBe("9 ans maximum");
    expect((await getLeaseRentSimulation(SOCIETY_ID, { leaseId: "bad" })).success).toBe(false);
    expect(loaderMocks.loadLeaseRevisionProposal).not.toHaveBeenCalled();
  });

  it("bail introuvable (autre société) ou sans clause d'indexation", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValueOnce(null);
    expect((await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID })).error).toBe("Bail introuvable");
    expect(loaderMocks.loadLeaseRevisionProposal).toHaveBeenCalledWith(expect.anything(), SOCIETY_ID, LEASE_ID, { now: NOW });

    loaderMocks.loadLeaseRevisionProposal.mockResolvedValueOnce({ lease: lease({ indexType: null }), proposal: proposal() });
    expect((await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID })).error).toBe(
      "Ce bail n'a pas de clause d'indexation",
    );
  });

  it("hypothèse par défaut = moyenne des 3 dernières variations annuelles de l'indice", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValue({ lease: lease(), proposal: proposal() });

    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 3 });
    expect(r.success).toBe(true);
    expect(loaderMocks.getIndicesForType).toHaveBeenCalledWith(expect.anything(), "ILC");
    expect(r.data).toMatchObject({
      regime: "ECHELLE_MOBILE",
      indexType: "ILC",
      isCommercial: true,
      startRentHT: 2000,
      lastFixationRentHT: 1800,
      frequencyMonths: 12,
      years: 3,
      defaultVariationPct: 3,
      defaultVariationSource: "INDEX_AVERAGE",
      annualVariationPct: 3,
      frozen: false,
    });
    // Échéances 01/04/2027, 2028 et 2029 dans l'horizon de 3 ans.
    expect(r.data?.result.steps).toHaveLength(3);
    expect(r.data?.result.steps[0].date).toEqual(d(2027, 4, 1));
    expect(r.data?.result.finalRentHT).toBeGreaterThan(2000);
  });

  it("hypothèse saisie prioritaire ; sans historique d'indice : repli à 2 %", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValue({ lease: lease(), proposal: proposal() });
    loaderMocks.getIndicesForType.mockResolvedValue([]);

    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, annualVariationPct: 1.5 });
    expect(r.data).toMatchObject({ defaultVariationPct: 2, defaultVariationSource: "FALLBACK", annualVariationPct: 1.5 });
  });

  it("taux fixe : hypothèse = taux du bail, sans lecture d'indice", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValue({
      lease: lease({ indexType: "POURCENTAGE_FIXE", baseIndexQuarter: null, fixedAnnualIndexationRate: 2.5 }),
      proposal: proposal({ regime: "CONTRACTUEL" }),
    });

    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 1 });
    expect(loaderMocks.getIndicesForType).not.toHaveBeenCalled();
    expect(r.data).toMatchObject({
      defaultVariationPct: 2.5,
      defaultVariationSource: "FIXED_RATE",
      isCommercial: false,
    });
    expect(r.data?.result.steps[0]).toMatchObject({ rentBefore: 2000, rentAfter: 2050 });
  });

  it("part de la proposition en attente ; échéance due non préparée projetée à sa date contractuelle", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValueOnce({
      lease: lease(),
      proposal: proposal({ pendingRevision: { newRentHT: 2080 } }),
    });
    expect((await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID })).data?.startRentHT).toBe(2080);

    loaderMocks.loadLeaseRevisionProposal.mockResolvedValueOnce({
      lease: lease(),
      proposal: proposal({ isDue: true, scheduledDate: d(2026, 4, 1), nextScheduledDate: null }),
    });
    const due = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 1 });
    expect(due.data?.startRentHT).toBe(2000);
    expect(due.data?.result.steps[0].date).toEqual(d(2026, 4, 1));
    expect(due.data?.result.steps[0].overdue).toBe(true);
    expect(due.data?.result.steps[1].date).toEqual(d(2027, 4, 1)); // calendrier non décalé
  });

  it("A193 — au 16/12/2026, échéance du 01/01/2027 dans la fenêtre de 30 jours : 3 hausses sur 3 ans (1 092,73 €, et non 1 125,51 €)", async () => {
    vi.setSystemTime(new Date(2026, 11, 16, 10, 0));
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValue({
      lease: lease({ startDate: d(2026, 1, 1), currentRentHT: 1000, indexType: "POURCENTAGE_FIXE", baseIndexQuarter: null, fixedAnnualIndexationRate: 3 }),
      proposal: proposal({ regime: "CONTRACTUEL", isDue: true, scheduledDate: d(2027, 1, 1), nextScheduledDate: d(2027, 1, 1), coveredScheduleCount: 1 }),
    });
    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 3 });
    expect(r.data?.result.steps.map((s) => s.date)).toEqual([d(2027, 1, 1), d(2028, 1, 1), d(2029, 1, 1)]);
    expect(r.data?.result.finalRentHT).toBe(1092.73);
  });

  it("A194 — taux fixe de 3 % tous les 24 mois : 1 030 € comme le moteur de révision (et non 1 060,90 €)", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValue({
      lease: lease({ startDate: d(2025, 4, 1), currentRentHT: 1000, indexType: "POURCENTAGE_FIXE", baseIndexQuarter: null, fixedAnnualIndexationRate: 3 }),
      proposal: proposal({ regime: "CONTRACTUEL", frequencyMonths: 24, nextScheduledDate: d(2027, 4, 1) }),
    });
    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 2 });
    expect(r.data?.result.steps[0]).toMatchObject({ date: d(2027, 4, 1), rentBefore: 1000, rentAfter: 1030 });
  });

  it("A194 — mode du bail « par année écoulée » transmis au simulateur (1 060,90 €)", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValue({
      lease: lease({ startDate: d(2025, 4, 1), currentRentHT: 1000, indexType: "POURCENTAGE_FIXE", baseIndexQuarter: null, fixedAnnualIndexationRate: 3, fixedRateMode: "PAR_AN" }),
      proposal: proposal({ regime: "CONTRACTUEL", frequencyMonths: 24, nextScheduledDate: d(2027, 4, 1) }),
    });
    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 2 });
    expect(r.data?.result.steps[0]).toMatchObject({ rentBefore: 1000, rentAfter: 1060.9 });
  });

  it("A195 — bail signé un 29 février : l'échéance 2028 reste au 29 février", async () => {
    vi.setSystemTime(new Date(2026, 11, 16, 10, 0));
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValue({
      lease: lease({ startDate: d(2024, 2, 29) }),
      proposal: proposal({ nextScheduledDate: d(2027, 2, 28) }),
    });
    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 3 });
    expect(r.data?.result.steps.map((s) => s.date)).toEqual([d(2027, 2, 28), d(2028, 2, 29), d(2029, 2, 28)]);
  });

  it("A196 — bail résilié (motif LEASE_INACTIVE) : aucune simulation", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValue({
      lease: lease({ status: "RESILIE" }),
      proposal: proposal({ blockReason: { code: "LEASE_INACTIVE", message: "Le bail n'est pas en cours" } }),
    });
    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID });
    expect(r.success).toBe(false);
    expect(r.error).toBe("Bail inactif : aucune simulation d'indexation.");
    expect(r.data).toBeUndefined();
  });

  it("A350 — proposition périmée (RENT_CHANGED) : ni loyer de départ ni calendrier, recalcul sans elle et signalée", async () => {
    mockAuthSession(UserRole.LECTURE);
    const stale = { id: "R", status: "PROPOSEE", previousRentHT: 1800, newRentHT: 1850, scheduledDate: d(2026, 4, 1), effectiveDate: d(2026, 4, 1) };
    const validated = { id: "V", status: "VALIDEE", previousRentHT: 1700, newRentHT: 1800, scheduledDate: d(2025, 4, 1), effectiveDate: d(2025, 4, 1) };
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValueOnce({
      lease: lease({ rentRevisions: [stale, validated] }),
      proposal: proposal({ pendingRevision: { newRentHT: 1850 }, blockReason: { code: "RENT_CHANGED", message: "" }, nextScheduledDate: d(2027, 4, 1) }),
    });
    // Proposition recalculée sans la proposition périmée : l'échéance 2026 redevient due.
    loaderMocks.computeProposalForLeaseRecord.mockResolvedValueOnce(
      proposal({ isDue: true, scheduledDate: d(2026, 4, 1), nextScheduledDate: d(2026, 4, 1), coveredScheduleCount: 1 }),
    );
    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 1 });
    expect(r.success).toBe(true);
    expect(r.data?.staleProposal).toBe(true);
    expect(r.data?.startRentHT).toBe(2000); // loyer en vigueur, et non 1 850 € de la proposition périmée
    expect(r.data?.result.steps[0].date).toEqual(d(2026, 4, 1));
    const [, recomputed] = loaderMocks.computeProposalForLeaseRecord.mock.calls[0]!;
    expect(recomputed.rentRevisions).toEqual([validated]);
  });

  it("A350 — proposition en attente à jour (PENDING_EXISTS) : reprise, non signalée", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValueOnce({
      lease: lease(),
      proposal: proposal({ pendingRevision: { newRentHT: 2080 }, blockReason: { code: "PENDING_EXISTS", message: "" } }),
    });
    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID });
    expect(r.data?.startRentHT).toBe(2080);
    expect(r.data?.staleProposal).toBe(false);
    expect(loaderMocks.computeProposalForLeaseRecord).not.toHaveBeenCalled();
  });

  it("gel DPE : loyer figé sur toute la simulation", async () => {
    mockAuthSession(UserRole.LECTURE);
    loaderMocks.loadLeaseRevisionProposal.mockResolvedValue({
      lease: lease(),
      proposal: proposal({ regime: "LOI_1989", blockReason: { code: "DPE_FREEZE", message: "Gel" } }),
    });
    const r = await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID, years: 2 });
    expect(r.data?.frozen).toBe(true);
    expect(r.data?.result.finalRentHT).toBe(2000);
  });

  it("erreur inattendue → message générique", async () => {
    mockAuthSession(UserRole.LECTURE);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    loaderMocks.loadLeaseRevisionProposal.mockRejectedValue(new Error("DB"));
    expect((await getLeaseRentSimulation(SOCIETY_ID, { leaseId: LEASE_ID })).error).toBe("Erreur lors de la simulation");
  });
});
