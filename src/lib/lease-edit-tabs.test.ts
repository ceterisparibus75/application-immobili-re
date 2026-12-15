import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LEASE_EDIT_FIELD_TAB,
  LEASE_EDIT_TABS,
  sortErrorsByTab,
  tabForField,
  tabToOpen,
  tabsWithErrors,
} from "./lease-edit-tabs";

describe("onglets de la modification du bail", () => {
  it("rattache chaque champ contrôlé à son onglet", () => {
    expect(tabForField("startDate")).toBe("duree");
    expect(tabForField("currentRentHT")).toBe("loyer");
    expect(tabForField("vatRate")).toBe("loyer");
    expect(tabForField("baseIndexValue")).toBe("indexation");
    expect(tabForField("revisionCustomDay")).toBe("indexation");
    expect(tabForField("indexationFloorPct")).toBe("indexation");
    expect(tabForField("indexationCapPct")).toBe("indexation");
    expect(tabForField("managementFeeVatRate")).toBe("gestion");
    expect(tabForField("tenantWorksClauses")).toBe("clauses");
    expect(tabForField("inconnu")).toBeNull();
  });

  it("ne référence que des onglets existants", () => {
    const ids = new Set<string>(LEASE_EDIT_TABS.map((t) => t.id));
    for (const tab of Object.values(LEASE_EDIT_FIELD_TAB)) expect(ids.has(tab)).toBe(true);
  });

  it("liste les onglets en erreur dans l'ordre des onglets, sans doublon", () => {
    expect(tabsWithErrors(["managementFeeValue", "startDate", "endDate", "baseRentHT"])).toEqual([
      "duree",
      "loyer",
      "gestion",
    ]);
    expect(tabsWithErrors([])).toEqual([]);
  });

  it("ouvre le premier onglet fautif à l'envoi, sinon garde l'onglet courant", () => {
    expect(tabToOpen(["revisionFrequency", "depositAmount"], "general")).toBe("loyer");
    expect(tabToOpen(["revisionFrequency"], "loyer")).toBe("indexation");
    expect(tabToOpen([], "clauses")).toBe("clauses");
    expect(tabToOpen(["inconnu"], "clauses")).toBe("clauses");
  });

  it("trie les erreurs selon l'ordre des onglets", () => {
    const sorted = sortErrorsByTab([
      { id: "managementFeeValue" },
      { id: "revisionFrequency" },
      { id: "currentRentHT" },
      { id: "durationMonths" },
      { id: "baseRentHT" },
    ]);
    expect(sorted.map((e) => e.id)).toEqual([
      "durationMonths",
      "currentRentHT",
      "baseRentHT",
      "revisionFrequency",
      "managementFeeValue",
    ]);
  });

  it("couvre chaque champ de la page de modification du bail", () => {
    const source = readFileSync(resolve(__dirname, "../app/(app)/baux/[id]/modifier/page.tsx"), "utf8");
    const ids = [...source.matchAll(/\bid="([A-Za-z]+)"/g)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(30);
    const missing = ids.filter((id) => !tabForField(id));
    expect(missing).toEqual([]);
  });

  it("ouvre l'onglet Indexation quand le plancher ou le plafond est refusé", () => {
    expect(tabToOpen(["indexationCapPct"], "general")).toBe("indexation");
    expect(tabsWithErrors(["indexationFloorPct", "currentRentHT"])).toEqual(["loyer", "indexation"]);
  });
});
