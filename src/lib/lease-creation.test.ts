// Scénarios de l'audit Codex du 16/12/2026 (A210 à A213) sur les parcours de
// création de bail, et cohérence : les quatre parcours passent par le service
// commun `src/lib/lease-creation.ts`.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";
import { checkSubscriptionActive, getLotQuota } from "@/lib/plan-limits";
import { importFromPdf, createFullLease, type ImportInput } from "@/actions/import";
import { createLease } from "@/actions/lease";
import type { CreateLeaseInput } from "@/validations/lease";
import { computeLeaseEndDate } from "@/lib/lease-creation";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

const SOCIETY_ID = "society-1";
const BUILDING_ID = "cbuilding01";
const OTHER_BUILDING_ID = "cbuilding02";
const LOT_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const SECONDARY_LOT_ID = "clh3x2z4k0002qh8g7z1y2v3w";
const TENANT_ID = "clh3x2z4k0001qh8g7z1y2v3u";

function importInput(overrides: Partial<ImportInput> = {}): ImportInput {
  return {
    building: { existingId: BUILDING_ID, name: "", addressLine1: "", city: "", postalCode: "", buildingType: "BUREAU" },
    lot: { number: "A2", lotType: "BUREAUX", area: 40 },
    tenant: { entityType: "PERSONNE_MORALE", companyName: "ACME", email: "a@acme.fr" },
    lease: {
      leaseType: "COMMERCIAL_369",
      startDate: "2026-01-01",
      durationMonths: 108,
      baseRentHT: 1000,
      depositAmount: 3000,
      paymentFrequency: "MENSUEL",
      vatApplicable: true,
      vatRate: 20,
      rentFreeMonths: 0,
      entryFee: 0,
    },
    ...overrides,
  };
}

const quickInput = {
  lotIds: [LOT_ID],
  tenantId: TENANT_ID,
  leaseType: "COMMERCIAL_369",
  startDate: "2026-01-01",
  durationMonths: 108,
  baseRentHT: 1000,
  depositAmount: 3000,
  paymentFrequency: "MENSUEL",
  vatApplicable: true,
  vatRate: 20,
} as unknown as CreateLeaseInput;

function activeLeaseOn(lotId: string) {
  return {
    id: "clease-existing",
    lotId,
    status: "EN_COURS",
    startDate: new Date("2025-01-01"),
    entryDate: null,
    endDate: new Date("2034-01-01"),
    exitDate: null,
    leaseLots: [{ lotId }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuthSession(UserRole.GESTIONNAIRE);
  prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
  prismaMock.lot.findFirst.mockResolvedValue(null); // aucun lot du même numéro
  prismaMock.lot.create.mockResolvedValue({ id: LOT_ID } as never);
  prismaMock.tenant.create.mockResolvedValue({ id: TENANT_ID } as never);
  prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_ID } as never);
  prismaMock.lease.findMany.mockResolvedValue([] as never);
  prismaMock.lease.create.mockResolvedValue({ id: "clease-new" } as never);
  prismaMock.lot.updateMany.mockResolvedValue({ count: 1 } as never);
  prismaMock.lot.update.mockResolvedValue({} as never);
  vi.mocked(checkSubscriptionActive).mockResolvedValue({ active: true } as never);
  vi.mocked(getLotQuota).mockResolvedValue({ limited: false });
});

// ─── A210 : abonnement et plafond de lots quand un lot est créé ──────────────

