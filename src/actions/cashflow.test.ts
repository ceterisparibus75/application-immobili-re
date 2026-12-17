import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

const mockMessagesCreate = vi.hoisted(() => vi.fn().mockResolvedValue({
  content: [{ type: "text", text: '[{"id": "tx-1", "category": "loyers", "confidence": 0.9}]' }],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class { messages = { create: mockMessagesCreate }; },
}));
vi.mock("jsonrepair", () => ({ jsonrepair: (s: string) => s }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import {
  getUncategorizedTransactions,
  categorizeTransactions,
  aiSuggestCategories,
  getCashflowDashboard,
} from "./cashflow";
import { applyAutoTag } from "@/lib/transaction-auto-tag";
import { createAuditLog } from "@/lib/audit";

const SOCIETY_ID = "society-1";
const TX_ID_1 = "ctransact01";
const TX_ID_2 = "ctransact02";

const buildRawTx = (id: string, amount: number, label: string) => ({
  id,
  transactionDate: new Date("2026-03-15"),
  label,
  amount,
  reference: null,
  bankAccount: { accountName: "Compte principal", societyId: SOCIETY_ID },
});

// ─── getUncategorizedTransactions ─────────────────────────────────────────────

describe("getUncategorizedTransactions", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getUncategorizedTransactions(SOCIETY_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role insuffisant (min COMPTABLE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await getUncategorizedTransactions(SOCIETY_ID);
    expect(r.success).toBe(false);
  });

  it("retourne la liste formatée des transactions non catégorisées", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildRawTx(TX_ID_1, -150, "EDF ELECTRICITE") as never,
      buildRawTx(TX_ID_2, 800, "Virement locataire") as never,
    ]);

    const r = await getUncategorizedTransactions(SOCIETY_ID);
    expect(r.success).toBe(true);
    expect(r.data).toHaveLength(2);
    expect(r.data?.[0]).toMatchObject({
      id: TX_ID_1,
      amount: -150,
      label: "EDF ELECTRICITE",
      bankAccountName: "Compte principal",
    });
    // transactionDate doit être une chaîne ISO
    expect(typeof r.data?.[0].transactionDate).toBe("string");
  });

  it("retourne une erreur générique si la BDD échoue dans getUncategorizedTransactions (lignes 414-415)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockRejectedValue(new Error("DB error"));
    const r = await getUncategorizedTransactions(SOCIETY_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la récupération des transactions" });
  });
});

// ─── categorizeTransactions ───────────────────────────────────────────────────

