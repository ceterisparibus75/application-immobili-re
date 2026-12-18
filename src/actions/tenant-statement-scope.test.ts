import { beforeEach, describe, expect, it, vi } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";
import { computeInvoicePreviousBalance, computeTenantBalances } from "@/lib/tenant-balances";
import { getTenantAccountStatement } from "@/actions/tenant-queries";
import { buildStatementMovements, summarizeStatement } from "@/lib/tenant-statement-movements";
import { balanceExclusionReason, isInvoiceInBalance } from "@/lib/balance-invoice-scope";
import { computeBankTransactionShares, tenantShareOfTransaction } from "@/lib/tenant-bank-share";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/action-society", () => ({
  getOptionalSocietyActionContext: async () => ({ userId: "u" }),
  requireSocietyActionContext: async () => ({ userId: "u" }),
}));
vi.mock("@/lib/action-auth", () => ({ getOptionalAuthenticatedActionContext: async () => ({ userId: "u" }) }));
vi.mock("@/lib/active-society", () => ({ getOptionalAccessibleActiveSocietyId: async () => "s" }));

// Décision du 18/12/2026 « Le relevé suit la liste » : les quatre vues du solde
// (liste, « Solde précédent » des PDF, relevé de la fiche, relevé PDF) ignorent
// les factures annulées, les brouillons et les quittances, règlements compris.

const S = "s";
const T = "t1";
const D = new Date("2026-03-01T00:00:00Z");

type Inv = { id: string; tenantId: string; totalTTC: number; invoiceType: string; status: string; invoiceNumber: string | null };
type Pay = { id: string; invoiceId: string; amount: number; method: string; reference: string | null };
type Tx = { id: string; amount: number; reference: string | null };
type Recon = { transactionId: string; paymentId: string; amount: number };
type Adj = { id: string; tenantId: string; amount: number; reconciledBankTransactionId: string | null; isReconciled: boolean };
let db: { invoices: Inv[]; payments: Pay[]; tx: Tx[]; recon: Recon[]; adj: Adj[] };

function inList(value: unknown, cond: unknown): boolean {
  if (cond === undefined) return true;
  if (cond && typeof cond === "object") {
    const c = cond as Record<string, unknown>;
    if ("in" in c) return (c.in as unknown[]).includes(value);
    if ("notIn" in c) return !(c.notIn as unknown[]).includes(value);
    if ("not" in c) return value !== c.not;
    throw new Error("condition non simulée");
  }
  return value === cond;
}

function install() {
  const invoiceOf = (paymentId: string) => db.payments.find((p) => p.id === paymentId)!.invoiceId;
  const txRow = (t: Tx) => ({ ...t, transactionDate: D, label: "VIR " + t.id });
  prismaMock.invoice.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    db.invoices
      .filter((i) => ["id", "tenantId", "status", "invoiceType"].every((k) => inList(i[k as keyof Inv], where[k])))
      .map((i) => ({
        ...i,
        societyId: S,
        issueDate: D,
        dueDate: D,
        periodStart: null,
        periodEnd: null,
        totalHT: i.totalTTC,
        totalVAT: 0,
        creditNoteFor: null,
        payments: db.payments.filter((p) => p.invoiceId === i.id).map((p) => ({ ...p, paidAt: D })),
      }))) as never);
  prismaMock.tenantBalanceAdjustment.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    db.adj
      .filter((a) => ["tenantId", "reconciledBankTransactionId", "isReconciled"].every((k) => inList(a[k as keyof Adj], where[k])))
      .map((a) => ({
        ...a,
        societyId: S,
        label: "Reprise " + a.id,
        dueDate: D,
        notes: null,
        reference: null,
        periodLabel: null,
        periodStart: null,
        periodEnd: null,
        balanceAfter: null,
        source: "MANUAL",
        importBatchId: null,
        createdAt: D,
        reconciledAt: a.isReconciled ? D : null,
      }))) as never);
  prismaMock.bankTransaction.findMany.mockImplementation((async ({ where }: { where: { id: { in: string[] } } }) =>
    db.tx.filter((t) => where.id.in.includes(t.id)).map(txRow)) as never);
  prismaMock.bankReconciliation.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
    const byInvoice = (where.payment as { invoiceId?: { in: string[] } } | undefined)?.invoiceId?.in;
    const byTx = (where.transactionId as { in: string[] } | undefined)?.in;
    return db.recon
      .filter((r) => (byInvoice ? byInvoice.includes(invoiceOf(r.paymentId)) : byTx!.includes(r.transactionId)))
      .map((r) => ({
        ...r,
        transaction: txRow(db.tx.find((t) => t.id === r.transactionId)!),
        payment: (() => {
          const inv = db.invoices.find((i) => i.id === invoiceOf(r.paymentId))!;
          return { invoiceId: inv.id, invoice: { tenantId: inv.tenantId, status: inv.status, invoiceType: inv.invoiceType, creditNoteFor: null } };
        })(),
      }));
  }) as never);
}

