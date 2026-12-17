// Comptes rendus d'agence : scénarios de l'audit A573 à A576 (16/12/2026),
// inversés — le défaut ne doit plus se produire. Prisma simulé ; la
// concurrence réelle est rejouée sur PostgreSQL (voir CLAUDE.md, section
// « Comptes rendus d'agence »).
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/management-report-ai", () => ({ analyzeManagementReport: vi.fn() }));
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota: async () => null }));
vi.mock("@/lib/webhooks/business-events", () => ({ emitInvoiceEvents: vi.fn(), emitPaymentOutcome: vi.fn() }));
vi.mock("@/lib/society-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/society-storage")>()),
  downloadSocietyStorageFile: vi.fn(),
}));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { analyzeManagementReport } from "@/lib/management-report-ai";
import { downloadSocietyStorageFile } from "@/lib/society-storage";
import {
  completeManagementReport,
  confirmManagementReport,
  deleteManagementReport,
  uploadAndAnalyzeReport,
} from "./management-report";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const LEASE_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const REPORT_ID = "clh3x2z4k0002qh8g7z1y2v3v";
const TENANT_ID = "clh3x2z4k0010qh8g7z1y2v3t";
const LOT_ID = "clh3x2z4k0020qh8g7z1y2v3t";

/* eslint-disable @typescript-eslint/no-explicit-any */

function makeLease(overrides: Record<string, unknown> = {}) {
  return {
    id: LEASE_ID,
    societyId: SOCIETY_ID,
    isThirdPartyManaged: true,
    tenantId: TENANT_ID,
    lotId: LOT_ID,
    currentRentHT: 1200,
    managementFeeValue: 10,
    managementFeeType: "POURCENTAGE",
    vatRate: 0,
    tenant: { id: TENANT_ID, firstName: "Jean", lastName: "Dupont", companyName: null },
    lot: { id: LOT_ID, number: "A101", building: { id: "b", name: "Résidence Soleil", addressLine1: "1 rue", city: "Paris" } },
    tenantHistories: [],
    amendments: [],
    ...overrides,
  };
}

function makeReport(overrides: Record<string, unknown> = {}) {
  return {
    id: REPORT_ID,
    societyId: SOCIETY_ID,
    leaseId: LEASE_ID,
    periodStart: new Date("2025-01-01"),
    periodEnd: new Date("2025-01-31"),
    grossRent: 1200,
    chargesAmount: null,
    feeAmountHT: 120,
    feeAmountTTC: 144,
    netTransfer: 1056,
    isReconciled: false,
    reconciledPaymentId: null,
    reconciledAt: null,
    aiAnalyzed: false,
    aiRawResponse: null,
    notes: null,
    lease: makeLease(),
    ...overrides,
  };
}

const db = prismaMock;
const confirm = () => confirmManagementReport(SOCIETY_ID, REPORT_ID);
let report: any;
let counter: number;

beforeEach(() => {
  mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
  counter = 0;
  report = makeReport();
  db.managementReport.findFirst.mockImplementation((async () => (report ? { ...report } : null)) as any);
  db.managementReport.update.mockImplementation((async ({ data }: any) => Object.assign(report, data)) as any);
  // Mise à jour conditionnelle : seule une ligne qui remplit encore le filtre est modifiée.
  db.managementReport.updateMany.mockImplementation((async ({ where, data }: any) => {
    if (!report || (where.isReconciled === false && report.isReconciled)) return { count: 0 };
    Object.assign(report, data);
    return { count: 1 };
  }) as any);
  db.managementReport.deleteMany.mockImplementation((async ({ where }: any) => {
    if (!report || (where.isReconciled === false && report.isReconciled)) return { count: 0 };
    report = null;
    return { count: 1 };
  }) as any);
  db.$queryRaw.mockImplementation((async (query: any) => {
    const sql = String(query?.sql ?? query?.strings?.join("?") ?? query);
    if (sql.includes("InvoiceNumberSequence")) return [{ lastValue: ++counter, invoicePrefix: "FAC" }];
    return [{ id: "verrou" }];
  }) as any);
  db.invoice.create.mockImplementation((async ({ data }: any) => ({ id: "i" + counter, ...data })) as any);
  db.payment.create.mockImplementation((async ({ data }: any) => ({ id: "p" + counter, ...data })) as any);
  // Transactions exécutées l'une après l'autre (comme deux transactions qui se
  // succèdent sur le même verrou de ligne) ; une transaction qui échoue est
  // annulée (le compte rendu reprend son état d'avant).
  let chain: Promise<unknown> = Promise.resolve();
  db.$transaction.mockImplementation(((fn: any) => {
    const next = chain.then(async () => {
      const snapshot = report ? { ...report } : report;
      try {
        return await fn(db);
      } catch (error) {
        report = snapshot;
        throw error;
      }
    });
    chain = next.catch(() => undefined);
    return next;
  }) as any);
});

