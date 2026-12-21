import { expect, it } from "vitest";
import { creditedUnassigned } from "./tenant-unassigned";

const surplus = [{ id: "v", allocatedToTenant: 8295.34, unallocated: 4.66 }];
it("affiche le reliquat du virement au centime", () => {
  expect(creditedUnassigned([{ id: "v", transactionAmount: 8300 }], surplus)).toBe(4.66);
});
it("exclut les reliquats non portés au crédit du compte", () => {
  expect(creditedUnassigned([{ id: "v", transactionAmount: 8295.34 }], surplus)).toBe(0);
  expect(creditedUnassigned([], surplus)).toBe(0);
});