let n = 0;
function invoice(totalTTC: number, status: string, invoiceType = "APPEL_LOYER"): string {
  const id = "i" + ++n;
  db.invoices.push({ id, tenantId: T, totalTTC, invoiceType, status, invoiceNumber: "F-" + n });
  return id;
}
function payment(invoiceId: string, amount: number, method = "Chèque", reference: string | null = null, txId?: string): string {
  const id = "p" + ++n;
  db.payments.push({ id, invoiceId, amount, method, reference });
  if (txId) db.recon.push({ transactionId: txId, paymentId: id, amount });
  return id;
}

/** Solde des quatre vues : liste, Solde précédent, relevé (fiche), relevé PDF. */
async function fourViews() {
  const list = (await computeTenantBalances(S, [T])).get(T) ?? 0;
  const previous = await computeInvoicePreviousBalance(S, T);
  const st = (await getTenantAccountStatement(S, T))!;
  const iso = (d: Date) => d.toISOString();
  const pdf = summarizeStatement(buildStatementMovements(
    st.invoices.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber, invoiceType: i.invoiceType, status: i.status, issueDate: iso(i.issueDate), dueDate: iso(i.dueDate), periodStart: null, periodEnd: null, totalTTC: i.totalTTC })),
    st.adjustments.map((a) => ({ id: a.id, label: a.label, amount: a.amount, dueDate: iso(a.dueDate), reference: a.reference, periodLabel: a.periodLabel, periodStart: null, periodEnd: null, notes: a.notes, balanceAfter: a.balanceAfter })),
    st.bankFlows.map((f) => ({ id: f.id, transactionDate: iso(f.transactionDate), label: f.label, reference: f.reference, transactionAmount: f.transactionAmount, invoiceNumbers: f.invoiceNumbers, adjustmentLabels: f.adjustmentLabels })),
    st.manualPayments.map((p) => ({ id: p.id, paidAt: iso(p.paidAt), amount: p.amount, method: p.method, reference: p.reference, invoiceNumber: p.invoiceNumber })),
  ));
  return { views: [list, previous, st.balance, pdf.balance], st, pdf };
}

