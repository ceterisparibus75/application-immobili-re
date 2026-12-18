import { describe, expect, it } from "vitest";
import { buildLinearDepreciationSchedule } from "@/lib/fixed-assets";
import {
  buildDisposalExitLines,
  buildDisposalSaleLines,
  buildFixedAssetDisposalPlan,
  depreciationCentsUntil,
  FixedAssetDisposalError,
  pickAccountByPrefix,
  restoredLinesAfterDisposal,
  type DisposalLineState,
} from "@/lib/fixed-asset-disposal";

const asset = {
  depreciableBase: 12000,
  residualValue: 0,
  serviceStartDate: new Date("2026-01-01"),
  acquisitionDate: new Date("2026-01-01"),
  durationMonths: 120, // 1 200 € par an, 100 € par mois
};

function linesFrom(input: typeof asset, posted: number[] = []): DisposalLineState[] {
  return buildLinearDepreciationSchedule(input).map((line) => ({
    id: `l${line.fiscalYear}`,
    fiscalYear: line.fiscalYear,
    amount: line.amount,
    status: posted.includes(line.fiscalYear) ? "POSTED" : "PLANNED",
    journalEntryId: posted.includes(line.fiscalYear) ? `e${line.fiscalYear}` : null,
  }));
}

describe("depreciationCentsUntil — prorata jusqu'à la sortie", () => {
  it("cumul au 31/12 = cumul du plan (mois entiers)", () => {
    expect(depreciationCentsUntil(asset, new Date("2026-12-31"))).toBe(120000);
    expect(depreciationCentsUntil(asset, new Date("2027-12-31"))).toBe(240000);
  });

  it("mois de sortie au prorata des jours (15/03 : 2 mois + 15/31 de 100 €)", () => {
    // 200 € + round(10 000 × 15 / 31) = 200 € + 48,39 €
    expect(depreciationCentsUntil(asset, new Date("2027-03-15"))).toBe(120000 + 20000 + 4839);
  });

  it("février bissextile : 29 jours", () => {
    expect(depreciationCentsUntil(asset, new Date("2028-02-29"))).toBe(240000 + 10000 + 10000);
    expect(depreciationCentsUntil(asset, new Date("2028-02-14"))).toBe(240000 + 10000 + Math.round((10000 * 14) / 29));
  });

  it("avant la mise en service : 0 ; après la fin du plan : base − valeur résiduelle", () => {
    expect(depreciationCentsUntil({ ...asset, serviceStartDate: new Date("2026-06-01") }, new Date("2026-05-31"))).toBe(0);
    expect(depreciationCentsUntil({ ...asset, residualValue: 2000 }, new Date("2040-01-01"))).toBe(1000000);
  });

  it("reste cohérent avec le plan en centimes sur une base indivisible (1 005 € sur 600 mois)", () => {
    const odd = { ...asset, depreciableBase: 1005, durationMonths: 600 };
    const schedule = buildLinearDepreciationSchedule(odd);
    for (const line of schedule.slice(0, 5)) {
      expect(depreciationCentsUntil(odd, new Date(Date.UTC(line.fiscalYear, 11, 31)))).toBe(
        Math.round(line.accumulatedAmount * 100)
      );
    }
  });
});

