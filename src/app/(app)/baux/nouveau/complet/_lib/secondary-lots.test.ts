/// @vitest-environment node
import { describe, expect, it } from "vitest";
import { pruneSecondaryLots, prunedSecondaryLotsMessage, secondaryLotChoices } from "./secondary-lots";

const lots = [
  { id: "a1", number: "A1", status: "VACANT", building: { id: "imm-a" } },
  { id: "a2", number: "A2", status: "VACANT", building: { id: "imm-a" } },
  { id: "b1", number: "B1", status: "VACANT", building: { id: "imm-b" } },
  { id: "b2", number: "B2", status: "OCCUPE", building: { id: "imm-b" } },
];

describe("lots secondaires du bail complet (A213)", () => {
  it("changement d'immeuble A → B : le lot secondaire A2 de l'ancien immeuble est retiré et signalé", () => {
    const { kept, removed } = pruneSecondaryLots(["a2"], lots, "imm-b", false);
    expect(kept).toEqual([]);
    expect(removed.map((l) => l.number)).toEqual(["A2"]);
    expect(prunedSecondaryLotsMessage(removed)).toBe("Lot secondaire A2 retiré : il n'appartient pas à l'immeuble choisi.");
  });

  it("lots du nouvel immeuble conservés ; nouvel immeuble (sans lot) : tout est retiré", () => {
    expect(pruneSecondaryLots(["b1", "a2"], lots, "imm-b", false).kept).toEqual(["b1"]);
    expect(pruneSecondaryLots(["b1", "a2"], lots, null, false).kept).toEqual([]);
  });

  it("« Associer des lots de plusieurs immeubles » coché : rien n'est retiré", () => {
    expect(pruneSecondaryLots(["a2", "b1"], lots, "imm-b", true)).toEqual({ kept: ["a2", "b1"], removed: [] });
    expect(prunedSecondaryLotsMessage([])).toBeNull();
  });

  it("choix proposés : lots vacants de l'immeuble du lot principal, hors lot principal", () => {
    expect(secondaryLotChoices(lots, "a1", "imm-a", false).map((l) => l.id)).toEqual(["a2"]);
    expect(secondaryLotChoices(lots, "a1", null, false)).toEqual([]);
    expect(secondaryLotChoices(lots, "a1", "imm-a", true).map((l) => l.id)).toEqual(["a2", "b1"]);
  });
});