describe("relevé et liste : pièces hors solde (décision « Le relevé suit la liste »)", () => {
  beforeEach(() => {
    db = { invoices: [], payments: [], tx: [], recon: [], adj: [] };
    install();
  });

  it("règle unique : annulée, brouillon, quittance et avoir neutralisé sont hors solde", () => {
    expect(balanceExclusionReason({ status: "ANNULEE", invoiceType: "APPEL_LOYER" })).toBe("ANNULEE");
    expect(balanceExclusionReason({ status: "BROUILLON", invoiceType: "APPEL_LOYER" })).toBe("BROUILLON");
    expect(balanceExclusionReason({ status: "PAYE", invoiceType: "QUITTANCE" })).toBe("QUITTANCE");
    expect(balanceExclusionReason({ status: "VALIDEE", invoiceType: "AVOIR", creditNoteFor: { status: "ANNULEE" } })).toBe("AVOIR_NEUTRALISE");
    expect(isInvoiceInBalance({ status: "PARTIELLEMENT_PAYE", invoiceType: "APPEL_LOYER" })).toBe(true);
    expect(isInvoiceInBalance({ status: "VALIDEE", invoiceType: "AVOIR", creditNoteFor: { status: "PAYE" } })).toBe(true);
  });

  it("facture annulée de 1 365,86 € avec 1 989,86 € de paiements : 0 dans les quatre vues, règlements signalés", async () => {
    db.tx.push({ id: "x1", amount: 1000, reference: "VIR1" });
    const inv = invoice(1365.86, "ANNULEE");
    payment(inv, 989.86, "Chèque", "CHQ1");
    payment(inv, 1000, "Virement", "VIR1", "x1");
    const { views, st, pdf } = await fourViews();
    expect(views).toEqual([0, 0, 0, 0]);
    expect([pdf.totalDebit, pdf.totalCredit]).toEqual([0, 0]);
    expect(st.bankFlows).toHaveLength(0);
    expect(st.manualPayments).toHaveLength(0);
    expect(st.excludedPayments.map((p) => [p.amount, p.reason, p.invoiceStatus, p.bankTransaction?.reference ?? null])).toEqual([
      [989.86, "ANNULEE", "ANNULEE", null],
      [1000, "ANNULEE", "ANNULEE", "VIR1"],
    ]);
    expect(st.excludedPayments.reduce((s, p) => s + p.amount, 0)).toBeCloseTo(1989.86, 2);
    // La facture reste affichée dans l'onglet Facturation.
    expect(st.invoices.map((i) => i.status)).toEqual(["ANNULEE"]);
  });

  it("brouillon : ni son montant ni son paiement ne comptent, les autres pièces si", async () => {
    const draft = invoice(500, "BROUILLON");
    payment(draft, 200, "Virement", "R-B");
    invoice(300, "ENVOYEE");
    const { views, st } = await fourViews();
    expect(views).toEqual([300, 300, 300, 300]);
    expect(st.excludedPayments.map((p) => [p.amount, p.reason, p.reference])).toEqual([[200, "BROUILLON", "R-B"]]);
  });

  it("quittance rapprochée d'un virement : ignorée dans les quatre vues, signalée ; un reçu non rapproché reste muet", async () => {
    invoice(1725.37, "ENVOYEE");
    db.tx.push({ id: "xq", amount: 312.49, reference: "QREF" });
    const receipt = invoice(312.49, "PAYE", "QUITTANCE");
    payment(receipt, 312.49, "Virement", null, "xq");
    const silent = invoice(100, "PAYE", "QUITTANCE");
    payment(silent, 100, "Virement");
    const { views, st } = await fourViews();
    expect(views).toEqual([1725.37, 1725.37, 1725.37, 1725.37]);
    expect(st.bankFlows).toHaveLength(0);
    expect(st.excludedPayments.map((p) => [p.amount, p.reason, p.bankTransaction?.reference])).toEqual([[312.49, "QUITTANCE", "QREF"]]);
  });

  it("S2 (décision « Les ignorer ») : virement de 500 € dont 200 € vers une facture annulée — seuls 300 € comptent, les 200 € sont à régulariser", async () => {
    db.tx.push({ id: "x5", amount: 500, reference: "V500" });
    const valid = invoice(1000, "PARTIELLEMENT_PAYE");
    payment(valid, 300, "Virement", "V500", "x5");
    const cancelled = invoice(400, "ANNULEE");
    payment(cancelled, 200, "Virement", "V500", "x5");
    const { views, st, pdf } = await fourViews();
    // Aucune affectation automatique des 200 € : ni dans la part, ni comme reste du virement.
    expect(views).toEqual([700, 700, 700, 700]);
    expect(st.bankFlows.map((f) => [f.transactionAmount, f.fullTransactionAmount])).toEqual([[300, 500]]);
    expect(pdf.totalCredit).toBe(300);
    expect(st.bankOverpayments).toHaveLength(0);
    // La ligne de l'encadré est réellement hors solde : 1 000 − 300 = 700, les 200 € n'y sont pas.
    expect(st.excludedPayments.map((p) => [p.amount, p.reason, p.bankTransaction?.amount])).toEqual([[200, "ANNULEE", 500]]);
  });

  it("S4 (décision « Les ignorer ») : virement de 400 € rapproché d'une facture et de sa quittance — compté 400 €, jamais 800 €", async () => {
    db.tx.push({ id: "x4", amount: 400, reference: "V400" });
    const inv = invoice(400, "PAYE");
    payment(inv, 400, "Virement", "V400", "x4");
    const receipt = invoice(400, "PAYE", "QUITTANCE");
    payment(receipt, 400, "Virement", "V400", "x4");
    const { views, st } = await fourViews();
    expect(views).toEqual([0, 0, 0, 0]);
    expect(st.bankFlows.map((f) => f.transactionAmount)).toEqual([400]);
    expect(st.excludedPayments.map((p) => [p.amount, p.reason])).toEqual([[400, "QUITTANCE"]]);
  });

  it("S3 : virement de 500 € rapproché pour 200 € d'une facture annulée seulement — rien ne compte, montant du virement signalé", async () => {
    db.tx.push({ id: "x3", amount: 500, reference: null });
    invoice(1000, "ENVOYEE");
    const cancelled = invoice(200, "ANNULEE");
    payment(cancelled, 200, "Virement", null, "x3");
    const { views, st } = await fourViews();
    expect(views).toEqual([1000, 1000, 1000, 1000]);
    expect(st.excludedPayments.map((p) => [p.amount, p.bankTransaction?.amount])).toEqual([[200, 500]]);
  });

  it("part d'un virement : un rapprochement hors solde occupe le virement sans être la part de personne", () => {
    const shares = computeBankTransactionShares(
      [{ id: "x", amount: 500 }],
      [
        { transactionId: "x", amount: 300, tenantId: "a" },
        { transactionId: "x", amount: 200, tenantId: "a", counted: false },
      ],
      [],
    );
    const share = shares.get("x")!;
    expect([share.consumed, share.byTenant.get("a")]).toEqual([500, 300]);
    expect(tenantShareOfTransaction(share, "a")).toBe(300);
  });

  it("« B reste bénéficiaire » : 1 500 € dont 300 € pour A et 200 € vers une facture annulée de B — A 300 €, B 0 €, les 1 000 € à personne", () => {
    const share = computeBankTransactionShares(
      [{ id: "x", amount: 1500 }],
      [
        { transactionId: "x", amount: 300, tenantId: "A" },
        { transactionId: "x", amount: 200, tenantId: "B", counted: false },
      ],
      [],
    ).get("x")!;
    expect([tenantShareOfTransaction(share, "A"), tenantShareOfTransaction(share, "B")]).toEqual([300, 0]);
    expect(share.byTenant.get("B")).toBe(0);
  });

  it("virement mono-locataire ordinaire : le seul bénéficiaire garde le reste non affecté", () => {
    const share = computeBankTransactionShares(
      [{ id: "x", amount: 1500 }],
      [{ transactionId: "x", amount: 300, tenantId: "A" }],
      [],
    ).get("x")!;
    expect(tenantShareOfTransaction(share, "A")).toBe(1500);
  });

  it("« Personne d'office » : virement de 400 € — 200 € ignorés (facture annulée de A), reprise −100 € de A, 100 € restants à personne", async () => {
    db.tx.push({ id: "x400", amount: 400, reference: null });
    invoice(1000, "ENVOYEE");
    const cancelled = invoice(200, "ANNULEE");
    payment(cancelled, 200, "Virement", null, "x400");
    db.adj.push({ id: "r1", tenantId: T, amount: -100, reconciledBankTransactionId: "x400", isReconciled: true });
    const { views, st } = await fourViews();
    // 1 000 − 100 (reprise) ; ni les 200 € ignorés, ni les 100 € restants.
    expect(views).toEqual([900, 900, 900, 900]);
    expect(st.bankFlows).toHaveLength(0);
    expect(st.excludedPayments.map((p) => [p.amount, p.reason, p.bankTransaction?.amount])).toEqual([[200, "ANNULEE", 400]]);
    // Les 100 € restants sont un reste non affecté, attribué à personne.
    expect(st.bankOverpayments.map((o) => o.unallocated)).toEqual([100]);
    // Après retrait de la reprise : le virement ne touche plus le solde de A.
    db.adj = [];
    expect((await fourViews()).views).toEqual([1000, 1000, 1000, 1000]);
  });

  it("témoin sans pièce ignorée : le seul bénéficiaire garde le reste (règle inchangée)", async () => {
    db.tx.push({ id: "x400", amount: 400, reference: null });
    invoice(1000, "ENVOYEE");
    db.adj.push({ id: "r1", tenantId: T, amount: -100, reconciledBankTransactionId: "x400", isReconciled: true });
    const { views } = await fourViews();
    // 1 000 − 100 (reprise) − 300 (reste du virement au seul bénéficiaire).
    expect(views).toEqual([600, 600, 600, 600]);
  });

  it("part d'un virement avec un rapprochement ignoré : pas de reste d'office, montants comptés gardés", () => {
    const share = computeBankTransactionShares(
      [{ id: "x", amount: 400 }],
      [{ transactionId: "x", amount: 200, tenantId: "A", counted: false }],
      [{ transactionId: "x", tenantId: "A", amount: 50 }],
    ).get("x")!;
    // Reprise débitrice de 50 € gardée ; 150 € restants à personne.
    expect([share.hasIgnored, tenantShareOfTransaction(share, "A")]).toEqual([true, 50]);
  });

  it("écho d'un virement sortant : l'encadré nomme le virement qui l'écarte, absent des virements du compte", async () => {
    db.tx.push({ id: "xn", amount: -50, reference: "REF1" });
    const out = invoice(-50, "PAYE");
    payment(out, -50, "Virement", null, "xn");
    const open = invoice(200, "PARTIELLEMENT_PAYE");
    payment(open, 48.06, "Virement", " REF1 ");
    const { views, st } = await fourViews();
    expect(new Set(views)).toEqual(new Set([150]));
    expect(st.bankFlows).toHaveLength(0);
    expect(st.echoPayments).toHaveLength(1);
    expect(st.echoPayments[0].echoOf).toMatchObject({ reference: "REF1", shownInFlows: false, transactionDate: D });
  });
});
