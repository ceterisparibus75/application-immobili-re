import { it, expect } from "vitest";
import { matchesSchedule } from "./workflow-schedule";

const monday = new Date("2026-12-14T08:00:15Z");
it.each([
  ["0 8 * * 1", true], ["0 8 * * 0,7", false], ["*/15 8-10 * 12 1-5", true],
  ["0 8 1 * 1", true], ["0 8 1 * *", false], ["0 8 * * 6", false],
  ["0 24 * * *", null], ["* * * *", null], ["*/0 * * * *", null],
  ["* * * * 1,9", null], ["* * * 4-2 *", null],
] as const)("calendrier UTC %s", (cron, expected) => {
  expect(matchesSchedule(cron, monday)).toBe(expected);
});
