import { describe, expect, it } from "vitest";

import type { Prisma } from "@/generated/prisma/client";
import { allocateLeaseNumber, buildLeaseNumberAllocationQuery } from "./lease-numbering";

// ---------------------------------------------------------------------------
// Base simulée : reproduit la sémantique PostgreSQL de l'instruction
// d'attribution (UPDATE "Society" … RETURNING). La ligne de la société est
// verrouillée jusqu'à la fin de la transaction qui l'a modifiée : une autre
// transaction attend, puis le CASE est réévalué sur la ligne à jour ; un
// ROLLBACK rend la valeur.
// ---------------------------------------------------------------------------

type FakeSociety = { name: string; leasePrefix: string | null; nextLeaseNumber: number | null; leaseNumberYear: number | null };

function createFakeDatabase(societies: Record<string, FakeSociety>) {
  const locks = new Map<string, Promise<void>>();

  async function transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const held: Array<() => void> = [];
    const undo: Array<() => void> = [];
    const tx = {
      async $queryRaw(query: Prisma.Sql) {
        // Paramètres dans l'ordre de buildLeaseNumberAllocationQuery : année, année, société.
        const [year, , societyId] = query.values as [number, number, string];
        const society = societies[societyId];
        if (!society) return [];

        while (locks.has(societyId)) await locks.get(societyId);
        let release!: () => void;
        locks.set(societyId, new Promise<void>((resolve) => (release = resolve)));
        held.push(() => {
          locks.delete(societyId);
          release();
        });

        const previous = { ...society };
        society.nextLeaseNumber = society.leaseNumberYear === year ? (society.nextLeaseNumber ?? 0) + 1 : 1;
        society.leaseNumberYear = year;
        undo.push(() => Object.assign(society, previous));
        return [{ value: society.nextLeaseNumber, leasePrefix: society.leasePrefix, name: society.name }];
      },
    } as unknown as Prisma.TransactionClient; // Seule $queryRaw est utilisée par le module testé.

    try {
      return await fn(tx); // COMMIT
    } catch (error) {
      undo.reverse().forEach((u) => u()); // ROLLBACK
      throw error;
    } finally {
      held.forEach((r) => r());
    }
  }

  return { transaction, societies };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const DEC_2026 = new Date(2026, 11, 17);

describe("buildLeaseNumberAllocationQuery", () => {
  it("une seule instruction UPDATE … RETURNING, remise à 1 au changement d'année, entièrement paramétrée", () => {
    const query = buildLeaseNumberAllocationQuery("society-1", 2026);
    expect(query.sql).toContain('UPDATE "Society"');
    expect(query.sql).toMatch(/WHEN "leaseNumberYear" = \S+::int THEN COALESCE\("nextLeaseNumber", 0\) \+ 1/);
    expect(query.sql).toContain("ELSE 1");
    expect(query.sql).toContain('RETURNING "nextLeaseNumber"');
    expect(query.sql).not.toMatch(/\bSELECT\b/i);
    expect(query.sql).not.toContain("society-1");
    expect(query.values).toEqual([2026, 2026, "society-1"]);
  });
});

