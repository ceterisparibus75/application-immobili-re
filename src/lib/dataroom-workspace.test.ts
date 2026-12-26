import { describe, expect, it } from "vitest";
import { includesTier, roomTierOf } from "./dataroom-plans";
import {
  activeSeconds,
  participantProgress,
  readWorkspace,
  dueTasks,
  guestOperation,
  presentation,
  defaults,
} from "./dataroom-workspace";
import { transferable, closingPath } from "./dataroom-closing";
describe("Niveaux de dataroom", () => {
  it.each([
    ["STARTER", "PRO", false, false],
    ["PRO", "BUSINESS", true, false],
    ["ENTERPRISE", "ENTERPRISE", true, true],
  ] as const)("préserve le plan %s", (plan, name, business, enterprise) => {
    const level = roomTierOf(plan);
    expect(level).toBe(name);
    expect(includesTier(level, "BUSINESS")).toBe(business);
    expect(includesTier(level, "ENTERPRISE")).toBe(enterprise);
  });
});
describe("Espace visiteur", () => {
  it("ne transmet pas de notes ni d’instructions via la présentation", () => {
    expect(readWorkspace(null).presentation.tracking).toBe(false);
    expect(presentation.parse({ ...defaults, comments: ["secret"] })).not.toHaveProperty("comments");
    expect(presentation.safeParse({ ...defaults, cover: "https://site.test/photo" }).success).toBe(false);
  });
  it("refuse les requêtes trop volumineuses", () => {
    expect(guestOperation.safeParse({ kind: "query", ids: Array(5).fill("a"), question: "Loyers ?" }).success).toBe(
      false,
    );
    expect(
      guestOperation.safeParse({
        kind: "save",
        note: "x".repeat(3001),
        documentId: "p",
        revision: null,
        favorite: true,
        reviewed: false,
      }).success,
    ).toBe(false);
  });
  it.each([
    [0, 0],
    [1, 0],
    [20, 20],
    [40, 30],
    [120, 0],
    [-100, 0],
  ])("plafonne les périodes d’activité (%s s)", (interval, seconds) => {
    expect(activeSeconds(new Date(0), new Date(interval * 1000))).toBe(seconds);
  });
  it("ignore les actions terminées et trie les retards", () => {
    const tasks = dueTasks(
      [
        { done: true, body: "fini", due: "" },
        { done: false, body: "libre", due: "" },
        { done: false, body: "urgent", due: "2025-01-01" },
      ],
      new Date("2025-01-02T00:00:00Z"),
    );
    expect(tasks.map((t) => t.late)).toEqual([true, false]);
    expect(participantProgress(0, 0)).toBe(0);
    expect(participantProgress(3, 2)).toBe(67);
  });
});
describe("Clôture", () => {
  it("ne diffuse jamais une pièce filigranée, masquée ou une fiche", () => {
    expect(transferable({ download: true, masks: [{}] }, false)).toBe(false);
    expect(transferable({ download: false, masks: [] }, false)).toBe(false);
    expect(transferable({ download: true, masks: [] }, true)).toBe(false);
    expect(transferable({ download: true, masks: [] }, false)).toBe(true);
  });
  it("évite les chemins relatifs et les collisions", () => {
    expect(closingPath(1, "../../p.pdf")).not.toContain("..");
    expect(closingPath(0, "p.pdf")).not.toBe(closingPath(1, "p.pdf"));
  });
});
