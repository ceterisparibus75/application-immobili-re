import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { evaluateOverpaymentLines, loadOverpaymentEffectData } from "@/lib/overpayment-effect";
import { prismaMock } from "@/test/mocks/prisma";
import { createAuditLog } from "@/lib/audit";
import { computeInvoicePreviousBalance, computeTenantBalances } from "@/lib/tenant-balances";
import { deleteOverpaymentAdjustments, listOverpaymentAdjustments } from "@/actions/overpayment-cleanup";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/action-auth", () => ({ requireAuthenticatedActionContext: async () => ({ userId: "u" }) }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "u" }),
  UnauthenticatedActionError: class extends Error {},
}));

const S = "clh3x2z4k0000qh8g7z1y2v3t";
const S2 = "clh3x2z4k0000qh8g7z1y2v3u";
const LABEL = "Avoir — trop-perçu sur virement";

// ---------------------------------------------------------------------------
// Base en mémoire : assez de Prisma pour la liste, la suppression et
// computeTenantBalances (le solde réel sert de référence aux soldes affichés).
// ---------------------------------------------------------------------------
type Adj = {
  id: string; societyId: string; tenantId: string; label: string; source: string; amount: number;
  reconciledBankTransactionId: string | null; isReconciled: boolean; dueDate: Date; notes: null; reference: null;
};
type Db = {
  tx: Array<{ id: string; amount: number; reference: string | null }>;
  invoices: Array<{ id: string; societyId: string; tenantId: string; totalTTC: number; invoiceType: string; status: string }>;
  payments: Array<{ id: string; invoiceId: string; amount: number; method: string; reference: string | null }>;
  recon: Array<{ transactionId: string; paymentId: string; amount: number }>;
  adj: Adj[];
};
let db: Db;
let deleteCalls: string[][];
let lockCalls: string[];
let beforeDelete: (() => void) | null;

function matches(row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ("in" in c) return (c.in as unknown[]).includes(value);
      if ("notIn" in c) return !(c.notIn as unknown[]).includes(value);
      if ("not" in c) return c.not === null ? value !== null && value !== undefined : value !== c.not;
      throw new Error("condition non simulée " + key);
    }
    return value === cond;
  });
}
const tenantOf = (paymentId: string) => {
  const p = db.payments.find((x) => x.id === paymentId)!;
  return { invoiceId: p.invoiceId, invoice: { tenantId: db.invoices.find((i) => i.id === p.invoiceId)!.tenantId } };
};

function installDb(initial: Partial<Db>) {
  db = { tx: [], invoices: [], payments: [], recon: [], adj: [], ...initial } as Db;
  deleteCalls = [];
  lockCalls = [];
  beforeDelete = null;
  prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: S }, { societyId: S2 }] as never);
  prismaMock.society.findMany.mockResolvedValue([{ id: S, name: "Agence" }, { id: S2, name: "Autre" }] as never);
  (prismaMock.tenantBalanceAdjustment.groupBy as unknown as Mock).mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    const groups = new Map<string, { n: number; sum: number }>();
    for (const r of db.adj.filter((a) => matches(a, where))) {
      const g = groups.get(r.societyId) ?? { n: 0, sum: 0 };
      g.n += 1; g.sum += r.amount;
      groups.set(r.societyId, g);
    }
    return [...groups].map(([societyId, g]) => ({ societyId, _count: { _all: g.n }, _sum: { amount: g.sum } }));
  });
  prismaMock.tenantBalanceAdjustment.findMany.mockImplementation((async ({ where, take }: { where: Record<string, unknown>; take?: number }) =>
    db.adj.filter((a) => matches(a, where)).slice(0, take).map((a) => ({ ...a, tenant: { displayName: "Loc " + a.tenantId } }))) as never);
  prismaMock.invoice.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
    const { invoiceType, ...rest } = where as { invoiceType?: { not: string } };
    return db.invoices
      .filter((i) => matches(i, rest) && (!invoiceType || i.invoiceType !== invoiceType.not))
      .map((i) => ({ ...i, creditNoteFor: null, payments: db.payments.filter((p) => p.invoiceId === i.id) }));
  }) as never);
  prismaMock.bankReconciliation.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
    const byInvoice = (where.payment as { invoiceId?: { in: string[] } } | undefined)?.invoiceId?.in;
    return db.recon
      .filter((r) => (byInvoice ? byInvoice.includes(tenantOf(r.paymentId).invoiceId) : matches(r, where)))
      .map((r) => ({
        ...r,
        transaction: db.tx.find((t) => t.id === r.transactionId)!,
        payment: tenantOf(r.paymentId),
      }));
  }) as never);
  prismaMock.tenant.findMany.mockImplementation((async ({ where }: { where: { id: { in: string[] } } }) =>
    where.id.in.map((id) => ({ id, displayName: "Loc " + id }))) as never);
  prismaMock.bankTransaction.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    db.tx.filter((t) => matches(t, where))) as never);
  prismaMock.$queryRaw.mockImplementation((async (query: unknown, ...rest: unknown[]) => {
    const isTemplate = Array.isArray(query);
    const sql = isTemplate ? (query as readonly string[]).join("?") : (query as { sql: string }).sql;
    if (sql.includes("FOR UPDATE")) {
      expect(sql).toMatch(/"BankTransaction"|"TenantBalanceAdjustment"/);
      lockCalls.push(sql.includes('"BankTransaction"') ? "BankTransaction" : "TenantBalanceAdjustment");
      return [];
    }
    expect(sql).toContain('DELETE FROM "TenantBalanceAdjustment"');
    expect(sql).toContain("RETURNING");
    beforeDelete?.();
    const values = isTemplate ? rest : (query as { values: unknown[] }).values;
    const arrays = values.filter((v) => Array.isArray(v)) as string[][];
    const [txIds, ids] = [arrays[0], arrays[arrays.length - 1]];
    const societyId = values[0];
    deleteCalls.push(ids);
    const removed = db.adj.filter((a) =>
      ids.includes(a.id) && txIds.includes(a.reconciledBankTransactionId!) && a.societyId === societyId && a.label === LABEL && a.source === "BANK_RECONCILIATION" && a.reconciledBankTransactionId !== null);
    db.adj = db.adj.filter((a) => !removed.includes(a));
    return removed.map(({ id, tenantId, amount, reconciledBankTransactionId }) => ({ id, tenantId, amount, reconciledBankTransactionId }));
  }) as never);
}

