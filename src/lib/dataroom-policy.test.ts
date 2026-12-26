import { describe, it, expect } from "vitest";
import { canList, externalGroups, dueReminder } from "./dataroom-policy";
import { exportIndex, suggestSection } from "./dataroom-preparation";
describe("Partage nominatif", () => {
  it("exclut les groupes internes, bloqués et inconnus", () => {
    const groups = ["MANAGE", "NO_ACCESS", "?", "VIEW_DOWNLOAD"].map((permission) => ({
      id: permission,
      name: permission,
      permission,
    }));
    expect(externalGroups({ groups, templateKey: null })).toEqual([groups[3]]);
  });
  it("réserve les pièces aux groupes indiqués et refuse les données invalides", () => {
    const doc = { accessLevel: "VISIBLE", visibleToGroups: ["notaire"] };
    expect(canList(doc)).toBe(false);
    expect(canList(doc, "notaire")).toBe(true);
    expect(canList(doc, "banque")).toBe(false);
    expect(canList({ ...doc, accessLevel: "HIDDEN" }, "notaire")).toBe(false);
    expect(canList({ ...doc, visibleToGroups: "notaire" }, "notaire")).toBe(false);
  });
  it("relance au plus une fois par étape et s’arrête après visite, expiration ou révocation", () => {
    const day = (n: number) => new Date(n * 86400000);
    const i = { createdAt: day(0), expiresAt: day(5), reminderCount: 0, openedAt: null, revokedAt: null };
    expect([1, 2, 4, 5].map((n) => dueReminder(i, day(n)))).toEqual([0, 1, 2, 0]);
    expect(dueReminder({ ...i, reminderCount: 1 }, day(3))).toBe(0);
    expect(dueReminder({ ...i, reminderCount: 2 }, day(4))).toBe(0);
    expect(dueReminder({ ...i, openedAt: day(1) }, day(4))).toBe(0);
    expect(dueReminder({ ...i, revokedAt: day(1) }, day(4))).toBe(0);
  });
  it("classe avec les tags et conserve une valeur littérale à l’export", () => {
    expect(suggestSection({ fileName: "scan.pdf", category: null, aiTags: ["état des lieux"] })).toBe("Baux");
    expect(exportIndex([["=2+2", 'a;"b']])).toContain(`"'=2+2";"a;""b"`);
  });
});
