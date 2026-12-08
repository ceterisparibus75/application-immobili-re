import { describe, expect, it } from "vitest";
import { computeRevisionProposal, type RevisionLeaseInput } from "./rent-revision-proposal";
import { getLeaseListIndexationStatus } from "./revision-list-status";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

function lease(overrides: Partial<RevisionLeaseInput> = {}): RevisionLeaseInput {
  return {
    id: "lease-1",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    indexationRegime: null,
    indexType: "ILC",
    baseIndexValue: 100,
    baseIndexQuarter: "T1 2023",
    currentRentHT: 1000,
    baseRentHT: 1000,
    startDate: d(2023, 7, 1),
    revisionFrequency: 12,
    ...overrides,
  };
}

const ILC = [
  { quarter: 1, year: 2023, value: 100 },
  { quarter: 1, year: 2024, value: 104 },
];

const status = (l: RevisionLeaseInput, ctx: Partial<Parameters<typeof computeRevisionProposal>[1]> = {}, now = d(2024, 7, 15)) =>
  getLeaseListIndexationStatus(computeRevisionProposal(l, { now, indices: ILC, revisions: [], ...ctx }));

describe("getLeaseListIndexationStatus", () => {
  it("non indexé", () => {
    expect(status(lease({ indexType: null }))).toMatchObject({ key: "NOT_INDEXED", label: "Non indexé", variant: "none" });
  });

  it("échéance due et calculable : À préparer", () => {
    expect(status(lease())).toMatchObject({ key: "TO_PREPARE", label: "À préparer", variant: "pending", detail: "Échéance 01/07/2024" });
  });

  it("proposition en attente : En attente de validation", () => {
    const s = status(lease(), {
      revisions: [
        { id: "r1", status: "PROPOSEE", scheduledDate: d(2024, 7, 1), effectiveDate: d(2024, 7, 1), previousRentHT: 1000, newRentHT: 1040 },
      ],
    });
    expect(s).toMatchObject({ key: "AWAITING_VALIDATION", label: "En attente de validation", detail: "Effet au 01/07/2024" });
  });

  it("indice pas encore paru : Attente INSEE (et non « À faire »)", () => {
    const s = status(lease(), { indices: [ILC[0]] });
    expect(s).toMatchObject({ key: "WAITING_INSEE", label: "Attente INSEE", variant: "waiting" });
  });

  it("trimestre de référence manquant : Bloqué avec motif", () => {
    const s = status(lease({ baseIndexQuarter: null }));
    expect(s.key).toBe("BLOCKED");
    expect(s.label).toBe("Bloqué : trimestre de référence");
    expect(s.title).toContain("Trimestre de référence");
  });

  it("DPE F/G : Bloqué : DPE F/G", () => {
    const s = status(lease({ leaseType: "HABITATION", indexType: "IRL" }), {
      dpeClass: "G",
      indices: [
        { quarter: 1, year: 2023, value: 100 },
        { quarter: 1, year: 2024, value: 103 },
      ],
    });
    expect(s.label).toBe("Bloqué : DPE F/G");
  });

  it("taux fixe valide : jamais « À configurer », À jour hors échéance", () => {
    const s = status(
      lease({ indexType: "POURCENTAGE_FIXE", fixedAnnualIndexationRate: 2, baseIndexValue: null, baseIndexQuarter: null }),
      {},
      d(2024, 2, 1),
    );
    expect(s).toMatchObject({ key: "UP_TO_DATE", label: "À jour", detail: "Prochaine 01/07/2024", variant: "done" });
  });

  it("taux fixe à échéance : À préparer", () => {
    const s = status(lease({ indexType: "POURCENTAGE_FIXE", fixedAnnualIndexationRate: 2, baseIndexValue: null, baseIndexQuarter: null }));
    expect(s.key).toBe("TO_PREPARE");
  });

  it("taux fixe sans taux : Bloqué : taux manquant", () => {
    const s = status(lease({ indexType: "POURCENTAGE_FIXE", fixedAnnualIndexationRate: null }));
    expect(s.label).toBe("Bloqué : taux manquant");
  });

  it("indice identique à échéance : À préparer (sans variation)", () => {
    const s = status(lease(), { indices: [{ quarter: 1, year: 2023, value: 100 }, { quarter: 1, year: 2024, value: 100 }] });
    expect(s).toMatchObject({ key: "TO_PREPARE", detail: "Sans variation" });
  });
});
