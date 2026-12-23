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
import { emitPaymentOutcome } from "@/lib/webhooks/business-events";
import {
  completeManagementReport,
  confirmManagementReport,
  deleteManagementReport,
  getManagementReportSplit,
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
/** Règlements créés : virements nets (rapprochables) et parts retenues par l'agence. */
const createdPayments = () => db.payment.create.mock.calls.map((c: any) => c[0].data);
const bankPayments = () => createdPayments().filter((p: any) => !p.collectedByAgency);
const agencyPayments = () => createdPayments().filter((p: any) => p.collectedByAgency === true);
const confirm = () => confirmManagementReport(SOCIETY_ID, REPORT_ID);
let report: any;
let counter: number;

beforeEach(() => {
  mockAuthSession("GESTIONNAIRE", SOCIETY_ID, { facturation: ["delete"] });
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
  // Exercice 2025 ouvert : facture et écritures datées du début de la période.
  db.fiscalYear.findFirst.mockResolvedValue(
    { id: "fy-2025", year: 2025, startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"), isClosed: false } as never,
  );
  // Règlement du virement « p<n> », règlement agence « pa<n> » (n = numéro de facture).
  db.payment.create.mockImplementation((async ({ data }: any) => ({ id: (data.collectedByAgency ? "pa" : "p") + counter, ...data })) as any);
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
    expect(bankPayments()).toHaveLength(1);
    expect(agencyPayments()).toHaveLength(1);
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
    db.lot.findMany.mockResolvedValue([{ id: LOT_ID, number: "A101" }] as never);

    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    const data: any = db.invoice.create.mock.calls[0][0].data;
    expect(data.tenantId).toBe(TENANT_ID);
    expect(data.lines.create[0].label).toContain("A101");
    expect(data.lines.create[0].label).not.toContain("B202");
  });

  it("période à cheval sur deux titulaires : une facture par titulaire au prorata des jours (décision du 17/12/2026)", async () => {
    // M. A jusqu'au 15/01, Mme B dès le 16/01 : 15/31 et 16/31.
    report.lease = makeLease({
      tenantId: "madameB",
      tenantHistories: [
        { tenantId: "monsieurA", startDate: new Date("2024-01-01"), endDate: new Date("2025-01-16") },
        { tenantId: "madameB", startDate: new Date("2025-01-16"), endDate: null },
      ],
    });
    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    expect(result.data?.invoiceIds).toHaveLength(2);
    expect(result.data?.paymentIds).toHaveLength(2);

    const invoices = db.invoice.create.mock.calls.map((c: any) => c[0].data);
    const payments = bankPayments();
    expect(invoices.map((x: any) => x.tenantId)).toEqual(["monsieurA", "madameB"]);
    expect(invoices[0].periodStart).toEqual(new Date("2025-01-01"));
    expect(invoices[0].periodEnd).toEqual(new Date("2025-01-15"));
    expect(invoices[1].periodStart).toEqual(new Date("2025-01-16"));
    expect(invoices[1].periodEnd).toEqual(new Date("2025-01-31"));
    expect(invoices.map((x: any) => x.totalHT)).toEqual([580.65, 619.35]);
    expect(invoices.map((x: any) => x.managementFeeTTC)).toEqual([69.68, 74.32]);
    expect(payments.map((x: any) => x.amount)).toEqual([510.97, 545.03]);
    // Sommes exactes au centime.
    const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
    expect(sum(invoices.map((x: any) => x.totalHT))).toBe(1200);
    expect(sum(invoices.map((x: any) => x.managementFeeHT))).toBe(120);
    expect(sum(invoices.map((x: any) => x.managementFeeTTC))).toBe(144);
    expect(sum(payments.map((x: any) => x.amount))).toBe(1056);
    expect(invoices[0].lines.create[0].label).toContain("15/31 jours");
    expect(report.reconciledPaymentId).toBe(result.data?.paymentIds[0]);
    // Part retenue par l'agence sur chaque facture : TTC − net.
    expect(agencyPayments().map((x: any) => x.amount)).toEqual([69.68, 74.32]);
  });

  it("net + honoraires à un centime du TTC (arrondi) : le net absorbe le centime, honoraires et TVA du relevé inchangés, rien ne reste au compte de l'agence", async () => {
    // 1 000,00 / 855,99 / 144,00 → net 856,00.
    report = makeReport({ grossRent: 1000, netTransfer: 855.99 });
    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    const inv: any = db.invoice.create.mock.calls[0][0].data;
    expect(inv.totalTTC).toBe(1000);
    expect(inv.expectedNetAmount).toBe(856);
    expect(inv.managementFeeTTC).toBe(144);
    expect(inv.managementFeeVAT).toBe(24);
    expect(bankPayments().map((x: any) => x.amount)).toEqual([856]);
    expect(agencyPayments().map((x: any) => x.amount)).toEqual([144]);
  });

  it("écart de plus d'un centime : rien n'est ajusté, l'écart reste annoncé", async () => {
    report = makeReport({ grossRent: 1000, netTransfer: 855.97 });
    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    const inv: any = db.invoice.create.mock.calls[0][0].data;
    expect(inv.expectedNetAmount).toBe(855.97);
    expect(inv.managementFeeTTC).toBe(144);
  });

  it("titulaire qui revient (A, B puis A) : trois factures, chacune avec sa période exacte", async () => {
    report.lease = makeLease({
      tenantId: "monsieurA",
      tenantHistories: [
        { tenantId: "monsieurA", startDate: new Date("2024-01-01"), endDate: new Date("2025-01-11") },
        { tenantId: "madameB", startDate: new Date("2025-01-11"), endDate: new Date("2025-01-21") },
        { tenantId: "monsieurA", startDate: new Date("2025-01-21"), endDate: null },
      ],
    });
    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    const invoices = db.invoice.create.mock.calls.map((c: any) => c[0].data);
    expect(invoices.map((x: any) => [x.tenantId, x.periodStart, x.periodEnd])).toEqual([
      ["monsieurA", new Date("2025-01-01"), new Date("2025-01-10")],
      ["madameB", new Date("2025-01-11"), new Date("2025-01-20")],
      ["monsieurA", new Date("2025-01-21"), new Date("2025-01-31")],
    ]);
    expect(invoices[0].lines.create[0].label).toContain("10/31 jours");
    expect(invoices[2].lines.create[0].label).toContain("11/31 jours");
    const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
    expect(sum(invoices.map((x: any) => x.totalHT))).toBe(1200);
    expect(sum(bankPayments().map((x: any) => x.amount))).toBe(1056);
  });
});

