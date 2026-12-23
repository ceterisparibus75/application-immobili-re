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

import { generateInvoiceFromRegularization } from "./charge-regularization-invoice";
import { createAuditLog } from "@/lib/audit";

const baseRegularization = {
  id: "reg-1",
  societyId: "soc-1",
  leaseId: "lease-1",
  fiscalYear: 2024,
  periodStart: new Date("2024-01-01"),
  periodEnd: new Date("2024-12-31"),
  totalCharges: 1200,
  totalProvisions: 800,
  balance: 400,
  isFinalized: true,
  finalizedAt: new Date(),
  lease: {
    id: "lease-1",
    tenantId: "tenant-1",
    vatApplicable: false,
    vatRate: 20,
    lot: { id: "lot-1", building: { id: "building-1" } },
  },
};

describe("generateInvoiceFromRegularization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSocietyActionContext.mockResolvedValue({ userId: "user-1", societyId: "soc-1" });
  });

  it("applique le refus avant tout effet externe", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(baseRegularization as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    vi.mocked(chargeRefusal).mockResolvedValueOnce("Justificatif absent");
    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");
    expect(result.error).toBe("Justificatif absent");
    expect(prismaMock.chargeStatementDelivery.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("bloque une ancienne régularisation de bail mobilité", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({
      ...baseRegularization, lease: { ...baseRegularization.lease, leaseType: "MOBILITE" },
    } as never);
    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");
    expect(result.error).toContain("25-18");
    expect(prismaMock.chargeStatementDelivery.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si non autorise", async () => {
    requireSocietyActionContext.mockRejectedValue(new Error("Non autorise"));
    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si la regularisation n'existe pas", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(null);
    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("introuvable");
  });

  it("retourne une erreur si la regularisation n'est pas finalisee", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({
      ...baseRegularization,
      isFinalized: false,
    } as never);
    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("finalis");
  });

  it("retourne une erreur si le solde est nul", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({
      ...baseRegularization,
      balance: 0,
    } as never);
    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("solde");
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si une facture de regularisation existe deja pour ce bail et cette periode", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(baseRegularization as never);
    prismaMock.invoice.findFirst.mockResolvedValue({ id: "invoice-existing" } as never);
    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("existe");
  });

  it("A97 — deux demandes simultanées : un seul brouillon de 500 €, le perdant reçoit le document existant", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({ ...baseRegularization, balance: 500 } as never);
    // Base simulée : le verrou de ligne sérialise les transactions ; la seconde
    // voit le brouillon créé par la première.
    const created: Array<{ id: string; invoiceType: string }> = [];
    let queue: Promise<unknown> = Promise.resolve();
    prismaMock.$transaction.mockImplementation(((fn: (tx: typeof prismaMock) => Promise<unknown>) => {
      const run = queue.then(() => fn(prismaMock));
      queue = run.catch(() => undefined);
      return run;
    }) as never);
    prismaMock.$queryRaw.mockResolvedValue([] as never);
    prismaMock.invoice.findFirst.mockImplementation((() => Promise.resolve(created[0] ?? null)) as never);
    prismaMock.invoice.create.mockImplementation(((args: { data: { invoiceType: string } }) => {
      const invoice = { id: `inv-${created.length + 1}`, invoiceType: args.data.invoiceType };
      created.push(invoice);
      return Promise.resolve(invoice);
    }) as never);

    const [first, second] = await Promise.all([
      generateInvoiceFromRegularization("soc-1", "reg-1"),
      generateInvoiceFromRegularization("soc-1", "reg-1"),
    ]);

    expect(prismaMock.invoice.create).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);
    expect(first).toEqual({ success: true, data: { invoiceId: "inv-1", invoiceType: "REGULARISATION_CHARGES" } });
    expect(second.success).toBe(false);
    expect(second.error).toContain("existe déjà");
    expect(second.data).toEqual({ invoiceId: "inv-1", invoiceType: "REGULARISATION_CHARGES", alreadyExists: true });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it("cree une facture brouillon avec le solde comme montant", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(baseRegularization as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockResolvedValue({ id: "invoice-new" } as never);

    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");

    expect(result.success).toBe(true);
    if (result.success) expect(result.data?.invoiceId).toBe("invoice-new");
    expect(prismaMock.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: "soc-1",
          tenantId: "tenant-1",
          leaseId: "lease-1",
          invoiceType: "REGULARISATION_CHARGES",
          status: "BROUILLON",
          totalHT: 400,
          totalTTC: 400,
          totalVAT: 0,
          periodStart: baseRegularization.periodStart,
          periodEnd: baseRegularization.periodEnd,
        }),
      })
    );
  });

  it("cree une ligne de facture avec la description de regularisation", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(baseRegularization as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockResolvedValue({ id: "invoice-new" } as never);

    await generateInvoiceFromRegularization("soc-1", "reg-1");

    expect(prismaMock.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lines: expect.objectContaining({
            create: expect.arrayContaining([
              expect.objectContaining({
                label: expect.stringContaining("2024"),
                quantity: 1,
                unitPrice: 400,
                vatRate: 0,
              }),
            ]),
          }),
        }),
      })
    );
  });

  it("cree un audit log apres creation de la facture", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(baseRegularization as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockResolvedValue({ id: "invoice-new" } as never);

    await generateInvoiceFromRegularization("soc-1", "reg-1");

    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE",
        entity: "Invoice",
        entityId: "invoice-new",
        details: expect.objectContaining({
          event: "REGULARISATION_INVOICE_GENERATED",
          regularizationId: "reg-1",
        }),
      })
    );
  });

  it("bail soumis à TVA : la régularisation suit le régime du loyer (400 € HT + 20 % = 480 € TTC)", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({
      ...baseRegularization,
      lease: { ...baseRegularization.lease, vatApplicable: true, vatRate: 20 },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockResolvedValue({ id: "invoice-new" } as never);

    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");

    expect(result.success).toBe(true);
    expect(prismaMock.invoice.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        invoiceType: "REGULARISATION_CHARGES",
        totalHT: 400,
        totalVAT: 80,
        totalTTC: 480,
        lines: { create: [expect.objectContaining({ vatRate: 20, totalHT: 400, totalVAT: 80, totalTTC: 480 })] },
      }),
    }));
  });

  it("solde négatif : crée un avoir brouillon sans numéro pour rembourser le trop-perçu", async () => {
    // Provisions appelées 1 350 € HT, charges réelles 1 200 € → −150 € HT ; TVA 20 % → −180 € TTC
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({
      ...baseRegularization,
      totalProvisions: 1350,
      balance: -150,
      lease: { ...baseRegularization.lease, vatApplicable: true, vatRate: 20 },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockResolvedValue({ id: "avoir-new" } as never);

    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");

    expect(result).toEqual({ success: true, data: { invoiceId: "avoir-new", invoiceType: "AVOIR" } });
    const call = prismaMock.invoice.create.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(call.data).toEqual(expect.objectContaining({
      invoiceType: "AVOIR",
      status: "BROUILLON",
      leaseId: "lease-1",
      tenantId: "tenant-1",
      totalHT: -150,
      totalVAT: -30,
      totalTTC: -180,
      periodStart: baseRegularization.periodStart,
      periodEnd: baseRegularization.periodEnd,
    }));
    expect(call.data).not.toHaveProperty("invoiceNumber");
    expect(call.data).not.toHaveProperty("creditNoteForId");
    expect(String(call.data.note)).toMatch(/^Régularisation des charges 2024/);
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ event: "REGULARISATION_CREDIT_NOTE_GENERATED", invoiceType: "AVOIR" }),
    }));
  });

  it("refuse un second avoir de régularisation pour la même période", async () => {
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({ ...baseRegularization, balance: -150 } as never);
    prismaMock.invoice.findFirst.mockResolvedValue({ id: "avoir-existant", invoiceType: "AVOIR" } as never);

    const result = await generateInvoiceFromRegularization("soc-1", "reg-1");

    expect(result.success).toBe(false);
    expect(result.error).toContain("avoir de régularisation existe déjà");
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });
});
