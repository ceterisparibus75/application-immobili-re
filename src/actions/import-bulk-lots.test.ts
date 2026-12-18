import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));

import { importEntities } from "./import-bulk";
import { getLotQuota } from "@/lib/plan-limits";

const SOCIETY_ID = "society-1";
const BUILDING_A = "clh3x2z4k0000qh8g7z1y2v3a";
const BUILDING_B = "clh3x2z4k0000qh8g7z1y2v3b";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
  prismaMock.lot.findFirst.mockResolvedValue(null);
  vi.mocked(getLotQuota).mockResolvedValue({ limited: false });
});

// ─── A85 : immeubles homonymes ──────────────────────────────────────────────

describe("importEntities — lots, immeubles homonymes (A85)", () => {
  const homonymes = [
    { id: BUILDING_A, city: "Lyon", postalCode: "69003", addressLine1: "10 rue A" },
    { id: BUILDING_B, city: "Villeurbanne", postalCode: "69100", addressLine1: "20 rue B" },
  ];

  beforeEach(() => {
    prismaMock.building.findMany.mockResolvedValue(homonymes as never);
    prismaMock.lot.create.mockResolvedValue({ id: "lot-1" } as never);
  });

  it("refuse la ligne quand deux immeubles « Résidence » correspondent, sans rien créer", async () => {
    const r = await importEntities(SOCIETY_ID, "lots", [
      { "Numéro lot": "1", "Surface m²": "40", Immeuble: "Résidence" },
      { "Numéro lot": "2", "Surface m²": "45", Immeuble: "Résidence" },
    ]);
    expect(r.success).toBe(true);
    expect(r.data?.imported).toBe(0);
    expect(r.data?.errors).toHaveLength(2);
    expect(r.data?.errors[0].message).toMatch(/Plusieurs immeubles portent le nom « Résidence »/);
    expect(r.data?.errors[0].message).toMatch(/précisez l'identifiant de l'immeuble/);
    expect(prismaMock.lot.create).not.toHaveBeenCalled();
  });

  it("la colonne Ville immeuble départage les homonymes", async () => {
    const r = await importEntities(SOCIETY_ID, "lots", [
      { "Numéro lot": "1", "Surface m²": "40", Immeuble: "Résidence", "Ville immeuble": "villeurbanne" },
    ]);
    expect(r.data?.imported).toBe(1);
    expect(prismaMock.lot.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ buildingId: BUILDING_B }) }),
    );
  });

  it("les colonnes Code postal ou Adresse immeuble départagent aussi", async () => {
    const r = await importEntities(SOCIETY_ID, "lots", [
      { "Numéro lot": "1", "Surface m²": "40", Immeuble: "Résidence", "Code postal immeuble": "69003" },
      { "Numéro lot": "2", "Surface m²": "40", Immeuble: "Résidence", "Adresse immeuble": "20 Rue B" },
    ]);
    expect(r.data?.imported).toBe(2);
    const buildingIds = prismaMock.lot.create.mock.calls.map((c) => (c[0] as { data: { buildingId: string } }).data.buildingId);
    expect(buildingIds).toEqual([BUILDING_A, BUILDING_B]);
  });

  it("aucune correspondance avec la ville indiquée : ligne refusée", async () => {
    const r = await importEntities(SOCIETY_ID, "lots", [
      { "Numéro lot": "1", "Surface m²": "40", Immeuble: "Résidence", "Ville immeuble": "Paris" },
    ]);
    expect(r.data?.imported).toBe(0);
    expect(r.data?.errors[0].message).toMatch(/Aucun immeuble « Résidence » ne correspond/);
  });

  it("un seul immeuble de ce nom : import sans colonne supplémentaire", async () => {
    prismaMock.building.findMany.mockResolvedValue([homonymes[0]] as never);
    const r = await importEntities(SOCIETY_ID, "lots", [{ "Numéro lot": "1", "Surface m²": "40", Immeuble: "Résidence" }]);
    expect(r.data?.imported).toBe(1);
  });
});

// ─── A86 : plafond de lots du plan ──────────────────────────────────────────