describe("buildFixedAssetDisposalPlan", () => {
  it("vente le 15/03/2027 avec prix : dotation complémentaire, sortie et produit en centimes", () => {
    const plan = buildFixedAssetDisposalPlan({
      asset,
      lines: linesFrom(asset, [2026]),
      disposalDate: new Date("2027-03-15"),
      salePrice: 11000,
    });
    expect(plan.disposalYear).toBe(2027);
    expect(plan.complementCents).toBe(24839);
    expect(plan.accumulatedCents).toBe(144839);
    expect(plan.grossCents).toBe(1200000);
    expect(plan.netBookValueCents).toBe(1055161);
    expect(plan.priceCents).toBe(1100000);
    expect(plan.disposalLine).toEqual({
      id: "l2027",
      amount: 248.39,
      accumulatedAmount: 1448.39,
      netBookValue: 10551.61,
      periodEnd: new Date("2027-03-15T23:59:59.999Z"),
      skip: false,
    });
    expect(plan.skippedLineIds).toHaveLength(8); // 2028 à 2035
    expect(plan.skippedLineIds).not.toContain("l2027");
  });

  it("mise au rebut sans prix : pas de produit de cession", () => {
    const plan = buildFixedAssetDisposalPlan({
      asset,
      lines: linesFrom(asset, [2026]),
      disposalDate: new Date("2027-03-15"),
    });
    expect(plan.priceCents).toBeNull();
  });

  it("exercice décalé : la dotation civile de l'année de sortie est au prorata, quel que soit l'exercice", () => {
    // Exercice du 01/07/2026 au 30/06/2027 : la dotation 2026 est passée au
    // 31/12/2026, la sortie du 31/05/2027 porte 5 mois de 2027.
    const plan = buildFixedAssetDisposalPlan({
      asset,
      lines: linesFrom(asset, [2026]),
      disposalDate: new Date("2027-05-31"),
    });
    expect(plan.complementCents).toBe(50000);
    expect(plan.disposalLine?.accumulatedAmount).toBe(1700);
  });

  it("refuse une sortie quand une dotation antérieure n'est pas comptabilisée", () => {
    expect(() =>
      buildFixedAssetDisposalPlan({ asset, lines: linesFrom(asset), disposalDate: new Date("2027-03-15") })
    ).toThrow(/Générez d'abord la dotation 2026/);
  });

  it("refuse si la dotation de l'année est déjà passée pour l'année entière", () => {
    expect(() =>
      buildFixedAssetDisposalPlan({ asset, lines: linesFrom(asset, [2026, 2027]), disposalDate: new Date("2027-03-15") })
    ).toThrow(FixedAssetDisposalError);
  });

  it("sortie le 31/12 après la dotation de l'année : aucune dotation complémentaire", () => {
    const plan = buildFixedAssetDisposalPlan({
      asset,
      lines: linesFrom(asset, [2026, 2027]),
      disposalDate: new Date("2027-12-31"),
    });
    expect(plan.complementCents).toBe(0);
    expect(plan.disposalLine).toBeNull();
    expect(plan.accumulatedCents).toBe(240000);
  });

  it("refuse une dotation postérieure déjà comptabilisée et une date avant l'acquisition", () => {
    expect(() =>
      buildFixedAssetDisposalPlan({ asset, lines: linesFrom(asset, [2026, 2028]), disposalDate: new Date("2027-03-15") })
    ).toThrow(/2028 est déjà comptabilisée/);
    expect(() =>
      buildFixedAssetDisposalPlan({ asset, lines: linesFrom(asset), disposalDate: new Date("2025-12-31") })
    ).toThrow(/précéder la date d'acquisition/);
  });

  it("actif totalement amorti, sorti après la fin du plan : VNC = valeur résiduelle", () => {
    const short = { ...asset, durationMonths: 12, residualValue: 500 };
    const plan = buildFixedAssetDisposalPlan({
      asset: short,
      lines: linesFrom(short, [2026]),
      disposalDate: new Date("2028-06-30"),
    });
    expect(plan.complementCents).toBe(0);
    expect(plan.accumulatedCents).toBe(1150000);
    expect(plan.netBookValueCents).toBe(50000);
  });
});

describe("lignes des écritures", () => {
  it("sortie : 28 au débit (cumul), 675 au débit (VNC), 2 au crédit (brut), équilibrée", () => {
    const lines = buildDisposalExitLines({
      plan: { accumulatedCents: 144839, netBookValueCents: 1055161, grossCents: 1200000 },
      assetAccountId: "a213",
      depreciationAccountId: "a281",
      netBookValueAccountId: "a675",
      assetName: "Toiture",
    });
    expect(lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      ["a281", 1448.39, 0],
      ["a675", 10551.61, 0],
      ["a213", 0, 12000],
    ]);
  });

  it("omet les montants nuls (actif jamais amorti ; actif totalement amorti sans valeur résiduelle)", () => {
    const base = { assetAccountId: "a", depreciationAccountId: "d", netBookValueAccountId: "v", assetName: "x" };
    expect(buildDisposalExitLines({ ...base, plan: { accumulatedCents: 0, netBookValueCents: 100, grossCents: 100 } })).toHaveLength(2);
    expect(buildDisposalExitLines({ ...base, plan: { accumulatedCents: 100, netBookValueCents: 0, grossCents: 100 } })).toHaveLength(2);
  });

  it("cession : 462 au débit, 775 au crédit", () => {
    expect(
      buildDisposalSaleLines({ priceCents: 1100000, receivableAccountId: "a462", proceedsAccountId: "a775", assetName: "x" })
        .map((l) => [l.accountId, l.debit, l.credit])
    ).toEqual([
      ["a462", 11000, 0],
      ["a775", 0, 11000],
    ]);
  });
});

describe("annulation et comptes", () => {
  it("restaure les dotations du plan d'origine à partir de l'année de sortie", () => {
    const restored = restoredLinesAfterDisposal(asset, 2027);
    expect(restored.has(2026)).toBe(false);
    expect(restored.get(2027)).toEqual({
      amount: 1200,
      accumulatedAmount: 2400,
      netBookValue: 9600,
      periodEnd: new Date("2027-12-31T23:59:59.999Z"),
    });
    expect(restored.size).toBe(9);
  });

  it("choisit le compte le plus général du préfixe", () => {
    expect(pickAccountByPrefix([{ code: "675200" }, { code: "6752" }, { code: "675" }], "675")?.code).toBe("675");
    expect(pickAccountByPrefix([{ code: "775000" }], "675")).toBeNull();
  });
});

describe("relecture A363 — aucune dotation avant le jour de mise en service", () => {
  const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);
  const asset = { depreciableBase: 12000, residualValue: 0, serviceStartDate: utc("2026-03-20"), durationMonths: 120, acquisitionDate: utc("2026-03-01") };

  it("mise en service le 20/03/2026, sortie le 10/03/2026 : 0 € (et non 32,26 €)", () => {
    expect(depreciationCentsUntil(asset, utc("2026-03-10"))).toBe(0);
    expect(depreciationCentsUntil(asset, utc("2026-03-19"))).toBe(0);
  });

  it("le jour même de la mise en service, la règle du plan s'applique de nouveau", () => {
    expect(depreciationCentsUntil(asset, utc("2026-03-20"))).toBeGreaterThan(0);
  });

  it("la sortie avant mise en service ne crée aucune dotation complémentaire", () => {
    const plan = buildFixedAssetDisposalPlan({
      asset,
      lines: [{ id: "l2026", fiscalYear: 2026, amount: 1000, status: "PLANNED", journalEntryId: null }],
      disposalDate: utc("2026-03-10"),
      salePrice: null,
    });
    expect(plan.complementCents).toBe(0);
    expect(plan.accumulatedCents).toBe(0);
    expect(plan.disposalLine).toMatchObject({ amount: 0, skip: true });
    // Relecture R13 : la ligne sautée garde sa fin de période d'origine (la
    // fiche affichait « 20/03/2026 – 10/03/2026 »).
    expect(plan.disposalLine?.periodEnd).toBeNull();
  });

  it("une dotation ramenée au prorata (non sautée) finit toujours le jour de sortie", () => {
    const plan = buildFixedAssetDisposalPlan({
      asset,
      lines: [{ id: "l2026", fiscalYear: 2026, amount: 1000, status: "PLANNED", journalEntryId: null }],
      disposalDate: utc("2026-05-10"),
      salePrice: null,
    });
    expect(plan.disposalLine?.skip).toBe(false);
    expect(plan.disposalLine?.periodEnd?.toISOString()).toBe("2026-05-10T23:59:59.999Z");
  });

  it("dotation de l'année validée au-delà du prorata : message sans « supprimez son brouillon »", () => {
    const run = (entryValidated: boolean | undefined) => {
      try {
        buildFixedAssetDisposalPlan({
          asset,
          lines: [{ id: "l2026", fiscalYear: 2026, amount: 1000, status: "POSTED", journalEntryId: "e1", entryValidated }],
          disposalDate: utc("2026-03-10"),
          salePrice: null,
        });
        return "";
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(run(true)).toContain("validée et ne se supprime plus");
    expect(run(true)).not.toContain("supprimez son brouillon");
    expect(run(false)).toContain("supprimez son brouillon depuis le journal");
    expect(run(undefined)).toContain("si elle est validée");
  });
});
