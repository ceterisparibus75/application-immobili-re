// @vitest-environment node
import { expect, it } from "vitest";
import { simuler } from "./index";
import { reperesFacture, revueAvantCloture } from "./revue";

it.each([
  ["2020-12-31", "2026-12-31"],
  ["2021-01-01", "2027-01-01"],
  ["2021-01-02", "2031-01-02"],
  ["2024-02-29", "2034-02-28"],
])("reprend le départ fiscal du %s", (date, attendu) => {
  expect(reperesFacture(date, date).fiscal).toBe(attendu);
});

it("retient le repère le plus tardif pour F22", () => {
  expect(reperesFacture("2022-06-15", "2022-12-31")).toEqual({
    fiscal: "2032-06-15", comptable: "2032-12-31", revue: "2032-12-31",
  });
});

for (const societe of ["A", "B"] as const) {
  for (const incident of ["classement", "preuveExpiree", "preuveAncienne", "archive", "version", "revoque"] as const) {
    it(`${societe} · reporte la clôture pour ${incident}`, async () => {
      const r = await simuler(societe, incident);
      expect(r.preuvePrete).toBe(false);
      expect(r.partage).toBe(false);
      expect(r.revue.reserves).toContain("Preuve à revoir");
      if (incident === "archive") expect(r.pieces.every(p => p.observation === null)).toBe(true);
      if (["classement", "preuveExpiree", "preuveAncienne"].includes(incident)) {
        expect(r.pieces.every(p => !p.motif)).toBe(true);
        expect(r.anomalies).toHaveLength(1);
      }
    });
  }

  it(`${societe} · distingue litige, recours et levée sans toucher F23`, async () => {
    const initial = await simuler(societe, "intact");
    for (const incident of ["litige", "recours", "levee"] as const) {
      const r = await simuler(societe, incident);
      expect(r.preuvePrete).toBe(true);
      expect(r.partage).toBe(false);
      expect(r.revue.dossiers[0].gel).toBe(incident !== "levee");
      expect(r.revue.dossiers[1]).toEqual(initial.revue.dossiers[1]);
      expect(r.pieces).toEqual(initial.pieces);
    }
    expect(await simuler(societe, "intact")).toEqual(initial);
  });
}

const inventaire = {
  preuvePrete: true, soldeRapproche: true, responsable: true, restitutionVerifiee: true, litige: null,
};
for (const champ of ["soldeRapproche", "responsable", "restitutionVerifiee"] as const) {
  it(`exige le contrôle ${champ}`, () => {
    expect(revueAvantCloture({ ...inventaire, [champ]: false }).reserves).toHaveLength(1);
  });
}
for (const champ of ["resolu", "recoursVerifies", "decisionMotivee"] as const) {
  it(`maintient le gel sans ${champ}`, () => {
    const litige = { resolu: true, recoursVerifies: true, decisionMotivee: true, [champ]: false };
    expect(revueAvantCloture({ ...inventaire, litige }).reserves).toEqual(["Gel maintenu sur F22"]);
  });
}
