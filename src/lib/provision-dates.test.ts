/// @vitest-environment node
import { describe, expect, it } from "vitest";
import { provisionInForceOn, validDay } from "./provision-dates";

describe("Période de provision en jours civils parisiens", () => {
  it.each([
    { day: "2028-02-29", start: "2028-02-28T23:00Z", next: "2028-02-29T23:00Z" },
    { day: "2026-03-29", start: "2026-03-28T23:00Z", next: "2026-03-29T22:00Z" },
    { day: "2026-10-25", start: "2026-10-24T22:00Z", next: "2026-10-25T23:00Z" },
    { day: "2027-01-01", start: "2026-12-31T23:00Z", next: "2027-01-01T23:00Z" },
  ])("inclut exactement la journée du $day", ({ day, start, next }) => {
    const period = { startDate: new Date(day), endDate: new Date(day) };
    const first = Date.parse(start);
    const after = Date.parse(next);
    for (const [instant, expected] of [[first - 1, false], [first, true], [after - 1, true], [after, false]] as const) {
      expect(provisionInForceOn(period, new Date(instant))).toBe(expected);
    }
  });

  it.each([undefined, null, "", "illisible"])("ignore la borne absente ou illisible %j", value => {
    expect(validDay(value)).toBeNull();
  });

  it.each([
    { start: null, end: "2028-02-29", expected: [true, true, false] },
    { start: "2028-02-29", end: null, expected: [false, true, true] },
    { start: null, end: null, expected: [true, true, true] },
  ])("applique les bornes $start et $end", ({ start, end, expected }) => {
    const period = { startDate: start ? new Date(start) : null, endDate: end ? new Date(end) : null };
    expect(["2028-02-28", "2028-02-29", "2028-03-01"].map(day =>
      provisionInForceOn(period, new Date(day)))).toEqual(expected);
  });
});