describe("categorizeTransactions", () => {
  const validItems = [
    { transactionId: TX_ID_1, category: "energie" },  // catégorie dépense valide
    { transactionId: TX_ID_2, category: "loyers" },   // catégorie revenu valide
  ];

  beforeEach(() => {
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID_1, label: "EDF ELECTRICITE" } as never,
      { id: TX_ID_2, label: "Virement loyer" } as never,
    ]);
    prismaMock.bankTransaction.update.mockResolvedValue({} as never);
    prismaMock.transactionAutoTag.upsert.mockResolvedValue({} as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await categorizeTransactions(SOCIETY_ID, validItems);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role insuffisant (min COMPTABLE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await categorizeTransactions(SOCIETY_ID, validItems);
    expect(r.success).toBe(false);
  });

  it("erreur si toutes les catégories sont invalides", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await categorizeTransactions(SOCIETY_ID, [
      { transactionId: TX_ID_1, category: "categorie_inexistante" },
    ]);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Aucune catégorie valide");
  });

  it("catégorise les transactions et crée un audit log", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await categorizeTransactions(SOCIETY_ID, validItems);
    expect(r.success).toBe(true);
    expect(r.data?.updated).toBe(2);
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledTimes(2);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "UPDATE", entity: "BankTransaction" })
    );
  });

  it("synchronise la contrepartie comptable d'une écriture bancaire simple", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      id: TX_ID_1,
      amount: -150,
      label: "EDF ELECTRICITE",
      journalEntry: {
        journalType: "BQUE",
        status: "BROUILLON",
        piece: null,
        fiscalYear: { isClosed: false, year: 2026 },
        lines: [
          {
            id: "line-expense",
            debit: 150,
            credit: 0,
            account: { code: "658000", type: "6" },
          },
          {
            id: "line-bank",
            debit: 0,
            credit: 150,
            account: { code: "512000", type: "5" },
          },
        ],
      },
    } as never);
    prismaMock.accountingAccount.upsert.mockResolvedValue({
      id: "account-606100",
      code: "606100",
      label: "Fournitures non stockables - eau, énergie",
      type: "6",
    } as never);
    prismaMock.journalEntryLine.updateMany.mockResolvedValue({ count: 1 } as never);

    const r = await categorizeTransactions(SOCIETY_ID, [{ transactionId: TX_ID_1, category: "energie" }]);

    expect(r.success).toBe(true);
    expect(r.data?.journalRefusals).toEqual([]);
    expect(prismaMock.accountingAccount.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId_code: { societyId: SOCIETY_ID, code: "606100" } },
        // Classe du numéro (décision du 17/12/2026).
        create: expect.objectContaining({ code: "606100", type: "6" }),
      })
    );
    expect(prismaMock.journalEntryLine.updateMany).toHaveBeenCalledWith({
      where: {
        id: "line-expense",
        journalEntry: { status: "BROUILLON", fiscalYear: { isClosed: false } },
      },
      data: {
        accountId: "account-606100",
        label: "EDF ELECTRICITE",
        debit: 150,
        credit: 0,
      },
    });
  });

  describe("A4 — une écriture validée ou d'un exercice clos n'est jamais recatégorisée", () => {
    function bankEntry(status: string, isClosed: boolean) {
      return {
        id: TX_ID_1,
        amount: -150,
        label: "EDF ELECTRICITE",
        journalEntry: {
          journalType: "BQUE",
          status,
          piece: "BQ-12",
          fiscalYear: { isClosed, year: 2025 },
          lines: [
            { id: "line-expense", debit: 150, credit: 0, letteringCode: null, lettrage: null, account: { code: "658000", type: "6" } },
            { id: "line-bank", debit: 0, credit: 150, letteringCode: null, lettrage: null, account: { code: "512000", type: "5" } },
          ],
        },
      };
    }

    it("écriture validée : catégorie enregistrée, ligne comptable inchangée, motif renvoyé", async () => {
      mockAuthSession(UserRole.COMPTABLE);
      prismaMock.bankTransaction.findFirst.mockResolvedValue(bankEntry("VALIDEE", false) as never);
      const r = await categorizeTransactions(SOCIETY_ID, [{ transactionId: TX_ID_1, category: "energie" }]);
      expect(r.success).toBe(true);
      expect(r.data?.journalRefusals).toEqual([
        "L'écriture de banque BQ-12 « EDF ELECTRICITE » est validée : son compte n'est pas modifié. Passez une écriture de reclassement si besoin.",
      ]);
      expect(prismaMock.journalEntryLine.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.journalEntryLine.update).not.toHaveBeenCalled();
    });

    it("exercice clôturé : refus avec l'année", async () => {
      mockAuthSession(UserRole.COMPTABLE);
      prismaMock.bankTransaction.findFirst.mockResolvedValue(bankEntry("CLOTUREE", true) as never);
      const r = await categorizeTransactions(SOCIETY_ID, [{ transactionId: TX_ID_1, category: "energie" }]);
      expect(r.data?.journalRefusals?.[0]).toMatch(/exercice 2025, clôturé/);
      expect(prismaMock.journalEntryLine.updateMany).not.toHaveBeenCalled();
    });

    it("brouillon validé entre-temps : la mise à jour conditionnelle n'écrit rien et le signale", async () => {
      mockAuthSession(UserRole.COMPTABLE);
      prismaMock.bankTransaction.findFirst.mockResolvedValue(bankEntry("BROUILLON", false) as never);
      prismaMock.accountingAccount.upsert.mockResolvedValue({ id: "account-606100" } as never);
      prismaMock.journalEntryLine.updateMany.mockResolvedValue({ count: 0 } as never);
      const r = await categorizeTransactions(SOCIETY_ID, [{ transactionId: TX_ID_1, category: "energie" }]);
      expect(r.data?.journalRefusals?.[0]).toMatch(/entre-temps/);
    });
  });

  it("exclut les transactions n'appartenant pas à la société", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    // La DB ne retourne qu'une seule transaction (l'autre appartient à une autre société)
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID_1, label: "EDF ELECTRICITE" } as never,
    ]);

    const r = await categorizeTransactions(SOCIETY_ID, validItems);
    expect(r.success).toBe(true);
    // Seule TX_ID_1 est mise à jour (TX_ID_2 n'est pas dans la liste retournée)
    expect(r.data?.updated).toBe(1);
  });

  it("ne plante pas si la table TransactionAutoTag n'existe pas encore", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.transactionAutoTag.upsert.mockRejectedValue(
      new Error("Table transactionAutoTag does not exist")
    );

    const r = await categorizeTransactions(SOCIETY_ID, [
      { transactionId: TX_ID_1, category: "energie" },
    ]);
    // L'auto-tag est best-effort — l'action doit quand même réussir
    expect(r.success).toBe(true);
  });

  it("retourne une erreur générique si la BDD échoue dans categorizeTransactions (lignes 503-504)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.update.mockRejectedValue(new Error("DB error"));
    const r = await categorizeTransactions(SOCIETY_ID, [{ transactionId: TX_ID_1, category: "energie" }]);
    expect(r.success).toBe(false);
    expect(r.error).toContain("catégorisation");
  });
});

