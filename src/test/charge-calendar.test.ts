/// @vitest-environment node
import { describe, expect, it } from "vitest";
import { chargeDeadlines } from "@/lib/charge-deadlines";

const receipt = (day: string) => ({ sent: day, received: day });

describe("Calendrier du décompte en heure de Paris", () => {
  it.each([
    { day: "2027-01-31", boundary: "2027-02-27T23:00:00Z", label: "28/02/2027" },
    { day: "2028-01-31", boundary: "2028-02-28T23:00:00Z", label: "29/02/2028" },
    { day: "2027-08-31", boundary: "2027-09-29T22:00:00Z", label: "30/09/2027" },
    { day: "2027-12-31", boundary: "2028-01-30T23:00:00Z", label: "31/01/2028" },
  ])("lève l’attente le $label pour une réception du $day", ({ day, boundary, label }) => {
    const compute = (instant: Date) => chargeDeadlines("HABITATION", 2027, [receipt(day)], [], instant);
    expect(compute(new Date(Date.parse(boundary) - 1)).hold).toContain(label);
    expect(compute(new Date(boundary)).hold).toBe("");
  });

  it.each(["HABITATION", "MEUBLE", "ETUDIANT", "COLOCATION", "ANAH", "GLISSANT", "MIXTE"])(
    "attend la confirmation pour %s et distingue premier reçu et dernier envoi", type => {
      const now = new Date("2028-04-15T12:00Z");
      expect(chargeDeadlines(type, 2027, [], [], now).hold).toContain("livraison confirmée");
      const receipts = [
        { sent: "2028-03-31", received: "2028-04-02" },
        { sent: "2028-01-15", received: "2028-01-31" },
      ];
      const result = chargeDeadlines(type, 2027, receipts, [], now);
      expect(result.hold).toBe("");
      expect(result.notices).toEqual([expect.stringContaining("29/02/2028"), expect.stringContaining("30/09/2028")]);
      expect(chargeDeadlines(type, 2027, [...receipts].reverse(), [], now)).toEqual(result);
    });

  it("distingue le bail mobilité des baux avec provisions", () => {
    expect(chargeDeadlines("MOBILITE", 2026, [], [], new Date("2029-01-01")))
      .toEqual({ hold: "", notices: [], alerts: [] });
  });

  it("conserve un avis par immeuble commercial avec des échéances différentes", () => {
    const result = chargeDeadlines("COMMERCIAL_369", 2027, [receipt("2028-09-30")], [
      { name: "Azur", copro: false },
      { name: "Corail", copro: true, rendition: "2028-05-31" },
      { name: "Jade", copro: true },
    ], new Date("2029-01-01"));
    expect(result.notices).toEqual([expect.stringMatching(/^Azur .*30\/09\/2028/)]);
    expect(result.alerts).toEqual([
      expect.stringMatching(/^Corail .*31\/08\/2028/), expect.stringMatching(/^Jade .*manquante/),
    ]);
  });

  it.each([
    { instant: "2028-09-30T21:59:59Z", late: false },
    { instant: "2028-09-30T22:00:00Z", late: true },
  ])("évalue le retard commercial à $instant sans reçu", ({ instant, late }) => {
    const result = chargeDeadlines("COMMERCIAL_369", 2027, [], [{ name: "Azur", copro: false }], new Date(instant));
    expect(result.alerts).toHaveLength(late ? 1 : 0);
    expect(result.notices).toHaveLength(late ? 0 : 1);
  });
});
