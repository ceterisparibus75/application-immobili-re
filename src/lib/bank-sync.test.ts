/**
 * Synchronisation bancaire : solde (audit Codex du 16/12/2026, A243, A244)
 * et liste tronquée (A245). Base simulée en mémoire : un compte, ses
 * opérations, l'index unique (bankAccountId, externalId), et des
 * transactions qui s'annulent entièrement en cas d'erreur.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const powens = vi.hoisted(() => ({
  getPowensTransactions: vi.fn(),
  getPowensUserAccounts: vi.fn(),
}));
const qonto = vi.hoisted(() => ({
  getQontoTransactions: vi.fn(),
  getQontoOrganization: vi.fn(),
}));
vi.mock("@/lib/powens", () => powens);
vi.mock("@/lib/qonto", () => qonto);
vi.mock("@/lib/transaction-auto-tag", () => ({ applyAutoTag: vi.fn().mockResolvedValue(null) }));

import { BankSyncTruncatedError, syncAccountTransactionsInternal, syncQontoTransactionsInternal } from "./bank-sync";

type Tx = { externalId: string; amount: number };
type State = {
  account: { currentBalance: number; initialBalance: number; lastSyncAt: Date | null; lastSyncError: string | null };
  transactions: Tx[];
};

let state: State;
/** Fait échouer la prochaine mise à jour du solde (interruption simulée). */
let failNextBalanceWrite = false;

function applyAccountUpdate(data: Record<string, unknown>) {
  const touchesBalance = "currentBalance" in data;
  if (touchesBalance && failNextBalanceWrite) {
    failNextBalanceWrite = false;
    throw new Error("Interruption simulée");
  }
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === "object" && "increment" in (value as object)) {
      (state.account as Record<string, unknown>)[key] =
        ((state.account as Record<string, unknown>)[key] as number) + (value as { increment: number }).increment;
    } else if (key in state.account) {
      (state.account as Record<string, unknown>)[key] = value;
    }
  }
  return { ...state.account };
}

function insert(rows: Array<{ externalId: string; amount: number }>, skipDuplicates: boolean) {
  const created: Tx[] = [];
  for (const row of rows) {
    if (state.transactions.some((t) => t.externalId === row.externalId)) {
      if (skipDuplicates) continue;
      throw new Error("Unique constraint");
    }
    const tx = { externalId: row.externalId, amount: row.amount };
    state.transactions.push(tx);
    created.push(tx);
  }
  return created;
}

function installFakeDb() {
  const p = prismaMock as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>> & {
    $transaction: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
  };
  prismaMock.bankAccount.findUnique.mockImplementation((async () => ({ ...state.account, connectionId: null })) as never);
  prismaMock.bankAccount.findUniqueOrThrow.mockImplementation((async () => ({ ...state.account })) as never);
  prismaMock.bankAccount.update.mockImplementation((async (args: { data: Record<string, unknown> }) =>
    applyAccountUpdate(args.data)) as never);
  prismaMock.bankTransaction.createMany.mockImplementation((async (args: { data: Tx[]; skipDuplicates?: boolean }) =>
    ({ count: insert(args.data, Boolean(args.skipDuplicates)).length })) as never);
  prismaMock.bankTransaction.createManyAndReturn.mockImplementation((async (args: { data: Tx[]; skipDuplicates?: boolean }) =>
    insert(args.data, Boolean(args.skipDuplicates))) as never);
  prismaMock.bankTransaction.create.mockImplementation((async (args: { data: Tx }) => insert([args.data], false)[0]) as never);
  prismaMock.bankTransaction.findFirst.mockImplementation((async (args: { where: { externalId: string } }) =>
    state.transactions.find((t) => t.externalId === args.where.externalId) ?? null) as never);
  prismaMock.bankTransaction.findMany.mockImplementation((async (args: { where: { externalId: { in: string[] } } }) =>
    state.transactions.filter((t) => args.where.externalId.in.includes(t.externalId))) as never);
  prismaMock.bankTransaction.aggregate.mockImplementation((async () => ({
    _sum: { amount: state.transactions.reduce((s, t) => s + t.amount, 0) },
  })) as never);
  prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);
  prismaMock.auditLog.create.mockResolvedValue({} as never);
  p.$queryRaw.mockResolvedValue([]);
  // Transaction : tout ou rien.
  p.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg !== "function") return Promise.all(arg as Promise<unknown>[]);
    const snapshot = structuredClone(state);
    try {
      return await (arg as (tx: unknown) => Promise<unknown>)(prismaMock);
    } catch (error) {
      state = snapshot;
      throw error;
    }
  });
}

/** Liste renvoyée par getPowensTransactions, lisible en tableau ou en objet. */
function powensList(txs: Array<{ id: number; value: number }>, truncated = false) {
  const list = txs.map((t) => ({ ...t, id_account: 42, date: "2026-12-10" }));
  return Object.assign([...list], { transactions: list, truncated });
}

beforeEach(() => {
  failNextBalanceWrite = false;
  state = {
    account: { currentBalance: 1000, initialBalance: 900, lastSyncAt: new Date("2026-12-01"), lastSyncError: null },
    transactions: [{ externalId: "1", amount: 100 }],
  };
  installFakeDb();
  powens.getPowensUserAccounts.mockReset();
  powens.getPowensTransactions.mockReset();
  qonto.getQontoTransactions.mockReset();
  qonto.getQontoOrganization.mockReset();
});

