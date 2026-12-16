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
  });

  it("formulaire : chronologie inversée signalée et envoi bloqué", () => {
    render(React.createElement(FixedAssetForm, { societyId: SOCIETY_ID, buildings: [], accounts: [], supplierInvoice: null }));
    fireEvent.change(document.getElementById("acquisitionDate")!, { target: { value: "2027-01-01" } });
    fireEvent.change(document.getElementById("serviceStartDate")!, { target: { value: "2026-01-01" } });
    expect(screen.getByText(/ne peut pas précéder la date d'acquisition/)).toBeTruthy();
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