describe("A573 — deux confirmations simultanées", () => {
  it("n'émet qu'une facture et un règlement, la seconde confirmation est refusée", async () => {
    let release!: () => void;
    let reads = 0;
    const gate = new Promise<void>((r) => (release = r));
    db.managementReport.findFirst.mockImplementation((async () => {
      const row = { ...report };
      if (++reads === 2) release();
      if (reads <= 2) await gate;
      return row;
    }) as any);

    const results = await Promise.all([confirm(), confirm()]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)?.error).toMatch(/déjà rapproché/);
    expect(db.invoice.create).toHaveBeenCalledTimes(1);
    expect(db.payment.create).toHaveBeenCalledTimes(1);
    expect(report.reconciledPaymentId).toBe("p1");
  });

  it("réserve le compte rendu avant la numérotation", async () => {
    const order: string[] = [];
    db.managementReport.updateMany.mockImplementation((async ({ where, data }: any) => {
      order.push(where.isReconciled === false ? "réservation" : "autre");
      Object.assign(report, data);
      return { count: 1 };
    }) as any);
    db.$queryRaw.mockImplementation((async (query: any) => {
      const sql = String(query?.sql ?? query?.strings?.join("?") ?? query);
      if (sql.includes("InvoiceNumberSequence")) {
        order.push("numérotation");
        return [{ lastValue: 1, invoicePrefix: "FAC" }];
      }
      order.push("verrou bail");
      return [{ id: LEASE_ID }];
    }) as any);
    expect((await confirm()).success).toBe(true);
    expect(order).toEqual(["verrou bail", "réservation", "numérotation"]);
  });
});

describe("A574 — titulaire et lot de la période", () => {
  it("adresse la facture de janvier au titulaire de janvier et au lot de janvier", async () => {
    report.lease = makeLease({
      tenantId: "successeur",
      lotId: "lot2",
      lot: { id: "lot2", number: "B202" },
      tenantHistories: [
        { tenantId: TENANT_ID, startDate: new Date("2024-01-01"), endDate: new Date("2025-03-01") },
        { tenantId: "successeur", startDate: new Date("2025-03-01"), endDate: null },
      ],
      amendments: [
        { effectiveDate: new Date("2025-03-01"), createdAt: new Date("2025-02-20"), otherChanges: { newPrimaryLot: "lot2", previousPrimaryLot: LOT_ID } },
      ],
    });
    db.lot.findFirst.mockResolvedValue({ id: LOT_ID, number: "A101" } as never);

    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    const data: any = db.invoice.create.mock.calls[0][0].data;
    expect(data.tenantId).toBe(TENANT_ID);
    expect(data.lines.create[0].label).toContain("A101");
    expect(data.lines.create[0].label).not.toContain("B202");
  });

  it("refuse une période partagée entre deux titulaires (ventilation à faire)", async () => {
    report.periodStart = new Date("2025-02-01");
    report.periodEnd = new Date("2025-03-31");
    report.lease = makeLease({
      tenantHistories: [
        { tenantId: "ancien", startDate: new Date("2024-01-01"), endDate: new Date("2025-03-01") },
        { tenantId: TENANT_ID, startDate: new Date("2025-03-01"), endDate: null },
      ],
    });
    const result = await confirm();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/plusieurs titulaires/);
    expect(db.invoice.create).not.toHaveBeenCalled();
    expect(report.isReconciled).toBe(false);
  });
});

describe("Relecture R17", () => {
  it("un compte rendu supprimé entre la lecture et la réservation reçoit « n'existe plus »", async () => {
    let reads = 0;
    db.managementReport.findFirst.mockImplementation((async () => {
      const row = report ? { ...report } : null;
      if (++reads === 1) report = null; // supprimé juste après la lecture préalable
      return row;
    }) as any);
    const result = await confirm();
    expect(result.success).toBe(false);
    expect(result.error).toBe("Ce compte rendu n'existe plus");
    expect(db.invoice.create).not.toHaveBeenCalled();
  });

  it("détecte un aller-retour du lot principal A → B → A dans la période", async () => {
    report.lease = makeLease({
      amendments: [
        { effectiveDate: new Date("2025-01-10"), createdAt: new Date("2025-01-05"), otherChanges: { newPrimaryLot: "lotB", previousPrimaryLot: LOT_ID } },
        { effectiveDate: new Date("2025-01-20"), createdAt: new Date("2025-01-15"), otherChanges: { newPrimaryLot: LOT_ID, previousPrimaryLot: "lotB" } },
      ],
    });
    const result = await confirm();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/lot principal du bail a changé/);
    expect(db.invoice.create).not.toHaveBeenCalled();
  });
});

