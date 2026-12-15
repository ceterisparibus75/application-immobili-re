import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { updateFlowStatus, getPAClient, getSocietyAccessToken } = vi.hoisted(() => {
  const updateFlowStatus = vi.fn();
  return {
    updateFlowStatus,
    getPAClient: vi.fn(() => ({ updateFlowStatus })),
    getSocietyAccessToken: vi.fn().mockResolvedValue("jeton-societe"),
  };
});

vi.mock("@/lib/pa-client", async () => {
  class PAClientError extends Error {
    constructor(public readonly status: number, public readonly path: string, public readonly body: string) {
      super(`PA API ${status}`);
    }
  }
  return { getPAClient, PAClientError };
});
vi.mock("@/lib/pa-oauth", () => ({ getSocietyAccessToken }));

import { PAClientError } from "@/lib/pa-client";
import { reportCollectedInvoices } from "./einvoicing-payment-report";

const NOW = new Date("2026-12-15T10:00:00Z");
const facture = (id: string, societyId = "soc-1") => ({ id, societyId, totalTTC: 800, payments: [{ amount: 800 }], einvoiceXmlUrl: "4242", invoiceNumber: `F-${id}` });

beforeEach(() => {
  vi.clearAllMocks();
  getPAClient.mockReturnValue({ updateFlowStatus });
  updateFlowStatus.mockResolvedValue(undefined);
  prismaMock.invoice.update.mockResolvedValue({} as never);
});

describe("reportCollectedInvoices", () => {
  it("ne cherche que les factures soldées, transmises, encaissables et pas encore déclarées", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([]);
    await reportCollectedInvoices(NOW);
    const where = prismaMock.invoice.findMany.mock.calls[0][0]!.where!;
    expect(where.status).toBe("PAYE");
    expect(where.einvoicePaymentReportedAt).toBeNull();
    expect(where.einvoicePaymentReportError).toBeNull();
    expect((where.invoiceType as { notIn: string[] }).notIn).toEqual(["AVOIR", "QUITTANCE", "DEPOT_DE_GARANTIE"]);
  });

  it("envoie « Encaissée » (PAYEE → fr:212) avec le jeton de la société et horodate l'envoi", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([facture("a"), facture("b")] as never);
    const res = await reportCollectedInvoices(NOW);
    expect(res).toEqual({ reported: 2, refused: 0, failed: 0 });
    expect(updateFlowStatus).toHaveBeenCalledWith("4242", { status: "PAYEE", date: NOW.toISOString() }, "jeton-societe");
    expect(getSocietyAccessToken).toHaveBeenCalledTimes(1); // jeton mis en cache par société
    expect(prismaMock.invoice.update).toHaveBeenCalledWith({ where: { id: "a" }, data: { einvoicePaymentReportedAt: NOW } });
  });

  it("conserve un refus 4xx sur la facture (plus de nouvel essai) et retente une erreur 5xx", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([facture("a"), facture("b")] as never);
    updateFlowStatus
      .mockRejectedValueOnce(new PAClientError(422, "/v1.beta/invoice_events", "statut invalide"))
      .mockRejectedValueOnce(new PAClientError(503, "/v1.beta/invoice_events", "indisponible"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await reportCollectedInvoices(NOW);
    expect(res).toEqual({ reported: 0, refused: 1, failed: 1 });
    expect(prismaMock.invoice.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.invoice.update.mock.calls[0][0]).toEqual({
      where: { id: "a" },
      data: { einvoicePaymentReportError: "Refus de la plateforme (422) : statut invalide" },
    });
  });

  it("ne fait rien si la plateforme n'est pas configurée", async () => {
    getPAClient.mockReturnValue(null as never);
    expect(await reportCollectedInvoices(NOW)).toEqual({ reported: 0, refused: 0, failed: 0 });
    expect(prismaMock.invoice.findMany).not.toHaveBeenCalled();
  });
});

it("ne déclare pas de paiement pour une facture compensée intégralement par avoir", async () => {
  prismaMock.invoice.findMany.mockResolvedValue([{
    ...facture("a"), status: "PAYE", payments: [],
    creditNotes: [{ totalTTC: -800, status: "PAYE", invoiceType: "AVOIR" }],
  }] as never);
  await reportCollectedInvoices(NOW);
  expect(updateFlowStatus).not.toHaveBeenCalled();
});

it("une page de règlements mixtes ne bloque pas la facture encaissée suivante", async () => {
  const mixed = Array.from({ length: 200 }, (_, i) => ({
    ...facture(String(i)), payments: [{ amount: 500 }],
  }));
  prismaMock.invoice.findMany.mockResolvedValueOnce(mixed as never)
    .mockResolvedValueOnce([facture("suite")] as never);
  expect((await reportCollectedInvoices(NOW)).reported).toBe(1);
  expect(prismaMock.invoice.findMany.mock.calls[1][0]).toMatchObject({ cursor: { id: "199" }, skip: 1 });
  expect(updateFlowStatus).toHaveBeenCalledTimes(1);
});