describe("Règlement « encaissé par l'agence »", () => {
  it("chaque facture est soldée : virement net + part retenue par l'agence = TTC", async () => {
    report.lease = makeLease({ vatRate: 20 });
    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    const inv: any = db.invoice.create.mock.calls[0][0].data;
    expect(inv.totalTTC).toBe(1440);
    expect(bankPayments().map((p: any) => [p.amount, p.method])).toEqual([[1056, "Virement agence"]]);
    expect(agencyPayments().map((p: any) => [p.amount, p.method, p.reference])).toEqual([
      [384, "Encaissé par l'agence", bankPayments()[0].reference],
    ]);
    // Le règlement agence n'est ni renvoyé comme règlement reçu, ni annoncé aux webhooks.
    expect(result.data?.paymentIds).toEqual(["p1"]);
    expect(vi.mocked(emitPaymentOutcome).mock.calls.at(-1)?.[1].paymentIds).toEqual(["p1"]);
  });
});

describe("Écritures d'un compte rendu confirmé", () => {
  /** Facture créée relue par les écritures comptables, comptes et exercice simulés. */
  function mockAccounting(
    fiscalYear: { id: string; year?: number; startDate?: Date; endDate?: Date; isClosed: boolean } | null =
      { id: "fy-2025", year: 2025, startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"), isClosed: false },
  ) {
    const order: string[] = [];
    db.invoice.findFirst.mockImplementation((async () => {
      const created: any = db.invoice.create.mock.calls.at(-1)?.[0].data;
      if (!created) return null;
      return {
        id: "i" + counter,
        invoiceNumber: created.invoiceNumber ?? "FAC-1",
        invoiceType: created.invoiceType,
        issueDate: created.issueDate,
        totalTTC: created.totalTTC,
        totalVAT: created.totalVAT,
        lease: { leaseType: "HABITATION", destination: null },
        creditNoteFor: null,
        tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
        lines: (created.lines?.create ?? []).map((l: any) => ({ label: l.label, totalHT: l.totalHT, totalVAT: l.totalVAT, accountingAccountCode: null })),
      };
    }) as any);
    db.accountingAccount.findFirst.mockImplementation((async ({ where }: any) => ({
      id: "acc-" + where.code.startsWith,
      code: where.code.startsWith.padEnd(6, "0"),
      label: "Compte",
    })) as any);
    db.fiscalYear.findFirst.mockResolvedValue(fiscalYear as never);
    db.fiscalYear.count.mockResolvedValue(1 as never);
    const queryRaw = db.$queryRaw.getMockImplementation()!;
    db.$queryRaw.mockImplementation((async (query: any) => {
      const sql = String(query?.sql ?? query?.strings?.join("?") ?? query);
      if (sql.includes("FiscalYear")) {
        order.push("exercice");
        return [{ isClosed: false }];
      }
      return queryRaw(query);
    }) as any);
    db.journalEntry.create.mockImplementation((async ({ data }: any) => {
      order.push("écriture " + data.journalType);
      return { id: "je-" + data.journalType };
    }) as any);
    return order;
  }
  const entryLines = (journalType: string) =>
    (db.journalEntry.create.mock.calls.map((c: any) => c[0].data).find((d: any) => d.journalType === journalType)?.lines.create ?? [])
      .map((l: any) => [l.accountId, l.debit, l.credit]);

  it("vente 411 / 706 / 44571, puis encaissement par l'agence 467 / 411 et honoraires 622 / 467 (« Honoraires à la fin ») ; exercice verrouillé avant chaque écriture", async () => {
    report.lease = makeLease({ vatRate: 20 });
    const order = mockAccounting();
    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    expect(entryLines("VT")).toEqual(expect.arrayContaining([
      ["acc-411", 1440, 0],
      ["acc-4457", 0, 240],
    ]));
    expect(entryLines("VT").some(([account, , credit]: any) => String(account).startsWith("acc-706") && credit === 1200)).toBe(true);
    expect(entryLines("OD")).toEqual([
      ["acc-4671", 1440, 0],
      ["acc-411", 0, 1440],
      ["acc-622", 144, 0],
      ["acc-4671", 0, 144],
    ]);
    expect(order).toEqual(["exercice", "écriture VT", "exercice", "écriture OD"]);
  });

  it("virement négatif : les honoraires passent aussi au 467 (622 au débit), aucun virement attendu", async () => {
    report = makeReport({ netTransfer: -50 });
    mockAccounting();
    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    expect(entryLines("OD")).toEqual([
      ["acc-4671", 1200, 0],
      ["acc-411", 0, 1200],
      ["acc-622", 144, 0],
      ["acc-4671", 0, 144],
    ]);
  });

  it("compte rendu de janvier 2025 confirmé le 18/12/2026 : facture du jour, numéro suivant de la série courante, période indiquée, règlements et écritures en janvier 2025", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T10:00:00Z"));
    try {
      mockAccounting();
      counter = 7; // dernière facture de la série : FAC-2026-0007
      const result = await confirm();
      expect(result.success, result.error).toBe(true);
      const today = new Date("2026-12-18T10:00:00Z");
      const start = new Date("2025-01-01");
      const inv: any = db.invoice.create.mock.calls[0][0].data;
      // Date d'émission et numéro : jour de la confirmation, série 2026 continue.
      expect([inv.issueDate, inv.dueDate]).toEqual([today, today]);
      expect(inv.invoiceNumber).toBe("FAC-2026-0008");
      // Date de l'opération : la période du compte rendu.
      expect([inv.periodStart, inv.periodEnd]).toEqual([start, new Date("2025-01-31")]);
      // Règlements (net et agence) et écritures au début de la période.
      expect(createdPayments().map((p: any) => p.paidAt)).toEqual([start, start]);
      expect(db.journalEntry.create.mock.calls.map((c: any) => c[0].data.entryDate)).toEqual([start, start]);
      // Exercice cherché à cette date, pas à celle de la facture.
      const where = (db.fiscalYear.findFirst.mock.calls[0]![0] as any).where;
      expect(where.startDate.lt.getTime()).toBeGreaterThan(start.getTime());
      expect(where.endDate.gte.getTime()).toBeLessThanOrEqual(start.getTime());
    } finally {
      vi.useRealTimers();
    }
  });

  it("aucun exercice ne couvre le début de la période : refus qui nomme l'exercice et la date, rien n'est émis", async () => {
    mockAccounting(null);
    const result = await confirm();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^Confirmation impossible : aucun exercice comptable ne couvre le 01\/01\/2025/);
    expect(result.error).toMatch(/Créez l'exercice 2025/);
    expect(report.isReconciled).toBe(false);
    expect(db.invoice.create).not.toHaveBeenCalled();
  });

  it("exercice clôturé : refus qui nomme l'exercice, ses dates et la date du compte rendu", async () => {
    mockAccounting({ id: "fy-2025", year: 2025, startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"), isClosed: true });
    const result = await confirm();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/l'exercice 2025 \(du 01\/01\/2025 au 31\/12\/2025\), qui couvre le 01\/01\/2025, début de la période du compte rendu, est clôturé/);
    expect(report.isReconciled).toBe(false);
    expect(db.invoice.create).not.toHaveBeenCalled();
    // Aucun numéro consommé : la série n'a pas été appelée.
    expect(counter).toBe(0);
  });
});

describe("Écart entre la part gardée par l'agence et ses honoraires, annoncé avant confirmation", () => {
  it("loyer HT, TVA du bail à 20 % : la part gardée (1 440 − 1 056) dépasse les honoraires de 240 €", async () => {
    report.lease = makeLease({ vatRate: 20 });
    db.tenant.findMany.mockResolvedValue([{ id: TENANT_ID, entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null }] as never);
    const result = await getManagementReportSplit(SOCIETY_ID, REPORT_ID);
    expect(result.success, result.error).toBe(true);
    expect(result.data?.feeGap).toBe(240);
  });

  it("sans TVA : part gardée égale aux honoraires, aucun avertissement", async () => {
    db.tenant.findMany.mockResolvedValue([] as never);
    const result = await getManagementReportSplit(SOCIETY_ID, REPORT_ID);
    expect(result.data?.feeGap).toBeNull();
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

  it("détecte un aller-retour du lot principal A → B → A dans la période (libellé des lots successifs)", async () => {
    report.lease = makeLease({
      amendments: [
        { effectiveDate: new Date("2025-01-10"), createdAt: new Date("2025-01-05"), otherChanges: { newPrimaryLot: "lotB", previousPrimaryLot: LOT_ID } },
        { effectiveDate: new Date("2025-01-20"), createdAt: new Date("2025-01-15"), otherChanges: { newPrimaryLot: LOT_ID, previousPrimaryLot: "lotB" } },
      ],
    });
    db.lot.findMany.mockResolvedValue([{ id: "lotB", number: "B202" }] as never);
    const result = await confirm();
    expect(result.success, result.error).toBe(true);
    const data: any = db.invoice.create.mock.calls[0][0].data;
    expect(data.lines.create[0].label).toMatch(/^Loyer A101 puis B202 puis A101 - /);
  });
});

describe("A575 — extraction incomplète", () => {
  async function upload(ai: Record<string, unknown>) {
    db.lease.findFirst.mockResolvedValue(makeLease() as never);
    vi.mocked(downloadSocietyStorageFile).mockResolvedValue({ buffer: Buffer.from("%PDF-test"), contentType: null });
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
    expect(bankPayments()[0].amount).toBe(1056);
  });

  it("virement nul : facture payée, sans virement, soldée par la part retenue par l'agence", async () => {
    report.netTransfer = 0;
    const c = await confirm();
    expect(c.success, c.error).toBe(true);
    expect(c.data?.paymentId).toBeNull();
    expect(c.data?.paymentIds).toEqual([]);
    expect(bankPayments()).toHaveLength(0);
    expect(agencyPayments().map((p: any) => p.amount)).toEqual([1200]);
    const inv: any = db.invoice.create.mock.calls[0][0].data;
    expect(inv).toMatchObject({ status: "PAYE", totalTTC: 1200, expectedNetAmount: 0 });
    expect(report.isReconciled).toBe(true);
    expect(report.reconciledPaymentId).toBeNull();
  });

  it("virement négatif : somme due à l'agence, facture payée sans virement, tout le TTC encaissé par l'agence", async () => {
    report.netTransfer = -50;
    report.feeAmountTTC = 1250;
    const c = await confirm();
    expect(c.success, c.error).toBe(true);
    expect(bankPayments()).toHaveLength(0);
    expect(agencyPayments().map((p: any) => p.amount)).toEqual([1200]);
    expect((db.invoice.create.mock.calls[0][0].data as any).expectedNetAmount).toBe(-50);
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

it("A600 — refuse un loyer négatif même si le virement est positif", async () => {
  report!.grossRent = -1200;
  const result = await confirm();
  expect(result.success).toBe(false);
  expect(result.error).toMatch(/Loyer brut/);
  expect(db.invoice.create).not.toHaveBeenCalled();
  expect(db.payment.create).not.toHaveBeenCalled();
});