describe("A210 — abonnement et plafond de lots", () => {
  it("import PDF : plan Starter à 20/20 lots, création d'un 21e lot refusée", async () => {
    vi.mocked(getLotQuota).mockResolvedValue({ limited: true, maxLots: 20, planName: "Starter", used: 20, remaining: 0 });
    const r = await importFromPdf(SOCIETY_ID, importInput());
    expect(r).toEqual({ success: false, error: "Limite de 20 lots atteinte pour le plan Starter. Passez au plan supérieur." });
    expect(prismaMock.lot.create).not.toHaveBeenCalled();
    expect(prismaMock.lease.create).not.toHaveBeenCalled();
  });

  it("bail complet avec un nouveau lot : même plafond", async () => {
    vi.mocked(getLotQuota).mockResolvedValue({ limited: true, maxLots: 20, planName: "Starter", used: 20, remaining: 0 });
    const r = await createFullLease(SOCIETY_ID, importInput());
    expect(r.success).toBe(false);
    expect(prismaMock.lot.create).not.toHaveBeenCalled();
  });

  it("plafond recompté sous verrou consultatif : 19/20 au départ, 20/20 dans la transaction → refus", async () => {
    vi.mocked(getLotQuota).mockResolvedValue({ limited: true, maxLots: 20, planName: "Starter", used: 19, remaining: 1 });
    prismaMock.lot.count.mockResolvedValue(20 as never);
    const r = await importFromPdf(SOCIETY_ID, importInput());
    expect(r.success).toBe(false);
    expect(r.error).toContain("Limite de 20 lots");
    expect(prismaMock.$executeRaw).toHaveBeenCalled();
    expect(prismaMock.lot.create).not.toHaveBeenCalled();
  });

  it("abonnement inactif : import refusé", async () => {
    vi.mocked(checkSubscriptionActive).mockResolvedValue({ active: false, message: "Votre essai gratuit a expiré." } as never);
    const r = await importFromPdf(SOCIETY_ID, importInput());
    expect(r).toEqual({ success: false, error: "Votre essai gratuit a expiré." });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("société couverte par l'abonnement du propriétaire : le plafond lu est celui du plan effectif (getLotQuota)", async () => {
    // getLotQuota tient compte de la couverture par le propriétaire : plan Pro, 50 lots.
    vi.mocked(getLotQuota).mockResolvedValue({ limited: true, maxLots: 50, planName: "Pro", used: 20, remaining: 30 });
    prismaMock.lot.count.mockResolvedValue(20 as never);
    const r = await importFromPdf(SOCIETY_ID, importInput());
    expect(r.success).toBe(true);
    expect(getLotQuota).toHaveBeenCalledWith(SOCIETY_ID);
  });

  it("lot existant : aucun plafond consulté", async () => {
    prismaMock.lot.findMany.mockResolvedValue([{ id: LOT_ID, buildingId: BUILDING_ID, number: "A1" }] as never);
    const r = await importFromPdf(SOCIETY_ID, importInput({ lot: { existingId: LOT_ID, number: "A1", lotType: "BUREAUX", area: 40 } }));
    expect(r.success).toBe(true);
    expect(getLotQuota).not.toHaveBeenCalled();
  });
});

// ─── A211 : verrou et contrôle des lots dans la transaction ──────────────────

describe("A211 — deux créations simultanées sur le même lot", () => {
  it("import PDF : verrou de ligne sur le lot principal ET les secondaires avant le contrôle d'occupation", async () => {
    prismaMock.lot.findMany.mockResolvedValue([
      { id: LOT_ID, buildingId: BUILDING_ID, number: "A1" },
      { id: SECONDARY_LOT_ID, buildingId: BUILDING_ID, number: "P1" },
    ] as never);
    const order: string[] = [];
    prismaMock.$queryRaw.mockImplementation((async (...args: unknown[]) => {
      if (typeof (args[0] as { sql?: unknown }).sql === "string") {
        order.push("numero"); // attribution du numéro de bail (lease-numbering.ts)
        return [{ value: 1, leasePrefix: null, name: null }];
      }
      order.push(`lock:${String(args[1])}`);
      return [];
    }) as never);
    prismaMock.lease.findMany.mockImplementation((async () => {
      order.push("check");
      return [];
    }) as never);
    const r = await importFromPdf(
      SOCIETY_ID,
      importInput({ lot: { existingId: LOT_ID, number: "A1", lotType: "BUREAUX", area: 40 }, secondaryLotIds: [SECONDARY_LOT_ID] }),
    );
    expect(r.success).toBe(true);
    // Numéro attribué en dernier, une fois les lots verrouillés et contrôlés.
    expect(order).toEqual([`lock:${LOT_ID}`, `lock:${SECONDARY_LOT_ID}`, "check", "numero"]);
  });

  it("la seconde création voit, sous verrou, le bail de la première : refus, aucun bail créé", async () => {
    prismaMock.lot.findMany.mockResolvedValue([{ id: LOT_ID, buildingId: BUILDING_ID, number: "A1" }] as never);
    prismaMock.lease.findMany.mockResolvedValue([activeLeaseOn(LOT_ID)] as never);
    const r = await importFromPdf(SOCIETY_ID, importInput({ lot: { existingId: LOT_ID, number: "A1", lotType: "BUREAUX", area: 40 } }));
    expect(r).toEqual({ success: false, error: "Le(s) lot(s) A1 ont déjà un bail actif. Résiliez-le avant d'en créer un nouveau." });
    expect(prismaMock.lease.create).not.toHaveBeenCalled();
  });

  it("bail complet : lot secondaire déjà loué (relation LeaseLot) refusé sous verrou", async () => {
    prismaMock.lot.findMany.mockResolvedValue([
      { id: LOT_ID, buildingId: BUILDING_ID, number: "A1" },
      { id: SECONDARY_LOT_ID, buildingId: BUILDING_ID, number: "P1" },
    ] as never);
    prismaMock.lease.findMany.mockResolvedValue([{ ...activeLeaseOn("clot-autre"), leaseLots: [{ lotId: SECONDARY_LOT_ID }] }] as never);
    const r = await createFullLease(
      SOCIETY_ID,
      importInput({ lot: { existingId: LOT_ID, number: "A1", lotType: "BUREAUX", area: 40 }, secondaryLotIds: [SECONDARY_LOT_ID] }),
    );
    expect(r.success).toBe(false);
    expect(r.error).toContain("P1 ont déjà un bail actif");
  });
});

// ─── A212 : date de fin bornée au dernier jour du mois ───────────────────────

describe("A212 — date de fin", () => {
  it("convention : début + durée, bornée en fin de mois", () => {
    expect(computeLeaseEndDate(new Date("2026-01-31"), 1).toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(computeLeaseEndDate(new Date("2028-01-31"), 1).toISOString().slice(0, 10)).toBe("2028-02-29");
    expect(computeLeaseEndDate(new Date("2026-01-01"), 36).toISOString().slice(0, 10)).toBe("2029-01-01");
    expect(computeLeaseEndDate(new Date("2026-08-31"), 6).toISOString().slice(0, 10)).toBe("2027-02-28");
  });

  it("import PDF : bail d'un mois du 31/01/2026 → fin le 28/02/2026 (et non le 03/03/2026)", async () => {
    const r = await importFromPdf(
      SOCIETY_ID,
      importInput({ lease: { ...importInput().lease, leaseType: "PRECAIRE", startDate: "2026-01-31", durationMonths: 1, depositAmount: 0 } }),
    );
    expect(r.success).toBe(true);
    const data = prismaMock.lease.create.mock.calls[0][0].data as { endDate: Date };
    expect(data.endDate.toISOString().slice(0, 10)).toBe("2026-02-28");
  });

  it("bail rapide : même date de fin", async () => {
    prismaMock.lot.findMany.mockResolvedValue([{ id: LOT_ID, buildingId: BUILDING_ID, number: "A1" }] as never);
    const r = await createLease(SOCIETY_ID, { ...quickInput, leaseType: "PRECAIRE", startDate: "2026-01-31", durationMonths: 1, depositAmount: 0 } as CreateLeaseInput);
    expect(r.success).toBe(true);
    const data = prismaMock.lease.create.mock.calls[0][0].data as { endDate: Date };
    expect(data.endDate.toISOString().slice(0, 10)).toBe("2026-02-28");
  });
});

// ─── A213 : lots secondaires d'un autre immeuble ─────────────────────────────

describe("A213 — lot secondaire d'un autre immeuble que le lot principal", () => {
  const lots = [
    { id: LOT_ID, buildingId: BUILDING_ID, number: "A1" },
    { id: SECONDARY_LOT_ID, buildingId: OTHER_BUILDING_ID, number: "P1" },
  ];

  it("refusé sans choix explicite (bail complet après changement d'immeuble)", async () => {
    prismaMock.lot.findMany.mockResolvedValue(lots as never);
    const r = await createFullLease(
      SOCIETY_ID,
      importInput({ lot: { existingId: LOT_ID, number: "A1", lotType: "BUREAUX", area: 40 }, secondaryLotIds: [SECONDARY_LOT_ID] }),
    );
    expect(r.success).toBe(false);
    expect(r.error).toContain("Le(s) lot(s) P1 appartiennent à un autre immeuble que le lot principal");
    expect(prismaMock.lease.create).not.toHaveBeenCalled();
  });

  it("accepté avec « Associer des lots de plusieurs immeubles » coché", async () => {
    prismaMock.lot.findMany.mockResolvedValue(lots as never);
    const r = await createFullLease(
      SOCIETY_ID,
      importInput({
        lot: { existingId: LOT_ID, number: "A1", lotType: "BUREAUX", area: 40 },
        secondaryLotIds: [SECONDARY_LOT_ID],
        allowMultiBuilding: true,
      }),
    );
    expect(r.success).toBe(true);
    const data = prismaMock.lease.create.mock.calls[0][0].data as { leaseLots: { create: { lotId: string; isPrimary: boolean }[] } };
    expect(data.leaseLots.create).toEqual([
      { lotId: LOT_ID, isPrimary: true },
      { lotId: SECONDARY_LOT_ID, isPrimary: false },
    ]);
  });

  it("bail rapide : même règle", async () => {
    prismaMock.lot.findMany.mockResolvedValue(lots as never);
    const refused = await createLease(SOCIETY_ID, { ...quickInput, lotIds: [LOT_ID, SECONDARY_LOT_ID] } as CreateLeaseInput);
    expect(refused.success).toBe(false);
    const accepted = await createLease(SOCIETY_ID, { ...quickInput, lotIds: [LOT_ID, SECONDARY_LOT_ID], allowMultiBuilding: true } as CreateLeaseInput);
    expect(accepted.success).toBe(true);
  });
});

// ─── Création complète et atomique ───────────────────────────────────────────

describe("service commun — bail, titulaire, LeaseLot et lots dans une seule transaction", () => {
  it("import PDF : historique du titulaire et numéro de bail créés comme pour le bail rapide", async () => {
    const r = await importFromPdf(SOCIETY_ID, importInput());
    expect(r.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.leaseTenantHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ societyId: SOCIETY_ID, leaseId: "clease-new", tenantId: TENANT_ID }),
    });
    const data = prismaMock.lease.create.mock.calls[0][0].data as { leaseNumber: string | null; vatRate: number };
    expect(data.leaseNumber).toMatch(/^BAIL-\d{4}-\d{4}$/);
    expect(data.vatRate).toBe(20);
  });
});