describe("A575 — extraction incomplète", () => {
  async function upload(ai: Record<string, unknown>) {
    db.lease.findFirst.mockResolvedValue(makeLease() as never);
    vi.mocked(downloadSocietyStorageFile).mockResolvedValue({ buffer: Buffer.from("test"), contentType: null });
    vi.mocked(analyzeManagementReport).mockResolvedValue({
      periodStart: "2025-01-01", periodEnd: "2025-01-31", grossRent: 1200, chargesAmount: null,
      feeAmountHT: 120, feeAmountTTC: 144, netTransfer: 1056, agencyName: null, alerts: [], confidence: 0.9,
      ...ai,
    } as never);
    db.managementReport.create.mockImplementation((async ({ data }: any) => {
      report = { ...makeReport(), ...data, id: REPORT_ID, lease: makeLease() };
      return report;
    }) as any);
    return uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, "", `documents/${SOCIETY_ID}/crg/test.pdf`);
  }

  it("signale les champs absents et refuse la confirmation tant qu'ils ne sont pas saisis", async () => {
    const r = await upload({ periodStart: null, periodEnd: null, netTransfer: null, confidence: 0.1 });
    expect(r.success, r.error).toBe(true);
    expect(r.data?.missingFields).toEqual(["periodStart", "periodEnd", "netTransfer"]);

    const c = await confirm();
    expect(c.success).toBe(false);
    expect(c.error).toMatch(/Début de période/);
    expect(c.error).toMatch(/Virement net/);
    expect(db.invoice.create).not.toHaveBeenCalled();
    expect(db.payment.create).not.toHaveBeenCalled();
    expect(report.isReconciled).toBe(false);
  });

  it("une date illisible est traitée comme inconnue, sans erreur", async () => {
    const r = await upload({ periodStart: "janvier 2025" });
    expect(r.success, r.error).toBe(true);
    expect(r.data?.missingFields).toEqual(["periodStart"]);
  });

  it("après saisie des champs manquants, la confirmation crée la facture et le règlement saisis", async () => {
    await upload({ periodStart: null, periodEnd: null, netTransfer: null, confidence: 0.1 });
    db.managementReport.findFirst.mockImplementation((async () => (report ? { ...report } : null)) as any);
    const done = await completeManagementReport(SOCIETY_ID, REPORT_ID, {
      periodStart: "2025-01-01", periodEnd: "2025-01-31", netTransfer: 1056,
    });
    expect(done.success, done.error).toBe(true);
    expect(done.data?.missingFields).toEqual([]);

    const c = await confirm();
    expect(c.success, c.error).toBe(true);
    const inv: any = db.invoice.create.mock.calls[0][0].data;
    expect(inv.periodStart).toEqual(new Date("2025-01-01"));
    expect(db.payment.create.mock.calls[0][0].data.amount).toBe(1056);
  });

  it("un virement nul n'est jamais enregistré comme règlement d'une facture payée", async () => {
    report.netTransfer = 0;
    const c = await confirm();
    expect(c.success).toBe(false);
    expect(c.error).toMatch(/virement net est nul/i);
    expect(db.payment.create).not.toHaveBeenCalled();
  });

  it("la saisie est refusée sur un compte rendu déjà rapproché", async () => {
    report.isReconciled = true;
    const done = await completeManagementReport(SOCIETY_ID, REPORT_ID, { netTransfer: 10 });
    expect(done.success).toBe(false);
    expect(done.error).toMatch(/déjà rapproché/);
  });
});

describe("A576 — suppression concurrente d'une confirmation", () => {
  it("la suppression lancée avant la confirmation échoue si le compte rendu a été rapproché entre-temps", async () => {
    let resume!: () => void;
    const gate = new Promise<void>((r) => (resume = r));
    let reads = 0;
    db.managementReport.findFirst.mockImplementation((async () => {
      const row = report ? { ...report } : null;
      // La suppression lit d'abord, puis attend que la confirmation se termine.
      if (++reads === 1) await gate;
      return row;
    }) as any);

    const del = deleteManagementReport(SOCIETY_ID, REPORT_ID);
    const confirmed = await confirm();
    resume();
    const result = await del;

    expect(confirmed.success, confirmed.error).toBe(true);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/déjà rapproché/);
    expect(report).not.toBeNull();
    expect(db.managementReport.deleteMany).toHaveBeenCalledWith({
      where: { id: REPORT_ID, societyId: SOCIETY_ID, isReconciled: false },
    });
    expect(db.managementReport.delete).not.toHaveBeenCalled();
  });
});
