/**
 * Audit Codex du 15/12/2026 — lettrage (A133 à A138) et contrôle de clôture
 * (équilibre des groupes de lettrage). Chaque test reprend le scénario chiffré
 * de l'audit.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { createAuditLog } from "@/lib/audit";
import { prismaMock } from "@/test/mocks/prisma";
import { mockDraftEntryLocks } from "@/test/draft-entry-locks";
import { mockAuthSession } from "@/test/helpers";
import { buildFiscalYearCloseChecklist } from "./accounting-shared";
import { deleteJournalEntry, updateJournalEntry } from "./accounting-journal-entries";
import {
  getLetteringSuggestions,
  getUnletteredEntries,
  letterEntries,
  unletterEntries,
} from "./lettering";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const ACCOUNT_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const FACTURE = "clh3x2z4k0002qh8g7z1y2v3v";
const PAIEMENT_1 = "clh3x2z4k0003qh8g7z1y2v3w";
const PAIEMENT_2 = "clh3x2z4k0004qh8g7z1y2v3x";
const ENTRY_ID = "clh3x2z4k0005qh8g7z1y2v3y";

function sqlOf(args: unknown[]): string {
  const first = args[0] as { raw?: readonly string[] } | readonly string[];
  if (Array.isArray(first)) return first.join("?");
  return (first as { strings?: string[] }).strings?.join("?") ?? String(first);
}

// ─── Base en mémoire avec verrous de ligne ─────────────────────────────────────

type MemLine = {
  id: string;
  debit: number;
  credit: number;
  accountId: string;
  letteringCode: string | null;
  lettrage: string | null;
  letteredAt: Date | null;
  journalEntry: { entryDate: Date };
};

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Simule Postgres juste assez pour la concurrence : `SELECT ... FOR UPDATE`
 * et `UPDATE "Society"` posent des verrous tenus jusqu'à la fin de la
 * transaction ; chaque opération rend la main à la boucle d'événements, ce
 * qui entrelace deux appels lancés en parallèle.
 */
function installMemoryDb(lines: MemLine[]) {
  const db = new Map(lines.map((line) => [line.id, { ...line }]));
  const lockOwners = new Map<string, { release: Promise<void> }>();
  const als = new AsyncLocalStorage<{ held: Array<() => void>; keys: Set<string> }>();
  let sequence = 1;

  async function acquire(key: string) {
    const store = als.getStore();
    if (store?.keys.has(key)) return;
    while (lockOwners.has(key)) await lockOwners.get(key)!.release;
    if (!store) return; // hors transaction : instruction autonome
    let release!: () => void;
    const promise = new Promise<void>((resolve) => (release = resolve));
    lockOwners.set(key, { release: promise });
    store.keys.add(key);
    store.held.push(() => {
      lockOwners.delete(key);
      release();
    });
  }

  prismaMock.$transaction.mockImplementation(((fn: (tx: unknown) => Promise<unknown>) => {
    const store = { held: [] as Array<() => void>, keys: new Set<string>() };
    return als.run(store, async () => {
      try {
        return await fn(prismaMock);
      } finally {
        store.held.forEach((release) => release());
      }
    });
  }) as never);

  prismaMock.$queryRaw.mockImplementation((async (...args: unknown[]) => {
    await tick();
    const sql = sqlOf(args);
    if (sql.includes('UPDATE "Society"')) {
      await acquire(`society:${String(args[1])}`);
      sequence += 1;
      return [{ nextLetteringSequence: sequence }];
    }
    if (sql.includes("FOR UPDATE") && sql.includes('"JournalEntryLine"')) {
      const joined = args[1] as { values?: unknown[] };
      const ids = (joined?.values ?? []).map(String).sort();
      for (const id of ids) await acquire(`line:${id}`);
      return ids.map((id) => ({ id }));
    }
    return [];
  }) as never);

  prismaMock.journalEntryLine.findMany.mockImplementation((async (args: {
    where: { id?: { in: string[] } };
  }) => {
    await tick();
    const ids = args.where.id?.in ?? [];
    return ids.filter((id) => db.has(id)).map((id) => structuredClone(db.get(id)!));
  }) as never);

  prismaMock.journalEntryLine.updateMany.mockImplementation((async (args: {
    where: { id: { in: string[] }; letteringCode?: null; lettrage?: null };
    data: { letteringCode: string; lettrage: string; letteredAt: Date };
  }) => {
    await tick();
    let count = 0;
    for (const id of args.where.id.in) {
      const line = db.get(id);
      if (!line) continue;
      if ("letteringCode" in args.where && line.letteringCode !== null) continue;
      if ("lettrage" in args.where && line.lettrage !== null) continue;
      Object.assign(line, args.data);
      count += 1;
    }
    return { count };
  }) as never);

  return db;
}

