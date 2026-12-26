// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext, createClient, upload } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  createClient: vi.fn(),
  upload: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/lib/encryption", () => ({ decrypt: (v: string) => v.replace(/^enc:/, "") }));
vi.mock("@/lib/sepa-credit-transfer", () => ({ buildPain001Xml: () => "<Document/>" }));
const ibanCheck = vi.hoisted(() => ({ assertSupplierIbanCleared: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/supplier-iban-check", () => ibanCheck);

import * as route from "./route";

function request() {
  return new Request("http://localhost/api/supplier-invoices/inv-1/sepa-xml", {
    method: "POST",
    headers: { "x-society-id": "soc-1" },
  }) as never;
}

describe("POST /api/supplier-invoices/[id]/sepa-xml", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "soc-1", userId: "user-1" });
    upload.mockResolvedValue({ error: null });
    createClient.mockReturnValue({ storage: { from: vi.fn(() => ({ upload })) } });
    prismaMock.supplierInvoice.findFirst.mockResolvedValue({
      id: "inv-1",
      societyId: "soc-1",
      status: "VALIDATED",
      supplierIbanEncrypted: "enc:FR7630006000011234567890189",
      supplierBic: null,
      supplierName: "Fournisseur",
      amountTTC: 100,
      dueDate: null,
      invoiceNumber: "F-1",
      reference: null,
      description: null,
    } as never);
    prismaMock.society.findUnique.mockResolvedValue({
      id: "soc-1",
      name: "SCI Test",
      ibanEncrypted: "enc:FR7630006000019876543210189",
      bicEncrypted: null,
    } as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("n'expose plus de GET (un lien ne doit pas modifier l'état de paiement)", () => {
    expect("GET" in route).toBe(false);
  });

  it("exige le rôle COMPTABLE", async () => {
    requireActiveSocietyRouteContext.mockResolvedValue(
      NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 })
    );

    const res = await route.POST(request(), { params: Promise.resolve({ id: "inv-1" }) });

    expect(res.status).toBe(403);
    expect(requireActiveSocietyRouteContext).toHaveBeenCalledWith({ societyId: "soc-1", minRole: "COMPTABLE", access: { module: "banque", permission: "write" } });
    expect(prismaMock.supplierInvoice.updateMany).not.toHaveBeenCalled();
  });

  it("bloque avant de remettre un XML si une fusion a changé la facture", async () => {
    prismaMock.supplierInvoice.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await route.POST(request(), { params: Promise.resolve({ id: "inv-1" }) });
    expect(res.status).toBe(409);
    expect(upload).not.toHaveBeenCalled();
  });

  it("conserve le suivi du virement même si le stockage du XML échoue", async () => {
    upload.mockResolvedValueOnce({ error: "indisponible" });
    const res = await route.POST(request(), { params: Promise.resolve({ id: "inv-1" }) });
    expect(res.status).toBe(200);
    expect(prismaMock.supplierInvoice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { paymentStatus: "SUBMITTED", paymentMethod: "SEPA_XML" },
    }));
  });

  it("refuse avant remise du XML la copie d’une référence déjà réglée",async()=>{
    prismaMock.supplierInvoice.findMany.mockResolvedValue([{invoiceNumber:"F1",supplierName:"Fournisseur SAS"}] as never);
    const res=await route.POST(request(),{params:Promise.resolve({id:"inv-1"})});
    expect(res.status).toBe(409);
    expect(prismaMock.supplierInvoice.updateMany).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("génère le XML et marque le paiement soumis, dans la société active", async () => {
    const res = await route.POST(request(), { params: Promise.resolve({ id: "inv-1" }) });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(prismaMock.supplierInvoice.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "inv-1", societyId: "soc-1", status: "VALIDATED" }),
      data: expect.objectContaining({ paymentStatus: "SUBMITTED" }),
    });
  });

  it("refuse le virement (409) quand l'IBAN diffère de ceux connus et n'est pas confirmé", async () => {
    ibanCheck.assertSupplierIbanCleared.mockResolvedValueOnce("IBAN différent");

    const res = await route.POST(request(), { params: Promise.resolve({ id: "inv-1" }) });

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("IBAN_MISMATCH");
    expect(ibanCheck.assertSupplierIbanCleared).toHaveBeenCalledWith("soc-1", "inv-1");
    expect(prismaMock.supplierInvoice.updateMany).not.toHaveBeenCalled();
  });
});

beforeEach(()=>{prismaMock.supplierInvoice.findMany.mockResolvedValue([]);prismaMock.bankTransaction.findMany.mockResolvedValue([]);});