let n = 0;
const ghost = (tenantId: string, txId: string | null, amount: number, extra: Partial<Adj> = {}): Adj => ({
  id: "g" + ++n, societyId: S, tenantId, label: LABEL, source: "BANK_RECONCILIATION", amount,
  reconciledBankTransactionId: txId, isReconciled: false, dueDate: new Date("2025-01-01"), notes: null, reference: null, ...extra,
});
/** Facture payée et rapprochée de `txId` pour `amount`. */
function paidInvoice(d: Partial<Db>, tenantId: string, txId: string, amount: number) {
  const id = "i" + ++n, pid = "p" + n;
  d.invoices!.push({ id, societyId: S, tenantId, totalTTC: amount, invoiceType: "APPEL_LOYER", status: "PAYE" });
  d.payments!.push({ id: pid, invoiceId: id, amount, method: "Virement", reference: null });
  d.recon!.push({ transactionId: txId, paymentId: pid, amount });
}
const empty = (): Partial<Db> => ({ tx: [], invoices: [], payments: [], recon: [], adj: [] });
const balance = async (tenantId: string) => (await computeTenantBalances(S, [tenantId])).get(tenantId) ?? 0;
const lineOf = async (id: string) => {
  const list = await listOverpaymentAdjustments();
  return list.data!.flatMap((g) => [...g.adjustments, ...g.blockedSample, ...g.confirmable]).find((a) => a.id === id)!;
};