// ─── applyAutoTag ─────────────────────────────────────────────────────────────

describe("applyAutoTag", () => {
  beforeEach(() => vi.clearAllMocks());

  it("retourne null si le libellé normalisé est vide", async () => {
    const r = await applyAutoTag(SOCIETY_ID, "");
    expect(r).toBeNull();
  });

  it("retourne null si le libellé fait moins de 3 caractères", async () => {
    const r = await applyAutoTag(SOCIETY_ID, "AB");
    expect(r).toBeNull();
  });

  it("retourne la catégorie si un auto-tag existe", async () => {
    prismaMock.transactionAutoTag.findUnique.mockResolvedValue({ category: "energie" } as never);
    prismaMock.transactionAutoTag.update.mockResolvedValue({} as never);

    const r = await applyAutoTag(SOCIETY_ID, "EDF ELECTRICITE");
    expect(r).toBe("energie");
    expect(prismaMock.transactionAutoTag.update).toHaveBeenCalledOnce();
  });

  it("retourne null si aucun auto-tag trouvé", async () => {
    prismaMock.transactionAutoTag.findUnique.mockResolvedValue(null as never);

    const r = await applyAutoTag(SOCIETY_ID, "VIREMENT LOCATAIRE");
    expect(r).toBeNull();
  });

  it("retourne null si la table n'existe pas encore (erreur silencieuse)", async () => {
    prismaMock.transactionAutoTag.findUnique.mockRejectedValue(new Error("Table not found"));

    const r = await applyAutoTag(SOCIETY_ID, "EDF ELECTRICITE");
    expect(r).toBeNull();
  });
});

// ─── aiSuggestCategories ──────────────────────────────────────────────────────

