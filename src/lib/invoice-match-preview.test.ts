import { expect, it } from "vitest";
import { example, previewMatch } from "./invoice-match-preview";

it.each(["missing", "disputed", "original", "verified"] as const)("R-01 avec preuve %s", receipt => {
  const result = previewMatch({ ...example, receipt });
  expect(result?.review).toHaveLength(receipt === "verified" ? 0 : 1);
  expect(result?.balance).toBe(45000);
});

it.each(["copy", "conflict", "other"] as const)("pièce %s", document => {
  const result = previewMatch({ ...example, document, receipt: "verified" });
  expect(result?.review).toHaveLength(document === "copy" ? 0 : 1);
  expect(result?.balance).toBe(45000);
});

it.each(["unknown", "mismatch", "replay"] as const)("second versement %s", movement => {
  const result = previewMatch({ ...example, movement, document: "copy" });
  expect(result?.review).toHaveLength(1);
  expect(result?.paid).toBe(40000);
});

it.each(["distinct", "replay"] as const)("même somme, mouvement %s", movement => {
  const result = previewMatch({ ...example, movement, second: example.first, document: "copy" });
  expect(result?.review).toHaveLength(0);
  expect(result?.paid).toBe(movement === "distinct" ? 80000 : 40000);
});

it.each([["799,99", 1], ["800", 0], ["800.01", -1], ["0,01", 79999]] as const)("montant %s", (second, balance) => {
  const result = previewMatch({ ...example, second, document: "copy" });
  expect(result?.balance).toBe(balance);
  expect(result?.review).toHaveLength(balance < 0 ? 1 : 0);
});

it.each(["", "-1", "0", "0,00", "2,341", "1e2", "1 2", "100000000", "NaN", "1.2,3"])("saisie refusée %s", value => {
  expect(previewMatch({ ...example, first: value })).toBeNull();
  expect(previewMatch({ ...example, second: value })).toBeNull();
});
