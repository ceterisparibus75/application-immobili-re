import { describe, expect, it } from "vitest";
import { addMonthsClamped, startOfMonth } from "./date-months";

describe("addMonthsClamped", () => {
  it("borne le 31/01 au dernier jour de février", () => {
    const r = addMonthsClamped(new Date(2026, 0, 31, 10), 1);
    expect([r.getFullYear(), r.getMonth(), r.getDate(), r.getHours()]).toEqual([2026, 1, 28, 10]);
  });
  it("tient compte des années bissextiles", () => {
    const r = addMonthsClamped(new Date(2028, 0, 31), 1);
    expect(r.getDate()).toBe(29);
  });
  it("passe l'année et accepte un décalage négatif", () => {
    expect(addMonthsClamped(new Date(2026, 10, 30), 3).getFullYear()).toBe(2027);
    const back = addMonthsClamped(new Date(2026, 2, 31), -1);
    expect([back.getMonth(), back.getDate()]).toEqual([1, 28]);
  });
  it("startOfMonth renvoie le 1er à minuit", () => {
    const r = startOfMonth(new Date(2026, 0, 31, 15));
    expect([r.getMonth(), r.getDate(), r.getHours()]).toEqual([0, 1, 0]);
  });
});
