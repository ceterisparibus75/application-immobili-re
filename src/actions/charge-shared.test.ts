import { describe, it, expect } from "vitest";
import {
  computeBuildingRegularization,
  isProvisionLine,
  isResidentialLease,
  isTaxeFonciereCategory,
  lotAllocationRate,
  buildingTotals,
  regularizationAmounts,
  sumCalledProvisions,
  type RegularizationCharge,
  type RegularizationLease,
} from "./charge-shared";

const Y_START = new Date(2024, 0, 1);
const Y_END = new Date(2024, 11, 31);

function charge(amount: number, overrides: Partial<RegularizationCharge["category"]> = {}): RegularizationCharge {
  return {
    amount,
    date: new Date(2024, 5, 1),
    periodStart: Y_START,
    periodEnd: Y_END,
    category: {
      id: overrides.name ?? "cat",
      name: "Entretien",
      nature: "RECUPERABLE",
      recoverableRate: 100,
      allocationMethod: "TANTIEME",
      allocationKeys: [],
      ...overrides,
    },
  };
}

function lease(overrides: Partial<RegularizationLease> = {}): RegularizationLease {
  return {
    id: "lease-1",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    startDate: new Date(2020, 0, 1),
    endDate: new Date(2029, 0, 1),
    lotIds: ["A"],
    calledProvisions: 0,
    ...overrides,
  };
}

const LOTS = [
  { id: "A", area: 40, commonShares: 100 },
  { id: "B", area: 60, commonShares: 200 },
  { id: "C", area: 100, commonShares: 700 }, // vacant
];

describe("B4 — répartition sur tous les lots, vacants compris", () => {
  it("la quote-part des lots vacants reste au bailleur (tantièmes)", () => {
    // 10 000 € × 100 / 1 000 tantièmes = 1 000 € (l'ancien calcul divisait par
    // les seuls lots loués : 100/100 → 10 000 €). Provisions appelées 1 200 € → solde −200 €.
    const { results } = computeBuildingRegularization({
      periodStart: Y_START,
      periodEnd: Y_END,
      charges: [charge(10000)],
      buildingLots: LOTS,
      leases: [lease({ calledProvisions: 1200 })],
    });
    expect(results).toHaveLength(1);
    expect(results[0]!.totalCharges).toBe(1000);
    expect(results[0]!.totalProvisions).toBe(1200);
    expect(results[0]!.balance).toBe(-200);
    expect(results[0]!.shareRatio).toBe(0.1);
  });

  it("surface : 1 000 € × 40 / 200 m² = 200 €", () => {
    const { results } = computeBuildingRegularization({
      periodStart: Y_START,
      periodEnd: Y_END,
      charges: [charge(1000, { allocationMethod: "SURFACE" })],
      buildingLots: LOTS,
      leases: [lease()],
    });
    expect(results[0]!.totalCharges).toBe(200);
  });

  it("nombre de lots : 900 € / 3 lots = 300 €", () => {
    const { results } = computeBuildingRegularization({
      periodStart: Y_START,
      periodEnd: Y_END,
      charges: [charge(900, { allocationMethod: "NB_LOTS" })],
      buildingLots: LOTS,
      leases: [lease()],
    });
    expect(results[0]!.totalCharges).toBe(300);
  });

  it("lots secondaires d'un bail multi-lots : 2 000 € × (100 + 200) / 1 000 = 600 €", () => {
    const { results } = computeBuildingRegularization({
      periodStart: Y_START,
      periodEnd: Y_END,
      charges: [charge(2000)],
      buildingLots: LOTS,
      leases: [lease({ lotIds: ["A", "B", "A"] })],
    });
    expect(results[0]!.totalCharges).toBe(600);
    expect(results[0]!.lotShares).toBe(300);
  });

  it("clé personnalisée : pourcentage du lot, lots vacants de la clé au bailleur", () => {
    const keyed = charge(1000, {
      allocationMethod: "PERSONNALISE",
      allocationKeys: [{ entries: [{ lotId: "A", percentage: 25 }, { lotId: "C", percentage: 75 }] }],
    });
    const { results } = computeBuildingRegularization({
      periodStart: Y_START, periodEnd: Y_END, charges: [keyed], buildingLots: LOTS, leases: [lease()],
    });
    expect(results[0]!.totalCharges).toBe(250);
  });

  it("lotAllocationRate : tantièmes absents → surface, puis nombre de lots", () => {
    const noShares = [{ id: "A", area: 40, commonShares: 0 }, { id: "B", area: 60, commonShares: null }];
    expect(lotAllocationRate({ allocationMethod: "TANTIEME" }, noShares[0]!, buildingTotals(noShares))).toBe(0.4);
    const nothing = [{ id: "A", area: 0, commonShares: 0 }, { id: "B", area: 0, commonShares: 0 }];
    expect(lotAllocationRate({ allocationMethod: "TANTIEME" }, nothing[0]!, buildingTotals(nothing))).toBe(0.5);
  });
});

