import { describe, expect, it } from "vitest";
import {
  buildItemKey,
  compareWorkItems,
  isWorkItemOpen,
  mergeWorkItemStates,
  parseItemKey,
  WORK_ITEM_TYPES,
  type WorkItem,
  type WorkItemStateRow,
} from "./work-queue";

function makeItem(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    itemKey: "invoice_overdue:inv-1",
    type: "invoice_overdue",
    title: "Impayé F-1",
    subtitle: "Locataire",
    href: "/facturation/inv-1",
    dueDate: null,
    amountCents: null,
    urgency: "action",
    sourceModule: "relances",
    entityId: "inv-1",
    personalStatus: null,
    personalReason: null,
    assignedTo: null,
    ...overrides,
  };
}

function makeState(overrides: Partial<WorkItemStateRow> = {}): WorkItemStateRow {
  return {
    itemKey: "invoice_overdue:inv-1",
    id: "state-1",
    itemType: "invoice_overdue",
    userId: "user-1",
    status: "DONE",
    reason: null,
    assignedById: null,
    ...overrides,
  };
}

describe("work-queue — clés d'items", () => {
  it("round-trip build/parse pour toutes les sources", () => {
    for (const type of WORK_ITEM_TYPES) {
      const key = buildItemKey(type, "abc123");
      expect(parseItemKey(key)).toEqual({ type, entityId: "abc123" });
    }
  });

  it("refuse les clés forgées ou malformées", () => {
    expect(parseItemKey("")).toBeNull();
    expect(parseItemKey("invoice_overdue")).toBeNull();
    expect(parseItemKey(":inv-1")).toBeNull();
    expect(parseItemKey("type_inconnu:inv-1")).toBeNull();
    expect(parseItemKey("invoice_overdue:a:b")).toBeNull();
    expect(parseItemKey("invoice_overdue:")).toBeNull();
    expect(parseItemKey("x".repeat(201))).toBeNull();
    expect(parseItemKey(42 as unknown as string)).toBeNull();
  });
});

describe("work-queue — tri", () => {
  it("urgence d'abord (urgent < action < info)", () => {
    const urgent = makeItem({ itemKey: "a", urgency: "urgent" });
    const action = makeItem({ itemKey: "b", urgency: "action" });
    const info = makeItem({ itemKey: "c", urgency: "info" });
    expect([info, action, urgent].sort(compareWorkItems).map((i) => i.itemKey)).toEqual(["a", "b", "c"]);
  });

  it("échéance la plus proche d'abord, sans échéance en dernier", () => {
    const now = new Date("2026-12-26T00:00:00Z");
    const soon = makeItem({ itemKey: "a", dueDate: new Date(now.getTime() + 86400000) });
    const later = makeItem({ itemKey: "b", dueDate: new Date(now.getTime() + 10 * 86400000) });
    const none = makeItem({ itemKey: "c", dueDate: null });
    expect([none, later, soon].sort(compareWorkItems).map((i) => i.itemKey)).toEqual(["a", "b", "c"]);
  });

  it("montant décroissant en centimes entiers, null en dernier", () => {
    const high = makeItem({ itemKey: "a", amountCents: 125000 });
    const low = makeItem({ itemKey: "b", amountCents: 5000 });
    const none = makeItem({ itemKey: "c", amountCents: null });
    expect([none, low, high].sort(compareWorkItems).map((i) => i.itemKey)).toEqual(["a", "b", "c"]);
  });

  it("clé en départage stable", () => {
    const a = makeItem({ itemKey: "a" });
    const b = makeItem({ itemKey: "b" });
    expect(compareWorkItems(a, b)).toBeLessThan(0);
    expect(compareWorkItems(b, a)).toBeGreaterThan(0);
    expect(compareWorkItems(a, a)).toBe(0);
  });
});

describe("work-queue — ouverture et fusion des états", () => {
  it("isWorkItemOpen : seul l'absence d'état personnel ouvre l'item", () => {
    expect(isWorkItemOpen(makeItem())).toBe(true);
    expect(isWorkItemOpen(makeItem({ personalStatus: "DONE" }))).toBe(false);
    expect(isWorkItemOpen(makeItem({ personalStatus: "IGNORED" }))).toBe(false);
  });

  it("état personnel de l'utilisateur courant appliqué, celui d'un autre ignoré", () => {
    const items = [makeItem()];
    const merged = mergeWorkItemStates(
      items,
      [
        makeState({ userId: "autre-user", status: "IGNORED", reason: "pas mon problème" }),
        makeState({ userId: "user-1", status: "DONE" }),
      ],
      "user-1",
      new Map(),
    );
    expect(merged[0].personalStatus).toBe("DONE");
    expect(merged[0].personalReason).toBeNull();
  });

  it("motif d'ignorance conservé", () => {
    const merged = mergeWorkItemStates(
      [makeItem()],
      [makeState({ status: "IGNORED", reason: "déjà relancé" })],
      "user-1",
      new Map(),
    );
    expect(merged[0].personalStatus).toBe("IGNORED");
    expect(merged[0].personalReason).toBe("déjà relancé");
  });

  it("assignation fusionnée avec le nom résolu, sans écraser l'état personnel", () => {
    const merged = mergeWorkItemStates(
      [makeItem({ personalStatus: "DONE" })],
      [
        makeState({ status: "DONE", userId: "user-1" }),
        makeState({ status: "ASSIGNED", userId: "marie", assignedById: "user-1" }),
      ],
      "user-1",
      new Map([["marie", "Marie Dupont"]]),
    );
    expect(merged[0].personalStatus).toBe("DONE");
    expect(merged[0].assignedTo).toEqual({ id: "state-1", userId: "marie", name: "Marie Dupont" });
  });

  it("assigné inconnu → libellé de repli", () => {
    const merged = mergeWorkItemStates(
      [makeItem()],
      [makeState({ status: "ASSIGNED", userId: "inconnu" })],
      "user-1",
      new Map(),
    );
    expect(merged[0].assignedTo?.name).toBe("Utilisateur");
  });

  it("états orphelins (source disparue) ignorés, première ligne personnelle gagnante", () => {
    const merged = mergeWorkItemStates(
      [makeItem()],
      [
        makeState({ itemKey: "ticket_open:fantome", status: "DONE" }),
        makeState({ status: "IGNORED", reason: "premier" }),
        makeState({ status: "DONE" }),
      ],
      "user-1",
      new Map(),
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].personalStatus).toBe("IGNORED");
    expect(merged[0].personalReason).toBe("premier");
  });
});