function memLine(id: string, debit: number, credit: number): MemLine {
  return {
    id,
    debit,
    credit,
    accountId: ACCOUNT_ID,
    letteringCode: null,
    lettrage: null,
    letteredAt: null,
    journalEntry: { entryDate: new Date("2026-11-05") },
  };
}

describe("A133 — deux lettrages simultanés ne partagent jamais une ligne", () => {
  it("facture de 100 €, paiements 1 et 2 de 100 € : un seul lettrage réussit, la facture n'a qu'un code", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const db = installMemoryDb([
      memLine(FACTURE, 100, 0),
      memLine(PAIEMENT_1, 0, 100),
      memLine(PAIEMENT_2, 0, 100),
    ]);

    const [first, second] = await Promise.all([
      letterEntries(SOCIETY_ID, [FACTURE, PAIEMENT_1]),
      letterEntries(SOCIETY_ID, [FACTURE, PAIEMENT_2]),
    ]);

    const successes = [first, second].filter((result) => result.success);
    const failures = [first, second].filter((result) => !result.success);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0].error).toMatch(/deja lettree/);

    const code = successes[0].data!.letteringCode;
    const winner = first.success ? PAIEMENT_1 : PAIEMENT_2;
    const loser = first.success ? PAIEMENT_2 : PAIEMENT_1;
    expect(db.get(FACTURE)!.letteringCode).toBe(code);
    expect(db.get(winner)!.letteringCode).toBe(code);
    expect(db.get(loser)!.letteringCode).toBeNull();
  });
});

// ─── Transactions observées (A134, A137) ───────────────────────────────────────

/** $transaction qui note, pour chaque écriture, si sa transaction a abouti. */
function trackTransactions() {
  const state = { current: null as null | { rolledBack: boolean } };
  prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
    const tx = { rolledBack: false };
    const previous = state.current;
    state.current = tx;
    try {
      return await fn(prismaMock);
    } catch (error) {
      tx.rolledBack = true;
      throw error;
    } finally {
      state.current = previous;
    }
  }) as never);
  return state;
}

function lineRow(id: string, debit: number, credit: number) {
  return {
    id,
    debit,
    credit,
    letteringCode: null,
    lettrage: null,
    accountId: ACCOUNT_ID,
    journalEntry: { entryDate: new Date("2026-11-05") },
  };
}

describe("A134 — écriture d'écart et lettrage dans la même transaction", () => {
  it("si le lettrage échoue après la création de l'écart de 2 €, l'écriture d'écart est annulée avec lui", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const state = trackTransactions();
    const createdIn: Array<{ rolledBack: boolean } | null> = [];
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      lineRow(FACTURE, 100, 0),
      lineRow(PAIEMENT_1, 0, 98),
    ] as never);
    prismaMock.$queryRaw.mockResolvedValue([{ nextLetteringSequence: 2 }] as never);
    prismaMock.accountingAccount.upsert.mockResolvedValue({ id: "acc-658" } as never);
    prismaMock.journalEntry.create.mockImplementation((async () => {
      createdIn.push(state.current);
      return { id: "entry-ecart", lines: [{ id: "counterpart" }] };
    }) as never);
    // Une des lignes a été lettrée entre-temps : 2 lignes écrites sur 3.
    prismaMock.journalEntryLine.updateMany.mockResolvedValue({ count: 2 } as never);

    const result = await letterEntries(SOCIETY_ID, {
      lineIds: [FACTURE, PAIEMENT_1],
      allowImbalance: true,
      imbalanceReason: "Frais bancaires",
    });

    expect(result.success).toBe(false);
    expect(createdIn).toHaveLength(1);
    expect(createdIn[0]).not.toBeNull();
    expect(createdIn[0]!.rolledBack).toBe(true);
  });
});