describe("importEntities — lots, plafond du plan (A86)", () => {
  let lotCount: number;

  beforeEach(() => {
    lotCount = 19;
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_A } as never);
    prismaMock.lot.count.mockImplementation((async () => {
      await tick();
      return lotCount;
    }) as never);
    prismaMock.lot.create.mockImplementation((async () => {
      await tick();
      lotCount += 1;
      return { id: `lot-${lotCount}` };
    }) as never);
    vi.mocked(getLotQuota).mockResolvedValue({ limited: true, maxLots: 20, planName: "Starter", used: 19, remaining: 1 });
  });

  const rows = (refs: string[]) => refs.map((reference) => ({ reference, type: "BUREAUX", surface: "50", buildingId: BUILDING_A }));

  it("Starter, 19 lots existants, 3 lots importés : 1 importé, lignes 3 et 4 refusées, 20 lots au total", async () => {
    const r = await importEntities(SOCIETY_ID, "lots", rows(["A1", "A2", "A3"]));
    expect(r.success).toBe(true);
    expect(r.data?.imported).toBe(1);
    expect(lotCount).toBe(20);
    expect(r.data?.errors.map((e) => e.row)).toEqual([3, 4]);
    expect(r.data?.errors[0].message).toBe("Plafond de 20 lots du plan Starter atteint : lot non importé. Passez au plan supérieur.");
    expect(r.data?.notice).toBe(
      "Plafond de 20 lots du plan Starter atteint : lignes 3 et 4 non importées. Passez au plan supérieur pour importer les autres lots.",
    );
  });

  it("deux imports simultanés ne dépassent pas le plafond (verrou par société)", async () => {
    let queue: Promise<void> = Promise.resolve();
    const lockSql: string[] = [];
    prismaMock.$executeRaw.mockImplementation(((sql: TemplateStringsArray) => {
      lockSql.push(sql.join("?"));
      return Promise.resolve(1);
    }) as never);
    prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
      // Transactions sérialisées comme sous pg_advisory_xact_lock.
      const previous = queue;
      let release!: () => void;
      queue = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      try {
        return await fn(prismaMock);
      } finally {
        release();
      }
    }) as never);

    const [r1, r2] = await Promise.all([
      importEntities(SOCIETY_ID, "lots", rows(["B1"])),
      importEntities(SOCIETY_ID, "lots", rows(["C1"])),
    ]);

    expect((r1.data?.imported ?? 0) + (r2.data?.imported ?? 0)).toBe(1);
    expect(lotCount).toBe(20);
    expect(lockSql[0]).toMatch(/pg_advisory_xact_lock/);
  });

  it("plan illimité : pas de transaction ni de recomptage", async () => {
    vi.mocked(getLotQuota).mockResolvedValue({ limited: false });
    const r = await importEntities(SOCIETY_ID, "lots", rows(["A1", "A2", "A3"]));
    expect(r.data?.imported).toBe(3);
    expect(r.data?.notice).toBeUndefined();
    expect(prismaMock.lot.count).not.toHaveBeenCalled();
  });
});

// ─── Relecture R17 : avertissement de fin de période compté sur les lignes acceptées ───

describe("importEntities — lots, avertissement de fin de période (relecture R17)", () => {
  beforeEach(() => {
    prismaMock.building.findMany.mockResolvedValue([{ id: BUILDING_A, city: "Lyon", postalCode: "69003", addressLine1: "10 rue A" }] as never);
    prismaMock.lot.create.mockResolvedValue({ id: "lot-1" } as never);
  });

  it("ne compte que les lignes acceptées (doublon et ligne invalide écartés), avant toute création", async () => {
    const { lotEndOfPeriodWarning } = await import("@/lib/plan-limits");
    vi.mocked(lotEndOfPeriodWarning).mockResolvedValueOnce("Au-delà de votre formule après le 10/01/2027 : …");
    const r = await importEntities(SOCIETY_ID, "lots", [
      { "Numéro lot": "1", "Surface m²": "40", Immeuble: "Résidence" },
      { "Numéro lot": "1", "Surface m²": "40", Immeuble: "Résidence" },
      { "Numéro lot": "", "Surface m²": "", Immeuble: "" },
      { "Numéro lot": "2", "Surface m²": "45", Immeuble: "Résidence" },
    ]);
    expect(lotEndOfPeriodWarning).toHaveBeenCalledWith(SOCIETY_ID, 2);
    expect(r).toMatchObject({ success: false, confirmationRequired: expect.stringContaining("Au-delà de votre formule") });
    expect(prismaMock.lot.create).not.toHaveBeenCalled();
  });

  it("accord donné : import sans nouvelle question, erreurs rendues dans l'ordre du fichier", async () => {
    const { lotEndOfPeriodWarning } = await import("@/lib/plan-limits");
    vi.mocked(lotEndOfPeriodWarning).mockClear();
    const r = await importEntities(SOCIETY_ID, "lots", [
      { "Numéro lot": "1", "Surface m²": "40", Immeuble: "Résidence" },
      { "Numéro lot": "1", "Surface m²": "40", Immeuble: "Résidence" },
      { "Numéro lot": "2", "Surface m²": "45", Immeuble: "Résidence" },
    ], undefined, { acceptEndOfPeriodWarning: true });
    expect(lotEndOfPeriodWarning).not.toHaveBeenCalled();
    expect(r.data?.imported).toBe(2);
    expect(r.data?.errors.map((e) => e.message)).toEqual(["Numéro de lot dupliqué dans le fichier pour cet immeuble"]);
  });
});
