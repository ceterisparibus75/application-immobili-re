import { describe, expect, it } from "vitest";
import {
  checkLeaseRevisionIntegrity,
  mergeIntegrityIntoCheckError,
  parseRevisionCheckError,
  type IntegrityRevision,
  type LeaseIntegrityInput,
} from "./rent-revision-integrity";

const d = (y: number, m: number, day = 1) => new Date(y, m - 1, day);

const indices = [
  { quarter: 2, year: 2022, value: 135.84 },
  { quarter: 2, year: 2023, value: 140.59 },
  { quarter: 2, year: 2024, value: 145.17 },
  { quarter: 2, year: 2025, value: 146.68 },
];

function rev(overrides: Partial<IntegrityRevision> = {}): IntegrityRevision {
  return {
    status: "VALIDEE",
    effectiveDate: d(2023, 9),
    scheduledDate: d(2023, 9),
    previousRentHT: 1000,
    newRentHT: 1034.97,
    newIndexValue: 140.59,
    formula: "1000.00 × (140.59 [T2 2023] / 135.84) = 1034.97",
    ...overrides,
  };
}

function input(overrides: Partial<LeaseIntegrityInput> = {}): LeaseIntegrityInput {
  return {
    currentRentHT: 1034.97,
    indexType: "IRL",
    baseIndexValue: 140.59,
    baseIndexQuarter: "T2 2023",
    initialIndexValue: 135.84,
    initialIndexQuarter: "T2 2022",
    revisionFrequency: 12,
    revisions: [rev()],
    amendments: [],
    indices,
    ...overrides,
  };
}