describe("B4 — occupation par les dates réelles", () => {
  // Lot unique (100 %) ; charge 3 660 € sur 2024 (366 j.) = 10 €/jour.
  const single = [{ id: "A", area: 50, commonShares: 100 }];
  const run = (l: Partial<RegularizationLease>) =>
    computeBuildingRegularization({
      periodStart: Y_START, periodEnd: Y_END, charges: [charge(3660)], buildingLots: single, leases: [lease(l)],
    }).results;

  it("bail arrivé à terme mais non résilié (tacite reconduction) : occupé toute l'année", () => {
    const r = run({ endDate: new Date(2023, 11, 31), status: "EN_COURS" });
    expect(r[0]!.prorataDays).toBe(366);
    expect(r[0]!.totalCharges).toBe(3660);
  });

  it("bail en contentieux : toujours occupé", () => {
    const r = run({ endDate: new Date(2023, 11, 31), status: "CONTENTIEUX" });
    expect(r[0]!.totalCharges).toBe(3660);
  });

  it("bail résilié : occupé jusqu'au terme (01/01–30/06 = 182 j. → 1 820 €)", () => {
    const r = run({ endDate: new Date(2024, 5, 30), status: "RESILIE" });
    expect(r[0]!.prorataDays).toBe(182);
    expect(r[0]!.totalCharges).toBe(1820);
  });

  it("la date de sortie effective prime (01/01–31/03 = 91 j. → 910 €)", () => {
    const r = run({ exitDate: new Date(2024, 2, 31), status: "RESILIE", endDate: new Date(2024, 5, 30) });
    expect(r[0]!.prorataDays).toBe(91);
    expect(r[0]!.totalCharges).toBe(910);
  });

  it("entrée en cours d'année (entrée dans les lieux le 01/07 → 184 j. → 1 840 €)", () => {
    const r = run({ startDate: new Date(2024, 5, 1), entryDate: new Date(2024, 6, 1) });
    expect(r[0]!.prorataDays).toBe(184);
    expect(r[0]!.totalCharges).toBe(1840);
  });

  it("bail sorti avant l'exercice : aucune régularisation", () => {
    expect(run({ exitDate: new Date(2023, 11, 31), status: "RESILIE" })).toHaveLength(0);
  });
});

describe("B4 — provisions réellement appelées", () => {
  it("additionne les lignes de provision des appels, avoirs déduits, au prorata des jours dans l'exercice", () => {
    // A : T1 2024, provision 450 € ; B : avoir annulant A (−450 €) ;
    // C : 01/12/2023–29/02/2024 (91 j.), 60 j. dans 2024 : 273 × 60/91 = 180 €.
    const total = sumCalledProvisions(
      [
        {
          periodStart: new Date(2024, 0, 1), periodEnd: new Date(2024, 2, 31),
          lines: [{ label: "Loyer A101 — janvier 2024", totalHT: 3000 }, { label: "Charges locatives — janvier 2024", totalHT: 450 }],
        },
        {
          periodStart: new Date(2024, 0, 1), periodEnd: new Date(2024, 2, 31),
          lines: [{ label: "Avoir : Loyer A101 — janvier 2024", totalHT: -3000 }, { label: "Avoir : Charges locatives — janvier 2024", totalHT: -450 }],
        },
        {
          periodStart: new Date(2023, 11, 1), periodEnd: new Date(2024, 1, 29),
          lines: [{ label: "Charges locatives - décembre 2023", totalHT: 273 }],
        },
      ],
      ["Charges locatives"],
      Y_START,
      Y_END,
    );
    expect(total).toBe(180);
  });

  it("reconnaît les lignes de provision, jamais les lignes de loyer", () => {
    expect(isProvisionLine("Provision sur charges — mars 2024", [])).toBe(true);
    expect(isProvisionLine("Charges locatives — mars 2024", ["Charges locatives"])).toBe(true);
    expect(isProvisionLine("Loyer A101 — mars 2024", ["Charges locatives"])).toBe(false);
    expect(isProvisionLine("Loyer provisionnel", [])).toBe(false);
  });
});

