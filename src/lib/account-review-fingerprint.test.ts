import { describe, expect, it } from "vitest";

import {
  computeAccountMovementFingerprints,
  emptyMovementFingerprint,
  reviewFreshness,
} from "./account-review-fingerprint";

const entry = (iso: string) => ({ entryDate: new Date(iso), updatedAt: new Date(iso) });

describe("empreinte des mouvements d'un compte (A161)", () => {
  it("additionne en centimes entiers, sans dérive des flottants", () => {
    const fp = computeAccountMovementFingerprints([
      { id: "a", accountId: "acc", debit: 0.1, credit: 0, journalEntry: entry("2026-01-02T10:00:00Z") },
      { id: "b", accountId: "acc", debit: 0.2, credit: 0, journalEntry: entry("2026-01-03T10:00:00Z") },
      { id: "c", accountId: "acc", debit: 0, credit: 0.3, journalEntry: entry("2026-01-04T10:00:00Z") },
    ]).get("acc");
    expect(fp).toMatchObject({ debitCents: 30, creditCents: 30, balanceCents: 0, lineCount: 3 });
    expect(fp?.lastMovementAt).toBe("2026-01-04T10:00:00.000Z");
  });

  it("ne dépend pas de l'ordre de lecture des lignes", () => {
    const l1 = { id: "a", accountId: "acc", debit: 10, credit: 0, journalEntry: entry("2026-01-02T10:00:00Z") };
    const l2 = { id: "b", accountId: "acc", debit: 0, credit: 4, journalEntry: entry("2026-01-03T10:00:00Z") };
    expect(computeAccountMovementFingerprints([l1, l2]).get("acc")?.hash)
      .toBe(computeAccountMovementFingerprints([l2, l1]).get("acc")?.hash);
  });

  it("une écriture redatée change l'empreinte, pas une simple modification de statut", () => {
    const base = { id: "a", accountId: "acc", debit: 10, credit: 0 };
    const stored = computeAccountMovementFingerprints([{ ...base, journalEntry: entry("2026-01-02T10:00:00Z") }]).get("acc");
    const statusOnly = computeAccountMovementFingerprints([
      { ...base, journalEntry: { entryDate: new Date("2026-01-02T10:00:00Z"), updatedAt: new Date("2026-06-30T10:00:00Z") } },
    ]).get("acc");
    const redated = computeAccountMovementFingerprints([{ ...base, journalEntry: entry("2026-02-02T10:00:00Z") }]).get("acc");
    expect(reviewFreshness(stored, statusOnly!)).toBe("CURRENT");
    expect(reviewFreshness(stored, redated!)).toBe("MOVEMENTS_CHANGED");
  });

  it("une validation sans empreinte (antérieure au correctif) est à revalider", () => {
    expect(reviewFreshness(null, emptyMovementFingerprint())).toBe("NO_FINGERPRINT");
    expect(reviewFreshness({ debitCents: "100" }, emptyMovementFingerprint())).toBe("NO_FINGERPRINT");
  });

  it("toutes les lignes supprimées après validation : à revoir", () => {
    const stored = computeAccountMovementFingerprints([
      { id: "a", accountId: "acc", debit: 10, credit: 0, journalEntry: entry("2026-01-02T10:00:00Z") },
    ]).get("acc");
    expect(reviewFreshness(stored, emptyMovementFingerprint())).toBe("MOVEMENTS_CHANGED");
  });
});
