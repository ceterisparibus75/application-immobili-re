/**
 * Audit A554 à A556 (16/12/2026) : chronologie acquisition / mise en service,
 * estimation annuelle avec valeur résiduelle, période de la dotation ramenée
 * au prorata d'une sortie. Chaque scénario de l'audit est inversé.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { createFixedAsset, postFixedAssetDepreciation } from "./fixed-asset";
import { FixedAssetForm } from "@/app/(app)/comptabilite/immobilisations/_components/fixed-asset-form";
import { buildLinearDepreciationSchedule } from "@/lib/fixed-assets";
import { buildFixedAssetDisposalPlan, FixedAssetDisposalError } from "@/lib/fixed-asset-disposal";
import { isDepreciationGenerationRefused } from "@/lib/fixed-asset-depreciation";
import { buildFiscalYearCloseChecklist } from "./accounting-shared";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const ASSET_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const BUILDING_ID = "clh3x2z4k0002qh8g7z1y2v3v";
const ACCOUNT_213 = "clh3x2z4k0003qh8g7z1y2v3w";
const ACCOUNT_281 = "clh3x2z4k0004qh8g7z1y2v3x";
const ACCOUNT_681 = "clh3x2z4k0005qh8g7z1y2v3y";

const input = {
  name: "Rénovation toiture",
  category: "FACADE_TOITURE",
  buildingId: BUILDING_ID,
  assetAccountId: ACCOUNT_213,
  depreciationAccountId: ACCOUNT_281,
  expenseAccountId: ACCOUNT_681,
  acquisitionDate: new Date("2027-01-01"),
  serviceStartDate: new Date("2026-01-01"),
  depreciableBase: 12000,
  residualValue: 0,
  durationMonths: 24,
} as const;

afterEach(() => cleanup());

// Définition commune des deux dates.
function expectDefinition(message: string | undefined) {
  expect(message).toContain("date de réception ou de transfert du bien");
  expect(message).toContain("procès-verbal de réception");
  expect(message).toContain("préremplie depuis la facture");
}
// Création : quoi faire et l'exemple, cohérent avec la définition (relecture R14).
function expectExplanatory(message: string | undefined) {
  expectDefinition(message);
  expect(message).toContain("corrigez l'une des deux dates");
  expect(message).toContain("réceptionnés le 15/11 et facturés le 10/12");
  expect(message).toContain("indiquez la date d'acquisition réelle (date de transfert, souvent la réception");
  expect(message).not.toContain("reportez la mise en service");
}
// Plan déjà enregistré : pas de « corrigez » (les dates ne se modifient pas),
// marche à suivre avec l'expert-comptable (relecture R14).
function expectPlanProcedure(message: string | undefined) {
  expectDefinition(message);
  expect(message).not.toContain("corrigez");
  expect(message).toContain("ne se modifient pas dans l'application");
  expect(message).toContain("expert-comptable");
  expect(message).toContain("ne reprenez pas les montants du plan, calculés depuis une date erronée");
}


describe("A554 — aucune dotation avant l'acquisition", () => {
  it("création refusée : mise en service (01/01/2026) avant l'acquisition (01/01/2027), rien n'est créé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_213, code: "213100", type: "2" },
      { id: ACCOUNT_281, code: "281310", type: "2" },
      { id: ACCOUNT_681, code: "681100", type: "6" },
    ] as never);
    prismaMock.fixedAsset.create.mockResolvedValue({ id: ASSET_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));

    const result = await createFixedAsset(SOCIETY_ID, input);

    expect(result.success).toBe(false);
    expect(result.error).toContain("ne peut pas précéder la date d'acquisition");
    expect(prismaMock.fixedAsset.create).not.toHaveBeenCalled();
  });

  it("mise en service le jour même de l'acquisition, ou après : acceptée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_213, code: "213100", type: "2" },
      { id: ACCOUNT_281, code: "281310", type: "2" },
      { id: ACCOUNT_681, code: "681100", type: "6" },
    ] as never);
    prismaMock.fixedAsset.create.mockResolvedValue({ id: ASSET_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));

    const sameDay = await createFixedAsset(SOCIETY_ID, { ...input, serviceStartDate: new Date("2027-01-01") });
    expect(sameDay.success).toBe(true);
  });

  it("plan existant à chronologie inversée : la dotation 2026 (6 000 €) n'est plus générée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const [line] = buildLinearDepreciationSchedule(input);
    prismaMock.fixedAsset.findFirst.mockResolvedValue({
      id: ASSET_ID,
      societyId: SOCIETY_ID,
      name: "Rénovation toiture",
      status: "ACTIVE",
      acquisitionDate: input.acquisitionDate,
      serviceStartDate: input.serviceStartDate,
      expenseAccountId: ACCOUNT_681,
      depreciationAccountId: ACCOUNT_281,
      depreciationLines: [{ ...line, id: "d1", status: "PLANNED", journalEntryId: null }],
    } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy26", isClosed: false } as never);
    prismaMock.fixedAssetDepreciationLine.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-1" } as never);

    const result = await postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 });

    expect(result.success).toBe(false);
    expect(result.error).toContain("précède la date d'acquisition");
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.fixedAssetDepreciationLine.updateMany).not.toHaveBeenCalled();
  });

  it("sortie d'un plan à chronologie inversée : refusée avec un message, pas de dotation avant l'acquisition", () => {
    expect(() =>
      buildFixedAssetDisposalPlan({
        asset: { ...input },
        lines: [],
        disposalDate: new Date("2027-03-15"),
      })
    ).toThrow(FixedAssetDisposalError);
    expect(() =>
      buildFixedAssetDisposalPlan({ asset: { ...input }, lines: [], disposalDate: new Date("2027-03-15") })
    ).toThrow(/précède la date d'acquisition/);
    try {
      buildFixedAssetDisposalPlan({ asset: { ...input }, lines: [], disposalDate: new Date("2027-03-15") });
    } catch (error) {
      expectPlanProcedure((error as Error).message);
    }
  });

  it("formulaire : chronologie inversée signalée et envoi bloqué", () => {
    render(React.createElement(FixedAssetForm, { societyId: SOCIETY_ID, buildings: [], accounts: [], supplierInvoice: null }));
    fireEvent.change(document.getElementById("acquisitionDate")!, { target: { value: "2027-01-01" } });
    fireEvent.change(document.getElementById("serviceStartDate")!, { target: { value: "2026-01-01" } });
    expect(screen.getByText(/ne peut pas précéder la date d'acquisition/)).toBeTruthy();
  });
});

describe("relecture R13 — plan déjà enregistré à chronologie inversée", () => {
  const fy2026 = { id: "fy26", year: 2026, isClosed: false, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31") };

  it("clôture : ses dotations (prévue et « comptabilisée » sans écriture) ne bloquent plus, avertissement « à régulariser » qui explique quoi faire", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue(fy2026 as never);
    prismaMock.journalEntry.count.mockResolvedValue(0);
    prismaMock.journalEntryLine.count.mockResolvedValue(0);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([]);
    prismaMock.fixedAssetDepreciationLine.findMany.mockResolvedValue([]);
    prismaMock.fixedAsset.count.mockResolvedValue(0);
    prismaMock.fixedAsset.findMany.mockResolvedValue([
      { id: ASSET_ID, name: "Rénovation toiture", acquisitionDate: input.acquisitionDate, serviceStartDate: input.serviceStartDate },
    ] as never);
    // Une dotation 2026 prévue et une dotation 2026 « POSTED » sans écriture
    // (A118), toutes deux sur le plan inversé.
    prismaMock.fixedAssetDepreciationLine.count.mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
      const assetWhere = (where.fixedAsset ?? {}) as { id?: { in?: string[]; notIn?: string[] }; status?: { in?: string[] } };
      if (assetWhere.status?.in) return 0; // actifs sortis
      if (assetWhere.id?.notIn?.includes(ASSET_ID)) return 0;
      if (assetWhere.id?.in) {
        if (!assetWhere.id.in.includes(ASSET_ID)) return 0;
        if (where.status === "PLANNED") return 1;
        if (where.status === "POSTED" && where.journalEntryId === null) return 1;
        return 0;
      }
      if (where.status === "PLANNED") return 1;
      if (where.status === "POSTED" && where.journalEntryId === null) return 1;
      return 0;
    }) as never);

    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy2026.id, prismaMock as never);
    const check = checklist?.checks.find((c) => c.key === "depreciation");

    expect(check?.status).toBe("WARNING");
    expect(checklist?.canClose).toBe(true);
    expect(checklist?.unpostedDepreciations).toBe(0);
    // Relecture R14 : les deux comptages sont distincts et nommés exactement.
    expect(check?.detail).toContain("Rénovation toiture : 1 dotation(s) prévue(s) non générée(s) et 1 dotation(s) marquée(s) comptabilisée(s) sans écriture");
    expect(check?.detail).not.toContain("2 dotation(s)");
    expect(check?.detail).toContain("ne reprenez pas les montants du plan, calculés depuis une date erronée");
    expect(check?.detail).toContain("précède la date d'acquisition");
    expect(check?.detail).toContain("la clôture ne peut donc pas l'exiger");
    expect(check?.detail).toContain("Avec l'expert-comptable");
    expect(check?.detail).not.toContain("à poster via Immobilisations");
    expect(check?.detail).not.toContain("régénérez-les");
  });

  it("bouton de génération masqué quand la génération sera refusée (chronologie inversée ou actif sorti)", () => {
    const dates = { acquisitionDate: input.acquisitionDate, serviceStartDate: input.serviceStartDate };
    expect(isDepreciationGenerationRefused({ status: "ACTIVE", ...dates })).toBe(true);
    expect(isDepreciationGenerationRefused({ status: "DISPOSED", acquisitionDate: dates.acquisitionDate, serviceStartDate: dates.acquisitionDate })).toBe(true);
    expect(isDepreciationGenerationRefused({ status: "ACTIVE", acquisitionDate: dates.acquisitionDate, serviceStartDate: dates.acquisitionDate })).toBe(false);
  });
});

describe("décision du 16/12/2026 « Message explicatif » — mise en service antérieure à l'acquisition", () => {
  // Le message explique la mise en service (réception ou transfert, procès-verbal),
  // l'acquisition préremplie depuis la facture, dit quoi faire et donne l'exemple.
  it("création refusée avec le message explicatif", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    const result = await createFixedAsset(SOCIETY_ID, input);
    expect(result.success).toBe(false);
    expectExplanatory(result.error);
  });

  it("génération refusée : définition des dates et marche à suivre, sans « corrigez »", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const [line] = buildLinearDepreciationSchedule(input);
    prismaMock.fixedAsset.findFirst.mockResolvedValue({
      id: ASSET_ID,
      societyId: SOCIETY_ID,
      name: "Rénovation toiture",
      status: "ACTIVE",
      acquisitionDate: input.acquisitionDate,
      serviceStartDate: input.serviceStartDate,
      depreciationLines: [{ ...line, id: "d1", status: "PLANNED", journalEntryId: null }],
    } as never);
    const result = await postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 });
    expect(result.success).toBe(false);
    expectPlanProcedure(result.error);
  });

  it("formulaire : message explicatif sous le champ et date d'acquisition préremplie depuis la facture signalée", () => {
    const invoice = {
      id: "inv",
      supplierName: "Couvreur",
      invoiceNumber: "F-12",
      invoiceDate: new Date("2026-12-10"),
      amountHT: 12000,
      amountTTC: 14400,
      description: "Toiture",
      buildingId: null,
      accountingAccountId: null,
      journalEntryId: null,
      accountingAccount: null,
    };
    render(React.createElement(FixedAssetForm, { societyId: SOCIETY_ID, buildings: [], accounts: [], supplierInvoice: invoice }));
    // Les deux dates sont préremplies depuis la facture (relecture R14).
    expect(screen.getAllByText("Préremplie depuis la facture : à vérifier")).toHaveLength(2);
    fireEvent.change(document.getElementById("serviceStartDate")!, { target: { value: "2026-11-15" } });
    expect(screen.getAllByText("Préremplie depuis la facture : à vérifier")).toHaveLength(1);
    expectExplanatory(screen.getByRole("alert").textContent ?? undefined);
    // Date corrigée par l'utilisateur : l'indication disparaît.
    fireEvent.change(document.getElementById("acquisitionDate")!, { target: { value: "2026-11-15" } });
    expect(screen.queryByText("Préremplie depuis la facture : à vérifier")).toBeNull();
  });

  it("sans facture, aucune indication de préremplissage", () => {
    render(React.createElement(FixedAssetForm, { societyId: SOCIETY_ID, buildings: [], accounts: [], supplierInvoice: null }));
    expect(screen.queryByText("Préremplie depuis la facture : à vérifier")).toBeNull();
  });
});

describe("A555 — estimation annuelle avec valeur résiduelle", () => {
  it("12 000 € − 3 000 € sur 120 mois : 900 € par an, comme le plan", () => {
    render(React.createElement(FixedAssetForm, { societyId: SOCIETY_ID, buildings: [], accounts: [], supplierInvoice: null }));
    for (const [id, value] of [["depreciableBase", "12000"], ["durationMonths", "120"], ["residualValue", "3000"]]) {
      fireEvent.change(document.getElementById(id)!, { target: { value } });
    }
    const shown = () =>
      screen.getByText("Dotation annuelle indicative").nextElementSibling!.textContent!.replace(/\s/g, "");
    const schedule = buildLinearDepreciationSchedule({
      depreciableBase: 12000,
      residualValue: 3000,
      serviceStartDate: new Date("2026-01-01"),
      durationMonths: 120,
    });
    expect(schedule[0].amount).toBe(900);
    expect(shown()).toBe("900,00€");
    // Recalculée dès que la valeur résiduelle change.
    fireEvent.change(document.getElementById("residualValue")!, { target: { value: "0" } });
    expect(shown()).toBe("1200,00€");
  });
});
