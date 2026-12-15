// A164 (audit Codex du 16/12/2026) : enregistrer une note ne recharge plus tout le tableau.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import * as utils from "./account-review-utils";
import type { AccountReviewBoard, AccountReviewRow } from "./account-review-utils";

function row(accountId: string, code: string, overrides: Partial<AccountReviewRow> = {}): AccountReviewRow {
  return {
    accountId, code, label: code, classe: code[0], cycle: utils.getAccountReviewCycle(code),
    totalDebit: 100, totalCredit: 0, balance: 100, lineCount: 1, movementsHash: `h-${code}`,
    status: "TODO", note: null, reviewedAt: null, reviewedById: null, freshness: null,
    ...overrides,
  };
}

describe("A164 — enregistrer une note met à jour la seule ligne concernée", () => {
  const board: AccountReviewBoard = utils.buildAccountReviewBoard("fy", false, [
    row("acc-512", "512000"),
    row("acc-706", "706000"),
  ]);

  it("les observations non enregistrées des autres comptes sont conservées", () => {
    // Saisies en cours : une observation sur le 706, pas encore enregistrée.
    const notes = { "acc-512": "Relevé de décembre joint", "acc-706": "Avoir à vérifier (non enregistré)" };
    const saved = { accountId: "acc-512", note: "Relevé de décembre joint" };

    expect(utils.mergeSavedNote(notes, saved)).toEqual({
      "acc-512": "Relevé de décembre joint",
      "acc-706": "Avoir à vérifier (non enregistré)",
    });
  });

  it("seule la ligne enregistrée change ; synthèses recalculées", () => {
    const next = utils.applyAccountReviewUpdate(board, {
      accountId: "acc-512",
      status: "JUSTIFIED",
      note: "Relevé de décembre joint",
      reviewedAt: null,
      reviewedById: null,
      freshness: null,
    });

    expect(next.rows[0]).toMatchObject({ accountId: "acc-512", status: "JUSTIFIED", note: "Relevé de décembre joint" });
    expect(next.rows[1]).toBe(board.rows[1]);
    expect(next.stats).toMatchObject({ justified: 1, todo: 1 });
  });

  it("la page n'appelle plus le rechargement complet après un enregistrement", () => {
    const source = readFileSync(
      join(process.cwd(), "src/app/(app)/comptabilite/revision/page.tsx"),
      "utf8",
    );
    const afterSave = source.slice(source.indexOf("await updateAccountReview("), source.indexOf("const selectedFiscalYear"));
    expect(afterSave).not.toMatch(/\bload\(/);
    expect(afterSave).toMatch(/mergeSavedNote/);
  });
});
