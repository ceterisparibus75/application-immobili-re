/// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { recordPayment } from "@/actions/invoice-lifecycle";
import { utilisateursVisiblesPourAdmin } from "@/lib/admin-user-visibility";
import type { InvoiceStatus, InvoiceType } from "@/generated/prisma/client";

const state = vi.hoisted(() => ({ prisma: null as unknown, outcome: vi.fn(), defer: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "agent" } }) }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: state.defer }));
vi.mock("@/lib/webhooks/business-events", async original => ({
  ...await original<typeof import("@/lib/webhooks/business-events")>(), emitPaymentOutcome: state.outcome,
}));
vi.mock("@/lib/email", () => ({ sendInvoiceEmail: vi.fn() }));

let pg: PgliteDatabase;
const firms = [
  { id: "Roche", other: "Pin", total: 750, admin: "Lou" },
  { id: "Pin", other: "Roche", total: 960, admin: "Noé" },
];
beforeAll(async () => {
  pg = await createPgliteDatabase();
  state.prisma = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  const db = pg.prisma;
  for (const id of ["agent", "Lou", "Noé", "Camille"]) {
    await db.user.create({ data: { id, email: "u" + id.length + id.charCodeAt(0) + "@example.test", passwordHash: "fixture" } });
  }
  for (const { id, admin } of firms) {
    await db.society.create({ data: {
      id, name: "SCI " + id, addressLine1: "2 rue Exemple", city: "Lyon", postalCode: "69001",
      legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA",
    } });
    await db.userSociety.createMany({ data: [
      { societyId: id, userId: "agent", role: "COMPTABLE" },
      { societyId: id, userId: admin, role: "ADMIN_SOCIETE" },
      { societyId: id, userId: "Camille", role: "GESTIONNAIRE" },
    ] });
    await db.tenant.create({ data: {
      id: "client-" + id, societyId: id, firstName: "Alex", lastName: "Martin",
      entityType: "PERSONNE_PHYSIQUE", email: id + "@example.test",
    } });
    for (const year of [2027, 2028]) await db.fiscalYear.create({ data: {
      societyId: id, year, isClosed: year === 2027,
      startDate: new Date(year + "-01-01"), endDate: new Date(year + "-12-31"),
    } });
  }
}, 240_000);
afterAll(async () => { await pg?.close(); });
beforeEach(() => { vi.clearAllMocks(); });

function issue(societyId: string, invoiceNumber: string, status: InvoiceStatus = "VALIDEE", invoiceType: InvoiceType = "APPEL_LOYER") {
  const total = firms.find(firm => firm.id === societyId)!.total;
  return pg.prisma.invoice.create({ data: {
    societyId, tenantId: "client-" + societyId, invoiceNumber, invoiceType, status,
    issueDate: new Date("2028-01-01"), dueDate: new Date("2028-01-15"),
    totalHT: total, totalVAT: 0, totalTTC: total,
  } });
}
const pay = (societyId: string, invoiceId: string, amount: number, paidAt = "2028-02-29") =>
  recordPayment(societyId, { invoiceId, amount, paidAt, method: "VIREMENT", reference: "VIR-01" });
const read = (id: string) => pg.prisma.invoice.findUniqueOrThrow({ where: { id }, include: { payments: true } });

async function checkEntry(societyId: string, paymentId: string, amount: number) {
  const entries = await pg.prisma.journalEntry.findMany({
    where: { reference: "payment:" + paymentId },
    include: { lines: { include: { account: true } }, fiscalYear: true },
  });
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ societyId, journalType: "BQUE", fiscalYear: { year: 2028, societyId } });
  expect(entries[0].lines).toHaveLength(2);
  expect(entries[0].lines.find(line => line.account.code === "512000"))
    .toMatchObject({ debit: amount, credit: 0, account: { societyId } });
  expect(entries[0].lines.find(line => line.account.code === "411000"))
    .toMatchObject({ credit: amount, debit: 0, account: { societyId } });
}

