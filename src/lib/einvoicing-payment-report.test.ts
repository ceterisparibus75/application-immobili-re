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
// Nouveaux essais immédiats (sans attente réelle) dans les tests.
vi.mock("@/lib/retryable", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/retryable")>();
  return {
    ...actual,
    withRetry: <T,>(fn: () => Promise<T>, options: Parameters<typeof actual.withRetry>[1]) =>
      actual.withRetry(fn, { ...options, sleep: async () => {} }),
  };
});

import { PAClientError } from "@/lib/pa-client";
import { PAYMENT_REPORT_BATCH, PAYMENT_REPORT_MAX_ATTEMPTS, reportCollectedInvoices } from "./einvoicing-payment-report";

// groupBy : signature générique que vitest-mock-extended ne sait pas typer.
const groupByMock = () => prismaMock.invoice.groupBy as unknown as ReturnType<typeof vi.fn>;

const NOW = new Date("2026-12-15T10:00:00Z");
const facture = (id: string, societyId = "soc-1") => ({ id, societyId, totalTTC: 800, payments: [{ amount: 800 }], einvoiceXmlUrl: "4242", invoiceNumber: `F-${id}` });

beforeEach(() => {
  vi.clearAllMocks();
  getPAClient.mockReturnValue({ updateFlowStatus });
  updateFlowStatus.mockResolvedValue(undefined);
  prismaMock.invoice.update.mockResolvedValue({} as never);
  groupByMock().mockResolvedValue([{ societyId: "soc-1" }] as never);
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

  it("conserve un refus 4xx sur la facture (plus de nouvel essai) et reporte une erreur 5xx avec recul", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([facture("a"), facture("b")] as never);
    updateFlowStatus
      .mockRejectedValueOnce(new PAClientError(422, "/v1.beta/invoice_events", "statut invalide"))
      .mockRejectedValueOnce(new PAClientError(503, "/v1.beta/invoice_events", "indisponible"))
      .mockRejectedValueOnce(new PAClientError(503, "/v1.beta/invoice_events", "indisponible")); // nouvel essai immédiat
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await reportCollectedInvoices(NOW);
    expect(res).toEqual({ reported: 0, refused: 1, failed: 1 });
    expect(prismaMock.invoice.update).toHaveBeenCalledTimes(2);
    expect(prismaMock.invoice.update.mock.calls[0][0]).toEqual({
      where: { id: "a" },
      data: { einvoicePaymentReportError: "Refus de la plateforme (422) : statut invalide" },
    });
    // 5xx : pas de refus définitif, recul d'une heure avant le prochain essai.
    expect(prismaMock.invoice.update.mock.calls[1][0]).toEqual({
      where: { id: "b" },
      data: { einvoicePaymentReportAttempts: 1, einvoicePaymentReportNextAt: new Date(NOW.getTime() + 3_600_000) },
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

describe("A111 / A112 — file d'envoi : erreurs temporaires, recul par facture, équité", () => {
  type Row = {
    id: string; societyId: string; totalTTC: number; payments: Array<{ amount: number }>;
    einvoiceXmlUrl: string; invoiceNumber: string; einvoicePaymentReportAttempts: number;
    einvoicePaymentReportNextAt: Date | null; einvoicePaymentReportError: string | null;
    einvoicePaymentReportedAt: Date | null;
  };
  let rows: Row[];

  const row = (n: number, societyId = "soc-1"): Row => ({
    id: `f${String(n).padStart(3, "0")}`, societyId, totalTTC: 800, payments: [{ amount: 800 }],
    einvoiceXmlUrl: String(1000 + n), invoiceNumber: `F-${n}`, einvoicePaymentReportAttempts: 0,
    einvoicePaymentReportNextAt: null, einvoicePaymentReportError: null, einvoicePaymentReportedAt: null,
  });

  /** Base simulée : applique le filtre des éléments dus, le tri et la pagination. */
  function fakeQueue() {
    const matches = (r: Row, where: Record<string, unknown>) => {
      if (where.societyId && r.societyId !== where.societyId) return false;
      if (r.einvoicePaymentReportedAt || r.einvoicePaymentReportError) return false;
      const or = where.OR as Array<{ einvoicePaymentReportNextAt: null | { lte: Date } }> | undefined;
      if (or) {
        const lte = or.find((c) => c.einvoicePaymentReportNextAt !== null)?.einvoicePaymentReportNextAt as { lte: Date };
        if (r.einvoicePaymentReportNextAt && r.einvoicePaymentReportNextAt > lte.lte) return false;
      }
      return true;
    };
    groupByMock().mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
      [...new Set(rows.filter((r) => matches(r, where)).map((r) => r.societyId))].sort()
        .map((societyId) => ({ societyId }))) as never);
    prismaMock.invoice.findMany.mockImplementation((async (args: {
      where: Record<string, unknown>; orderBy: Array<Record<string, string>>; take: number; cursor?: { id: string };
    }) => {
      const byAttempts = args.orderBy.some((o) => "einvoicePaymentReportAttempts" in o);
      const list = rows.filter((r) => matches(r, args.where)).sort((a, b) =>
        (byAttempts ? a.einvoicePaymentReportAttempts - b.einvoicePaymentReportAttempts : 0) || a.id.localeCompare(b.id));
      const start = args.cursor ? list.findIndex((r) => r.id === args.cursor!.id) + 1 : 0;
      return list.slice(start, start + args.take).map((r) => ({ ...r }));
    }) as never);
    prismaMock.invoice.update.mockImplementation((async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
      Object.assign(rows.find((r) => r.id === where.id)!, data);
      return {};
    }) as never);
  }

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakeQueue();
  });

  it("A111 : une réponse 429 est temporaire — nouvel essai, puis recul, jamais un refus définitif", async () => {
    rows = [row(1)];
    updateFlowStatus.mockRejectedValue(new PAClientError(429, "/v1.beta/invoice_events", "trop de requêtes"));

    const res = await reportCollectedInvoices(NOW);

    expect(res).toEqual({ reported: 0, refused: 0, failed: 1 });
    expect(updateFlowStatus).toHaveBeenCalledTimes(2); // un nouvel essai dans le passage
    expect(rows[0].einvoicePaymentReportError).toBeNull();
    expect(rows[0].einvoicePaymentReportAttempts).toBe(1);
    expect(rows[0].einvoicePaymentReportNextAt).toEqual(new Date(NOW.getTime() + 60 * 60 * 1000));
  });

  it("A111 : une erreur réseau est temporaire, un 404 est définitif", async () => {
    rows = [row(1), row(2)];
    updateFlowStatus.mockImplementation((async (flowId: string) => {
      throw flowId === "1001" ? new TypeError("fetch failed") : new PAClientError(404, "/v1.beta/invoice_events", "inconnue");
    }) as never);

    const res = await reportCollectedInvoices(NOW);

    expect(res).toEqual({ reported: 0, refused: 1, failed: 1 });
    expect(rows[0].einvoicePaymentReportAttempts).toBe(1);
    expect(rows[1].einvoicePaymentReportError).toBe("Refus de la plateforme (404) : inconnue");
  });

  it("A112 : 200 échecs persistants ne bloquent plus la 201ᵉ facture", async () => {
    rows = Array.from({ length: 201 }, (_, i) => row(i + 1));
    updateFlowStatus.mockImplementation((async (flowId: string) => {
      if (flowId !== "1201") throw new PAClientError(503, "/v1.beta/invoice_events", "indisponible");
    }) as never);

    const first = await reportCollectedInvoices(NOW);
    expect(first).toEqual({ reported: 0, refused: 0, failed: 200 });
    expect(rows[0].einvoicePaymentReportNextAt).toEqual(new Date(NOW.getTime() + 60 * 60 * 1000));

    const later = new Date(NOW.getTime() + 60 * 60 * 1000);
    const second = await reportCollectedInvoices(later);
    expect(second.reported).toBe(1);
    expect(rows[200].einvoicePaymentReportedAt).toEqual(later);
    // Recul exponentiel par facture : 1 h puis 2 h.
    expect(rows[0].einvoicePaymentReportAttempts).toBe(2);
    expect(rows[0].einvoicePaymentReportNextAt).toEqual(new Date(later.getTime() + 2 * 60 * 60 * 1000));
  });

  it("A112 : au-delà du nombre maximal d'essais, l'envoi est abandonné et signalé", async () => {
    rows = [{ ...row(1), einvoicePaymentReportAttempts: PAYMENT_REPORT_MAX_ATTEMPTS - 1 }];
    updateFlowStatus.mockRejectedValue(new PAClientError(500, "/v1.beta/invoice_events", "erreur"));

    await reportCollectedInvoices(NOW);

    expect(rows[0].einvoicePaymentReportAttempts).toBe(PAYMENT_REPORT_MAX_ATTEMPTS);
    expect(rows[0].einvoicePaymentReportNextAt).toBeNull();
    expect(rows[0].einvoicePaymentReportError).toBe(
      `Statut « Encaissée » non transmis après ${PAYMENT_REPORT_MAX_ATTEMPTS} essais (dernière erreur 500 : erreur)`,
    );
  });

  it("A112 : le lot est réparti entre les sociétés", async () => {
    rows = [...Array.from({ length: 300 }, (_, i) => row(i + 1, "soc-1")), row(999, "soc-2")];
    updateFlowStatus.mockResolvedValue(undefined);

    const res = await reportCollectedInvoices(NOW);

    expect(res.reported).toBe(PAYMENT_REPORT_BATCH);
    expect(rows.find((r) => r.societyId === "soc-2")!.einvoicePaymentReportedAt).toEqual(NOW);
  });
});