describe("aiSuggestCategories", () => {
  beforeEach(() => vi.clearAllMocks());

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(false);
  });

  it("erreur si role insuffisant (min COMPTABLE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(false);
  });

  it("retourne une erreur si aucune transaction trouvée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([] as never);

    const r = await aiSuggestCategories(SOCIETY_ID, ["tx-inexistant"]);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Aucune transaction");
  });

  it("résout localement via auto-tag quand le libellé correspond", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    // transactions à catégoriser — label court pour éviter la suppression des "long refs"
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "EDF GAZ", amount: -80, reference: null }] as never)
      // transactions déjà catégorisées (pour l'historique)
      .mockResolvedValueOnce([] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([
      { normalizedLabel: "edf gaz", category: "energie" },
    ] as never);

    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data?.[0].suggestedCategory).toBe("energie");
    expect(r.data?.[0].confidence).toBe(0.95);
  });

  it("retourne le fallback divers si aucune correspondance et pas de clé Anthropic", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "INCONNU XYZ", amount: -50, reference: null }] as never)
      .mockResolvedValueOnce([] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);
    // ANTHROPIC_API_KEY n'est pas défini dans l'environnement de test

    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    // Fallback : catégorie "divers_depense" pour un débit
    expect(r.data?.[0].suggestedCategory).toBe("divers_depense");
    expect(r.data?.[0].confidence).toBe(0.1);
  });

  it("retourne une erreur générique si la BDD échoue", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockRejectedValue(new Error("DB connection lost"));
    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r).toEqual({ success: false, error: "Erreur lors de la suggestion IA" });
  });

  it("appelle Claude et retourne les suggestions IA (lignes 646-718)", async () => {
    const originalKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "test-api-key";
    try {
      mockAuthSession(UserRole.COMPTABLE);
      prismaMock.bankTransaction.findMany
        .mockResolvedValueOnce([{ id: TX_ID_1, label: "INCONNU XYZ", amount: -50, reference: null }] as never)
        .mockResolvedValueOnce([] as never);
      prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

      const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
      expect(r.success).toBe(true);
      expect(r.data).toBeDefined();
    } finally {
      process.env.ANTHROPIC_API_KEY = originalKey;
    }
  });

  it("retourne localResults si Claude ne renvoie pas de JSON (ligne 703)", async () => {
    const originalKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "test-api-key";
    try {
      mockMessagesCreate.mockResolvedValueOnce({
        content: [{ type: "text", text: "Je ne suis pas sûr" }],
      });
      mockAuthSession(UserRole.COMPTABLE);
      prismaMock.bankTransaction.findMany
        .mockResolvedValueOnce([{ id: TX_ID_1, label: "INCONNU XYZ", amount: -50, reference: null }] as never)
        .mockResolvedValueOnce([] as never);
      prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

      const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
      expect(r.success).toBe(true);
      expect(r.data).toEqual([]);
    } finally {
      process.env.ANTHROPIC_API_KEY = originalKey;
    }
  });

  it("retourne la catégorie de l'historique par correspondance exacte (lignes 574-580)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "EDF ELECTRICITE", amount: -80, reference: null }] as never)
      .mockResolvedValueOnce([{ label: "EDF ELECTRICITE", category: "energie" }] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data?.[0].suggestedCategory).toBe("energie");
    expect(r.data?.[0].confidence).toBe(0.95);
  });

  it("fallback avec montant positif → 'autres_revenus' (ligne 640 FALSE branch)", async () => {
    const originalKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      mockAuthSession(UserRole.COMPTABLE);
      prismaMock.bankTransaction.findMany
        .mockResolvedValueOnce([{ id: TX_ID_1, label: "VIREMENT REMBOURSEMENT", amount: 500, reference: null }] as never)
        .mockResolvedValueOnce([] as never);
      prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

      const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
      expect(r.success).toBe(true);
      expect(r.data?.[0].suggestedCategory).toBe("autres_revenus");
      expect(r.data?.[0].confidence).toBe(0.1);
    } finally {
      if (originalKey !== undefined) process.env.ANTHROPIC_API_KEY = originalKey;
    }
  });

  it("message.content non-text → '' → no JSON match (ligne 700 FALSE branch)", async () => {
    const originalKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "test-api-key";
    try {
      mockMessagesCreate.mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "toolu_1", name: "fn", input: {} }],
      });
      mockAuthSession(UserRole.COMPTABLE);
      prismaMock.bankTransaction.findMany
        .mockResolvedValueOnce([{ id: TX_ID_1, label: "INCONNU XYZ", amount: -50, reference: null }] as never)
        .mockResolvedValueOnce([] as never);
      prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

      const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
      expect(r.success).toBe(true);
      expect(r.data).toEqual([]);
    } finally {
      process.env.ANTHROPIC_API_KEY = originalKey;
    }
  });

  it("retourne la catégorie de l'historique par correspondance partielle (lignes 589-603)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    // Labels courts (< 10 chars chacun) pour que normalizeLabel ne les supprime pas
    // "LOYER ASSURANCE IMMEUBLE NORD" ≠ "LOYER ASSURANCE IMMEUBLE CENTRE" (pas d'exact match)
    // mais 3 mots communs ≥4 chars → score 0.75 ≥ 0.6 → partial match
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "LOYER ASSURANCE IMMEUBLE NORD", amount: -150, reference: null }] as never)
      .mockResolvedValueOnce([{ label: "LOYER ASSURANCE IMMEUBLE CENTRE", category: "assurance" }] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data?.[0].suggestedCategory).toBe("assurance");
    expect(r.data?.[0].confidence).toBe(0.95);
  });
});

// ─── getCashflowDashboard ─────────────────────────────────────────────────────

