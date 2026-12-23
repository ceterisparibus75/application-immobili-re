import { describe, expect, it } from "vitest";
import { chargeDeadlines } from "./charge-deadlines";

describe("Délais du décompte", () => {
  const receipt = { sent: "2024-01-30", received: "2024-01-31" };
  const housing = (now: string) => chargeDeadlines("HABITATION", 2023, [receipt], [], new Date(now));
  it("applique un mois civil à Paris, y compris au 29 février", () => {
    expect(housing("2024-02-28T22:59Z").hold).toContain("29/02/2024");
    expect(housing("2024-02-28T23:00Z").hold).toBe("");
    expect(housing("2024-02-28T23:00Z").notices.join(" ")).toContain("30/07/2024");
  });
  it("le renvoi ne repousse pas la première régularisation et prolonge la consultation", () => {
    const result = chargeDeadlines("MEUBLE", 2023, [receipt, { sent: "2024-03-31", received: "2024-04-01" }], [], new Date("2024-04-02"));
    expect(result.hold).toBe("");
    expect(result.notices.join(" ")).toContain("30/09/2024");
  });
  it("distingue plusieurs immeubles commerciaux et ne bloque jamais un rattrapage", () => {
    const check = chargeDeadlines("COMMERCIAL_369", 2024, [], [
      { name: "A", copro: true, rendition: "2025-05-31" },
      { name: "B", copro: true }, { name: "C", copro: false },
    ], new Date("2025-09-30"));
    expect(check.alerts.join(" ")).toContain("31/08/2025");
    expect(check.alerts.join(" ")).toContain("reddition manquante");
    expect(check.notices.join(" ")).toContain("30/09/2025");
    expect(check.hold).toBe("");
  });
  it("ne confond pas un envoi commercial à temps avec une date de consultation tardive", () => {
    expect(chargeDeadlines("COMMERCIAL_369", 2023, [receipt], [{ name: "A", copro: false }], new Date("2026-01-01")).alerts).toEqual([]);
  });
});