describe("Powens — solde sans solde bancaire (A243)", () => {
  it("n'ajoute que les opérations réellement insérées : 1 025 €, pas 1 125 €", async () => {
    // Solde indisponible ; Powens renvoie l'opération déjà en base (+100 €) et une nouvelle (+25 €).
    powens.getPowensUserAccounts.mockRejectedValue(new Error("indisponible"));
    powens.getPowensTransactions.mockResolvedValue(powensList([{ id: 1, value: 100 }, { id: 2, value: 25 }]));

    const imported = await syncAccountTransactionsInternal("soc-1", "acc-1", 42, 7, "token");

    expect(imported).toBe(1);
    expect(state.account.currentBalance).toBe(1025);
  });

  it("calcule la variation en centimes entiers (3 × 0,10 € = 0,30 €)", async () => {
    state.account.currentBalance = 0.1;
    powens.getPowensUserAccounts.mockRejectedValue(new Error("indisponible"));
    powens.getPowensTransactions.mockResolvedValue(
      powensList([{ id: 2, value: 0.1 }, { id: 3, value: 0.1 }, { id: 4, value: 0.1 }])
    );

    await syncAccountTransactionsInternal("soc-1", "acc-1", 42, 7, "token");

    expect(state.account.currentBalance).toBe(0.4);
  });

  it("reprend le solde Powens tel quel quand il est fourni", async () => {
    powens.getPowensUserAccounts.mockResolvedValue([{ id: 42, id_user: 7, balance: 1025 }]);
    powens.getPowensTransactions.mockResolvedValue(powensList([{ id: 1, value: 100 }, { id: 2, value: 25 }]));

    await syncAccountTransactionsInternal("soc-1", "acc-1", 42, 7, "token");

    expect(state.account.currentBalance).toBe(1025);
  });
});

describe("Powens — interruption entre l'insertion et le solde (A244, même règle)", () => {
  it("la relance réintègre l'opération : 1 075 €", async () => {
    powens.getPowensUserAccounts.mockRejectedValue(new Error("indisponible"));
    powens.getPowensTransactions.mockResolvedValue(powensList([{ id: 1, value: 100 }, { id: 5, value: 75 }]));

    failNextBalanceWrite = true;
    await expect(syncAccountTransactionsInternal("soc-1", "acc-1", 42, 7, "token")).rejects.toThrow();
    await syncAccountTransactionsInternal("soc-1", "acc-1", 42, 7, "token");

    expect(state.transactions.map((t) => t.externalId).sort()).toEqual(["1", "5"]);
    expect(state.account.currentBalance).toBe(1075);
  });
});

describe("Qonto — interruption entre l'insertion et le solde (A244)", () => {
  const qontoTx = (id: string, amount: number, side: "credit" | "debit" = "credit") => ({
    transaction_id: id,
    amount,
    side,
    label: "VIR LOYER",
    settled_at: "2026-12-10T10:00:00Z",
    emitted_at: "2026-12-10T09:00:00Z",
    reference: null,
    category: "",
  });

  it("solde Qonto indisponible : la relance après interruption réintègre les 75 € (1 075 €)", async () => {
    qonto.getQontoOrganization.mockRejectedValue(new Error("indisponible"));
    qonto.getQontoTransactions.mockResolvedValue([qontoTx("q-75", 75)]);

    failNextBalanceWrite = true;
    await expect(syncQontoTransactionsInternal("soc-1", "acc-1", "acc-slug", "org", "key")).rejects.toThrow();
    await syncQontoTransactionsInternal("soc-1", "acc-1", "acc-slug", "org", "key");

    expect(state.transactions.filter((t) => t.externalId === "q-75")).toHaveLength(1);
    expect(state.account.currentBalance).toBe(1075);
  });

  it("solde fourni par Qonto : repris tel quel (centimes → euros)", async () => {
    qonto.getQontoOrganization.mockResolvedValue({
      slug: "org",
      legal_name: "SCI",
      bank_accounts: [{ slug: "acc-slug", balance: 1075, balance_cents: 107500 }],
    });
    qonto.getQontoTransactions.mockResolvedValue([qontoTx("q-75", 75)]);

    await syncQontoTransactionsInternal("soc-1", "acc-1", "acc-slug", "org", "key");

    expect(state.account.currentBalance).toBe(1075);
  });

  it("première synchronisation : solde initial = solde − somme des opérations", async () => {
    state.account.lastSyncAt = null;
    state.transactions = [];
    qonto.getQontoOrganization.mockResolvedValue({
      slug: "org",
      legal_name: "SCI",
      bank_accounts: [{ slug: "acc-slug", balance: 1075, balance_cents: 107500 }],
    });
    qonto.getQontoTransactions.mockResolvedValue([qontoTx("q-75", 75), qontoTx("q-20", 20, "debit")]);

    await syncQontoTransactionsInternal("soc-1", "acc-1", "acc-slug", "org", "key");

    expect(state.account.currentBalance).toBe(1075);
    expect(state.account.initialBalance).toBe(1020);
  });
});

describe("Powens — liste tronquée (A245)", () => {
  it("enregistre les opérations reçues, n'avance pas la date de synchronisation et signale la troncature", async () => {
    const before = state.account.lastSyncAt;
    powens.getPowensUserAccounts.mockResolvedValue([{ id: 42, id_user: 7, balance: 1025 }]);
    powens.getPowensTransactions.mockResolvedValue(powensList([{ id: 2, value: 25 }], true));

    await expect(syncAccountTransactionsInternal("soc-1", "acc-1", 42, 7, "token")).rejects.toBeInstanceOf(
      BankSyncTruncatedError
    );

    expect(state.transactions.map((t) => t.externalId)).toContain("2");
    expect(state.account.lastSyncAt).toEqual(before);
    expect(state.account.lastSyncError).toMatch(/Synchronisation incomplète/);
  });
});
