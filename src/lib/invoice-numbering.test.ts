import { afterEach, describe, expect, it, vi } from "vitest";

import type { Prisma } from "@/generated/prisma/client";
import {
  allocateInvoiceNumber,
  allocateInvoiceSequenceValue,
  buildAllocationQuery,
  formatInvoiceNumber,
  numberingSeriesFor,
  type NumberingSeries,
} from "./invoice-numbering";

// ---------------------------------------------------------------------------
// Base simulée : reproduit la sémantique PostgreSQL de la requête d'attribution
// (INSERT … ON CONFLICT DO UPDATE … RETURNING). La ligne du compteur est
// verrouillée jusqu'à la fin de la transaction qui l'a modifiée : une autre
// transaction sur la même clé attend ; un ROLLBACK rend la valeur.
// ---------------------------------------------------------------------------

type Legacy = { year: number; value: number };
type FakeSociety = { prefix: string | null; legacy?: Partial<Record<NumberingSeries, Legacy>> };

function createFakeDatabase(societies: Record<string, FakeSociety>, seeded: Record<string, number> = {}) {
  const sequences = new Map<string, number>(Object.entries(seeded));
  const locks = new Map<string, Promise<void>>();
  const queries: Prisma.Sql[] = [];

  async function transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const held: Array<() => void> = [];
    const undo: Array<() => void> = [];
    const tx = {
      async $queryRaw(query: Prisma.Sql) {
        queries.push(query);
        // Paramètres dans l'ordre de buildAllocationQuery : série, année, année (ancien compteur), société.
        const [series, year, , societyId] = query.values as [NumberingSeries, number, number, string];
        const society = societies[societyId];
        if (!society) return [];
        const key = `${societyId}|${series}|${year}`;

        // Verrou de ligne : attendre la transaction qui tient la clé.
        while (locks.has(key)) await locks.get(key);
        let release!: () => void;
        locks.set(key, new Promise<void>((resolve) => (release = resolve)));
        held.push(() => {
          locks.delete(key);
          release();
        });

        const legacy = society.legacy?.[series];
        const proposed = (legacy && legacy.year === year ? legacy.value : 0) + 1; // EXCLUDED."lastValue"
        const previous = sequences.get(key);
        const next = previous === undefined ? proposed : Math.max(previous + 1, proposed);
        sequences.set(key, next);
        undo.push(() => (previous === undefined ? sequences.delete(key) : sequences.set(key, previous)));
        return [{ lastValue: next, invoicePrefix: society.prefix }];
      },
    } as unknown as Prisma.TransactionClient; // Seule $queryRaw est utilisée par le module testé.

    try {
      const result = await fn(tx);
      return result; // COMMIT
    } catch (error) {
      undo.reverse().forEach((u) => u()); // ROLLBACK
      throw error;
    } finally {
      held.forEach((r) => r());
    }
  }

  return { transaction, sequences, queries };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  vi.useRealTimers();
});

describe("buildAllocationQuery", () => {
  it("attribue par INSERT … ON CONFLICT DO UPDATE … RETURNING, sans max()+1, entièrement paramétrée", () => {
    const query = buildAllocationQuery("society-1", "FACTURE", 2026);
    expect(query.sql).toContain('INSERT INTO "InvoiceNumberSequence"');
    expect(query.sql).toContain('ON CONFLICT ("societyId", "series", "year") DO UPDATE');
    expect(query.sql).toContain('RETURNING "lastValue"');
    expect(query.sql.toLowerCase()).not.toContain("max(");
    expect(query.sql).not.toContain("society-1");
    expect(query.values).toEqual(["FACTURE", 2026, 2026, "society-1"]);
  });

  it("lit l'ancien compteur de la série concernée comme plancher", () => {
    expect(buildAllocationQuery("s", "FACTURE", 2026).sql).toContain('"nextInvoiceNumber"');
    expect(buildAllocationQuery("s", "AVOIR", 2026).sql).toContain('"nextCreditNoteNumber"');
    expect(buildAllocationQuery("s", "QUITTANCE", 2026).sql).toContain('"nextReceiptNumber"');
  });
});

