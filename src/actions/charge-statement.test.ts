import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

import { chargeRefusal } from "@/lib/charge-preflight";
vi.mock("@/lib/charge-preflight", () => ({ chargeRefusal: vi.fn().mockResolvedValue("") }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

const { requireSocietyActionContext } = vi.hoisted(() => ({
  requireSocietyActionContext: vi.fn(),
}));
vi.mock("@/lib/action-society", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/action-society")>();
  return { ...actual, requireSocietyActionContext };
});

const { sendChargeStatementEmail } = vi.hoisted(() => ({
  sendChargeStatementEmail: vi.fn().mockResolvedValue({ success: true, emailId: "email-123" }),
}));
vi.mock("@/lib/email", () => ({ sendChargeStatementEmail }));

vi.mock("@/lib/charge-statement-pdf", () => ({
  generateChargeStatementPdfBuffer: vi.fn().mockResolvedValue(Buffer.from("pdf-content")),
}));

import { sendChargeRegularization } from "./charge-statement";
import { createAuditLog } from "@/lib/audit";

const baseRegularization = {
  id: "reg-1",
  societyId: "soc-1",
  fiscalYear: 2024,
  periodStart: new Date("2024-01-01"),
  periodEnd: new Date("2024-12-31"),
  totalCharges: 1200,
  totalProvisions: 1000,
  balance: 200,
  isFinalized: true,
  statementFileUrl: null,
  details: {
    tenantName: "Jean Dupont",
    lotNumber: "A1",
    buildingId: "building-1",
    prorataDays: 365,
    categories: [
      {
        categoryName: "Eau",
        nature: "RECUPERABLE",
        totalAmount: 1200,
        recoverableAmount: 1200,
        allocationMethod: "TANTIEME",
        allocationRate: 50,
        tenantShare: 600,
      },
    ],
    totalRecoverableAllocated: 600,
  },
  lease: {
    id: "lease-1", tenantId: "tenant-1",
    tenant: {
      id: "tenant-1",
      firstName: "Jean",
      lastName: "Dupont",
      email: "jean.dupont@example.com",
      entityType: "PERSONNE_PHYSIQUE",
      companyName: null,
    },
    lot: {
      number: "A1",
      building: { id: "building-1", name: "Residence Belle Vue", city: "Paris" },
    },
  },
};

const baseSociety = {
  name: "SCI Test",
  addressLine1: "1 rue Test",
  postalCode: "75001",
  city: "Paris",
  email: "contact@scitest.fr",
  logoUrl: null,
  siret: null,
  phone: null,
};

describe("sendChargeRegularization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSocietyActionContext.mockResolvedValue({ userId: "user-1" });
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(baseRegularization as never);
    prismaMock.society.findUnique.mockResolvedValue(baseSociety as never);
    prismaMock.chargeStatementDelivery.create.mockResolvedValue({ id: "delivery-1" } as never);
    prismaMock.chargeStatementDelivery.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("applique le refus avant tout effet externe", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(baseRegularization as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    vi.mocked(chargeRefusal).mockResolvedValueOnce("Justificatif absent");
    const result = await sendChargeRegularization("soc-1", "reg-1");
    expect(result.error).toBe("Justificatif absent");
    expect(prismaMock.chargeStatementDelivery.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("bloque une ancienne régularisation de bail mobilité", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({
      ...baseRegularization, lease: { ...baseRegularization.lease, leaseType: "MOBILITE" },
    } as never);
    const result = await sendChargeRegularization("soc-1", "reg-1");
    expect(result.error).toContain("25-18");
    expect(prismaMock.chargeStatementDelivery.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si l'auth echoue", async () => {
    requireSocietyActionContext.mockRejectedValue(new Error("Acces refuse"));
    const result = await sendChargeRegularization("soc-1", "reg-1");
    expect(result.success).toBe(false);
  });

  it.each([
    { isFinalized: false },
    { details: { holders: [{ tenantId: "ancien" }] } },
    { lease: { ...baseRegularization.lease, tenantHistories: [
      { tenantId: "ancien", startDate: new Date("2023-01-01"), endDate: new Date("2024-06-30") },
    ] } },
  ])("ne transmet pas un brouillon ou une période d’un autre titulaire", async patch => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValueOnce({ ...baseRegularization, ...patch } as never);
    expect((await sendChargeRegularization("soc-1", "reg-1")).success).toBe(false);
    expect(sendChargeStatementEmail).not.toHaveBeenCalled();
  });

  it("retourne une erreur si la regularisation est introuvable", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(null);
    const result = await sendChargeRegularization("soc-1", "reg-1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("introuvable");
  });

  it("retourne une erreur si le locataire n'a pas d'email", async () => {
    const noEmail = {
      ...baseRegularization,
      lease: {
        ...baseRegularization.lease,
        tenant: { ...baseRegularization.lease.tenant, email: null },
      },
    };
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(noEmail as never);
    const result = await sendChargeRegularization("soc-1", "reg-1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("email");
  });

  it("envoie l'email et retourne success avec emailId", async () => {
    const result = await sendChargeRegularization("soc-1", "reg-1");
    expect(result.success).toBe(true);
    expect(result.data?.emailId).toBe("email-123");
    expect(sendChargeStatementEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "jean.dupont@example.com",
        tenantName: "Jean Dupont",
        fiscalYear: 2024,
        balance: 200,
      })
    );
  });

  it("enregistre une preuve d'envoi avec l'empreinte du PDF", async () => {
    const result = await sendChargeRegularization("soc-1", "reg-1");

    expect(result.success).toBe(true);
    expect(prismaMock.chargeStatementDelivery.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        regularizationId: "reg-1",
        societyId: "soc-1",
        leaseId: "lease-1",
        tenantId: "tenant-1",
        sentById: "user-1",
        fiscalYear: 2024,
        recipientEmail: "jean.dupont@example.com",
        recipientName: "Jean Dupont",
        provider: "resend",
        providerMessageId: null,
        status: "SENDING",
        pdfSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        pdfSizeBytes: Buffer.from("pdf-content").length,
      }),
    });
    expect(prismaMock.chargeStatementDelivery.updateMany).toHaveBeenCalledWith({
      where: { id: "delivery-1", status: "SENDING" },
      data: expect.objectContaining({ status: "SENT", providerMessageId: "email-123" }),
    });
  });

  it("A230 — la preuve du décompte est créée avant l'envoi et son identifiant part en tag", async () => {
    await sendChargeRegularization("soc-1", "reg-1");

    expect(prismaMock.chargeStatementDelivery.create.mock.invocationCallOrder[0]).toBeLessThan(
      sendChargeStatementEmail.mock.invocationCallOrder[0],
    );
    expect(sendChargeStatementEmail).toHaveBeenCalledWith(
      expect.objectContaining({ tags: [{ name: "mygestia_charge_delivery", value: "delivery-1" }] }),
    );
  });

  it("garde la trace d'un envoi refusé par le prestataire email (preuve en échec)", async () => {
    sendChargeStatementEmail.mockResolvedValueOnce({ success: false, error: "provider down" });

    const result = await sendChargeRegularization("soc-1", "reg-1");

    expect(result.success).toBe(false);
    expect(result.error).toContain("provider down");
    expect(prismaMock.chargeStatementDelivery.updateMany).toHaveBeenCalledWith({
      where: { id: "delivery-1", status: "SENDING" },
      data: { status: "FAILED", errorMessage: "provider down" },
    });
  });

  it("cree un audit log avec l'event CHARGE_STATEMENT_SENT", async () => {
    await sendChargeRegularization("soc-1", "reg-1");
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE",
        entity: "ChargeRegularization",
        entityId: "reg-1",
        details: expect.objectContaining({ event: "CHARGE_STATEMENT_SENT", fiscalYear: 2024 }),
      })
    );
  });

  it("construit le nom depuis companyName pour PERSONNE_MORALE", async () => {
    const moralReg = {
      id: "reg-2",
      societyId: "soc-1",
      fiscalYear: 2024,
      periodStart: new Date("2024-01-01"),
      periodEnd: new Date("2024-12-31"),
      totalCharges: 800,
      totalProvisions: 900,
      balance: -100,
      isFinalized: true,
      statementFileUrl: null,
      details: null,
      lease: {
        id: "lease-2", tenantId: "tenant-2",
        tenant: {
          id: "tenant-2",
          firstName: null,
          lastName: null,
          email: "sarl@example.com",
          entityType: "PERSONNE_MORALE",
          companyName: "SARL Dupont",
        },
        lot: {
          number: "B2",
          building: { id: "building-1", name: "Immeuble Test", city: "Lyon" },
        },
      },
    };
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(moralReg as never);
    await sendChargeRegularization("soc-1", "reg-2");
    expect(sendChargeStatementEmail).toHaveBeenCalledWith(
      expect.objectContaining({ tenantName: "SARL Dupont" })
    );
  });
});