describe("B15 — taxe foncière et bail d'habitation", () => {
  it("détecte la taxe foncière, pas la TEOM", () => {
    expect(isTaxeFonciereCategory("Taxe foncière")).toBe(true);
    expect(isTaxeFonciereCategory("TAXE FONCIERE 2024")).toBe(true);
    expect(isTaxeFonciereCategory("TEOM")).toBe(false);
    expect(isTaxeFonciereCategory("Taxe foncière — part ordures ménagères")).toBe(false);
    expect(isResidentialLease("HABITATION")).toBe(true);
    expect(isResidentialLease("MEUBLE")).toBe(true);
    expect(isResidentialLease("COMMERCIAL_369")).toBe(false);
  });

  it("habitation : la taxe foncière est exclue avec un avertissement, la TEOM reste due", () => {
    // Lot unique : taxe foncière 1 500 € exclue, TEOM 300 € récupérée → 300 €.
    const single = [{ id: "A", area: 50, commonShares: 100 }];
    const charges = [charge(1500, { id: "tf", name: "Taxe foncière" }), charge(300, { id: "teom", name: "TEOM" })];
    const { results, warnings } = computeBuildingRegularization({
      periodStart: Y_START, periodEnd: Y_END, charges, buildingLots: single,
      leases: [lease({ leaseType: "HABITATION", tenantLabel: "Jean Dupont" })],
    });
    expect(results[0]!.totalCharges).toBe(300);
    const tf = results[0]!.categories.find((c) => c.categoryName === "Taxe foncière");
    expect(tf?.tenantShare).toBe(0);
    expect(tf?.excludedReason).toContain("TEOM");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Jean Dupont");
    expect(warnings[0]).toContain("pas récupérable");
  });

  it("bail commercial : la taxe foncière reste refacturable (L145-40-2 : à inventorier au bail)", () => {
    const single = [{ id: "A", area: 50, commonShares: 100 }];
    const { results, warnings } = computeBuildingRegularization({
      periodStart: Y_START, periodEnd: Y_END, charges: [charge(1500, { name: "Taxe foncière" })], buildingLots: single,
      leases: [lease({ leaseType: "COMMERCIAL_369" })],
    });
    expect(results[0]!.totalCharges).toBe(1500);
    expect(warnings).toHaveLength(0);
  });
});

describe("B5 — montants du document de régularisation", () => {
  it("bail soumis à TVA : 400 € HT → 80 € de TVA → 480 € TTC", () => {
    expect(regularizationAmounts(400, { vatApplicable: true, vatRate: 20 })).toEqual({ vatRate: 20, totalHT: 400, totalVAT: 80, totalTTC: 480 });
  });

  it("bail hors TVA : aucune TVA", () => {
    expect(regularizationAmounts(400, { vatApplicable: false, vatRate: 20 })).toEqual({ vatRate: 0, totalHT: 400, totalVAT: 0, totalTTC: 400 });
  });

  it("trop-perçu avec TVA : −150 € HT → −30 € → −180 € TTC", () => {
    expect(regularizationAmounts(-150, { vatApplicable: true, vatRate: 20 })).toEqual({ vatRate: 20, totalHT: -150, totalVAT: -30, totalTTC: -180 });
  });
});

