// Règlement « encaissé par l'agence » créé quand une facture en gestion de
// tiers est soldée par le net (relevé de gestion, passe automatique,
// ventilation, rapprochement d'une facture). Prisma simulé.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const shareEntry = vi.hoisted(() => vi.fn(async () => "entry-part"));
vi.mock("@/lib/accounting-automation", () => ({ createAgencyShareJournalEntry: shareEntry }));

import { settleAgencyShare } from "./agency-settlement";

const SOCIETY_ID = "society-1";
const INVOICE_ID = "cinvoice001";
const PAID_AT = new Date("2026-03-05");

const invoice = (overrides: Record<string, unknown> = {}) => ({
  id: INVOICE_ID,
  invoiceType: "APPEL_LOYER",
  totalTTC: 1200,
  isThirdPartyManaged: true,
  expectedNetAmount: 1056,
  payments: [{ amount: 1056, collectedByAgency: false, reference: "VIR AGENCE 0326" }],
  creditNotes: [],
  ...overrides,
});

beforeEach(() => {
  shareEntry.mockClear();
  prismaMock.$queryRaw.mockResolvedValue([] as never);
  prismaMock.payment.create.mockResolvedValue({ id: "cpayagence" } as never);
});

describe("settleAgencyShare", () => {
  it("net reçu : crée le règlement agence de la part gardée (TTC − net), sous verrou de la facture", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(invoice() as never);
    expect(await settleAgencyShare(prismaMock as never, SOCIETY_ID, INVOICE_ID, PAID_AT)).toBe("cpayagence");
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(prismaMock.payment.create).toHaveBeenCalledWith({
      data: {
        invoiceId: INVOICE_ID,
        amount: 144,
        paidAt: PAID_AT,
        method: "Encaissé par l'agence",
        reference: "VIR AGENCE 0326",
        collectedByAgency: true,
      },
      select: { id: true },
    });
    // « Honoraires à la fin » : l'écriture des honoraires est créée avec la
    // part de l'agence, dans la même transaction, après le règlement.
    expect(shareEntry).toHaveBeenCalledWith(prismaMock, SOCIETY_ID, "cpayagence");
    expect(prismaMock.payment.create.mock.invocationCallOrder[0]!).toBeLessThan(shareEntry.mock.invocationCallOrder[0]!);
  });

  it("avoir émis : la part gardée est calculée sur le TTC net de l'avoir", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({ creditNotes: [{ totalTTC: -100 }] }) as never);
    await settleAgencyShare(prismaMock as never, SOCIETY_ID, INVOICE_ID, PAID_AT);
    expect((prismaMock.payment.create.mock.calls[0]![0] as { data: { amount: number } }).data.amount).toBe(44);
  });

  it("avoir émis et net réduit d'autant : la facture est soldée par le net, la part gardée est créée", async () => {
    // TTC 1200, avoir 100, net attendu 1056 − 100 = 956 reçu : part gardée 1100 − 956 = 144.
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({
      creditNotes: [{ totalTTC: -100 }],
      payments: [{ amount: 956, collectedByAgency: false, reference: null }],
    }) as never);
    expect(await settleAgencyShare(prismaMock as never, SOCIETY_ID, INVOICE_ID, PAID_AT)).toBe("cpayagence");
    expect((prismaMock.payment.create.mock.calls[0]![0] as { data: { amount: number } }).data.amount).toBe(144);
  });

  it("idempotent : rien si un règlement agence existe, si le net n'est pas atteint ou hors gestion de tiers", async () => {
    for (const inv of [
      invoice({ payments: [{ amount: 1056, collectedByAgency: false, reference: null }, { amount: 144, collectedByAgency: true, reference: null }] }),
      invoice({ payments: [{ amount: 500, collectedByAgency: false, reference: null }] }),
      invoice({ isThirdPartyManaged: false }),
      invoice({ expectedNetAmount: null }),
      null,
    ]) {
      prismaMock.invoice.findFirst.mockResolvedValue(inv as never);
      expect(await settleAgencyShare(prismaMock as never, SOCIETY_ID, INVOICE_ID, PAID_AT)).toBeNull();
    }
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
    expect(shareEntry).not.toHaveBeenCalled();
  });
});