describe("A135 — le délettrage annule l'écriture d'écart", () => {
  function mockAdjustment(status: "BROUILLON" | "VALIDEE") {
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { id: FACTURE },
      { id: PAIEMENT_1 },
      { id: "counterpart" },
    ] as never);
    prismaMock.journalEntryLine.updateMany.mockResolvedValue({ count: 3 } as never);
    prismaMock.$queryRaw.mockResolvedValue([{ nextLetteringSequence: 5 }] as never);
    prismaMock.journalEntry.findMany.mockResolvedValue([
      {
        id: "entry-ecart",
        status,
        isValidated: status === "VALIDEE",
        piece: "ECART-AB",
        fiscalYear: { isClosed: false },
        lines: [
          { id: "counterpart", accountId: ACCOUNT_ID, debit: 0, credit: 2, label: "Ecart de lettrage AB", account: { code: "411000" } },
          { id: "charge", accountId: "acc-658", debit: 2, credit: 0, label: "Frais bancaires", account: { code: "658000" } },
        ],
      },
    ] as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.deleteMany.mockResolvedValue({ count: 1 } as never);
  }

  it("écart de 2 € en brouillon : supprimé au délettrage (un nouveau lettrage n'en cumule pas un second)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockAdjustment("BROUILLON");

    const result = await unletterEntries(SOCIETY_ID, "AB");

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId: SOCIETY_ID, reference: "lettering-imbalance:AB" },
      })
    );
    expect(prismaMock.journalEntry.deleteMany).toHaveBeenCalledWith({
      where: { id: "entry-ecart", societyId: SOCIETY_ID, status: "BROUILLON", isValidated: false },
    });
    // Ordre des verrous (relecture, point 8) : exercices, écriture d'écart, lignes.
    const sqls = prismaMock.$queryRaw.mock.calls.map((c) => (c[0] as unknown as string[]).join("?"));
    const fyLock = sqls.findIndex((q) => q.includes('FROM "FiscalYear"') && q.includes("FOR SHARE"));
    const entryLock = sqls.findIndex((q) => q.includes('FROM "JournalEntry"') && q.includes('"reference"'));
    const lineLock = sqls.findIndex((q) => q.includes('FROM "JournalEntryLine"'));
    expect(fyLock).toBeGreaterThanOrEqual(0);
    expect(fyLock).toBeLessThan(entryLock);
    expect(entryLock).toBeLessThan(lineLock);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("écart de 2 € validé : contre-passé (sens inversés), et la contrepartie lettrée avec sa contre-passation", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockAdjustment("VALIDEE");
    prismaMock.journalEntry.create.mockResolvedValue({
      id: "entry-annulation",
      lines: [
        { id: "reversal-counterpart", accountId: ACCOUNT_ID },
        { id: "reversal-charge", accountId: "acc-658" },
      ],
    } as never);

    const result = await unletterEntries(SOCIETY_ID, "AB");

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntry.deleteMany).not.toHaveBeenCalled();
    const data = (prismaMock.journalEntry.create.mock.calls[0][0] as {
      data: { reference: string; lines: { create: Array<{ accountId: string; debit: number; credit: number }> } };
    }).data;
    expect(data.reference).toBe("lettering-imbalance-reversal:AB");
    expect(data.lines.create.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [ACCOUNT_ID, 2, 0],
      ["acc-658", 0, 2],
    ]);
    expect(prismaMock.journalEntryLine.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ["counterpart", "reversal-counterpart"] } }),
      })
    );
  });
});

describe("A136 — une ligne lettrée ne se supprime ni ne se modifie", () => {
  it("suppression d'une écriture brouillon lettrée (groupe AB) refusée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID, { comptabilite: ["delete"] });
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "BROUILLON",
      piece: "P1",
      label: "Paiement",
    } as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { letteringCode: "AB", lettrage: "AB" },
    ] as never);
    mockDraftEntryLocks();

    const result = await deleteJournalEntry(SOCIETY_ID, ENTRY_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/délettrez d'abord le groupe AB/);
    expect(prismaMock.journalEntry.deleteMany).not.toHaveBeenCalled();
  });

  function updateInput(paymentAmount: number) {
    return {
      journalType: "BQUE",
      entryDate: "2026-11-05",
      label: "Paiement locataire",
      lines: [
        { accountId: ACCOUNT_ID, label: "Locataire", debit: 0, credit: paymentAmount },
        { accountId: "clh3x2z4k0006qh8g7z1y2v3z", label: "Banque", debit: paymentAmount, credit: 0 },
      ],
    };
  }

  function mockDraftWithLetteredLine() {
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: ENTRY_ID, status: "BROUILLON" } as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy-1", isClosed: false } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID },
      { id: "clh3x2z4k0006qh8g7z1y2v3z" },
    ] as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { accountId: ACCOUNT_ID, debit: 0, credit: 100, letteringCode: "AB", lettrage: "AB", letteredAt: new Date("2026-11-06") },
      { accountId: "clh3x2z4k0006qh8g7z1y2v3z", debit: 100, credit: 0, letteringCode: null, lettrage: null, letteredAt: null },
    ] as never);
  }

  it("montant d'une ligne lettrée modifié (100 € → 90 €) : refusé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockDraftWithLetteredLine();

    const result = await updateJournalEntry(SOCIETY_ID, ENTRY_ID, updateInput(90));

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/délettrez d'abord le groupe AB/);
    expect(prismaMock.journalEntryLine.deleteMany).not.toHaveBeenCalled();
  });

  it("libellé seul modifié : accepté, la ligne recréée garde son code AB", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockDraftWithLetteredLine();

    const result = await updateJournalEntry(SOCIETY_ID, ENTRY_ID, updateInput(100));

    expect(result.success).toBe(true);
    const created = (prismaMock.journalEntry.update.mock.calls[0][0] as {
      data: { lines: { create: Array<{ accountId: string; letteringCode?: string | null }> } };
    }).data.lines.create;
    expect(created.find((line) => line.accountId === ACCOUNT_ID)?.letteringCode).toBe("AB");
  });
});

