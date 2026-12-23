import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { reconcileSupplierSplit, supplierEntries } from "./supplier-split";
import { requireSocietyActionContext } from "@/lib/action-society";

vi.mock("@/lib/action-society", () => ({ requireSocietyActionContext: vi.fn(async () => ({ userId: "user" })), getOptionalSocietyActionContext: vi.fn(async () => ({userId:"user"})) }));
vi.mock("@/lib/accounting-period", () => ({ lockDraftJournalEntries: vi.fn() }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const now = new Date("2026-01-13T00:00:00Z");
const version = now.toISOString();
const input = { transactionId:"bank", bankAccountId:"account", amount:-150, label:"SEPA", date:version,
  entryId:"entry", entryVersion:version, invoices:[{ id:"a", version },{ id:"b", version }],
  extras:[{ label:"Solde antérieur", amount:"10,00" }], proof:"Relevé 123" };
const bills = ["a","b"].map(id => ({ id, supplierName:"Syndic", chargeId:"charge-"+id, amountTTC:70, updatedAt:now }));

describe("Rapprochement groupé", () => {
  beforeEach(() => {
    db.bankTransaction.findFirst.mockResolvedValue({transactionDate:now} as never);
    db.journalEntry.findFirst.mockResolvedValue({ updatedAt:now, lines:[
      { account:{code:"512100"}, debit:0, credit:150 }, {account:{code:"401000"},debit:150,credit:0},
    ] } as never);
    db.supplierInvoice.count.mockResolvedValue(0);
    db.supplierInvoice.findMany.mockResolvedValue(bills as never);
    db.bankTransaction.updateMany.mockResolvedValue({count:1});
    db.supplierInvoice.updateMany.mockResolvedValue({count:1});
    db.charge.updateMany.mockResolvedValue({count:1});
  });
  it("filtre les écritures utilisées et couvre le jour comptable du changement d’heure", async () => {
    db.bankTransaction.findFirst.mockResolvedValue({transactionDate:new Date("2026-03-29T14:00:00Z"), amount:-150} as never);
    const lines = [{account:{code:"512100"},debit:0,credit:150},{account:{code:"401000"},debit:150,credit:0}];
    db.journalEntry.findMany.mockResolvedValue(["libre","liée"].map(id => ({id, lines,updatedAt:now})) as never);
    db.supplierInvoice.findMany.mockResolvedValue([{bankJournalEntryId:"liée"}] as never);
    expect((await supplierEntries("soc","tx")).map(e => e.id)).toEqual(["libre"]);
    expect(db.journalEntry.findMany.mock.calls[0][0]?.where?.entryDate).toEqual({
      gte:new Date("2026-03-28T23:00:00Z"), lt:new Date("2026-03-29T22:00:00Z")
    });
  });
  it("réutilise une écriture et audite chaque lien dans la même transaction",async () => {
    expect(await reconcileSupplierSplit("soc",input)).toEqual({error:null});
    expect(requireSocietyActionContext).toHaveBeenCalledWith("soc", { minRole: "COMPTABLE", module: "banque", permission: "write" });
    expect(db.journalEntry.create).not.toHaveBeenCalled();
    expect(db.supplierInvoice.updateMany).toHaveBeenCalledTimes(2);
    expect(db.charge.updateMany).toHaveBeenCalledTimes(2);
    expect(db.auditLog.createMany.mock.calls[0][0]?.data).toHaveLength(5);
    expect(db.supplierInvoice.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({societyId:"soc",paymentStatus:null,qontoTransferId:null,paymentScheduledAt:null}),
    }));
  });
  it("refuse un double clic concurrent",async () => {
    db.bankTransaction.updateMany.mockResolvedValue({count:0});
    expect((await reconcileSupplierSplit("soc",input)).error).toBeTruthy();
    expect(db.supplierInvoice.updateMany).not.toHaveBeenCalled();
  });
  it("refuse un autre fournisseur",async () => {
    db.supplierInvoice.findMany.mockResolvedValue([bills[0],{...bills[1],supplierName:"Autre"}] as never);
    expect((await reconcileSupplierSplit("soc",input)).error).toBeTruthy();
    expect(db.bankTransaction.updateMany).not.toHaveBeenCalled();
  });
  it("refuse un paiement déjà affecté",async () => {
    db.supplierInvoice.count.mockResolvedValue(1);
    expect((await reconcileSupplierSplit("soc",input)).error).toBeTruthy();
    expect(db.bankTransaction.updateMany).not.toHaveBeenCalled();
  });
  it("interrompt la transaction si la charge est déjà soldée",async () => {
    db.charge.updateMany.mockResolvedValue({count:0});
    expect((await reconcileSupplierSplit("soc",input)).error).toBeTruthy();
    expect(db.auditLog.createMany).not.toHaveBeenCalled();
  });
  it.each([[input.invoices[0],input.invoices[0]], [...input.invoices,{id:"other",version}],
    [{id:"a",version:"stale"},input.invoices[1]],Array(51).fill(input.invoices[0])])("refuse une sélection obsolète ou invalide %j",async (...invoices) => {
    expect((await reconcileSupplierSplit("soc",{...input,invoices})).error).toBeTruthy();
    expect(db.bankTransaction.updateMany).not.toHaveBeenCalled();
  });
});
