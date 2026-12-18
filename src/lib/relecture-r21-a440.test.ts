// Relecture adverse R21 et décision « Motif sans date » :
// - le motif « dont majoration de retard … € » d'une sous-location est reconnu quelle que
//   soit sa date (retour de l'ancien code après la pose de la date de mise en ligne,
//   ancien onglet, date de restitution future) ; la date de mise en ligne ne borne plus
//   que la reconnaissance sans motif (calcul exact) ;
// - aucun code n'écrit ce motif en dehors du chemin prévu (`recordDepositRefund`, jamais
//   pour une sous-location) ;
// - VERCEL_ENV absent en production signalé ; valeur gardée en mémoire une fois posée.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { computeDepositSettlement, type DepositMovementLike } from "./lease-exit";
import { getSubleaseLatePenaltyCutover, resetSubleaseCutoverCacheForTests } from "./sublease-penalty-cutover";

const { reportError } = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError }));

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);
const enc: DepositMovementLike = { id: "e", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") };
const base = { leaseType: "SOUS_LOCATION", monthlyRentHT: 1000, depositAmount: 800, tenantBalance: 0, draftInvoicesTTC: 0 };
const motif = (d: string, m: string) => `Restitution du ${d}, dont majoration de retard ${m} € (art. 22)`;
const online = { subleaseLatePenaltyCutover: new Date("2026-12-22T10:00:00.000Z") };
const mv = (id: string, type: string, amount: number, date: string, reason: string | null = null): DepositMovementLike => ({
  id, type, amount, reason, createdAt: utc(date),
});

describe("Motif sans date", () => {
  it("R21-A : ancien code revenu après la pose (restitution du 23/12, motif de 200 €) : reconnue, rien n'est dû", () => {
    const s = computeDepositSettlement({
      ...base, ...online, depositRefundDueDate: utc("2026-11-01"), now: utc("2026-12-28"),
      movements: [enc, mv("r", "RESTITUTION_TOTALE", 1000, "2026-12-23", motif("23/12/2026", "200,00"))],
    });
    expect(s.acquiredLatePenalty).toBe(200);
    expect(s.statement.remainingDueByTenant).toBe(0);
    expect(s.settled).toBe(true);
  });

  it("R21-B : restitution datée d'une date future (05/01/2027), motif de 300 € : reconnue, rien n'est dû", () => {
    const s = computeDepositSettlement({
      ...base, ...online, depositRefundDueDate: utc("2026-11-01"), now: utc("2027-01-10"),
      movements: [enc, mv("r", "RESTITUTION_TOTALE", 1100, "2027-01-05", motif("05/01/2027", "300,00"))],
    });
    expect(s.acquiredLatePenalty).toBe(300);
    expect(s.statement.remainingDueByTenant).toBe(0);
  });

  it("motif toujours plafonné au total restitué (lecture littérale)", () => {
    const s = computeDepositSettlement({
      ...base, ...online, depositRefundDueDate: utc("2026-11-01"), now: utc("2027-01-10"),
      movements: [enc, mv("r", "RESTITUTION_PARTIELLE", 150, "2027-01-05", motif("05/01/2027", "300,00"))],
    });
    expect(s.acquiredLatePenalty).toBe(150);
  });

  it("sans motif après la mise en ligne : toujours dû (la borne vaut pour le calcul exact)", () => {
    const s = computeDepositSettlement({
      ...base, ...online, depositRefundDueDate: utc("2026-11-01"), now: utc("2026-12-28"),
      movements: [enc, mv("r", "RESTITUTION_TOTALE", 1000, "2026-12-23", "Restitution du 23/12/2026")],
    });
    expect(s.acquiredLatePenalty).toBe(0);
    expect(s.statement.remainingDueByTenant).toBe(200);
  });

  it("limite documentée : restitution du jour même de la mise en ligne, sans motif, égale à l'art. 22 par coïncidence", () => {
    const s = computeDepositSettlement({
      ...base, ...online, depositRefundDueDate: utc("2026-11-01"), now: utc("2026-12-22"),
      movements: [
        enc,
        mv("r1", "RESTITUTION_PARTIELLE", 800, "2026-12-22", "Restitution du 22/12/2026"),
        mv("r2", "RESTITUTION_TOTALE", 200, "2026-12-22", "Restitution du 22/12/2026"),
      ],
    });
    expect(s.acquiredLatePenalty).toBe(200);
  });

  it("limite documentée : bail passé de colocation à sous-location, il garde les motifs de la colocation", () => {
    const s = computeDepositSettlement({
      ...base, ...online, depositRefundDueDate: utc("2026-01-10"), now: utc("2027-01-10"),
      movements: [enc, mv("r", "RESTITUTION_TOTALE", 960, "2026-02-15", motif("15/02/2026", "160,00"))],
    });
    expect(s.acquiredLatePenalty).toBe(160);
  });
});

describe("aucun autre écrivain du motif « dont majoration de retard … € »", () => {
  const root = process.cwd();
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (name === "generated" || name === "node_modules") continue;
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !path.includes(`${join("src", "test")}`)) files.push(path);
    }
  };
  walk(join(root, "src"));

  it("un seul chemin écrit le motif : recordDepositRefund, conditionné à une majoration non nulle", () => {
    const writers = files.filter((f) => /dont majoration de retard \$\{/.test(readFileSync(f, "utf8")));
    expect(writers.map((f) => relative(root, f))).toEqual([join("src", "actions", "lease-exit.ts")]);
    const source = readFileSync(join(root, "src/actions/lease-exit.ts"), "utf8");
    expect(source.match(/dont majoration de retard \$\{/g)).toHaveLength(1);
    expect(source).toMatch(/reason: summary\.latePenalty\.amount > 0\s*\?\s*`Restitution du \$\{fmt\(refundedAt\)\}, dont majoration de retard/);
  });

  // Option A-1 (relecture R22) : liste EXACTE des fichiers source contenant « majoration de
  // retard », sans distinction de casse (le motif est lu sans distinction de casse,
  // `lastPenaltyInReasons`). Détecte un écrivain qui construirait le motif par
  // concaténation, à partir d'une constante ou d'un libellé partagé.
  it("liste exacte des fichiers source contenant « majoration de retard »", () => {
    const expected = [
      join("src", "actions", "lease-exit.ts"), // seul écrivain du motif (recordDepositRefund, majoration non nulle)
      join("src", "app", "(app)", "baux", "[id]", "_components", "lease-exit-panel.tsx"), // libellés affichés
      join("src", "app", "aide", "locatif", "page.tsx"), // aide
      join("src", "lib", "lease-exit.ts"), // lecture du motif et commentaires
      join("src", "lib", "sublease-penalty-cutover.ts"), // commentaires
    ].sort();
    const actual = files
      .filter((f) => /majoration de retard/i.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f))
      .sort();
    expect(
      actual,
      "La liste des fichiers source contenant « majoration de retard » a changé. Avant de la mettre à jour, " +
        "vérifiez que le nouveau fichier n'écrit pas ce texte dans le motif d'un mouvement de dépôt " +
        "(DepositMovement.reason), ni directement, ni par concaténation, constante ou libellé partagé : " +
        "un tel motif sur une sous-location serait reconnu comme une majoration déjà versée, quelle que soit " +
        "sa date (computeDepositSettlement, « Motif sans date »). Seul recordDepositRefund (src/actions/lease-exit.ts) " +
        "peut l'écrire, et jamais pour une sous-location.",
    ).toEqual(expected);
  });

  it("la majoration de l'art. 22 vaut 0 pour une sous-location : le motif n'y est jamais écrit", async () => {
    const { computeDepositLatePenalty } = await import("./lease-exit");
    expect(computeDepositLatePenalty({ leaseType: "SOUS_LOCATION", monthlyRentHT: 1000, dueDate: utc("2026-01-10"), referenceDate: utc("2026-12-10") }).amount).toBe(0);
  });
});

describe("date de mise en ligne : signalement et mémoire", () => {
  beforeEach(() => {
    resetSubleaseCutoverCacheForTests();
    reportError.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("NODE_ENV production sans VERCEL_ENV : erreur signalée une seule fois, rien n'est écrit", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "");
    delete process.env.VERCEL_ENV;
    prismaMock.appSetting.findUnique.mockResolvedValue(null as never);
    await expect(getSubleaseLatePenaltyCutover()).resolves.toBeNull();
    await getSubleaseLatePenaltyCutover();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(String((reportError.mock.calls[0][1] as Error).message)).toContain("Automatically expose System Environment Variables");
    expect(prismaMock.appSetting.createMany).not.toHaveBeenCalled();
  });

  it("aperçu (VERCEL_ENV = preview) : aucun signalement", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    prismaMock.appSetting.findUnique.mockResolvedValue(null as never);
    await getSubleaseLatePenaltyCutover();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("une fois lue, la valeur est gardée en mémoire : plus aucune lecture", async () => {
    prismaMock.appSetting.findUnique.mockResolvedValue({ value: "2026-12-22T10:00:00.000Z" } as never);
    await getSubleaseLatePenaltyCutover();
    await getSubleaseLatePenaltyCutover();
    expect(prismaMock.appSetting.findUnique).toHaveBeenCalledTimes(1);
  });
});

describe("documentation de la table AppSetting", () => {
  const root = process.cwd();
  const read = (p: string) => readFileSync(join(root, p), "utf8");

  it("migration, script et schéma : pose au premier affichage d'une fiche de sous-location", () => {
    for (const p of [
      "prisma/migrations/20261216340000_bailleur_personne_physique/migration.sql",
      "scripts/20261216_bailleur_personne_physique.sql",
      "prisma/schema.prisma",
    ]) {
      const text = read(p);
      expect(text).toContain("premier affichage d'une fiche de sous-location");
      expect(text).not.toMatch(/première exécution (du nouveau code )?en production/);
    }
  });

  it("script : contrôle de la table AppSetting et de sa RLS", () => {
    const script = read("scripts/20261216_bailleur_personne_physique.sql");
    expect(script).toMatch(/SELECT relname, relrowsecurity\s+FROM pg_class\s+WHERE relname = 'AppSetting'/);
  });
});
