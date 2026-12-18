import { describe, expect, it } from "vitest";
import { describeContactMerge, planContactMerge, type MergeableContact } from "./tenant-contact-merge";

function fiche(overrides: Partial<MergeableContact>): MergeableContact {
  return { id: "f", name: "Fiche", notes: null, addressLine1: null, city: null, postalCode: null, ...overrides };
}

describe("planContactMerge (décision D1 du 17/12/2026)", () => {
  it("garde l'adresse de la cible dès qu'elle en a un élément, sans rien mélanger", () => {
    const plan = planContactMerge(fiche({ city: "Paris" }), fiche({ addressLine1: "1 rue Source", city: "Lyon", postalCode: "69001" }));
    expect(plan.address).toBe("cible");
    expect(plan.addressText).toBe("Paris");
    expect(plan.data).toEqual({});
  });

  it("reprend les trois champs d'adresse de la source si la cible n'en a aucun", () => {
    const plan = planContactMerge(fiche({ addressLine1: "  " }), fiche({ addressLine1: "1 rue Source", city: "Lyon", postalCode: "69001" }));
    expect(plan.address).toBe("source");
    expect(plan.data).toEqual({ addressLine1: "1 rue Source", city: "Lyon", postalCode: "69001" });
    expect(plan.addressText).toBe("1 rue Source, 69001 Lyon");
  });

  it("ajoute toujours les notes libres de la source à la suite, même déjà contenues dans la cible", () => {
    const first = planContactMerge(fiche({ notes: "Cible" }), fiche({ name: "Source", notes: "Note source" }));
    expect(first.data.notes).toBe("Cible\n\nNotes reprises de la fiche « Source » (fusion de locataires) :\nNote source");
    const contained = planContactMerge(fiche({ notes: "Appeler avant 9h. RAS" }), fiche({ name: "Source", notes: "RAS" }));
    expect(contained.notesAppended).toBe(true);
    expect(contained.data.notes).toBe("Appeler avant 9h. RAS\n\nNotes reprises de la fiche « Source » (fusion de locataires) :\nRAS");
  });

  it("une note vide ou faite d'espaces n'est pas ajoutée", () => {
    const plan = planContactMerge(fiche({ notes: "Cible" }), fiche({ notes: "   " }));
    expect(plan.notesAppended).toBe(false);
    expect(plan.data.notes).toBeUndefined();
  });

  it("sans notes ni adresse : rien à écrire", () => {
    const plan = planContactMerge(fiche({}), fiche({}));
    expect(plan).toEqual({ data: {}, address: "aucune", addressText: null, notesAppended: false });
  });
});

describe("describeContactMerge", () => {
  it("aucune fiche : pas de message", () => {
    expect(describeContactMerge({ kind: "aucune" })).toBeNull();
  });

  it("accorde les nombres et ne cite que ce qui a été repris", () => {
    const text = describeContactMerge({
      kind: "fusionnee",
      sourceName: "A",
      targetName: "B",
      moved: { notes: 2, maintenances: 0, managedLeases: 3, statements: 0 },
      plan: { address: "aucune", addressText: null, notesAppended: false },
    });
    expect(text).toBe("Annuaire : repris de la fiche « A » sur la fiche « B » : 2 notes et 3 baux suivis ; aucune des deux fiches n'avait d'adresse. La fiche « A » est retirée de l'annuaire.");
  });

  it("rien de rattaché : le dit", () => {
    const text = describeContactMerge({
      kind: "fusionnee",
      sourceName: "A",
      targetName: "B",
      moved: { notes: 0, maintenances: 0, managedLeases: 0, statements: 0 },
      plan: { address: "cible", addressText: "Paris", notesAppended: false },
    });
    expect(text).toMatch(/^Annuaire : aucun élément n'était rattaché à la fiche « A » ; adresse conservée : celle de la fiche « B » \(Paris\)\./);
  });
});
