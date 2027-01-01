/// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  afterMonths, annualRent, appendVersion, compareDivision, occupationAt, versionAt, type Scenario,
} from "./model";

const scope = { society: "soc-a", building: "atelier" };
function example(): Scenario {
  return {
    ...scope, start: "2027-01-01", grossArea: 120000, commonArea: 0, commonUse: "",
    value: 150000000, currentRent: 10200000, currentExpenses: 0, expenses: 0, works: 8000000,
    cells: [{ id: "A", area: 70000, equipment: "Quai 1" }, { id: "B", area: 50000, equipment: "" }],
    contracts: [
      { ref: "REF-A", cells: ["A"], annual: 7000000, vacancy: 0, free: 0 },
      { ref: "REF-B", cells: ["B"], annual: 5500000, vacancy: 6, free: 0 },
    ],
  };
}

describe("Division de gestion", () => {
  it("compare les douze premiers mois au maintien dans le cas de l’atelier", () => {
    const result = compareDivision(scope, example());
    expect(result).toMatchObject({
      available: 120000, keepNet: 10200000, stabilized: 12500000, collected: 9750000,
      net: 12500000, cash: 1750000, delta: -8450000,
      yieldKeep: 102000 / 1500000, yieldProject: 125000 / 1580000,
    });
    expect(result.lines[1].paidFrom).toBe("2027-07-01");
  });
  it("retire les parties communes de la surface privée et les charges des deux options", () => {
    const s = { ...example(), grossArea: 130000, commonArea: 10000, currentExpenses: 200000, expenses: 500000 };
    expect(compareDivision(scope, s)).toMatchObject({
      available: 120000, keepNet: 10000000, net: 12000000, cash: 1250000, delta: -8750000,
    });
  });
  it("compte une seule fois le loyer et la franchise d'un bail sur deux cellules", () => {
    const s = example();
    s.contracts = [{ ref: "Unique", cells: ["A", "B"], annual: 12000000, vacancy: 1, free: 2 }];
    const r = compareDivision(scope, s);
    expect(r.lines).toHaveLength(1);
    expect(r).toMatchObject({ stabilized: 12000000, collected: 9000000 });
    expect(r.lines[0]).toMatchObject({ occupiedFrom: "2027-02-01", paidFrom: "2027-04-01" });
  });
  it("ne verse jamais un loyer négatif au-delà de 12 mois de franchise et vacance", () => {
    const s = example();
    s.contracts[1].free = 10;
    expect(compareDivision(scope, s).collected).toBe(7000000);
  });
  it("prorata et surfaces au demi-centime arrondis par bail", () => {
    expect(annualRent(101, 50)).toBe(51);
    const s = example();
    s.contracts[1].annual = 101;
    expect(compareDivision(scope, s).lines[1].yearOne).toBe(51);
  });
  it("n’invente pas de rendement quand la valeur est inconnue", () => {
    expect(compareDivision(scope, { ...example(), value: 0 }))
      .toMatchObject({ yieldKeep: null, yieldProject: null });
  });
  it("respecte les fins de mois et l’année bissextile", () => {
    expect(afterMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(afterMonths("2028-01-31", 2)).toBe("2028-03-31");
    expect(afterMonths("2028-02-29", 12)).toBe("2029-02-28");
  });
  const invalid: [string, (s: Scenario) => void][] = [
    ["société étrangère", s => { s.society = "autre"; }],
    ["autre immeuble", s => { s.building = "autre"; }],
    ["date inexistante", s => { s.start = "2027-02-29"; }],
    ["surface attribuée deux fois", s => { s.cells[1].id = "A"; }],
    ["surface manquante", s => { s.cells[0].area--; }],
    ["surface dépassée", s => { s.cells[0].area++; }],
    ["surface vide", s => { s.cells[0].area = 0; }],
    ["surface commune supérieure au bâti", s => { s.commonArea = 130000; }],
    ["centimes fractionnaires", s => { s.currentRent = 0.1; }],
    ["travaux négatifs", s => { s.works = -1; }],
    ["dépassement numérique", s => { s.contracts[0].annual = Number.MAX_SAFE_INTEGER; }],
    ["référence dupliquée", s => { s.contracts[1].ref = " ref-a "; }],
    ["référence vide", s => { s.contracts[1].ref = " "; }],
    ["cellule dans deux baux", s => { s.contracts[0].cells.push("B"); }],
    ["cellule répétée dans le même bail", s => { s.contracts[0].cells.push("A"); }],
    ["cellule absente", s => { s.contracts[0].cells = ["C"]; }],
    ["bail sans cellule", s => { s.contracts[0].cells = []; }],
    ["cellule non qualifiée", s => { s.contracts.pop(); }],
    ["vacance négative", s => { s.contracts[0].vacancy = -1; }],
    ["franchise fractionnaire", s => { s.contracts[0].free = 1.5; }],
  ];
  it.each(invalid)("refuse %s", (_, change) => {
    const s = example();
    change(s);
    expect(() => compareDivision(scope, s)).toThrow();
  });
  it("conserve l’état avant et après avenant, puis réunion et nouvelle division", () => {
    const s = example();
    let log = appendVersion(scope, [], s);
    s.start = "2027-06-30";
    s.contracts[1].annual += 100000;
    log = appendVersion(scope, log, s);
    s.start = "2028-01-01";
    s.cells = [{ id: "AB", area: 120000, equipment: "Accès commun" }];
    s.contracts = [{ ref: "AB", cells: ["AB"], annual: 11500000, vacancy: 0, free: 0 }];
    log = appendVersion(scope, log, s);
    log = appendVersion(scope, log, { ...example(), start: "2029-01-01" });
    expect(log.map(v => v.action)).toEqual(["Division", "Avenant", "Réunion", "Division"]);
    expect(versionAt(scope, log, "2026-12-31")).toBeNull();
    expect(versionAt(scope, log, "2027-06-29")?.data.contracts[1].annual).toBe(5500000);
    expect(versionAt(scope, log, "2027-06-30")?.data.contracts[1].annual).toBe(5600000);
    expect(versionAt(scope, log, "2027-12-31")?.data.cells[0].equipment).toBe("Quai 1");
    expect(versionAt(scope, log, "2028-01-01")?.data.cells).toHaveLength(1);
  });
  it("refuse deux étapes au même jour ou datées dans le passé", () => {
    const log = appendVersion(scope, [], example());
    expect(() => appendVersion(scope, log, example())).toThrow();
    expect(() => appendVersion(scope, log, { ...example(), start: "2026-01-01" })).toThrow();
  });
  it("refuse une consultation ou un ajout sur le journal d’une autre société", () => {
    const log = appendVersion(scope, [], example());
    const other = { ...scope, society: "autre" };
    expect(() => versionAt(other, log, "2027-03-01")).toThrow();
    expect(() => appendVersion(other, log, { ...example(), ...other, start: "2028-01-01" })).toThrow();
  });
});


describe("Occupation effective dans les hypothèses", () => {
  it("restitue la vacance puis la franchise puis le loyer exigible", () => {
    const s = example();
    s.contracts[1].free = 2;
    const history = appendVersion(scope, [], s);
    expect(occupationAt(scope, history, "2026-12-31")).toBeNull();
    expect(occupationAt(scope, history, "2027-06-30")).toMatchObject({
      occupied: 70000, vacant: 50000, payingAnnual: 7000000,
    });
    expect(occupationAt(scope, history, "2027-07-01")).toMatchObject({
      occupied: 120000, vacant: 0, payingAnnual: 7000000,
    });
    expect(occupationAt(scope, history, "2027-09-01")?.payingAnnual).toBe(12500000);
  });

  it("substitue un seul contrat multi-lots aux deux contrats dès le jour de l’avenant", () => {
    const before = appendVersion(scope, [], example());
    const next = { ...example(), start: "2027-10-01" };
    next.contracts = [{ ref: "Groupe", cells: ["B", "A"], annual: 11500000, vacancy: 0, free: 0 }];
    const after = appendVersion(scope, before, next);
    expect(occupationAt(scope, after, "2027-09-30")?.payingAnnual).toBe(12500000);
    expect(occupationAt(scope, after, "2027-10-01")).toMatchObject({
      occupied: 120000, vacant: 0, payingAnnual: 11500000,
    });
  });
});
