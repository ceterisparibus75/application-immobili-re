import { describe, expect, it } from "vitest";
import {
  buildIndexationCheckSnapshot,
  diffIndexationChecks,
  isWeeklyReminderDay,
  parseIndexationSnapshot,
  snapshotsEqual,
} from "./digest-indexation-snapshot";

describe("instantané du suivi de l'indexation (digest)", () => {
  it("classe blocages et anomalies, ignore l'attente INSEE", () => {
    const snap = buildIndexationCheckSnapshot([
      { id: "a", lastRevisionCheckError: "ERROR: boom" },
      { id: "b", lastRevisionCheckError: "INDEX_NOT_PUBLISHED: attente\nINTEGRITY: x" },
      { id: "c", lastRevisionCheckError: null },
    ]);
    expect(Object.keys(snap.blocked)).toEqual(["a"]);
    expect(Object.keys(snap.integrity)).toEqual(["b"]);
  });

  it("empreinte stable : même motif → même empreinte, motif modifié → autre empreinte", () => {
    const a = buildIndexationCheckSnapshot([{ id: "a", lastRevisionCheckError: "ERROR: boom" }]);
    const b = buildIndexationCheckSnapshot([{ id: "a", lastRevisionCheckError: "ERROR: boom" }]);
    const c = buildIndexationCheckSnapshot([{ id: "a", lastRevisionCheckError: "ERROR: autre" }]);
    expect(snapshotsEqual(a, b)).toBe(true);
    expect(snapshotsEqual(a, c)).toBe(false);
    expect(diffIndexationChecks(c, a, false).blocked).toBe(1);
    expect(diffIndexationChecks(b, a, false).blocked).toBe(0);
    expect(diffIndexationChecks(b, a, true).blocked).toBe(1);
  });

  it("lecture tolérante des details d'audit", () => {
    expect(parseIndexationSnapshot(null)).toEqual({ blocked: {}, integrity: {} });
    expect(parseIndexationSnapshot({ blocked: { a: "x", b: 3 }, integrity: [] })).toEqual({ blocked: { a: "x" }, integrity: {} });
  });

  it("rappel hebdomadaire le lundi (heure de Paris)", () => {
    expect(isWeeklyReminderDay(new Date("2026-12-07T08:00:00Z"))).toBe(true);
    expect(isWeeklyReminderDay(new Date("2026-12-08T08:00:00Z"))).toBe(false);
    // Dimanche 23h30 UTC = lundi 0h30 à Paris
    expect(isWeeklyReminderDay(new Date("2026-12-06T23:30:00Z"))).toBe(true);
  });
});