describe("nettoyage des trop-perçus : effet par ligne", () => {
  beforeEach(() => vi.mocked(createAuditLog).mockClear());

  it("B1 : ventilation non rapprochée, seul bénéficiaire — doublon supprimé, −400 → −200", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    const g = ghost("tA", "x1", -200);
    d.adj!.push(g);
    installDb(d);
    const line = await lineOf(g.id);
    expect([line.balanceBefore, line.balanceAfter, line.effect, line.deletable]).toEqual([-400, -200, "DOUBLON", true]);
    expect(await balance("tA")).toBe(-400);
    const r = await deleteOverpaymentAdjustments(S, [g.id]);
    expect(r.data).toEqual({ deleted: 1, requested: 1, refused: 0, refusedByReason: {} });
    expect(await balance("tA")).toBe(-200);
  });

  it("B2 : clôture avec surplus rapprochée, seul bénéficiaire — sans effet, −200 reste −200", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    const g = ghost("tA", "x1", -200, { isReconciled: true });
    d.adj!.push(g);
    installDb(d);
    const line = await lineOf(g.id);
    expect([line.balanceBefore, line.balanceAfter, line.effect, line.deletable]).toEqual([-200, -200, "SANS_EFFET", true]);
    const r = await deleteOverpaymentAdjustments(S, [g.id]);
    expect(r.data?.deleted).toBe(1);
    expect(await balance("tA")).toBe(-200);
  });

  it("B3 : clôture avec surplus sur un virement partagé — crédit réel, non supprimable", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 500);
    paidInvoice(d, "tB", "x1", 300);
    const g = ghost("tA", "x1", -200, { isReconciled: true });
    d.adj!.push(g);
    installDb(d);
    const line = await lineOf(g.id);
    expect([line.balanceBefore, line.balanceAfter, line.effect, line.deletable]).toEqual([-200, 0, "CREDIT_REEL", false]);
    const r = await deleteOverpaymentAdjustments(S, [g.id]);
    expect(r.data).toEqual({ deleted: 0, requested: 1, refused: 1, refusedByReason: { CREDIT_REEL: 1 } });
    expect(deleteCalls).toHaveLength(0);
    expect(await balance("tA")).toBe(-200);
  });

  it("B4 : ventilation non rapprochée sur un virement partagé — crédit réel, non supprimable", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 500);
    paidInvoice(d, "tB", "x1", 300);
    const g = ghost("tA", "x1", -200);
    d.adj!.push(g);
    installDb(d);
    const line = await lineOf(g.id);
    expect([line.balanceBefore, line.balanceAfter, line.effect, line.deletable]).toEqual([-200, 0, "CREDIT_REEL", false]);
    const r = await deleteOverpaymentAdjustments(S, [g.id]);
    expect(r.data?.refused).toBe(1);
    expect(await balance("tA")).toBe(-200);
  });

  it("crédit désigné à un locataire sans rapprochement : non supprimable (il passerait à l'autre)", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    const g = ghost("tC", "x1", -200, { isReconciled: true });
    d.adj!.push(g);
    installDb(d);
    const line = await lineOf(g.id);
    expect(line.deletable).toBe(false);
    expect(line.effect).toBe("AUTRE_LOCATAIRE");
    // Refus côté serveur même si l'identifiant est envoyé directement.
    const r = await deleteOverpaymentAdjustments(S, [g.id]);
    expect(r.data).toEqual({ deleted: 0, requested: 1, refused: 1, refusedByReason: { AUTRE_LOCATAIRE: 1 } });
    expect(deleteCalls).toHaveLength(0);
    expect(db.adj).toHaveLength(1);
  });

  it("S1 : ancienne ventilation non rapprochée au nom d'un autre locataire que le seul rapproché — crédit désigné, refusé", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    const g = ghost("tC", "x1", -200);
    d.adj!.push(g);
    installDb(d);
    const list = (await listOverpaymentAdjustments()).data![0];
    expect(list.adjustments).toHaveLength(0);
    expect(list.blockedByReason).toEqual({ AUTRE_LOCATAIRE: 1 });
    expect(list.blockedSample.map((a) => [a.id, a.balanceBefore, a.balanceAfter])).toEqual([[g.id, -200, 0]]);
    const r = await deleteOverpaymentAdjustments(S, [g.id]);
    expect(r.data?.refusedByReason).toEqual({ AUTRE_LOCATAIRE: 1 });
    expect(await balance("tC")).toBe(-200);
  });

  it("S8 : virement partagé non entièrement affecté, une reprise non rapprochée par locataire — chacune revendique le reste : les deux refusées, aucun report", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 500);
    paidInvoice(d, "tB", "x1", 300);
    const gA = ghost("tA", "x1", -200);
    const gB = ghost("tB", "x1", -200);
    d.adj!.push(gA, gB);
    installDb(d);
    const list = (await listOverpaymentAdjustments()).data![0];
    expect(list.deletableCount).toBe(0);
    expect(list.blockedByReason).toEqual({ AUTRE_LOCATAIRE: 2 });
    const r = await deleteOverpaymentAdjustments(S, [gA.id, gB.id]);
    expect(r.data).toMatchObject({ deleted: 0, refused: 2 });
    expect([await balance("tA"), await balance("tB")]).toEqual([-200, -200]);
  });

  it("S12 (règle fine du 17/12/2026) : virement partagé entièrement affecté, ancienne reprise de A — doublon supprimable, B inchangé", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 500);
    paidInvoice(d, "tB", "x1", 500);
    const g = ghost("tA", "x1", -200);
    d.adj!.push(g);
    installDb(d);
    const line = await lineOf(g.id);
    expect([line.balanceBefore, line.balanceAfter, line.effect, line.deletable]).toEqual([-200, 0, "DOUBLON", true]);
    const r = await deleteOverpaymentAdjustments(S, [g.id]);
    expect(r.data).toEqual({ deleted: 1, requested: 1, refused: 0, refusedByReason: {} });
    expect([await balance("tA"), await balance("tB")]).toEqual([0, 0]);
  });

  it("verrouille les virements puis les reprises avant de recalculer", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    const g = ghost("tA", "x1", -200);
    d.adj!.push(g);
    installDb(d);
    await deleteOverpaymentAdjustments(S, [g.id]);
    expect(lockCalls).toEqual(["BankTransaction", "TenantBalanceAdjustment"]);
  });

  it("une ligne devenue non conforme entre l'affichage et la suppression est écartée, avec le nombre", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null }, { id: "x2", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    paidInvoice(d, "tA", "x2", 800);
    const g1 = ghost("tA", "x1", -200);
    const g2 = ghost("tA", "x2", -200);
    d.adj!.push(g1, g2);
    installDb(d);
    const list = await listOverpaymentAdjustments();
    expect(list.data![0].deletableCount).toBe(2);
    // Les deux lignes sont affichées supprimables, puis x2 devient partagé.
    // Entre-temps, un second locataire est rapproché sur x2 : le virement devient partagé.
    db.invoices.push({ id: "i-late", societyId: S, tenantId: "tB", totalTTC: 100, invoiceType: "APPEL_LOYER", status: "PAYE" });
    db.payments.push({ id: "p-late", invoiceId: "i-late", amount: 100, method: "Virement", reference: null });
    db.recon.push({ transactionId: "x2", paymentId: "p-late", amount: 100 });
    const r = await deleteOverpaymentAdjustments(S, [g1.id, g2.id]);
    expect(r.data).toMatchObject({ deleted: 1, requested: 2, refused: 1 });
    expect(db.adj.map((a) => a.id)).toEqual([g2.id]);
    const details = vi.mocked(createAuditLog).mock.calls.at(-1)![0].details as Record<string, unknown>;
    expect(details.ids).toEqual([g1.id]);
    expect(details.refused).toEqual({ CREDIT_REEL: 1 });
  });

  it("deux doublons du même virement : chacun n'est retenu que s'il ne fait pas perdre de crédit", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    const g1 = ghost("tA", "x1", -200);
    const g2 = ghost("tA", "x1", -200);
    d.adj!.push(g1, g2);
    installDb(d);
    expect(await balance("tA")).toBe(-600);
    const r = await deleteOverpaymentAdjustments(S, [g1.id, g2.id]);
    expect(r.data?.deleted).toBe(2);
    expect(await balance("tA")).toBe(-200);
  });
});