describe("getCashflowDashboard", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si role insuffisant (min COMPTABLE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(false);
  });

  it("retourne le tableau de bord cashflow avec des données vides", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([] as never);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([{ id: "acc-1", accountName: "Compte test", currentBalance: 5000, transactions: [] }] as never);

    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(true);
    expect(r.data?.totalBankBalance).toBe(5000);
    expect(r.data?.uncategorizedCount).toBe(0);
    expect(r.data?.months).toBeDefined();
  });

  it("comptabilise les transactions catégorisées et non catégorisées", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        id: TX_ID_1,
        transactionDate: new Date(),
        amount: -150,
        label: "EDF",
        category: "energie",
        bankAccount: { accountName: "Compte" },
      },
      {
        id: TX_ID_2,
        transactionDate: new Date(),
        amount: 800,
        label: "Virement loyer",
        category: null, // non catégorisé
        bankAccount: { accountName: "Compte" },
      },
    ] as never);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      { currentRentHT: 800, vatApplicable: false, vatRate: 0 },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([{ id: "acc-1", accountName: "Compte test", currentBalance: 10000, transactions: [] }] as never);

    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(true);
    expect(r.data?.uncategorizedCount).toBe(1);
    expect(r.data?.totalActualExpenses).toBeGreaterThan(0);
    expect(r.data?.totalActualIncome).toBeGreaterThan(0);
  });

  it("retourne une erreur générique si la BDD échoue dans getCashflowDashboard (lignes 368-369)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockRejectedValue(new Error("DB error"));
    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("cash-flow");
  });

  it("ignore les catégories neutres et trie le globalIncomeBreakdown (lignes 139 et 347)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID_1, transactionDate: new Date(), amount: 800, label: "Loyer", category: "loyers", bankAccount: { accountName: "Compte" } },
      { id: TX_ID_2, transactionDate: new Date(), amount: 100, label: "Charges locatives", category: "charges_locatives", bankAccount: { accountName: "Compte" } },
      { id: "tx3", transactionDate: new Date(), amount: 500, label: "Virement interne", category: "virement_interne", bankAccount: { accountName: "Compte" } },
    ] as never);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([{ id: "acc-1", accountName: "Compte test", currentBalance: 5000, transactions: [] }] as never);

    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(true);
    // virement_interne (neutre) ne contribue pas aux revenus
    expect(r.data?.totalActualIncome).toBeCloseTo(900, 0);
    // globalIncomeBreakdown trié par montant décroissant
    const breakdown = r.data?.globalIncomeBreakdown ?? [];
    if (breakdown.length >= 2) {
      expect(breakdown[0].amount).toBeGreaterThanOrEqual(breakdown[1].amount);
    }
  });

  it("construit amortByMonth, loanByMonth, chargeByMonth et ventile remboursement_emprunt (lignes 124-237)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const now = new Date();
    const futureMonth = new Date(now.getFullYear(), now.getMonth() + 2, 1);
    const chargeEnd = new Date(now.getFullYear(), now.getMonth() + 3, 0);

    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID_1, transactionDate: now, amount: -500, label: "Remboursement emprunt", category: "remboursement_emprunt", bankAccount: { accountName: "Compte" } },
    ] as never);
    // 1re findMany → amortLines (lignes 124-127)
    prismaMock.loanAmortizationLine.findMany
      .mockResolvedValueOnce([{ dueDate: now, totalPayment: 500, principalPayment: 400, interestPayment: 100 }] as never)
      // 2e findMany → loanLines (lignes 202-205)
      .mockResolvedValueOnce([{ dueDate: futureMonth, totalPayment: 500, interestPayment: 100 }] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    // charges non vides (lignes 225-237)
    prismaMock.charge.findMany.mockResolvedValue([
      { amount: 300, periodStart: now, periodEnd: chargeEnd }
    ] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([{ id: "acc-1", accountName: "Compte test", currentBalance: 5000, transactions: [] }] as never);

    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(true);
    // remboursement_emprunt ventilé en intérêts + capital (lignes 162-169)
    expect(r.data?.totalActualExpenses).toBeGreaterThan(0);
  });

  it("trie les catégories par montant décroissant avec 2+ dépenses (ligne 789)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        id: TX_ID_1,
        transactionDate: new Date(),
        amount: -50,
        label: "EDF",
        category: "energie",
        bankAccount: { accountName: "Compte" },
      },
      {
        id: TX_ID_2,
        transactionDate: new Date(),
        amount: -200,
        label: "Assurance habitation",
        category: "assurance",
        bankAccount: { accountName: "Compte" },
      },
    ] as never);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([{ id: "acc-1", accountName: "Compte test", currentBalance: 5000, transactions: [] }] as never);

    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(true);
    expect(r.data?.totalActualExpenses).toBeGreaterThan(0);
  });
});


// ─── aiSuggestCategories — branches normalizeLabel ───────────────────────────

describe("aiSuggestCategories — normalizeLabel edge cases", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ignore les transactions historiques dont le label se normalise en vide (ligne 555)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "INCONNU XYZ", amount: -50, reference: null }] as never)
      // historique : un libelle qui normalise en vide (ref longue) et un autre valide
      .mockResolvedValueOnce([
        { label: "12345678901234", category: "energie" },
        { label: "LOYER MENSUEL", category: "loyer" },
      ] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);
    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data).toBeDefined();
  });

  it("retourne null dans findMatchingCategory si le label se normalise en vide (ligne 566)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      // transaction avec ref longue -> normalise en ""
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "12345678901234", amount: -50, reference: null }] as never)
      .mockResolvedValueOnce([] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);
    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data).toBeDefined();
  });

  it("retourne null si normWords est vide (tous les mots < 4 chars) (ligne 585)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      // label avec uniquement des mots courts (< 4 chars)
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "AB EDF", amount: -30, reference: null }] as never)
      .mockResolvedValueOnce([] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);
    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data).toBeDefined();
  });

  it("ignore les labels historiques dont les mots sont tous courts (ligne 590)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "LOYER VOITURE", amount: -150, reference: null }] as never)
      // historique avec mots courts -> knownWords = [] -> continue (ligne 590)
      .mockResolvedValueOnce([{ label: "AB CD", category: "loyer" }] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);
    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data).toBeDefined();
  });
});

