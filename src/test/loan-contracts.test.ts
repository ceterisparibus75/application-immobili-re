/// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import * as loans from "@/actions/loan";
import { POST } from "@/app/api/emprunts/parse-pdf/route";
import { buildMembership } from "./factories";
import { prismaMock as db } from "./mocks/prisma";
import type { Permission } from "@/lib/permissions";

const { selection, quota, audit, stream } = vi.hoisted(() => ({
  selection: { value: "B" }, quota: vi.fn(), audit: vi.fn(), stream: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "manager" } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: selection.value }) }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: audit }));
vi.mock("@/lib/env", () => ({ env: { ANTHROPIC_API_KEY: "test" } }));
vi.mock("@/lib/ai-quota", () => ({ aiQuotaResponse: quota }));
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { stream }; } }));

const id = "clh3x2z4k0001qh8g7z1y2v3t";
const buildingId = "clh3x2z4k0002qh8g7z1y2v3t";
const loan = {
  label: "Prêt test", lender: "Banque fictive", loanType: "AMORTISSABLE",
  amount: 1000, interestRate: 0, insuranceRate: 0, durationMonths: 1, startDate: "2026-01-01", buildingId,
};
const schedule = [{ period: 1, dueDate: "2026-02-01", principal: 1000, interest: 0, total: 1000, balance: 0 }];
const payment = {
  principalPayment: 1000, interestPayment: 0, insurancePayment: 0, totalPayment: 1000, remainingBalance: 0,
};
const movement = { date: "2026-04-03", amount: 20, type: "APPORT" };
const budget = { accountId: id, year: 2026, month: 3, budgetAmount: 1000 };

beforeEach(() => {
  vi.clearAllMocks();
  selection.value = "B";
  db.society.findUnique.mockResolvedValue(null);
});

function setRights(right: Permission) {
  const others = (["read", "write", "delete"] as const).filter(p => p !== right);
  const rows = [
    buildMembership("GESTIONNAIRE", {
      societyId: "A", userId: "manager", modulePermissions: { banque: [right] },
    }),
    buildMembership("ADMIN_SOCIETE", {
      societyId: "B", userId: "manager", modulePermissions: { banque: others, comptabilite: [right] },
    }),
  ];
  db.userSociety.findUnique.mockImplementation((async ({ where }: {
    where: { userId_societyId: { userId: string; societyId: string } };
  }) => rows.find(row => row.userId === where.userId_societyId.userId &&
    row.societyId === where.userId_societyId.societyId) ?? null) as never);
}

type Case = [Permission, (s: string) => Promise<unknown>, unknown];
const denial = { error: "Accès refusé" };
const cases = {
  getLoans: ["read", s => loans.getLoans(s), []],
  getLoansForDebtProfile: ["read", s => loans.getLoansForDebtProfile(s), []],
  getLoanById: ["read", s => loans.getLoanById(s, id), null],
  getLoanMovements: ["read", s => loans.getLoanMovements(s, id), []],
  getBudgetLines: ["read", s => loans.getBudgetLines(s, 2026), []],
  createLoan: ["write", s => loans.createLoan(s, loan), denial],
  createLoanFromPdf: ["write", s => loans.createLoanFromPdf(s, { ...loan, schedule }), denial],
  updateLoan: ["write", s => loans.updateLoan(s, id, loan), denial],
  deleteLoan: ["delete", s => loans.deleteLoan(s, id), denial],
  regenerateAmortizationTable: ["write", s => loans.regenerateAmortizationTable(s, id), denial],
  markAmortizationLinePaid: ["write", s => loans.markAmortizationLinePaid(s, id, true), denial],
  updateAmortizationLine: ["write", s => loans.updateAmortizationLine(s, id, payment), denial],
  upsertBudgetLine: ["write", s => loans.upsertBudgetLine(s, budget), denial],
  addLoanMovement: ["write", s => loans.addLoanMovement(s, { ...movement, loanId: id }), denial],
  updateLoanMovement: ["write", s => loans.updateLoanMovement(s, id, movement), denial],
  deleteLoanMovement: ["delete", s => loans.deleteLoanMovement(s, id), denial],
} satisfies Record<keyof typeof loans, Case>;

for (const [name, [permission, invoke, empty]] of Object.entries(cases)) {
  describe(name, () => {
    it.each(["B", "C"])("respecte la décision pour %s même si A est sélectionnée", async society => {
      selection.value = "A";
      setRights(permission);
      expect(await invoke(society)).toEqual(empty);
      expect(db.userSociety.findUnique).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId_societyId: { societyId: society, userId: "manager" } },
      }));
      for (const operation of [
        db.loan.findFirst, db.loan.findMany, db.loan.create, db.loan.update, db.loan.delete,
        db.loanMovement.findMany, db.loanMovement.findFirst, db.loanAmortizationLine.findFirst,
        db.budgetLine.findFirst, db.budgetLine.findMany, db.building.count, db.$transaction, audit,
      ]) expect(operation).not.toHaveBeenCalled();
    });
  });
}