describe("checkLeaseRevisionIntegrity", () => {
  it("ne signale rien sur un bail cohérent", () => {
    expect(checkLeaseRevisionIntegrity(input())).toEqual([]);
  });

  it("ignore un bail sans indexation", () => {
    expect(checkLeaseRevisionIntegrity(input({ indexType: null }))).toEqual([]);
  });

  it("signale l'indice de base absent ou différent de l'INSEE", () => {
    expect(checkLeaseRevisionIntegrity(input({ baseIndexQuarter: null })).map((i) => i.code)).toContain("BASE_INDEX_MISSING");
    const issues = checkLeaseRevisionIntegrity(input({ baseIndexValue: 141, revisions: [rev({ newIndexValue: 141 })] }));
    expect(issues.map((i) => i.code)).toEqual(["BASE_INDEX_MISMATCH"]);
  });

  it("contrôle l'indice initial figé", () => {
    const issues = checkLeaseRevisionIntegrity(input({ initialIndexValue: 130 }));
    expect(issues.map((i) => i.code)).toEqual(["INITIAL_INDEX_MISMATCH"]);
  });

  it("intègre les avenants de loyer : pas de faux « loyer incohérent »", () => {
    const issues = checkLeaseRevisionIntegrity(
      input({
        currentRentHT: 1200,
        amendments: [
          { amendmentNumber: 1, amendmentType: "AVENANT_LOYER", effectiveDate: d(2024, 3), previousRentHT: 1034.97, newRentHT: 1200 },
        ],
      }),
    );
    expect(issues).toEqual([]);
  });

  it("signale une révision qui ne part pas du loyer de l'avenant précédent", () => {
    const issues = checkLeaseRevisionIntegrity(
      input({
        currentRentHT: 1238.9,
        baseIndexValue: 145.17,
        baseIndexQuarter: "T2 2024",
        revisions: [
          rev(),
          rev({
            effectiveDate: d(2024, 9),
            scheduledDate: d(2024, 9),
            previousRentHT: 1034.97,
            newRentHT: 1238.9,
            newIndexValue: 145.17,
            formula: "[T2 2024]",
          }),
        ],
        amendments: [
          { amendmentNumber: 2, amendmentType: "AVENANT_LOYER", effectiveDate: d(2024, 3), previousRentHT: 1034.97, newRentHT: 1200 },
        ],
      }),
    );
    expect(issues.map((i) => i.code)).toEqual(["CHAIN_BROKEN"]);
    expect(issues[0].message).toContain("Avenant n° 2");
  });

  it("signale le loyer actuel différent du dernier avenant", () => {
    const issues = checkLeaseRevisionIntegrity(
      input({
        currentRentHT: 1100,
        amendments: [{ amendmentType: "RENOUVELLEMENT", effectiveDate: d(2024, 3), previousRentHT: 1034.97, newRentHT: 1200 }],
      }),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("RENT_MISMATCH");
    expect(issues[0].message).toContain("dernier avenant");
  });

  it("accepte un écart de loyer expliqué par un palier postérieur", () => {
    const issues = checkLeaseRevisionIntegrity(
      input({ currentRentHT: 1100, rentSteps: [{ startDate: d(2024, 1), rentHT: 1100 }] }),
    );
    expect(issues).toEqual([]);
  });

  it("n'exige pas l'indice de la dernière révision si un avenant a suivi", () => {
    const issues = checkLeaseRevisionIntegrity(
      input({
        currentRentHT: 1200,
        baseIndexValue: 145.17,
        baseIndexQuarter: "T2 2024",
        amendments: [{ amendmentType: "RENOUVELLEMENT", effectiveDate: d(2024, 10), previousRentHT: 1034.97, newRentHT: 1200 }],
      }),
    );
    expect(issues).toEqual([]);
  });

  it("lit tout l'historique (plus de limite à 30 révisions)", () => {
    const revisions: IntegrityRevision[] = [];
    let rent = 500;
    for (let i = 0; i < 40; i++) {
      const next = rent + 1;
      revisions.push(
        rev({
          effectiveDate: d(1985 + i, 9),
          scheduledDate: d(1985 + i, 9),
          previousRentHT: i === 0 ? 400 : rent,
          newRentHT: next,
          formula: null,
          newIndexValue: 140.59,
        }),
      );
      rent = next;
    }
    // Rupture sur la 6e révision : hors des 30 plus récentes lues auparavant.
    revisions[5].previousRentHT = 1;
    const issues = checkLeaseRevisionIntegrity(input({ currentRentHT: rent, revisions }));
    expect(issues.filter((i) => i.code === "CHAIN_BROKEN")).toHaveLength(1);
  });

  it("détecte deux révisions validées pour la même échéance", () => {
    const issues = checkLeaseRevisionIntegrity(
      input({
        currentRentHT: 1034.97,
        revisions: [
          rev({ previousRentHT: 1000, newRentHT: 1000, effectiveDate: d(2023, 9), validatedAt: d(2023, 9, 2) }),
          rev({ previousRentHT: 1000, effectiveDate: d(2023, 9), validatedAt: d(2023, 9, 3) }),
        ],
      }),
    );
    expect(issues.map((i) => i.code)).toEqual(["DUPLICATE_REVISION"]);
  });

  it("utilise la date de parution constatée pour l'indice", () => {
    const released = indices.map((i) => (i.year === 2023 ? { ...i, releasedAt: d(2023, 10, 15) } : i));
    const issues = checkLeaseRevisionIntegrity(input({ indices: released }));
    expect(issues.map((i) => i.code)).toEqual(["INDEX_NOT_PUBLISHED"]);
    // Champs structurés prioritaires sur la formule
    const ok = checkLeaseRevisionIntegrity(
      input({ revisions: [rev({ effectiveDate: d(2023, 11), referenceQuarter: 2, referenceYear: 2023, formula: null })], indices: released }),
    );
    expect(ok).toEqual([]);
  });

  it("taux fixe : seule la chaîne des loyers est contrôlée", () => {
    const issues = checkLeaseRevisionIntegrity(
      input({ indexType: "POURCENTAGE_FIXE", baseIndexValue: null, baseIndexQuarter: null, currentRentHT: 999, revisions: [rev({ newIndexValue: 102 })] }),
    );
    expect(issues.map((i) => i.code)).toEqual(["RENT_MISMATCH"]);
  });

  it("ignore les révisions non validées", () => {
    const issues = checkLeaseRevisionIntegrity(
      input({ revisions: [rev(), rev({ status: "REJETEE", effectiveDate: d(2024, 9), previousRentHT: 1, newRentHT: 2 })] }),
    );
    expect(issues).toEqual([]);
  });
});

describe("mémorisation dans lastRevisionCheckError", () => {
  it("ajoute, remplace et retire la ligne INTEGRITY sans toucher au motif de blocage", () => {
    const blocked = "INDEX_NOT_PUBLISHED: Indice IRL T3 2026 pas encore publié";
    const merged = mergeIntegrityIntoCheckError(blocked, [{ message: "Loyer actuel 1 ≠ 2" }, { message: "a ; b" }]);
    expect(merged).toBe(`${blocked}\nINTEGRITY: Loyer actuel 1 ≠ 2 ; a, b`);
    const parsed = parseRevisionCheckError(merged);
    expect(parsed).toEqual({
      checkError: blocked,
      checkErrorCode: "INDEX_NOT_PUBLISHED",
      integrityMessages: ["Loyer actuel 1 ≠ 2", "a, b"],
    });
    expect(mergeIntegrityIntoCheckError(merged, [{ message: "x" }])).toBe(`${blocked}\nINTEGRITY: x`);
    expect(mergeIntegrityIntoCheckError(merged, [])).toBe(blocked);
    expect(mergeIntegrityIntoCheckError(null, [])).toBeNull();
    expect(mergeIntegrityIntoCheckError("INTEGRITY: vieux", [])).toBeNull();
  });

  it("parse une valeur vide", () => {
    expect(parseRevisionCheckError(null)).toEqual({ checkError: null, checkErrorCode: null, integrityMessages: [] });
    expect(parseRevisionCheckError("ERROR: boom").checkErrorCode).toBe("ERROR");
  });
});
