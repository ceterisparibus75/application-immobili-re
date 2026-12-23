import { describe, it, expect } from "vitest";
import { matchesTechnicalToken } from "./technical-access";

describe("Appels techniques", () => {
  it("réserve le format brut aux tâches qui l’autorisent", () => {
    expect(matchesTechnicalToken("test", "test", "bearer")).toBe(false);
    expect(matchesTechnicalToken("test", "test", "bearer-or-raw")).toBe(true);
    expect(matchesTechnicalToken("Bearer test", "test", "bearer")).toBe(true);
  });

  it("refuse un secret vide ou celui d’un autre service", () => {
    expect(matchesTechnicalToken("Bearer  ", " ", "bearer")).toBe(false);
    expect(matchesTechnicalToken("Bearer probe", "cron", "bearer-or-raw")).toBe(false);
  });
});
