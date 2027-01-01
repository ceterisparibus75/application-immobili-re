import { expect, it } from "vitest";
import { reviewExpense, splitExpense } from "./commercial-review";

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

const file = {
  clause: "C1", effective: "2025-01-01", amendment: "A1", amended: "2026-01-01",
  expense: "D1", incurred: "2026-02-28", proof: "P1", first: "A", second: "B", weight: "60",
};
const shared = { total: "1200", excluded: "0", vacant: "0", disputed: "0", share: "75" };

it("ventile une seule fois la même dépense même après recalcul", () => {
  for (let i = 0; i < 2; i++) expect(splitExpense(shared, file)).toMatchObject({
    total: 90000, owner: 30000, first: 54000, second: 36000, secondWeight: 4000,
  });
});
it("sépare vacance et contestation avant application du taux", () => {
  expect(splitExpense({ ...shared, vacant: "100", disputed: "200" }, file)).toMatchObject({
    vacant: 10000, disputed: 20000, owner: 32500, total: 67500, first: 40500, second: 27000,
  });
});
it.each(["0,01", "33,33", "50", "99,99"])("conserve le centime résiduel à %s %%", weight => {
  const r = splitExpense({ ...shared, total: "1200,01" }, { ...file, weight });
  if ("error" in r) throw Error(r.error);
  expect(r.first + r.second).toBe(90001);
  expect(r.total + r.owner + r.disputed).toBe(120001);
});
it.each([{ proof: " " }, { expense: "" }, { clause: "" }, { amendment: "" }, { second: " a " },
  { weight: "100" }, { weight: "-1" }, { weight: "2.345" }, { incurred: "2026-02-29" },
  { amended: "2026-03-01" }, { effective: "2026-01-02" }])
  ("suspend le calcul si le dossier est incomplet ou incohérent %j", patch => {
    expect(splitExpense(shared, { ...file, ...patch })).toHaveProperty("error");
  });
