// Relecture adverse R20 et décisions du 17/12/2026 :
// D1 « Date de mise en ligne » : la majoration « déjà versée » d'une sous-location n'est
//   reconnue que pour les restitutions DATÉES au plus tard le jour (Paris) de la mise en
//   ligne, valeur enregistrée une seule fois en base à la première exécution en production ;
//   sans valeur, borne « maintenant » ;
// D2 « Lecture littérale » : motif plafonné au total restitué, pas au trop-versé.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { computeDepositSettlement, refundDatedOnOrBeforeCutover, type DepositMovementLike } from "./lease-exit";
import { getSubleaseLatePenaltyCutover, resetSubleaseCutoverCacheForTests, SUBLEASE_CUTOVER_SETTING_KEY } from "./sublease-penalty-cutover";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);
const enc: DepositMovementLike = { id: "e", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") };
const base = { leaseType: "SOUS_LOCATION", monthlyRentHT: 1000, depositAmount: 800, tenantBalance: 0, draftInvoicesTTC: 0 };
const motif = (d: string, m: string) => `Restitution du ${d}, dont majoration de retard ${m} € (art. 22)`;
const total = (amount: number, date: string, reason: string | null = null): DepositMovementLike => ({
  id: `r-${date}`, type: "RESTITUTION_TOTALE", amount, reason, createdAt: utc(date),
});

describe("D1 — borne : jour de la mise en ligne", () => {
  // Mise en ligne le 22/12/2026 à 10:00 UTC.
  const online = { subleaseLatePenaltyCutover: new Date("2026-12-22T10:00:00.000Z") };

  it("Q1 : restitution du 21/12 faite avant la mise en ligne, motif de 200 € : reconnue, rien n'est dû", () => {
    const s = computeDepositSettlement({
      ...base, ...online, depositRefundDueDate: utc("2026-11-01"), now: utc("2026-12-28"),
      movements: [enc, total(1000, "2026-12-21", motif("21/12/2026", "200,00"))],
    });
    expect(s.acquiredLatePenalty).toBe(200);
    expect(s.statement.remainingDueByTenant).toBe(0);
    expect(s.settled).toBe(true);
  });

  // R21 « Motif sans date » : la borne ne vaut plus que pour la reconnaissance sans motif.
  it("sans motif : restitution datée du jour de la mise en ligne comptée ; du lendemain : non", () => {
    const sameDay = computeDepositSettlement({
      ...base, ...online, depositRefundDueDate: utc("2026-11-01"), now: utc("2026-12-28"),
      movements: [enc, total(1000, "2026-12-22")],
    });
    expect(sameDay.acquiredLatePenalty).toBe(200);
    const nextDay = computeDepositSettlement({
      ...base, ...online, depositRefundDueDate: utc("2026-11-01"), now: utc("2026-12-28"),
      movements: [enc, total(1000, "2026-12-23")],
    });
    expect(nextDay.acquiredLatePenalty).toBe(0);
    expect(nextDay.statement.remainingDueByTenant).toBe(200);
  });

  it("comparaison au jour de Paris : mise en ligne le 22/12 à 00:30 (21/12 23:30 UTC), restitution du 22/12 comptée", () => {
    const cutover = new Date("2026-12-21T23:30:00.000Z");
    expect(refundDatedOnOrBeforeCutover(utc("2026-12-22"), cutover)).toBe(true);
    expect(refundDatedOnOrBeforeCutover(utc("2026-12-23"), cutover)).toBe(false);
    expect(refundDatedOnOrBeforeCutover(utc("2026-12-21"), new Date("2026-12-21T10:00:00.000Z"))).toBe(true);
    expect(refundDatedOnOrBeforeCutover(utc("2026-12-22"), new Date("2026-12-21T10:00:00.000Z"))).toBe(false);
  });

  it("sans valeur enregistrée : borne « maintenant » (reconnaissance sans motif)", () => {
    const s = computeDepositSettlement({
      ...base, depositRefundDueDate: utc("2026-11-01"), now: utc("2026-12-28"),
      movements: [enc, total(1000, "2026-12-21")],
    });
    expect(s.acquiredLatePenalty).toBe(200);
    const future = computeDepositSettlement({
      ...base, depositRefundDueDate: utc("2026-11-01"), now: utc("2026-12-20"),
      movements: [enc, total(1000, "2026-12-21")],
    });
    expect(future.acquiredLatePenalty).toBe(0);
  });
});

describe("D2 — lecture littérale du motif", () => {
  it("Q2 : 800 € restitués avec un motif de 200 € : la majoration non versée redevient à restituer", () => {
    const s = computeDepositSettlement({
      ...base, depositRefundDueDate: utc("2026-11-01"), now: utc("2026-12-28"),
      movements: [enc, { id: "r", type: "RESTITUTION_PARTIELLE", amount: 800, reason: motif("15/12/2026", "200,00"), createdAt: utc("2026-12-15") }],
    });
    expect(s.acquiredLatePenalty).toBe(200);
    expect(s.statement.remainingToRefund).toBe(200);
    expect(s.statement.remainingDueByTenant).toBe(0);
  });
});

describe("valeur de mise en ligne : enregistrée une seule fois en production", () => {
  const env = process.env.VERCEL_ENV;
  beforeEach(() => resetSubleaseCutoverCacheForTests());
  afterEach(() => {
    if (env === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = env;
  });

  it("production, valeur absente : insertion sans écrasement (skipDuplicates), puis relecture", async () => {
    process.env.VERCEL_ENV = "production";
    prismaMock.appSetting.findUnique
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce({ value: "2026-12-22T10:00:00.000Z" } as never);
    prismaMock.appSetting.createMany.mockResolvedValue({ count: 1 } as never);
    const before = Date.now();
    await expect(getSubleaseLatePenaltyCutover()).resolves.toEqual(new Date("2026-12-22T10:00:00.000Z"));
    const call = prismaMock.appSetting.createMany.mock.calls[0][0] as { data: Array<{ key: string; value: string }>; skipDuplicates: boolean };
    expect(call.skipDuplicates).toBe(true);
    expect(call.data[0].key).toBe(SUBLEASE_CUTOVER_SETTING_KEY);
    // Heure réelle de l'appel, jamais une date saisie.
    expect(new Date(call.data[0].value).getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("valeur déjà enregistrée : relue, jamais réécrite", async () => {
    process.env.VERCEL_ENV = "production";
    prismaMock.appSetting.findUnique.mockResolvedValue({ value: "2026-12-22T10:00:00.000Z" } as never);
    await expect(getSubleaseLatePenaltyCutover()).resolves.toEqual(new Date("2026-12-22T10:00:00.000Z"));
    expect(prismaMock.appSetting.createMany).not.toHaveBeenCalled();
    expect(prismaMock.appSetting.upsert).not.toHaveBeenCalled();
    expect(prismaMock.appSetting.update).not.toHaveBeenCalled();
  });

  it("hors production (aperçu, développement, tests) : rien n'est écrit, null", async () => {
    process.env.VERCEL_ENV = "preview";
    prismaMock.appSetting.findUnique.mockResolvedValue(null as never);
    await expect(getSubleaseLatePenaltyCutover()).resolves.toBeNull();
    expect(prismaMock.appSetting.createMany).not.toHaveBeenCalled();
  });

  it("erreur de lecture : null (borne « maintenant »), sans faire échouer l'écran", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    prismaMock.appSetting.findUnique.mockRejectedValue(new Error("relation \"AppSetting\" does not exist"));
    await expect(getSubleaseLatePenaltyCutover()).resolves.toBeNull();
  });
});

describe("table AppSetting : migration réservée et script strictement équivalents", () => {
  const root = process.cwd();
  const migration = readFileSync(join(root, "prisma/migrations/20261216340000_bailleur_personne_physique/migration.sql"), "utf8");
  const script = readFileSync(join(root, "scripts/20261216_bailleur_personne_physique.sql"), "utf8");
  const executable = (sql: string) => sql.slice(sql.indexOf("SET lock_timeout = '5s';"), sql.indexOf("RESET lock_timeout;") + "RESET lock_timeout;".length);

  it("création conditionnelle, sans valeur posée, partie exécutable identique", () => {
    for (const sql of [migration, script]) {
      expect(sql).toContain(`IF to_regclass('public."AppSetting"') IS NULL THEN`);
      expect(sql).toContain(`CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")`);
      expect(sql).toContain(`ALTER TABLE "AppSetting" ENABLE ROW LEVEL SECURITY`);
      expect(sql).not.toMatch(/INSERT INTO "AppSetting"/);
    }
    expect(executable(script)).toBe(executable(migration));
  });

  it("schéma Prisma : modèle AppSetting (clé, valeur, date de création)", () => {
    const schema = readFileSync(join(root, "prisma/schema.prisma"), "utf8");
    expect(schema).toMatch(/model AppSetting \{\s+key\s+String\s+@id\s+value\s+String\s+createdAt\s+DateTime\s+@default\(now\(\)\)\s+\}/);
  });
});