describe("attribution concurrente", () => {
  it("deux émissions simultanées reçoivent deux numéros distincts et consécutifs", async () => {
    const db = createFakeDatabase({ "society-1": { prefix: "SCI1" } });
    const order: string[] = [];

    const emit = (label: string) =>
      db.transaction(async (tx) => {
        const { value } = await allocateInvoiceSequenceValue(tx, "society-1", "FACTURE", 2026);
        order.push(`${label}:${value}`);
        await pause(10); // reste de la transaction d'émission (écritures, journal)
        return formatInvoiceNumber("FACTURE", "SCI1", 2026, value);
      });

    const numbers = await Promise.all([emit("A"), emit("B")]);

    expect(new Set(numbers).size).toBe(2);
    expect(numbers.sort()).toEqual(["SCI1-2026-0001", "SCI1-2026-0002"]);
    // La seconde émission a attendu la fin de la première (verrou du compteur).
    expect(order).toEqual(["A:1", "B:2"]);
  });

  it("dix émissions simultanées : suite continue de 1 à 10, sans trou ni doublon", async () => {
    const db = createFakeDatabase({ "society-1": { prefix: null } });
    const values = await Promise.all(
      Array.from({ length: 10 }, () =>
        db.transaction(async (tx) => (await allocateInvoiceSequenceValue(tx, "society-1", "FACTURE", 2026)).value)
      )
    );
    expect([...values].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("une émission annulée rend son numéro : pas de trou", async () => {
    const db = createFakeDatabase({ "society-1": { prefix: "FAC" } });

    const failed = db.transaction(async (tx) => {
      await allocateInvoiceSequenceValue(tx, "society-1", "FACTURE", 2026);
      await pause(5);
      throw new Error("Écriture comptable refusée");
    });
    const ok = db.transaction(async (tx) => (await allocateInvoiceSequenceValue(tx, "society-1", "FACTURE", 2026)).value);

    await expect(failed).rejects.toThrow("Écriture comptable refusée");
    expect(await ok).toBe(1);
    expect(db.sequences.get("society-1|FACTURE|2026")).toBe(1);
  });
});

describe("séries indépendantes", () => {
  it("factures, avoirs et quittances suivent chacun leur suite, société par société", async () => {
    const db = createFakeDatabase({ a: { prefix: "MTGOI" }, b: { prefix: null } });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-15T10:00:00Z"));

    const n = (societyId: string, series: NumberingSeries) =>
      db.transaction((tx) => allocateInvoiceNumber(tx, societyId, series));

    expect(await n("a", "FACTURE")).toBe("MTGOI-2026-0001");
    expect(await n("a", "FACTURE")).toBe("MTGOI-2026-0002");
    expect(await n("a", "AVOIR")).toBe("MTGAV-2026-0001");
    expect(await n("a", "QUITTANCE")).toBe("QIT-2026-0001");
    expect(await n("b", "FACTURE")).toBe("FAC-2026-0001");
    expect(await n("b", "AVOIR")).toBe("FAV-2026-0001");
    expect(await n("a", "FACTURE")).toBe("MTGOI-2026-0003");
  });

  it("chaque année repart à 1", async () => {
    const db = createFakeDatabase({ a: { prefix: "FAC" } }, { "a|FACTURE|2026": 318 });
    const value = await db.transaction(async (tx) => (await allocateInvoiceSequenceValue(tx, "a", "FACTURE", 2027)).value);
    expect(value).toBe(1);
  });

  it("le type de facture détermine la série", () => {
    expect(numberingSeriesFor("APPEL_LOYER")).toBe("FACTURE");
    expect(numberingSeriesFor("REGULARISATION_CHARGES")).toBe("FACTURE");
    expect(numberingSeriesFor("REFACTURATION")).toBe("FACTURE");
    expect(numberingSeriesFor("DEPOT_DE_GARANTIE")).toBe("FACTURE");
    expect(numberingSeriesFor("AVOIR")).toBe("AVOIR");
    expect(numberingSeriesFor("QUITTANCE")).toBe("QUITTANCE");
  });
});

describe("reprise après les numéros existants", () => {
  it("continue après le compteur amorcé par le script SQL", async () => {
    const db = createFakeDatabase({ a: { prefix: "SCI1" } }, { "a|FACTURE|2026": 57 });
    const value = await db.transaction(async (tx) => (await allocateInvoiceSequenceValue(tx, "a", "FACTURE", 2026)).value);
    expect(value).toBe(58);
  });

  it("sans compteur, continue après l'ancien compteur de la société de la même année", async () => {
    const db = createFakeDatabase({
      a: { prefix: "SCI1", legacy: { FACTURE: { year: 2026, value: 41 }, AVOIR: { year: 2025, value: 9 } } },
    });
    const facture = await db.transaction(async (tx) => (await allocateInvoiceSequenceValue(tx, "a", "FACTURE", 2026)).value);
    const avoir = await db.transaction(async (tx) => (await allocateInvoiceSequenceValue(tx, "a", "AVOIR", 2026)).value);
    expect(facture).toBe(42);
    expect(avoir).toBe(1); // ancien compteur d'une autre année : ignoré
  });

  it("fenêtre de déploiement : si l'ancien code a avancé l'ancien compteur, la suite le dépasse", async () => {
    const db = createFakeDatabase(
      { a: { prefix: "SCI1", legacy: { FACTURE: { year: 2026, value: 60 } } } },
      { "a|FACTURE|2026": 57 }
    );
    const value = await db.transaction(async (tx) => (await allocateInvoiceSequenceValue(tx, "a", "FACTURE", 2026)).value);
    expect(value).toBe(61);
  });

  it("société introuvable : erreur explicite", async () => {
    const db = createFakeDatabase({});
    await expect(
      db.transaction((tx) => allocateInvoiceSequenceValue(tx, "inconnue", "FACTURE", 2026))
    ).rejects.toThrow("Société introuvable pour la numérotation");
  });
});

describe("script SQL d'initialisation", () => {
  it("crée la table de façon idempotente, active la RLS et amorce sans faire reculer un compteur", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(join(process.cwd(), "scripts/20261214_compteurs_numerotation_factures.sql"), "utf8");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "InvoiceNumberSequence"');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceNumberSequence_societyId_series_year_key"');
    expect(sql).toContain('ALTER TABLE "InvoiceNumberSequence" ENABLE ROW LEVEL SECURITY');
    expect(sql).not.toMatch(/CREATE POLICY/i);
    expect(sql).toContain('GREATEST("InvoiceNumberSequence"."lastValue", EXCLUDED."lastValue")');
    // Contrôle des doublons fourni en commentaire, aucun index unique ajouté sur Invoice.
    expect(sql).toContain('HAVING count(*) > 1');
    expect(sql).not.toMatch(/^\s*CREATE UNIQUE INDEX[^\n]*"Invoice"/m);
  });
});
