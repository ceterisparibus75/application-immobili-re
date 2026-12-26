/// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  proposal,
  totals,
  simulate,
  instalment,
  internalReturn,
  summarySchema,
  type Scenario,
} from "./dataroom-invest";
import { sameFigures } from "./dataroom-invest-server";
import { investorPdf } from "./dataroom-invest-pdf";
import { PDFDocument, PDFName } from "pdf-lib";

const inputs: Scenario = {
  price: 100000,
  fees: 0,
  equity: 40000,
  works: 0,
  rent: 10000,
  vacancy: 0,
  growth: 0,
  rate: 0,
  term: 10,
  expenses: 0,
  exitPrice: 100000,
  years: 5,
};
const sample = {
  at: "2026-12-20T12:00:00.000Z",
  from: "2025-12-21T00:00:00.000Z",
  buildings: [
    {
      name: "L'Ouest",
      city: "Nantes",
      lots: 3,
      occupied: 2,
      area: 90,
      rent: 12400,
      ownerCosts: 2400,
      activeLeases: 1,
      expiring: 0,
      expired: 0,
      diagnostics: 1,
      completedWorks: 0,
      futureWorks: 420,
    },
  ],
  collected: 8000,
  invoiced: 13000,
  expiry: [{ leases: 1, year: 2029, rent: 12400 }],
  debt: { outstanding: 10000, loans: 1, payments: 5000 },
};
describe("Simulations privées du portefeuille", () => {
  it("calcule échéances, solde de sortie et couverture à taux nul", () => {
    const result = simulate(inputs)!;
    expect(result).toMatchObject({
      loan: 60000,
      payment: 500,
      netYield: 10,
      grossYield: 10,
      coverage: 1.67,
      exitEquity: 70000,
    });
    expect(result.schedule[4]).toMatchObject({ cash: 4000, outstanding: 30000 });
    expect(result.stressedPayment).toBeGreaterThan(result.payment);
  });
  it("conserve le centime résiduel pour la dernière échéance", () => {
    const flow = simulate({ ...inputs, price: 1001, equity: 1, term: 1, rate: 0 })!.schedule;
    expect(flow[0]).toMatchObject({ service: 1000, outstanding: 0 });
    expect(flow[1].service).toBe(0);
    expect(instalment(120000, 3, 240)).toBe(665.52);
  });
  it("donne un TRI de 10 % sur un investissement comptant à loyers constants", () => {
    expect(simulate({ ...inputs, equity: 100000 })).toMatchObject({
      loan: 0,
      payment: 0,
      coverage: null,
      irr: 10,
    });
    expect(internalReturn([-20, 120, -80])).toBeNull();
    expect(internalReturn([-20, 0, -80])).toBeNull();
  });
  it("applique les variations de loyer et la vacance sans dépasser les bornes", () => {
    const result = simulate({ ...inputs, vacancy: 10, growth: 5, expenses: 500 })!;
    expect(result.schedule[1]).toMatchObject({ income: 9450, net: 8950 });
    for (const patch of [
      { equity: 0 },
      { price: Infinity },
      { equity: 120000 },
      { growth: 51 },
      { rate: -1 },
      { vacancy: 101 },
      { term: 3.5 },
      { rent: NaN },
    ])
      expect(simulate({ ...inputs, ...patch })).toBeNull();
  });
  it("exclut les champs de simulation privés et les identifiants d’autres invités des propositions", () => {
    const body = {
      kind: "FINANCING",
      requestId: "97fd10da-5fb7-47a5-b518-3ff5a9ade4b4",
      amount: 123.45,
      rate: 0,
      months: 120,
      fees: 0,
      conditions: "",
      revision: 1,
    };
    expect(proposal.safeParse(body).success).toBe(true);
    for (const patch of [
      { amount: 1.222 },
      { amount: -1 },
      { requestId: "bad" },
      { invite: "autre" },
      { months: 0 },
      { conditions: "x".repeat(1201) },
      { simulation: inputs },
    ])
      expect(proposal.safeParse({ ...body, ...patch }).success).toBe(false);
  });
});
describe("Dossier publié", () => {
  it("ne confond pas encaissements, loyer contractuel et solde net", () => {
    expect(totals(sample)).toMatchObject({ occupancy: 66.67, net: 10000, rent: 12400, coverage: 2 });
    expect(totals({ ...sample, debt: null }).coverage).toBeNull();
  });
  it("isole les données internes et signale les variations économiques", () => {
    expect(summarySchema.safeParse({ ...sample, tenants: [] }).success).toBe(false);
    expect(sameFigures(sample, { ...sample, at: "2027-01-01T12:00:00.000Z" })).toBe(true);
    expect(sameFigures(sample, { ...sample, collected: 8001 })).toBe(false);
  });
  it("exporte un vrai PDF paginé, même avec des accents et des noms longs", async () => {
    const doc = await PDFDocument.load(
      await investorPdf({
        ...sample,
        buildings: Array.from({ length: 50 }, () => ({
          ...sample.buildings[0],
          name: "Immeuble — Çà et là 🏠".repeat(9),
        })),
      }),
    );
    expect(doc.getPageCount()).toBeGreaterThan(2);
    expect(doc.getTitle()).toBe("Dossier de financement");
  });
});

it("prépare la présentation publiée avec une couverture et sans charger d’image externe", async () => {
  const ordinary = await PDFDocument.load(await investorPdf(sample));
  const branded = await PDFDocument.load(
    await investorPdf(sample, { name: "Les quais", heading: "Acquisition – Nantes", color: "#117761" }),
  );
  expect(branded.getPageCount()).toBe(ordinary.getPageCount() + 1);
  expect(branded.getPage(0).getWidth()).toBe(595);
});

it("intègre un logo PNG de société dans la couverture et conserve le PDF sans logo lisible", async () => {
  const brand = { organization: "Société test", name: "Bureaux", contact: "test@example.invalid" };
  const logo =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const branded = await PDFDocument.load(await investorPdf(sample, { ...brand, logo }));
  const missing = await PDFDocument.load(
    await investorPdf(sample, { ...brand, logo: "data:image/jpeg;base64,AAAA" }),
  );
  expect(branded.getPage(0).node.Resources()?.get(PDFName.of("XObject"))?.toString()).toContain("Image");
  expect(missing.getPageCount()).toBe(branded.getPageCount());
});