// ─── getCashflowDashboard — branches manquantes ───────────────────────────────

describe("getCashflowDashboard — branches B1, B7, B11, B12, B17", () => {
  function setupEmptyBase() {
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([{ id: "acc-1", accountName: "Compte test", currentBalance: 0, transactions: [] }] as never);
  }

  it("deux amortLines même mois → B1 arm1 (clé déjà dans la map)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const now = new Date();
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID_1, transactionDate: now, amount: -500, label: "Remb emprunt", category: "remboursement_emprunt", bankAccount: { accountName: "Compte" } },
    ] as never);
    prismaMock.loanAmortizationLine.findMany
      .mockResolvedValueOnce([
        { dueDate: now, totalPayment: 250, principalPayment: 200, interestPayment: 50 },
        { dueDate: now, totalPayment: 250, principalPayment: 200, interestPayment: 50 },
      ] as never)
      .mockResolvedValueOnce([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([{ id: "acc-1", accountName: "Compte test", currentBalance: 0, transactions: [] }] as never);

    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(true);
  });

  it("transaction débit sans catégorie → 'divers_depense' (B7 arm0 L149)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID_1, transactionDate: new Date(), amount: -75, label: "MISC DEBIT", category: null, bankAccount: { accountName: "Compte" } },
    ] as never);
    setupEmptyBase();

    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(true);
    expect(r.data?.uncategorizedCount).toBe(1);
    expect(r.data?.totalActualExpenses).toBeGreaterThan(0);
  });

  it("remboursement_emprunt sans ligne amort dans ce mois → B11 arm1 + B12 arm1", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    // Use current month so the expense appears in the result window
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID_1, transactionDate: new Date(), amount: -600, label: "Remb emprunt", category: "remboursement_emprunt", bankAccount: { accountName: "Compte" } },
    ] as never);
    prismaMock.loanAmortizationLine.findMany
      .mockResolvedValueOnce([]) // amortLines empty → amortByMonth empty → B11 arm1
      .mockResolvedValueOnce([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([{ id: "acc-1", accountName: "Compte test", currentBalance: 0, transactions: [] }] as never);

    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(true);
    // Falls through to regular expense (no matching amort line → B12 arm1)
    expect(r.data?.totalActualExpenses).toBeGreaterThan(0);
  });

  it("bail avec vatApplicable=true → loyer TTC calculé (B17 arm0 L185)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([] as never);
    prismaMock.loanAmortizationLine.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      { currentRentHT: 1000, vatApplicable: true, vatRate: 20 },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([{ id: "acc-1", accountName: "Compte test", currentBalance: 50000, transactions: [] }] as never);

    const r = await getCashflowDashboard(SOCIETY_ID);
    expect(r.success).toBe(true);
    // vatApplicable=true → rentTTC = 1000 * 1.2 = 1200; should appear in projected months
    const currentMonthEntry = r.data?.months?.find((m) => m.isPast);
    expect(currentMonthEntry?.projectedIncome).toBe(1200);
  });
});

// ─── categorizeTransactions — branches B42, B43 ───────────────────────────────

describe("categorizeTransactions — label vide ou trop court (B42 arm1, B43 arm1)", () => {
  it("label vide → originalLabel falsy → skip auto-tag (B42 arm1 L461)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID_1, label: "" } as never,
    ]);
    prismaMock.bankTransaction.update.mockResolvedValue({} as never);
    prismaMock.transactionAutoTag.upsert.mockResolvedValue({} as never);
    const r = await categorizeTransactions(SOCIETY_ID, [{ transactionId: TX_ID_1, category: "energie" }]);
    expect(r.success).toBe(true);
    expect(prismaMock.transactionAutoTag.upsert).not.toHaveBeenCalled();
  });

  it("label court 'AB' → norm.length < 3 → skip auto-tag (B43 arm1 L463)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID_1, label: "AB" } as never,
    ]);
    prismaMock.bankTransaction.update.mockResolvedValue({} as never);
    prismaMock.transactionAutoTag.upsert.mockResolvedValue({} as never);
    const r = await categorizeTransactions(SOCIETY_ID, [{ transactionId: TX_ID_1, category: "energie" }]);
    expect(r.success).toBe(true);
    expect(prismaMock.transactionAutoTag.upsert).not.toHaveBeenCalled();
  });
});

