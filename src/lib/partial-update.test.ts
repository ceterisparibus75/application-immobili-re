import { describe, expect, it } from "vitest";
import { partialDate } from "./partial-update";

describe("partial-update (A59)", () => {
  it("absent = inchangé, null ou vide = vidé, sinon converti", () => {
    expect(partialDate(undefined)).toBeUndefined();
    expect(partialDate(null)).toBeNull();
    expect(partialDate("")).toBeNull();
    expect(partialDate("2026-03-05")).toEqual(new Date("2026-03-05"));
  });
});