describe("nettoyage des trop-perçus : confirmation spécifique", () => {
  beforeEach(() => vi.mocked(createAuditLog).mockClear());

  /** Virement supprimé (introuvable) + un vrai doublon. */
  function missingAndDuplicate() {
    const d = empty();
    const missing = ghost("tA", "virement-supprime", -150);
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    const dup = ghost("tA", "x1", -200);
    d.adj!.push(missing, dup);
    return { d, missing, dup };
  }

  /** Paiement manuel lié : reprise rapprochée seule porteuse du virement R, paiement « virement » de même référence. */
  function linkedPayment() {
    const d = empty();
    d.tx!.push({ id: "xr", amount: 200, reference: "R" });
    d.invoices!.push({ id: "i-r", societyId: S, tenantId: "tA", totalTTC: 300, invoiceType: "APPEL_LOYER", status: "PARTIELLEMENT_PAYE" });
    d.payments!.push({ id: "p-r", invoiceId: "i-r", amount: 100, method: "Virement", reference: "R" });
    const reconciled = ghost("tA", "xr", -200, { isReconciled: true });
    const other = ghost("tA", "xr", -200);
    d.adj!.push(reconciled, other);
    return { d, reconciled };
  }

  it("« Virement introuvable » : listé à part, jamais supprimé par la sélection ordinaire", async () => {
    const { d, missing, dup } = missingAndDuplicate();
    installDb(d);
    const g = (await listOverpaymentAdjustments()).data![0];
    expect(g.adjustments.map((a) => a.id)).toEqual([dup.id]);
    expect(g.confirmableByReason).toEqual({ VIREMENT_INTROUVABLE: 1 });
    expect(g.confirmable.map((a) => [a.id, a.balanceBefore, a.balanceAfter, a.deletable])).toEqual([[missing.id, -550, -400, false]]);
    expect(g.blockedCount).toBe(0);
    const r = await deleteOverpaymentAdjustments(S, [missing.id, dup.id]);
    expect(r.data).toMatchObject({ deleted: 1, refused: 1, refusedByReason: { VIREMENT_INTROUVABLE: 1 } });
    expect(db.adj.map((a) => a.id)).toEqual([missing.id]);
  });

  it("« Virement introuvable » : supprimé avec la confirmation de ce motif seulement, motif journalisé", async () => {
    const { d, missing, dup } = missingAndDuplicate();
    installDb(d);
    const r = await deleteOverpaymentAdjustments(S, [missing.id, dup.id], { confirm: "VIREMENT_INTROUVABLE" });
    // Le doublon ordinaire n'est pas emporté par la confirmation spécifique.
    expect(r.data).toMatchObject({ deleted: 1, refused: 1, refusedByReason: { DOUBLON: 1 } });
    expect(db.adj.map((a) => a.id)).toEqual([dup.id]);
    const details = vi.mocked(createAuditLog).mock.calls.at(-1)![0].details as Record<string, unknown>;
    expect(details.confirmation).toBe("VIREMENT_INTROUVABLE");
    expect(details.reasons).toEqual({ VIREMENT_INTROUVABLE: 1 });
    expect(details.ids).toEqual([missing.id]);
  });

  it("« Paiement manuel lié » : refusé sans confirmation, supprimé avec la sienne, paiement de nouveau compté", async () => {
    const { d, reconciled } = linkedPayment();
    installDb(d);
    const line = (await listOverpaymentAdjustments()).data![0].confirmable.find((a) => a.id === reconciled.id)!;
    expect(line.effect).toBe("PAIEMENT_LIE");
    const before = await balance("tA");
    expect(line.balanceBefore).toBe(before);
    expect((await deleteOverpaymentAdjustments(S, [reconciled.id])).data?.refusedByReason).toEqual({ PAIEMENT_LIE: 1 });
    expect((await deleteOverpaymentAdjustments(S, [reconciled.id], { confirm: "VIREMENT_INTROUVABLE" })).data?.refusedByReason).toEqual({ PAIEMENT_LIE: 1 });
    const r = await deleteOverpaymentAdjustments(S, [reconciled.id], { confirm: "PAIEMENT_LIE" });
    expect(r.data?.deleted).toBe(1);
    expect(await balance("tA")).toBe(line.balanceAfter);
    expect(vi.mocked(createAuditLog).mock.calls.at(-1)![0].details).toMatchObject({ confirmation: "PAIEMENT_LIE", reasons: { PAIEMENT_LIE: 1 } });
  });

  it("R19 : la confirmation d'un groupe annonce le solde cumulé du locataire, égal au solde réel après suppression", async () => {
    const d = empty();
    d.invoices!.push({ id: "i-1000", societyId: S, tenantId: "tA", totalTTC: 1000, invoiceType: "APPEL_LOYER", status: "ENVOYEE" });
    const v100 = ghost("tA", "absent-1", -100);
    const v50 = ghost("tA", "absent-2", -50);
    d.adj!.push(v100, v50);
    installDb(d);
    expect(await balance("tA")).toBe(850);
    const g = (await listOverpaymentAdjustments()).data![0];
    // Ligne par ligne : 850 → 950 et 850 → 900 ; le groupe annonce le cumul.
    expect(g.confirmable.map((a) => [a.balanceBefore, a.balanceAfter]).sort()).toEqual([[850, 900], [850, 950]]);
    expect(g.confirmPreview.VIREMENT_INTROUVABLE).toEqual({
      lineCount: 2,
      acceptedCount: 2,
      totalCredit: 150,
      tenants: [{ tenantId: "tA", tenantName: "Loc tA", lines: 2, creditRemoved: 150, balanceBefore: 850, balanceAfter: 1000 }],
      excluded: [],
    });
    const r = await deleteOverpaymentAdjustments(S, g.confirmable.map((a) => a.id), { confirm: "VIREMENT_INTROUVABLE" });
    expect(r.data?.deleted).toBe(2);
    expect(await balance("tA")).toBe(1000);
  });

  it("R19 : la limite des lignes à confirmer est propre à chaque société et à chaque motif", async () => {
    const d = empty();
    for (let i = 0; i < 5000; i++) d.adj!.push(ghost("t" + i, "absent", -1, { id: "va" + String(i).padStart(5, "0") }));
    d.adj!.push(ghost("tz", "absent", -1, { id: "vz", societyId: S2 }));
    installDb(d);
    const list = (await listOverpaymentAdjustments()).data!;
    expect(list.find((g) => g.societyId === S)!.confirmable).toHaveLength(5000);
    expect(list.find((g) => g.societyId === S2)!.confirmable.map((a) => a.id)).toEqual(["vz"]);
  }, 30_000);

  it("R20 : ligne écartée d'un groupe — l'aperçu annonce 1 retenue, 1 écartée (crédit réel), comme la suppression réelle", async () => {
    // Virement de 1 000 € (réf. RX) : 500 € à A, 400 € à C ; reprises rapprochées de 150 € pour B et D,
    // qui ont chacun un paiement manuel « virement » de référence RX : la marge ne couvre qu'une ligne.
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: "RX" });
    paidInvoice(d, "tA", "x1", 500);
    paidInvoice(d, "tC", "x1", 400);
    for (const [tenant, paid] of [["tB", 120], ["tD", 80]] as const) {
      d.invoices!.push({ id: "i-" + tenant, societyId: S, tenantId: tenant, totalTTC: 300, invoiceType: "APPEL_LOYER", status: "PARTIELLEMENT_PAYE" });
      d.payments!.push({ id: "p-" + tenant, invoiceId: "i-" + tenant, amount: paid, method: "Virement", reference: "RX" });
    }
    const lb = ghost("tB", "x1", -150, { isReconciled: true });
    const ld = ghost("tD", "x1", -150, { isReconciled: true });
    d.adj!.push(lb, ld);
    installDb(d);
    const g = (await listOverpaymentAdjustments()).data![0];
    const ids = g.confirmable.filter((a) => a.effect === "PAIEMENT_LIE").map((a) => a.id);
    expect(ids.sort()).toEqual([lb.id, ld.id].sort());
    const preview = g.confirmPreview.PAIEMENT_LIE!;
    expect([preview.lineCount, preview.acceptedCount]).toEqual([2, 1]);
    expect(preview.excluded.map((x) => x.status)).toEqual(["CREDIT_REEL"]);
    const before = new Map(await Promise.all(["tB", "tD"].map(async (t) => [t, await balance(t)] as const)));
    const r = await deleteOverpaymentAdjustments(S, ids, { confirm: "PAIEMENT_LIE" });
    expect(r.data).toMatchObject({ deleted: 1, refused: 1, refusedByReason: { CREDIT_REEL: 1 } });
    for (const t of preview.tenants) {
      expect(t.balanceBefore).toBe(before.get(t.tenantId));
      expect(t.balanceAfter).toBe(await balance(t.tenantId));
    }
  });

  it("R20 (motif à part) : reste revendiqué par un autre locataire — confirmation propre, seul le solde de la ligne change", async () => {
    // Virement de 1 000 € rapproché pour 700 € à A seul (A reçoit le reste) ; doublon de 300 € de A,
    // ancienne reprise de 300 € de B.
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 700);
    const la = ghost("tA", "x1", -300);
    const lb = ghost("tB", "x1", -300);
    d.adj!.push(la, lb);
    installDb(d);
    const g = (await listOverpaymentAdjustments()).data![0];
    expect(g.adjustments).toHaveLength(0);
    expect(g.confirmableByReason).toEqual({ RESTE_REVENDIQUE: 1 });
    expect(g.confirmable.map((a) => [a.id, a.balanceBefore, a.balanceAfter])).toEqual([[la.id, -600, -300]]);
    expect(g.blockedByReason).toEqual({ AUTRE_LOCATAIRE: 1 });
    expect(g.confirmPreview.RESTE_REVENDIQUE!.tenants.map((t) => [t.tenantId, t.balanceBefore, t.balanceAfter])).toEqual([["tA", -600, -300]]);
    // Ni la sélection ordinaire ni une autre confirmation ne la suppriment.
    expect((await deleteOverpaymentAdjustments(S, [la.id])).data?.refusedByReason).toEqual({ RESTE_REVENDIQUE: 1 });
    expect((await deleteOverpaymentAdjustments(S, [la.id], { confirm: "PAIEMENT_LIE" })).data?.deleted).toBe(0);
    // La reprise de B reste un crédit désigné, même avec cette confirmation.
    const r = await deleteOverpaymentAdjustments(S, [la.id, lb.id], { confirm: "RESTE_REVENDIQUE" });
    expect(r.data).toMatchObject({ deleted: 1, refused: 1, refusedByReason: { AUTRE_LOCATAIRE: 1 } });
    expect([await balance("tA"), await balance("tB")]).toEqual([-300, -300]);
    expect(vi.mocked(createAuditLog).mock.calls.at(-1)![0].details).toMatchObject({ confirmation: "RESTE_REVENDIQUE", reasons: { RESTE_REVENDIQUE: 1 } });
  });

  it("R20 (centimes partout) : montants historiques à trois décimales — même solde dans la liste, le calcul et le « Solde précédent »", async () => {
    const d = empty();
    for (let i = 0; i < 5; i++) d.invoices!.push({ id: "i929-" + i, societyId: S, tenantId: "tA", totalTTC: 929.028, invoiceType: "APPEL_LOYER", status: "ENVOYEE" });
    const v = ghost("tA", "absent", -10);
    d.adj!.push(v);
    installDb(d);
    expect(await balance("tA")).toBe(4635.15);
    expect(await computeInvoicePreviousBalance(S, "tA")).toBe(4635.15);
    const line = await lineOf(v.id);
    expect([line.balanceBefore, line.balanceAfter]).toEqual([4635.15, 4645.15]);
  });

  it("R21 (règle de la liste) : écho d'un virement négatif ou sans part — même solde dans la liste et le « Solde précédent »", async () => {
    const d = empty();
    // Virement de montant négatif (REF1) rapproché d'une facture de A, paiement manuel « Virement » REF1 de 48,06 €.
    d.tx!.push({ id: "xn", amount: -50, reference: "REF1" });
    paidInvoice(d, "tA", "xn", -50);
    d.invoices!.push({ id: "i-e1", societyId: S, tenantId: "tA", totalTTC: 200, invoiceType: "APPEL_LOYER", status: "PARTIELLEMENT_PAYE" });
    d.payments!.push({ id: "p-e1", invoiceId: "i-e1", amount: 48.06, method: "Virement", reference: "REF1" });
    // Reprise créditrice rapprochée de B sur un virement qui ne lui donne aucune part (REF2), paiement manuel REF2.
    d.tx!.push({ id: "x2", amount: 300, reference: "REF2" });
    paidInvoice(d, "tC", "x2", 300);
    d.adj!.push(ghost("tB", "x2", -100, { isReconciled: true, label: "Surplus désigné", source: "MANUAL" }));
    d.invoices!.push({ id: "i-e2", societyId: S, tenantId: "tB", totalTTC: 200, invoiceType: "APPEL_LOYER", status: "PARTIELLEMENT_PAYE" });
    d.payments!.push({ id: "p-e2", invoiceId: "i-e2", amount: 85.18, method: "Virement", reference: "REF2" });
    installDb(d);
    for (const t of ["tA", "tB"]) {
      expect(await computeInvoicePreviousBalance(S, t)).toBe(await balance(t));
    }
    // Paiements de même référence écartés : A = −50 + 200 (part nulle du virement négatif) ; B = 200 − 100 (part nulle).
    expect(await balance("tA")).toBe(150);
    expect(await balance("tB")).toBe(100);
  });

  it("« Crédit réel » et « Crédit désigné » restent refusés même avec une confirmation", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 500);
    paidInvoice(d, "tB", "x1", 300);
    const g = ghost("tA", "x1", -200, { isReconciled: true });
    d.adj!.push(g);
    installDb(d);
    for (const confirm of ["VIREMENT_INTROUVABLE", "PAIEMENT_LIE"] as const) {
      const r = await deleteOverpaymentAdjustments(S, [g.id], { confirm });
      expect(r.data).toMatchObject({ deleted: 0, refused: 1 });
    }
    expect(deleteCalls).toHaveLength(0);
    const bad = await deleteOverpaymentAdjustments(S, [g.id], { confirm: "CREDIT_REEL" as never });
    expect(bad.success).toBe(false);
  });
});