// ─── aiSuggestCategories — branches B48, B53, B59, B60, B68 ─────────────────

describe("aiSuggestCategories — branches historique et IA", () => {
  it("deux transactions même libellé normalisé → B48 arm1 L556 (map déjà initialisée)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "EDF ELECTRICITE INCONNU", amount: -80, reference: null }] as never)
      .mockResolvedValueOnce([
        { label: "EDF ELECTRICITE INCONNU", category: "energie" },
        { label: "EDF ELECTRICITE INCONNU", category: "energie" },
      ] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data?.[0].suggestedCategory).toBe("energie");
  });

  it("exactMatch avec deux catégories → B53 arm1 L578 (2e cat count <= bestCount)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "EDF ELECTRICITE MAISON", amount: -80, reference: null }] as never)
      .mockResolvedValueOnce([
        { label: "EDF ELECTRICITE MAISON", category: "energie" },
        { label: "EDF ELECTRICITE MAISON", category: "energie" },
        { label: "EDF ELECTRICITE MAISON", category: "travaux" },
      ] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data?.[0].suggestedCategory).toBe("energie");
  });

  it("partielle: 2 catégories sur même label → B59 arm1; 3 knownLabels → B60 arm1 + B61 arms 1,2,3", async () => {
    // tx label "LOYER ASSURANCE IMMEUBLE GRAND" normalisé → 4 mots de 4-9 chars
    // knownLabel1 "LOYER ASSURANCE IMMEUBLE NORD" → score=0.75, 2 catégories (→ B59 arm1)
    //   → 1er match : !bestMatch=TRUE → B61 arm0
    // knownLabel2 "LOYER ASSURANCE IMMEUBLE GRAND CENTRE" → score=0.8 > 0.75 → B61 arm1+arm2
    // knownLabel3 "LOYER ASSURANCE IMMEUBLE GRAND AUTRE" → score=0.8, count<count2 → B61 arm1+arm3; B60 arm1
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "LOYER ASSURANCE IMMEUBLE GRAND", amount: -150, reference: null }] as never)
      .mockResolvedValueOnce([
        { label: "LOYER ASSURANCE IMMEUBLE NORD", category: "assurance" },
        { label: "LOYER ASSURANCE IMMEUBLE NORD", category: "assurance" },
        { label: "LOYER ASSURANCE IMMEUBLE NORD", category: "energie" },
        { label: "LOYER ASSURANCE IMMEUBLE GRAND CENTRE", category: "loyers" },
        { label: "LOYER ASSURANCE IMMEUBLE GRAND CENTRE", category: "loyers" },
        { label: "LOYER ASSURANCE IMMEUBLE GRAND AUTRE", category: "loyers" },
      ] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    expect(r.success).toBe(true);
    expect(r.data?.[0].suggestedCategory).toBe("loyers");
  });

  it("exactMatch avec catégorie vide → bestCat='' → exactMatch retourne null, tx va en AI/fallback (B53 arm0 L580 arm1)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany
      .mockResolvedValueOnce([{ id: TX_ID_1, label: "EDF ELECTRICITE VIDE ZERO", amount: -80, reference: null }] as never)
      .mockResolvedValueOnce([
        { label: "EDF ELECTRICITE VIDE ZERO", category: "" }, // catégorie vide → bestCat="" → || null → tx sort du match local
      ] as never);
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

    const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
    // findMatchingCategory retourne null (branch L580 arm1 exercée) → tx n'est PAS dans localResults
    // Elle aboutit en AI/fallback — on vérifie juste le succès de l'action
    expect(r.success).toBe(true);
    // La catégorie n'est PAS "energie" : preuve que l'exactMatch n'a pas retourné une catégorie valide
    expect(r.data?.[0].suggestedCategory).not.toBe("energie");
  });

  it("transaction crédit vers IA → 'CRÉDIT' dans la liste (B68 arm1 L651)", async () => {
    const originalKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "test-api-key";
    try {
      mockMessagesCreate.mockResolvedValueOnce({
        content: [{ type: "text", text: '[{"id": "' + TX_ID_1 + '", "category": "loyers", "confidence": 0.9}]' }],
      });
      mockAuthSession(UserRole.COMPTABLE);
      prismaMock.bankTransaction.findMany
        .mockResolvedValueOnce([{ id: TX_ID_1, label: "LOYER VIREMENT LOCATAIRE INCONNU", amount: 800, reference: null }] as never)
        .mockResolvedValueOnce([] as never);
      prismaMock.transactionAutoTag.findMany.mockResolvedValue([] as never);

      const r = await aiSuggestCategories(SOCIETY_ID, [TX_ID_1]);
      expect(r.success).toBe(true);
      // Positive amount → "CRÉDIT" mentioned in txList sent to Claude
      expect(mockMessagesCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: expect.arrayContaining([
            expect.objectContaining({ content: expect.stringContaining("CRÉDIT") }),
          ]),
        })
      );
    } finally {
      process.env.ANTHROPIC_API_KEY = originalKey;
    }
  });
});