describe("A94 — provisions appelées : toutes les formes produites par les générateurs", () => {
  const exitInvoice = {
    // Facture de sortie : 1ᵉʳ trimestre, sortie le 15/03, provision « Eau » 300 €/trim. proratisée.
    periodStart: new Date(2024, 0, 1),
    periodEnd: new Date(2024, 2, 15),
    lines: [
      { label: "Loyer Résidence – Lot A1 du 01/01/2024 au 15/03/2024 (prorata 75/91 j.)", totalHT: 2000 },
      { label: "Eau du 01/01/2024 au 15/03/2024 (prorata 75/91 j.)", totalHT: 250 },
    ],
  };

  it("scénario de l'audit : les 250 € proratisés de la facture de sortie sont détectés (0 € auparavant)", () => {
    expect(sumCalledProvisions([exitInvoice], ["Eau"], Y_START, Y_END)).toBe(250);
  });

  it("appel normal (génération manuelle, séparateur « — »)", () => {
    expect(isProvisionLine("Eau — janvier 2024", ["Eau"])).toBe(true);
  });

  it("appel du cron (séparateur « - »)", () => {
    expect(isProvisionLine("Eau - janvier 2024", ["Eau"])).toBe(true);
  });

  it("appel proratisé (entrée en cours de période : même libellé que l'appel normal)", () => {
    expect(isProvisionLine("Eau — 1er trimestre 2024", ["Eau"])).toBe(true);
  });

  it("facture de sortie (« <provision> du … au … (prorata …) »)", () => {
    expect(isProvisionLine("Eau du 01/01/2024 au 15/03/2024 (prorata 75/91 j.)", ["Eau"])).toBe(true);
  });

  it("relevé de gestion d'un mandataire (« Charges <lot> - <période> »)", () => {
    expect(isProvisionLine("Charges A1 - janvier 2024", ["Eau"])).toBe(true);
  });

  it("avoir d'annulation, avec ou sans préfixe « Avoir : »", () => {
    expect(isProvisionLine("Avoir : Eau du 01/01/2024 au 15/03/2024 (prorata 75/91 j.)", ["Eau"])).toBe(true);
    expect(isProvisionLine("Eau — janvier 2024", ["Eau"])).toBe(true);
  });

  it("insensible à la casse et aux accents du libellé de provision", () => {
    expect(isProvisionLine("électricité parties communes — mars 2024", ["Électricité parties communes"])).toBe(true);
  });

  it("jamais une ligne de régularisation ni une ligne de loyer", () => {
    expect(isProvisionLine("Régularisation de charges 2024 — trop-perçu de provisions", ["Eau"])).toBe(false);
    expect(isProvisionLine("Régularisation de charges 2024", ["Charges locatives"])).toBe(false);
    expect(isProvisionLine("Loyer Résidence – Lot A1 du 01/01/2024 au 15/03/2024 (prorata 75/91 j.)", ["Eau"])).toBe(false);
    // Libellé commençant comme la provision mais sans séparateur : autre ligne.
    expect(isProvisionLine("Eaux pluviales : travaux", ["Eau"])).toBe(false);
  });
});

describe("A95 — la somme répartie égale la charge au centime près", () => {
  const TWO_LOTS = [
    { id: "A", area: 50, commonShares: 500, number: "A" },
    { id: "B", area: 50, commonShares: 500, number: "B" },
  ];
  const fullYear = (id: string, lotId: string) => lease({ id, lotIds: [lotId] });

  it("scénario de l'audit : clé 50,2 % + 50,2 % sur 10 000 € → 5 000 € + 5 000 € (10 040 € auparavant)", () => {
    const key = [{ entries: [{ lotId: "A", percentage: 50.2 }, { lotId: "B", percentage: 50.2 }] }];
    const { results, warnings } = computeBuildingRegularization({
      periodStart: Y_START,
      periodEnd: Y_END,
      charges: [charge(10000, { allocationMethod: "PERSONNALISE", allocationKeys: key })],
      buildingLots: TWO_LOTS,
      leases: [fullYear("l-a", "A"), fullYear("l-b", "B")],
    });
    const total = results.reduce((s, r) => s + r.totalCharges, 0);
    expect(total).toBe(10000);
    expect(results.map((r) => r.totalCharges)).toEqual([5000, 5000]);
    expect(warnings.some((w) => w.includes("100,4 %"))).toBe(true);
  });

  it("tantièmes en tiers : 100 € → 33,34 + 33,33 + 33,33 = 100,00 €", () => {
    const lots = [
      { id: "A", area: 10, commonShares: 1 },
      { id: "B", area: 10, commonShares: 1 },
      { id: "C", area: 10, commonShares: 1 },
    ];
    const { results } = computeBuildingRegularization({
      periodStart: Y_START,
      periodEnd: Y_END,
      charges: [charge(100)],
      buildingLots: lots,
      leases: [fullYear("l-a", "A"), fullYear("l-b", "B"), fullYear("l-c", "C")],
    });
    expect(Math.round(results.reduce((s, r) => s + r.totalCharges, 0) * 100)).toBe(10000);
  });

  it("surfaces : 1 000 € sur 3 lots de 7 m² → somme exacte", () => {
    const lots = [
      { id: "A", area: 7, commonShares: 0 },
      { id: "B", area: 7, commonShares: 0 },
      { id: "C", area: 7, commonShares: 0 },
    ];
    const { results } = computeBuildingRegularization({
      periodStart: Y_START,
      periodEnd: Y_END,
      charges: [charge(1000, { allocationMethod: "SURFACE" })],
      buildingLots: lots,
      leases: [fullYear("l-a", "A"), fullYear("l-b", "B"), fullYear("l-c", "C")],
    });
    expect(Math.round(results.reduce((s, r) => s + r.totalCharges, 0) * 100)).toBe(100000);
  });
});