describe("Société explicite A, société sélectionnée B", () => {
  for (const [name, query, filter] of [
    ["getLoans", db.loan.findMany, { societyId: "A" }],
    ["getLoansForDebtProfile", db.loan.findMany, { societyId: "A", status: "EN_COURS" }],
    ["getLoanMovements", db.loanMovement.findMany, { loanId: id, loan: { societyId: "A" } }],
    ["getBudgetLines", db.budgetLine.findMany, { societyId: "A", year: 2026, account: { societyId: "A" } }],
  ] as const) {
    it(name, async () => {
      setRights("read");
      query.mockResolvedValue([{ id }] as never);
      expect(await cases[name][1]("A")).toEqual([{ id }]);
      expect(query).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining(filter) }));
    });
  }

  for (const [name, table, filter] of [
    ["getLoanById", db.loan, { id, societyId: "A" }],
    ["updateLoan", db.loan, { id, societyId: "A" }],
    ["deleteLoan", db.loan, { id, societyId: "A" }],
    ["regenerateAmortizationTable", db.loan, { id, societyId: "A" }],
    ["markAmortizationLinePaid", db.loanAmortizationLine, { id, loan: { societyId: "A" } }],
    ["updateAmortizationLine", db.loanAmortizationLine, { id, loan: { societyId: "A" } }],
    ["updateLoanMovement", db.loanMovement, { id, loan: { societyId: "A" } }],
    ["deleteLoanMovement", db.loanMovement, { id, loan: { societyId: "A" } }],
  ] as const) {
    it(name + " limite la recherche à A", async () => {
      const [permission, invoke] = cases[name];
      setRights(permission);
      table.findFirst.mockResolvedValue(null);
      const result = await invoke("A");
      if (permission === "read") expect(result).toBeNull();
      else expect(result).toMatchObject({ error: expect.stringMatching(/introuvable/) });
      expect(table.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: filter }));
      expect(table.update).not.toHaveBeenCalled();
      expect(table.delete).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    });
  }

  it.each(["createLoan", "createLoanFromPdf"] as const)("%s vérifie l’immeuble dans A", async name => {
    setRights("write");
    db.building.count.mockResolvedValue(0);
    expect(await cases[name][1]("A")).toMatchObject({ error: expect.stringMatching(/immeuble/i) });
    expect(db.building.count).toHaveBeenCalledWith({ where: { id: buildingId, societyId: "A" } });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("addLoanMovement limite le verrou au compte de A", async () => {
    setRights("write");
    db.$queryRaw.mockResolvedValue([]);
    expect(await cases.addLoanMovement[1]("A")).toEqual({ error: "Compte courant introuvable" });
    expect(db.$queryRaw.mock.calls[0].slice(1)).toEqual([id, "A"]);
    expect(db.loanMovement.create).not.toHaveBeenCalled();
  });

  it("upsertBudgetLine crée une ligne dans la société recherchée", async () => {
    setRights("write");
    db.accountingAccount.count.mockResolvedValue(1);
    db.budgetLine.findFirst.mockResolvedValue(null);
    db.budgetLine.create.mockResolvedValue({ id } as never);
    await cases.upsertBudgetLine[1]("A");
    expect(db.budgetLine.findFirst).toHaveBeenCalledWith({
      where: { societyId: "A", year: 2026, month: 3, accountId: id },
    });
    expect(db.budgetLine.create.mock.calls[0][0].data).toMatchObject({ ...budget, societyId: "A" });
  });
});

describe("POST /api/emprunts/parse-pdf", () => {
  it.each(["A", "B", "C"])("applique le droit bancaire avant le quota de %s", async society => {
    selection.value = society;
    setRights("write");
    quota.mockResolvedValue(NextResponse.json({ error: "Quota fictif" }, { status: 429 }));
    const body = new FormData();
    body.set("file", new File(["%PDF-1.7\n"], "pret.pdf", { type: "application/pdf" }));
    const response = await POST(new NextRequest("https://app.test/api/emprunts/parse-pdf", { method: "POST", body }));
    if (society === "A") {
      expect(response.status).toBe(429);
      expect(quota).toHaveBeenCalledWith("A");
    } else {
      expect(response.status).toBe(403);
      expect(quota).not.toHaveBeenCalled();
    }
    expect(stream).not.toHaveBeenCalled();
  });
});