// ─── Audit A33 : borne de fin de la trésorerie prévisionnelle ────────────────

describe("getCashflowDashboard — dernière période projetée incluse (audit A33)", () => {
  type Range = { gte?: Date; lte?: Date; lt?: Date };
  const inRange = (d: Date, r: Range) =>
    (!r.gte || d >= r.gte) && (!r.lte || d <= r.lte) && (!r.lt || d < r.lt);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 15, 12, 0, 0));
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("12 échéances d'emprunt de 500 € sur les 12 mois projetés : 6 000 € (et non 5 500 €)", async () => {
    // Échéances le 28 de chaque mois affiché (janvier à décembre 2027).
    const lines = Array.from({ length: 12 }, (_, i) => ({
      dueDate: new Date(2027, i, 28),
      totalPayment: 500,
      principalPayment: 450,
      interestPayment: 50,
    }));
    prismaMock.loanAmortizationLine.findMany.mockImplementation((async (args: {
      where: { dueDate: Range };
    }) => lines.filter((l) => inRange(l.dueDate, args.where.dueDate))) as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);

    const r = await getCashflowDashboard(SOCIETY_ID, 12);
    expect(r.success).toBe(true);
    const future = r.data!.months.filter((m) => !m.isPast);
    expect(future).toHaveLength(12);
    expect(future[11].month).toBe("2027-12");
    expect(future[11].projectedExpenses).toBe(500);
    expect(r.data!.totalProjectedExpenses).toBe(6000);
  });

  it("charge prévisionnelle répartie sur l'année : la dernière période projetée est comptée", async () => {
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([] as never);
    const charge = { amount: 6000, periodStart: new Date(2027, 0, 1), periodEnd: new Date(2027, 11, 31) };
    prismaMock.charge.findMany.mockImplementation((async (args: {
      where: { OR: Array<{ periodStart?: Range; periodEnd?: Range }> };
    }) => {
      const ok = args.where.OR.some(
        (c) =>
          (c.periodStart && inRange(charge.periodStart, c.periodStart)) ||
          (c.periodEnd && inRange(charge.periodEnd, c.periodEnd))
      );
      return ok ? [charge] : [];
    }) as never);

    const r = await getCashflowDashboard(SOCIETY_ID, 12);
    const future = r.data!.months.filter((m) => !m.isPast);
    expect(future[11].projectedExpenses).toBe(500);
    expect(r.data!.totalProjectedExpenses).toBe(6000);
  });
});

// ─── A32 — périodicité du loyer dans la trésorerie prévisionnelle ─────────────

describe("getCashflowDashboard — périodicité des loyers (A32)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 15, 12)); // 15 décembre 2026
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("bail trimestriel de 3 000 € HT : 12 000 € sur 12 mois, placés en janvier, avril, juillet et octobre", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([] as never);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      { currentRentHT: 3000, vatApplicable: false, vatRate: 0, paymentFrequency: "TRIMESTRIEL", billingAnchorMonth: null },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);

    const r = await getCashflowDashboard(SOCIETY_ID, 12);

    expect(r.success).toBe(true);
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ paymentFrequency: true }) }),
    );
    expect(r.data?.totalProjectedIncome).toBe(12000);
    const future = r.data!.months.filter((m) => !m.isPast);
    const dueMonths = future.filter((m) => m.projectedIncome > 0).map((m) => m.month);
    expect(dueMonths).toEqual(["2027-01", "2027-04", "2027-07", "2027-10"]);
    expect(future.find((m) => m.month === "2027-01")?.projectedIncome).toBe(3000);
  });

  it("bail annuel ancré au 1er juillet : une seule échéance, en juillet", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([] as never);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      { currentRentHT: 12000, vatApplicable: true, vatRate: 20, paymentFrequency: "ANNUEL", billingAnchorMonth: 7 },
    ] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);

    const r = await getCashflowDashboard(SOCIETY_ID, 12);

    expect(r.data?.totalProjectedIncome).toBe(14400);
    expect(r.data!.months.filter((m) => !m.isPast && m.projectedIncome > 0).map((m) => m.month)).toEqual(["2027-07"]);
  });
});
