import { expect, it } from "vitest";
import { reviewExpense } from "./commercial-review";

const line = { total: "1200", excluded: "100", vacant: "200", disputed: "0", share: "80", provisions: "600" };

it.each(["0", "0,01", "33,33", "50", "100"].flatMap(share =>
  ["0", "0,01", "50", "899,99", "900"].map(disputed => ({ share, disputed }))
))("conserve chaque centime avec $share % et $disputed € en attente", ({ share, disputed }) => {
  const r = reviewExpense({ ...line, share, disputed }, "confirmed", "F1");
  if ("error" in r) throw Error(r.error);
  expect(r.tenant + r.owner + r.pending).toBe(120000);
  expect(r.owner).toBeGreaterThanOrEqual(30000);
  expect(r.pending).toBe(Math.round(Number(disputed.replace(",", ".")) * 100));
  expect(r.balance).toBe(r.pending ? null : r.tenant - 60000);
});
it("arrondit une moitié de centime et attribue le reste au bailleur", () => {
  expect(reviewExpense({ ...line, total: "300.01", share: "50" }, "confirmed", "F1"))
    .toMatchObject({ tenant: 1, owner: 30000, balance: -59999 });
});
it("distingue franchise couvrant les charges et clause inconnue", () => {
  expect(reviewExpense(line, "owner", "F1")).toMatchObject({ tenant: 0, owner: 120000, balance: -60000 });
  expect(reviewExpense(line, "confirmed", " ")).toMatchObject({ balance: null, pending: 90000 });
  expect(reviewExpense(line, "pending", "F1")).toMatchObject({ balance: null, pending: 90000 });
});
it.each([{ share: "100,01" }, { total: "0" }, { total: "1e3" }, { vacant: "-1" },
  { disputed: "900.01" }, { provisions: "" }, { share: "0,001" }, { total: "1000000000" }])
  ("rejette %j", patch => {
    expect(reviewExpense({ ...line, ...patch }, "confirmed", "F1")).toHaveProperty("error");
  });

it("arrondit une demi-unité de centime sur une grande dépense sans conversion en euros", () => {
  expect(reviewExpense({ total: "550000000,05", share: "50", excluded: "0", vacant: "0", disputed: "0", provisions: "0" }, "confirmed", "F2"))
    .toMatchObject({ tenant: 27500000003, owner: 27500000002 });
});