// ─── Cohérence : les quatre parcours appellent le service commun ─────────────

const ROOT = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("cohérence — un seul service de création de bail", () => {
  const paths: Record<string, string> = {
    "bail rapide": "actions/lease-mutations.ts",
    "bail complet et import PDF": "actions/import-pdf.ts",
    démonstration: "lib/onboarding-demo.ts",
  };

  for (const [label, file] of Object.entries(paths)) {
    it(`${label} (${file}) passe par src/lib/lease-creation.ts`, () => {
      const source = readFileSync(join(ROOT, file), "utf8");
      expect(source).toContain('from "@/lib/lease-creation"');
      expect(source).toMatch(/createLeaseWithService\(|createLeaseInTransaction\(/);
    });
  }

  it("le bail complet appelle createFullLease, l'import appelle importFromPdf, la démonstration createDemoData", () => {
    // Depuis A264, la route ouvre la société de démonstration dédiée, qui charge les données par createDemoData.
    expect(readFileSync(join(ROOT, "lib/demo-society-service.ts"), "utf8")).toContain("createDemoData(");
    expect(readFileSync(join(ROOT, "app/(app)/baux/nouveau/complet/page.tsx"), "utf8")).toContain("createFullLease(");
    expect(readFileSync(join(ROOT, "app/(app)/import/page.tsx"), "utf8")).toContain("importFromPdf(");
  });

  it("aucun autre fichier ne crée de bail, de LeaseLot ni d'historique initial directement", () => {
    const offenders = sourceFiles(ROOT)
      .filter((path) => !path.endsWith(join("lib", "lease-creation.ts")))
      .filter((path) => /\b(?:prisma|tx)\.lease\.create\(/.test(readFileSync(path, "utf8")))
      .map((path) => relative(ROOT, path));
    expect(offenders).toEqual([]);
  });
});

// ─── Décision « Prévenir aussi » (17/12/2026) : lot créé avec le bail ─────────

describe("lot créé avec le bail au-delà de la formule de l'état final (relecture R17)", () => {
  const warning = "Au-delà de votre formule après le 10/01/2027 : … « SCI A » en comptera 21.";

  it("import PDF : accord demandé avant toute création, puis bail créé une fois l'accord donné", async () => {
    const { lotEndOfPeriodWarning } = await import("@/lib/plan-limits");
    vi.mocked(lotEndOfPeriodWarning).mockResolvedValue(warning);
    const refused = await importFromPdf(SOCIETY_ID, importInput());
    expect(refused).toEqual({ success: false, error: warning, confirmationRequired: warning });
    expect(lotEndOfPeriodWarning).toHaveBeenCalledWith(SOCIETY_ID);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();

    const accepted = await importFromPdf(SOCIETY_ID, importInput(), { acceptEndOfPeriodWarning: true });
    expect(accepted.success).toBe(true);
    expect(prismaMock.lot.create).toHaveBeenCalled();
    vi.mocked(lotEndOfPeriodWarning).mockResolvedValue(null);
  });

  it("bail complet (assistant de création) : même accord", async () => {
    const { lotEndOfPeriodWarning } = await import("@/lib/plan-limits");
    vi.mocked(lotEndOfPeriodWarning).mockResolvedValue(warning);
    const refused = await createFullLease(SOCIETY_ID, importInput());
    expect(refused.confirmationRequired).toBe(warning);
    expect(prismaMock.lot.create).not.toHaveBeenCalled();
    vi.mocked(lotEndOfPeriodWarning).mockResolvedValue(null);
  });

  it("lot existant : aucune question", async () => {
    const { lotEndOfPeriodWarning } = await import("@/lib/plan-limits");
    vi.mocked(lotEndOfPeriodWarning).mockResolvedValue(warning);
    prismaMock.lot.findMany.mockResolvedValue([{ id: LOT_ID, buildingId: BUILDING_ID, number: "A2" }] as never);
    await importFromPdf(SOCIETY_ID, importInput({ lot: { existingId: LOT_ID, number: "A2", lotType: "BUREAUX", area: 40 } } as Partial<ImportInput>));
    expect(lotEndOfPeriodWarning).not.toHaveBeenCalled();
    vi.mocked(lotEndOfPeriodWarning).mockResolvedValue(null);
  });
});