describe("attribution concurrente", () => {
  it("deux créations simultanées reçoivent deux numéros différents", async () => {
    const db = createFakeDatabase({ s1: { name: "SCI Les Orchidées", leasePrefix: null, nextLeaseNumber: 27, leaseNumberYear: 2026 } });
    const order: string[] = [];
    const create = (label: string) =>
      db.transaction(async (tx) => {
        const number = await allocateLeaseNumber(tx, "s1", DEC_2026);
        order.push(`${label}:${number}`);
        await pause(10); // reste de la transaction de création (bail, lots, historique)
        return number;
      });

    const numbers = await Promise.all([create("A"), create("B")]);
    expect(new Set(numbers).size).toBe(2);
    expect([...numbers].sort()).toEqual(["ORC-2026-0028", "ORC-2026-0029"]);
    expect(order).toEqual(["A:ORC-2026-0028", "B:ORC-2026-0029"]); // B a attendu la fin de A
  });

  it("dix créations simultanées : suite continue, sans trou ni doublon", async () => {
    const db = createFakeDatabase({ s1: { name: "MTG Holding", leasePrefix: null, nextLeaseNumber: 0, leaseNumberYear: 2026 } });
    const numbers = await Promise.all(
      Array.from({ length: 10 }, () => db.transaction((tx) => allocateLeaseNumber(tx, "s1", DEC_2026))),
    );
    expect([...numbers].sort()).toEqual(Array.from({ length: 10 }, (_, i) => `MH-2026-${String(i + 1).padStart(4, "0")}`));
  });

  it("une création annulée rend son numéro", async () => {
    const db = createFakeDatabase({ s1: { name: "MTG Holding", leasePrefix: "MTGB", nextLeaseNumber: 3, leaseNumberYear: 2026 } });
    const failed = db.transaction(async (tx) => {
      await allocateLeaseNumber(tx, "s1", DEC_2026);
      await pause(5);
      throw new Error("Lot déjà loué");
    });
    const ok = db.transaction((tx) => allocateLeaseNumber(tx, "s1", DEC_2026));
    await expect(failed).rejects.toThrow("Lot déjà loué");
    expect(await ok).toBe("MTGB-2026-0004");
    expect(db.societies.s1.nextLeaseNumber).toBe(4);
  });

  it("chaque société a son propre compteur", async () => {
    const db = createFakeDatabase({
      s1: { name: "SCI Les Orchidées", leasePrefix: null, nextLeaseNumber: 5, leaseNumberYear: 2026 },
      s2: { name: "MTG Holding", leasePrefix: null, nextLeaseNumber: 0, leaseNumberYear: 0 },
    });
    expect(await db.transaction((tx) => allocateLeaseNumber(tx, "s1", DEC_2026))).toBe("ORC-2026-0006");
    expect(await db.transaction((tx) => allocateLeaseNumber(tx, "s2", DEC_2026))).toBe("MH-2026-0001");
  });
});

describe("changement d'année et de préfixe", () => {
  it("1er janvier : le compteur repart à 1", async () => {
    const db = createFakeDatabase({ s1: { name: "SCI Les Orchidées", leasePrefix: "ORC", nextLeaseNumber: 42, leaseNumberYear: 2026 } });
    expect(await db.transaction((tx) => allocateLeaseNumber(tx, "s1", new Date(2026, 11, 31, 23, 0)))).toBe("ORC-2026-0043");
    expect(await db.transaction((tx) => allocateLeaseNumber(tx, "s1", new Date(2027, 0, 1, 0, 5)))).toBe("ORC-2027-0001");
    expect(await db.transaction((tx) => allocateLeaseNumber(tx, "s1", new Date(2027, 0, 2)))).toBe("ORC-2027-0002");
  });

  it("préfixe modifié en cours d'année : nouveau préfixe, la suite continue", async () => {
    const db = createFakeDatabase({ s1: { name: "SCI Les Orchidées", leasePrefix: null, nextLeaseNumber: 27, leaseNumberYear: 2026 } });
    expect(await db.transaction((tx) => allocateLeaseNumber(tx, "s1", DEC_2026))).toBe("ORC-2026-0028");
    db.societies.s1.leasePrefix = "ORCH";
    expect(await db.transaction((tx) => allocateLeaseNumber(tx, "s1", DEC_2026))).toBe("ORCH-2026-0029");
  });

  it("préfixe vide et nom sans préfixe possible : BAIL", async () => {
    const db = createFakeDatabase({ s1: { name: "SCI", leasePrefix: null, nextLeaseNumber: 0, leaseNumberYear: 2026 } });
    expect(await db.transaction((tx) => allocateLeaseNumber(tx, "s1", DEC_2026))).toBe("BAIL-2026-0001");
  });

  it("société introuvable : erreur, aucun numéro", async () => {
    const db = createFakeDatabase({});
    await expect(db.transaction((tx) => allocateLeaseNumber(tx, "absente", DEC_2026))).rejects.toThrow(
      "Société introuvable pour la numérotation des baux",
    );
  });
});