describe("A137 — un centime d'écart n'est pas un équilibre", () => {
  it("100,00 € contre 99,99 € sans écart accepté : refusé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      lineRow(FACTURE, 100, 0),
      lineRow(PAIEMENT_1, 0, 99.99),
    ] as never);
    prismaMock.$queryRaw.mockResolvedValue([{ nextLetteringSequence: 2 }] as never);
    prismaMock.journalEntryLine.updateMany.mockResolvedValue({ count: 2 } as never);

    const result = await letterEntries(SOCIETY_ID, [FACTURE, PAIEMENT_1]);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Desequilibre/);
    expect(prismaMock.journalEntryLine.updateMany).not.toHaveBeenCalled();
  });

  it("avec écart accepté : OD de 0,01 € et écart exact au journal d'audit", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      lineRow(FACTURE, 100, 0),
      lineRow(PAIEMENT_1, 0, 99.99),
    ] as never);
    prismaMock.$queryRaw.mockResolvedValue([{ nextLetteringSequence: 2 }] as never);
    prismaMock.accountingAccount.upsert.mockResolvedValue({ id: "acc-658" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-ecart", lines: [{ id: "counterpart" }] } as never);
    prismaMock.journalEntryLine.updateMany.mockResolvedValue({ count: 3 } as never);

    const result = await letterEntries(SOCIETY_ID, {
      lineIds: [FACTURE, PAIEMENT_1],
      allowImbalance: true,
      imbalanceReason: "Arrondi",
    });

    expect(result.success).toBe(true);
    const created = (prismaMock.journalEntry.create.mock.calls[0][0] as {
      data: { lines: { create: Array<{ debit: number; credit: number }> } };
    }).data.lines.create;
    expect(created[0]).toMatchObject({ debit: 0, credit: 0.01 });
    expect(vi.mocked(createAuditLog)).toHaveBeenLastCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ imbalance: 0.01, imbalanceCents: 1 }),
      })
    );
  });
});

describe("A138 — au-delà de 500 lignes non lettrées", () => {
  const debits = Array.from({ length: 500 }, (_, i) => ({
    id: `debit-${String(i).padStart(3, "0")}`,
    debit: 10 + i,
    credit: 0,
    label: `Facture ${i}`,
    journalEntry: { entryDate: new Date(2026, 0, 1 + (i % 300)), piece: `F${i}`, reference: null, label: `Facture ${i}` },
  }));
  const credit = {
    id: "credit-final",
    debit: 0,
    credit: 10,
    label: "Virement",
    journalEntry: { entryDate: new Date(2026, 11, 1), piece: "V1", reference: null, label: "Virement" },
  };

  function mockAllLines() {
    prismaMock.journalEntryLine.findMany.mockImplementation((async (args: {
      where: { debit?: { gt: number }; credit?: { gt: number } | number };
      take?: number;
      skip?: number;
    }) => {
      let rows = [...debits, credit];
      if (args.where.debit && typeof args.where.debit === "object") rows = rows.filter((r) => r.debit > 0);
      if (args.where.credit && typeof args.where.credit === "object") rows = rows.filter((r) => r.credit > 0);
      const skip = args.skip ?? 0;
      return rows.slice(skip, args.take ? skip + args.take : undefined);
    }) as never);
  }

  it("500 débits puis un crédit de 10 € : la suggestion de rapprochement est faite", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockAllLines();

    const result = await getLetteringSuggestions(SOCIETY_ID, ACCOUNT_ID);

    expect(result.success).toBe(true);
    expect(result.data?.suggestions.some((s) => s.lineIds.includes("credit-final"))).toBe(true);
  });

  it("le crédit est accessible par la pagination et la recherche côté serveur", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockAllLines();
    prismaMock.journalEntryLine.count.mockResolvedValue(501 as never);

    const page6 = await getUnletteredEntries(SOCIETY_ID, ACCOUNT_ID, { page: 6, pageSize: 100 });
    expect(page6.data?.total).toBe(501);
    expect(page6.data?.lines.map((line) => line.id)).toEqual(["credit-final"]);

    await getUnletteredEntries(SOCIETY_ID, ACCOUNT_ID, {
      search: "Virement",
      amount: 10,
      side: "CREDIT",
      dateFrom: "2026-12-01",
    });
    const where = (prismaMock.journalEntryLine.findMany.mock.lastCall![0] as { where: Record<string, unknown> }).where;
    expect(JSON.stringify(where)).toContain("Virement");
    expect(JSON.stringify(where)).toContain('"credit":{"gt":0}');
    expect(where.journalEntry).toMatchObject({ societyId: SOCIETY_ID, entryDate: { gte: expect.any(Date) } });
  });
});