describe.each(firms)("Encaissements de $id", ({ id, other, total, admin }) => {
  it("retrouve l’équipe locale avec les deux collaborateurs communs", async () => {
    expect(await utilisateursVisiblesPourAdmin(admin)).toEqual(new Set([admin, "agent", "Camille"]));
    expect(await utilisateursVisiblesPourAdmin("agent")).toEqual(new Set());
  });

  it.each([0.25, 100, 325.75])("rapproche l’acompte de %s € puis le solde de deux factures homonymes", async amount => {
    const number = "AC-" + id + "-" + amount;
    const invoice = await issue(id, number);
    const witness = await issue(other, number);
    const first = await pay(id, invoice.id, amount);
    expect(first).toMatchObject({ success: true });
    await checkEntry(id, first.data!.id, amount);
    expect(await read(invoice.id)).toMatchObject({ status: "PARTIELLEMENT_PAYE", payments: [{ amount }] });
    expect(state.outcome).toHaveBeenLastCalledWith(id, { paymentIds: [first.data!.id], paidInvoiceIds: [] });
    expect(state.defer).not.toHaveBeenCalled();
    const last = await pay(id, invoice.id, total - amount, "2028-03-01");
    expect(last).toMatchObject({ success: true });
    await checkEntry(id, last.data!.id, total - amount);
    const paid = await read(invoice.id);
    expect(paid.status).toBe("PAYE");
    expect(paid.payments.reduce((sum, payment) => sum + payment.amount, 0)).toBe(total);
    expect(state.outcome).toHaveBeenLastCalledWith(id, { paymentIds: [last.data!.id], paidInvoiceIds: [invoice.id] });
    expect(state.defer).toHaveBeenCalledTimes(1);
    expect(state.defer).toHaveBeenCalledWith("recordPayment.quittance", expect.any(Function));
    expect(await read(witness.id)).toMatchObject({ status: "VALIDEE", payments: [] });
  });

  it.each(["2027-12-31", "2029-01-01"])("annule les écritures du %s puis permet une reprise unique", async day => {
    const invoice = await issue(id, "REPRISE-" + day);
    const count = () => pg.prisma.journalEntry.count({ where: { societyId: id } });
    const before = await count();
    const failed = await pay(id, invoice.id, total, day);
    expect(failed).toMatchObject({ success: false, error: expect.stringContaining("paiement n'a pas été enregistré") });
    expect(await read(invoice.id)).toMatchObject({ status: "VALIDEE", payments: [] });
    expect(await count()).toBe(before);
    expect(state.outcome).not.toHaveBeenCalled();
    expect(state.defer).not.toHaveBeenCalled();
    const retry = await pay(id, invoice.id, total, "2028-12-31");
    expect(retry).toMatchObject({ success: true });
    expect(await count()).toBe(before + 1);
    expect((await read(invoice.id)).payments).toHaveLength(1);
    await checkEntry(id, retry.data!.id, total);
  });

  it.each(["BROUILLON", "ANNULEE"] as const)("laisse une facture %s sans encaissement", async status => {
    const invoice = await issue(id, "REFUS-" + status, status);
    expect(await pay(id, invoice.id, total)).toMatchObject({ success: false, error: expect.stringContaining("brouillon ou annulée") });
    expect(await read(invoice.id)).toMatchObject({ status, payments: [] });
    expect(state.outcome).not.toHaveBeenCalled();
  });

  it("oriente le paiement d’une quittance vers l’appel de loyer", async () => {
    const receipt = await issue(id, "QUITTANCE-01", "VALIDEE", "QUITTANCE");
    expect(await pay(id, receipt.id, total)).toMatchObject({ success: false, error: expect.stringContaining("quittance") });
    expect((await read(receipt.id)).payments).toEqual([]);
  });

  it.each([0, -25])("refuse un versement de %s € sans modifier la facture", async amount => {
    const invoice = await issue(id, "MONTANT-" + amount);
    expect(await pay(id, invoice.id, amount)).toMatchObject({ success: false, error: "Le montant doit être positif" });
    expect(await read(invoice.id)).toMatchObject({ status: "VALIDEE", payments: [] });
  });

  it("solde une refacturation sans programmer de quittance de loyer", async () => {
    const invoice = await issue(id, "REFAC-01", "ENVOYEE", "REFACTURATION");
    const result = await pay(id, invoice.id, total);
    expect(result).toMatchObject({ success: true });
    expect((await read(invoice.id)).status).toBe("PAYE");
    await checkEntry(id, result.data!.id, total);
    expect(state.defer).not.toHaveBeenCalled();
  });
});