describe("nettoyage des trop-perçus : périmètre et journal", () => {
  beforeEach(() => vi.mocked(createAuditLog).mockClear());

  function soleDuplicates(count: number, societyId = S, prefix = "x") {
    const d = empty();
    for (let i = 0; i < count; i++) {
      // Ancienne ventilation : facture de 10 € rapprochée d'un virement de 20 €, surplus doublé par la reprise.
      d.tx!.push({ id: `${prefix}${i}`, amount: 20, reference: null });
      paidInvoice(d, "t" + prefix, `${prefix}${i}`, 10);
      d.invoices!.at(-1)!.societyId = societyId;
      d.adj!.push(ghost("t" + prefix, `${prefix}${i}`, -10, { societyId, id: `${prefix}g${i}` }));
    }
    return d;
  }

  it("A592 : les soldes à flux constants concordent au centime avec le recalcul intégral", async () => {
    const d = soleDuplicates(3);
    d.adj![0].amount = -9.93;
    installDb(d);
    const lines = d.adj!.map(({ id, tenantId, amount, reconciledBankTransactionId }) =>
      ({ id, tenantId, amount, transactionId: reconciledBankTransactionId }));
    const data = await loadOverpaymentEffectData(S, lines);
    // Une ligne sans virement en fin de lot impose le calcul général.
    const extra = { ...lines[0], id: "absente", transactionId: null };
    for (const options of [{ cumulative: false }, { cumulative: true }, { cumulative: true, accept: () => false }]) {
      const expected = evaluateOverpaymentLines(data, [...lines, extra], options);
      expected.delete(extra.id);
      expect(evaluateOverpaymentLines(data, lines, options)).toEqual(expected);
    }
  });

  it("A592 : la liste annonce le total réel et la suppression ne retire que les lignes confirmées", async () => {
    installDb(soleDuplicates(5001));
    const g = (await listOverpaymentAdjustments()).data![0];
    expect([g.adjustments.length, g.count, g.totalCredited, g.totalCount, g.totalCreditedAll]).toEqual([5000, 5000, 50000, 5001, 50010]);
    expect(g.deletableCount).toBe(5001);
    const r = await deleteOverpaymentAdjustments(S, g.adjustments.map((a) => a.id));
    expect(r.data?.deleted).toBe(5000);
    expect(deleteCalls).toHaveLength(1);
    expect(db.adj.map((a) => a.id)).toEqual(["xg5000"]);
  });

  it("R17 : des lignes non supprimables en tête n'occupent pas la limite et ne masquent pas les doublons", async () => {
    const d = empty();
    for (let i = 0; i < 5000; i++) {
      d.adj!.push(ghost("tA", "supprime" + i, -10, { id: "old" + i, dueDate: new Date("2020-01-01") }));
    }
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    const dup = ghost("tA", "x1", -200);
    d.adj!.push(dup);
    const other = soleDuplicates(1, S2, "y");
    installDb({ ...d, tx: [...d.tx!, ...other.tx!], invoices: [...d.invoices!, ...other.invoices!], payments: [...d.payments!, ...other.payments!], recon: [...d.recon!, ...other.recon!], adj: [...d.adj!, ...other.adj!] });
    const list = (await listOverpaymentAdjustments()).data!;
    const g = list.find((x) => x.societyId === S)!;
    expect(g.adjustments.map((a) => a.id)).toEqual([dup.id]);
    // Les « Virement introuvable » ont leur propre liste (confirmation spécifique), hors limite ordinaire.
    expect([g.blockedCount, g.confirmableByReason, g.confirmable.length]).toEqual([0, { VIREMENT_INTROUVABLE: 5000 }, 5000]);
    expect(list.find((x) => x.societyId === S2)!.adjustments).toHaveLength(1);
    const r = await deleteOverpaymentAdjustments(S, [dup.id]);
    expect(r.data?.deleted).toBe(1);
  });

  it("A592 : la limite d'affichage ne cache pas le total d'une autre société", async () => {
    const d = soleDuplicates(5000);
    const other = soleDuplicates(3, S2, "y");
    installDb({ ...d, tx: [...d.tx!, ...other.tx!], adj: [...d.adj!, ...other.adj!] });
    const g = (await listOverpaymentAdjustments()).data!.find((x) => x.societyId === S2)!;
    expect([g.societyName, g.totalCount, g.adjustments.length]).toEqual(["Autre", 3, 0]);
  });

  it("A592/A593 : sans identifiants, liste vide, trop longue ou mal formée : rien n'est supprimé", async () => {
    installDb(soleDuplicates(2));
    expect((await deleteOverpaymentAdjustments(S, undefined as unknown as string[])).success).toBe(false);
    expect(await deleteOverpaymentAdjustments(S, [])).toEqual({ success: true, data: { deleted: 0, requested: 0, refused: 0, refusedByReason: {} } });
    expect((await deleteOverpaymentAdjustments(S, Array.from({ length: 5001 }, (_, i) => "z" + i))).success).toBe(false);
    expect((await deleteOverpaymentAdjustments(S, [1 as unknown as string])).success).toBe(false);
    expect(deleteCalls).toHaveLength(0);
    expect(db.adj).toHaveLength(2);
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("les lignes hors filtre restent, même si leur identifiant est fourni", async () => {
    const d = empty();
    d.tx!.push({ id: "x1", amount: 1000, reference: null });
    paidInvoice(d, "tA", "x1", 800);
    const good = ghost("tA", "x1", -200);
    const outside = [
      ghost("tA", "x1", -10, { label: "Trop-perçu sur virement du 15/06/2026", isReconciled: true }),
      ghost("tA", "x1", -10, { source: "MANUAL" }),
      ghost("tA", "x1", -10, { source: "STRIPE_TROP_PERCU" }),
      ghost("tA", null, -10),
      ghost("tA", "x1", -10, { societyId: S2 }),
    ];
    d.adj!.push(good, ...outside);
    installDb(d);
    const list = await listOverpaymentAdjustments();
    expect(list.data!.find((g) => g.societyId === S)!.adjustments.map((a) => a.id)).toEqual([good.id]);
    const r = await deleteOverpaymentAdjustments(S, [good.id, ...outside.map((o) => o.id)]);
    expect(r.data?.deleted).toBe(1);
    expect(db.adj.map((a) => a.id).sort()).toEqual(outside.map((o) => o.id).sort());
  });

  it("A594 : le journal ne cite que les lignes réellement supprimées (suppression concurrente)", async () => {
    installDb(soleDuplicates(3));
    // Une autre opération retire « xg2 » juste avant la suppression.
    beforeDelete = () => { db.adj = db.adj.filter((a) => a.id !== "xg2"); };
    const r = await deleteOverpaymentAdjustments(S, ["xg0", "xg1", "xg2"]);
    expect(r.data).toEqual({ deleted: 2, requested: 3, refused: 0, refusedByReason: {} });
    const details = vi.mocked(createAuditLog).mock.calls.at(-1)![0].details as Record<string, unknown>;
    expect(details.deleted).toBe(2);
    expect(details.ids).toEqual(["xg0", "xg1"]);
    expect(details.totalCreditRemoved).toBe(20);
  });

  it("n'écrit pas de journal quand rien n'a été supprimé", async () => {
    installDb(empty());
    const r = await deleteOverpaymentAdjustments(S, ["absent"]);
    expect(r.data).toEqual({ deleted: 0, requested: 1, refused: 0, refusedByReason: {} });
    expect(createAuditLog).not.toHaveBeenCalled();
  });
});