describe("Contrôle de clôture — équilibre des groupes de lettrage", () => {
  it("bloque la clôture et liste le groupe AB déséquilibré de 50 € avec son écart", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: "fy-1",
      year: 2026,
      isClosed: false,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
    } as never);
    prismaMock.journalEntry.count.mockResolvedValue(0 as never);
    prismaMock.accountReview.count.mockResolvedValue(0 as never);
    prismaMock.journalEntryLine.count.mockResolvedValue(0 as never);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(0 as never);
    prismaMock.journalEntryLine.findMany.mockImplementation((async (args: {
      where: { OR?: unknown[] };
      select: { lettrage?: boolean; debit?: boolean };
    }) => {
      if (!args.where.OR) return []; // balance générale : aucune ligne
      if (!args.select.debit) {
        return [
          { accountId: ACCOUNT_ID, letteringCode: "AA", lettrage: "AA" },
          { accountId: ACCOUNT_ID, letteringCode: "AB", lettrage: "AB" },
        ];
      }
      return [
        { accountId: ACCOUNT_ID, letteringCode: "AA", lettrage: "AA", debit: 100, credit: 0, account: { code: "411000" } },
        { accountId: ACCOUNT_ID, letteringCode: "AA", lettrage: "AA", debit: 0, credit: 100, account: { code: "411000" } },
        // Groupe AB : facture 150 € lettrée avec un paiement de 100 € (une
        // ligne de 50 € supprimée ou modifiée après coup).
        { accountId: ACCOUNT_ID, letteringCode: "AB", lettrage: "AB", debit: 150, credit: 0, account: { code: "411000" } },
        { accountId: ACCOUNT_ID, letteringCode: "AB", lettrage: "AB", debit: 0, credit: 100, account: { code: "411000" } },
      ];
    }) as never);

    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, "fy-1");

    expect(checklist?.canClose).toBe(false);
    expect(checklist?.unbalancedLetteringGroups).toEqual([
      expect.objectContaining({ letteringCode: "AB", accountCode: "411000", gapCents: 5000 }),
    ]);
    const check = checklist?.checks.find((c) => c.key === "letteringBalance");
    expect(check?.status).toBe("BLOCKING");
    expect(check?.detail).toContain("411000 AB (écart +50,00 €)");
  });

  it("un écart d'un centime suffit à bloquer", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: "fy-1",
      year: 2026,
      isClosed: false,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
    } as never);
    prismaMock.journalEntryLine.findMany.mockImplementation((async (args: {
      where: { OR?: unknown[] };
      select: { debit?: boolean };
    }) => {
      if (!args.where.OR) return [];
      if (!args.select.debit) return [{ accountId: ACCOUNT_ID, letteringCode: "AC", lettrage: "AC" }];
      return [
        { accountId: ACCOUNT_ID, letteringCode: "AC", lettrage: "AC", debit: 100, credit: 0, account: { code: "411000" } },
        { accountId: ACCOUNT_ID, letteringCode: "AC", lettrage: "AC", debit: 0, credit: 99.99, account: { code: "411000" } },
      ];
    }) as never);

    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, "fy-1");
    expect(checklist?.unbalancedLetteringGroups[0]?.gapCents).toBe(1);
    expect(checklist?.checks.find((c) => c.key === "letteringBalance")?.status).toBe("BLOCKING");
  });
});