describe("A96 — clé personnalisée qui ne couvre pas tous les lots", () => {
  it("signale le lot C ajouté depuis, qui ne reçoit aucune part", () => {
    const lots = [
      { id: "A", area: 50, commonShares: 0, number: "A" },
      { id: "B", area: 50, commonShares: 0, number: "B" },
      { id: "C", area: 30, commonShares: 0, number: "C" },
    ];
    const key = [{ entries: [{ lotId: "A", percentage: 50 }, { lotId: "B", percentage: 50 }] }];
    const { warnings } = computeBuildingRegularization({
      periodStart: Y_START,
      periodEnd: Y_END,
      charges: [charge(1000, { name: "Eau", allocationMethod: "PERSONNALISE", allocationKeys: key })],
      buildingLots: lots,
      leases: [lease({ lotIds: ["C"] })],
    });
    expect(warnings).toContain(
      "Clé de répartition « Eau » : lot C ne figure pas dans la clé et ne reçoit aucune part. Mettez la clé à jour."
    );
  });
});

it("ventile le bail entre ses lots, sans répéter ses provisions", () => {
  const { results: [r] } = computeBuildingRegularization({
    periodStart: Y_START, periodEnd: Y_END, charges: [charge(1000)],
    buildingLots: LOTS, leases: [lease({ lotIds: ["A", "B"], calledProvisions: 120 })],
  });
  expect(r.lotCharges).toEqual([{ lotId: "A", amount: 100 }, { lotId: "B", amount: 200 }]);
  expect(r.balance).toBe(180);
});

describe("Contrôles du décompte annuel", () => {
  it("écarte le bail mobilité sans répartir sa quote-part entre les voisins", () => {
    const { results, warnings } = computeBuildingRegularization({
      periodStart: Y_START, periodEnd: Y_END, buildingLots: LOTS,
      charges: [charge(1000)],
      leases: [lease(), lease({ id: "mobile", leaseType: "MOBILITE", lotIds: ["B"], calledProvisions: 120 })],
    });
    expect(results).toHaveLength(1);
    expect(results[0].totalCharges).toBe(100);
    expect(warnings.join(" ")).toContain("25-18");
  });

  it("exclut la rubrique fiscale mixte et enregistre la clé réellement appliquée", () => {
    const { results, warnings } = computeBuildingRegularization({
      periodStart: Y_START, periodEnd: Y_END, buildingLots: LOTS.map(l => ({ ...l, commonShares: 0 })),
      charges: [charge(1000, { name: "Taxe foncière + TEOM" }), charge(200, { name: "TEOM" })],
      leases: [lease({ leaseType: "HABITATION" })],
    });
    expect(results[0].totalCharges).toBe(40);
    expect(results[0].categories[1]).toMatchObject({ allocationMethod: "SURFACE", allocationRate: 20 });
    expect(warnings.join(" ")).toContain("remplacement");
  });
});
