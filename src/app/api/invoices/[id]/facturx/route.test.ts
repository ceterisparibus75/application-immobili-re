// @vitest-environment node
import {emissionClearance} from "@/lib/invoice-clearance";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { prismaMock } from "@/test/mocks/prisma";
import { GET } from "./route";

const store = vi.hoisted(() => ({ upload: vi.fn(), download: vi.fn() }));
// Les scénarios aval utilisent une facture déjà vérifiée. Le contrôle réel est testé sur base jetable.
vi.mock("@/lib/invoice-clearance", () => ({
  HOLD: "Envoi suspendu",
  emissionClearance:vi.fn(async()=>({version:"fixture",mode:"professional",required:true})),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ storage: { from: () => store } }) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: "http://localhost", SUPABASE_SERVICE_ROLE_KEY: "test" } }));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext: () => ({ societyId: "soc1", userId: "user1" }) }));
vi.mock("@/lib/tenant-balances", () => ({ resolveInvoicePreviousBalance: () => 0 }));
vi.mock("@/lib/invoice-bank-details", () => ({ resolveInvoiceBankDetails: () => ({}) }));
vi.mock("@/lib/invoice-pdf", () => ({ InvoicePdf: () => null }));
vi.mock("@react-pdf/renderer", () => ({ renderToBuffer: async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  return Buffer.from(await pdf.save());
} }));

const invoice = {
  id: "inv", invoiceNumber: "FAC-42", invoiceType: "APPEL_LOYER",
  issueDate: new Date("2026-03-01"), dueDate: new Date("2026-03-05"), updatedAt: new Date("2026-03-02"),
  einvoiceXmlUrl: null, totalHT: 100, totalVAT: 20, totalTTC: 120, payments: [],
  society: { name: "SCI Test", siret: "12345678901234", vatNumber: "FR12123456789", vatRegime: "TVA",
    email: "test@example.org", addressLine1: "2 rue Test", postalCode: "75001", city: "Paris", country: "France" },
  tenant: { entityType: "PERSONNE_MORALE", companyName: "Société été", siren: "987654321", email: "loc@example.org" },
  lines: [{ label: "Loyer", totalHT: 100, quantity: 1, unitPrice: 100, vatRate: 20, totalTTC: 120 }],
};

const get = () => GET(new NextRequest("http://localhost/api/invoices/inv/facturx"), { params: Promise.resolve({ id: "inv" }) });
describe("Dépôt Factur-X", () => {
  let saved: Buffer;
  beforeEach(() => {
    prismaMock.invoice.findFirst.mockResolvedValue(invoice as never);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 });
    store.upload.mockReset().mockImplementation((path, data) => {
      saved = Buffer.from(data);
      return { data: { path }, error: null };
    });
    store.download.mockReset().mockImplementation(() => ({ data: new Blob([new Uint8Array(saved)]), error: null }));
  });
  it.each([{invoiceType:"DEPOT_DE_GARANTIE"}, {tenant:{ entityType:"PERSONNE_MORALE" }}])("refuse avant le dépôt %j", async change => {
    prismaMock.invoice.findFirst.mockResolvedValue({ ...invoice, ...change } as never);
    expect((await get()).status).toBe(400);
    expect(store.upload).not.toHaveBeenCalled();
  });
  it("suspend avant archivage si la vérification manque",async()=>{
    vi.mocked(emissionClearance).mockResolvedValueOnce(null);
    expect((await get()).status).toBe(409);
    expect(store.upload).not.toHaveBeenCalled();
  });
  it("explique un écart de total sans dépôt ni écriture",async()=>{
    prismaMock.invoice.findFirst.mockResolvedValue({...invoice,totalTTC:120.01} as never);
    const response=await get();
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("INVOICE_DATA");
    expect(store.upload).not.toHaveBeenCalled();
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
  });
  it("relit le PDF hybride avant la transaction et journalise son empreinte", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(saved.includes("factur-x.xml")).toBe(true);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(saved);
    const path = store.upload.mock.calls[0][0];
    expect(path).toMatch(/^invoices\/soc1\/2026\/[a-f0-9-]{36}_facturx\.pdf$/);
    expect(store.upload.mock.calls[0][2].upsert).toBe(false);
    expect(store.download).toHaveBeenCalledWith(path);
    expect(store.download.mock.invocationCallOrder[0]).toBeLessThan(prismaMock.$transaction.mock.invocationCallOrder[0]);
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: "inv", societyId: "soc1", updatedAt: invoice.updatedAt, einvoiceXmlUrl: null },
      data: { einvoiceXmlUrl: path, einvoiceGeneratedAt: expect.any(Date) },
    });
    expect(prismaMock.auditLog.create.mock.calls[0][0].data.details).toMatchObject({
      format:"facturx-en16931", storagePath: path, sha256: createHash("sha256").update(saved).digest("hex"),
    });
  });
  it.each(["refus", "exception", "chemin", "absence", "tronqué", "altéré"])("bloque sans écriture sur %s", async (failure) => {
    if (failure === "refus") store.upload.mockResolvedValue({ error: { message: "refus" }, data: null });
    if (failure === "exception") store.upload.mockRejectedValue(new Error("privé"));
    if (failure === "chemin") store.upload.mockResolvedValue({ data: { path: "autre" } });
    if (failure === "absence") store.download.mockResolvedValue({ error: {}, data: null });
    if (failure === "tronqué") store.download.mockResolvedValue({ data: new Blob(["court"]) });
    if (failure === "altéré") store.download.mockImplementation(() => ({ data: new Blob([new Uint8Array(saved.length)]) }));
    expect((await get()).status).toBe(503);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });
  it.each(["cpro:123", "flow-1"])("conserve le flux %s", async (flow) => {
    prismaMock.invoice.findFirst.mockResolvedValue({ ...invoice, einvoiceXmlUrl: flow } as never);
    expect((await get()).status).toBe(200);
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.create).toHaveBeenCalledOnce();
  });
  it("ne confirme pas une mise à jour concurrente", async () => {
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 0 });
    expect((await get()).status).toBe(500);
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });
  it("ne retourne pas le PDF si la transaction échoue", async () => {
    prismaMock.auditLog.create.mockRejectedValue(new Error("transaction annulée"));
    expect((await get()).status).toBe(500);
  });
});
