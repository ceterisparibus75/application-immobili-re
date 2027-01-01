import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/pdf-evidence-db", () => ({
  withPdfWriter: async (_society: string, id: string, run: (tx: typeof prismaMock) => Promise<unknown>) =>
    run({
      document: prismaMock.document,
      auditLog: { findMany: async () => [], create: prismaMock.auditLog.create },
      invoice: { updateMany: prismaMock.invoice.updateMany, findFirst: async () => ({ id }) },
      $queryRaw: async ([sql]: TemplateStringsArray) =>
        sql.includes("AS confirmed") ? [{ confirmed: true }] :
        sql.includes("AS visible") ? [{ visible: true }] : [],
      $executeRaw: async () => 1,
    } as unknown as typeof prismaMock),
}));

const sendReceiptEmailMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const renderToBufferMock = vi.hoisted(() => vi.fn().mockResolvedValue(Buffer.from("pdf-buffer")));
const getAllEmailCopyBccMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const supabaseStorageMock = vi.hoisted(() => ({
  upload: vi.fn().mockResolvedValue({ error: null }),
  download: vi.fn().mockResolvedValue({ data: null }),
}));

// Les scénarios aval utilisent une facture déjà vérifiée. Le contrôle réel est testé sur base jetable.
vi.mock("@/lib/invoice-clearance", () => ({
  HOLD: "Envoi suspendu",
  emissionClearance:vi.fn(async()=>({version:"fixture",mode:"professional",required:true})),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({
  sendInvoiceEmail: vi.fn().mockResolvedValue({ success: true }),
  sendReceiptEmail: sendReceiptEmailMock,
}));
vi.mock("@react-pdf/renderer", () => ({ renderToBuffer: renderToBufferMock }));
vi.mock("@/lib/invoice-pdf", () => ({ InvoicePdf: () => null }));
vi.mock("@/lib/email-copy", () => ({ getAllEmailCopyBcc: getAllEmailCopyBccMock }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: vi.fn(() => supabaseStorageMock) } })),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));
const stripeConnectMocks = vi.hoisted(() => ({ expireInvoiceCheckout: vi.fn() }));
vi.mock("@/lib/stripe-connect", () => stripeConnectMocks);

import { sendInvoiceEmail } from "@/lib/email";
vi.mock("@/lib/encryption", () => ({
  decrypt: vi.fn().mockReturnValue("decrypted-value"),
  encrypt: vi.fn().mockReturnValue("encrypted-value"),
}));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import {
  recordPayment,
  sendInvoiceToTenant,
  validateInvoice,
  duplicateInvoiceAsDraft,
  validateBatchInvoices,
  cancelInvoice,
  markAsLitigious,
  markAsIrrecoverable,
  generateQuittanceForPaidInvoice,
  generateMissingQuittances,
} from "./invoice-lifecycle";
import { generateAndSendQuittance } from "@/lib/quittance";
import { createAuditLog } from "@/lib/audit";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const INVOICE_ID = "clh3x2z4k0001qh8g7z1y2v3t";

function makeFullQuittance(id: string) {
  return {
    id,
    societyId: SOCIETY_ID, fileUrl: null,
    invoiceNumber: "QIT-2025-001",
    invoiceType: "QUITTANCE",
    issueDate: new Date("2025-01-31"),
    dueDate: new Date("2025-01-31"),
    periodStart: new Date("2025-01-01"),
    periodEnd: new Date("2025-01-31"),
    totalHT: 800,
    totalVAT: 0,
    totalTTC: 800,
    tenantId: "tenant-1",
    leaseId: "lease-1",
    society: {
      name: "SCI Test", addressLine1: "1 rue de Paris", postalCode: "75001", city: "Paris",
      country: "France", phone: null, siret: null, vatNumber: null, legalForm: null,
      shareCapital: null, bankName: null, vatRegime: null, legalMentions: null,
      signatoryName: null, email: null, ibanEncrypted: null, bicEncrypted: null, logoUrl: null,
    },
    tenant: {
      entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont",
      companyName: null, billingEmail: null, email: "jean@example.com",
      personalAddress: "2 rue de Lyon, 75002 Paris", companyAddress: null,
    },
    lease: { lot: { number: "A1", building: { name: "Immeuble A", addressLine1: "1 rue de Paris" } } },
    lines: [{ label: "Loyer", totalHT: 800, vatRate: 0, totalTTC: 800 }],
    payments: [{ paidAt: new Date("2025-01-10"), method: "virement", amount: 800 }],
  };
}

function makeInvoice(overrides = {}) {
  return {
    id: INVOICE_ID,
    societyId: SOCIETY_ID,
    invoiceNumber: "FAC-2025-001",
    invoiceType: "APPEL_LOYER",
    status: "VALIDEE",
    totalHT: 800,
    totalVAT: 0,
    totalTTC: 800,
    periodStart: new Date("2025-01-01"),
    periodEnd: new Date("2025-01-31"),
    issueDate: new Date("2025-01-01"),
    dueDate: new Date("2025-01-05"),
    tenantId: "tenant-1",
    leaseId: "lease-1",
    lease: { societyId:SOCIETY_ID,tenantId:"tenant-1",paymentFrequency:"MENSUEL",startDate:new Date("2023-01-01"),currentRentHT:800,tenantHistories:[],chargeProvisions:[] },
    payments: [],
    lines: [],
    creditNotes: [],
    tenant: {
      email: "jean@example.com",
      billingEmail: null,
      firstName: "Jean",
      lastName: "Dupont",
      entityType: "PERSONNE_PHYSIQUE",
      companyName: null,
    },
    society: { name: "SCI Test" },
    ...overrides,
  };
}

const validPaymentInput = {
  invoiceId: INVOICE_ID,
  amount: 800,
  paidAt: "2025-01-10",
};

// ── recordPayment ──────────────────────────────────────────────

describe("recordPayment", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await recordPayment(SOCIETY_ID, validPaymentInput);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si validation Zod échoue (invoiceId invalide)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await recordPayment(SOCIETY_ID, { ...validPaymentInput, invoiceId: "not-a-cuid" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si facture introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await recordPayment(SOCIETY_ID, validPaymentInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("refuse un paiement sur une quittance (15/12/2026 : il s'enregistre sur l'appel de loyer)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "PAYE", invoiceType: "QUITTANCE", payments: [] }) as never);

    const result = await recordPayment(SOCIETY_ID, validPaymentInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/appel de loyer/);
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si la facture est en brouillon", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "BROUILLON", payments: [] }) as never);

    const result = await recordPayment(SOCIETY_ID, validPaymentInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/brouillon/);
  });

  it("enregistre un paiement partiel et passe en PARTIELLEMENT_PAYE", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ totalTTC: 800, payments: [] }) as never);
    prismaMock.payment.create.mockResolvedValue({ id: "payment-1" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await recordPayment(SOCIETY_ID, { ...validPaymentInput, amount: 400 });
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "PARTIELLEMENT_PAYE" } })
    );
  });

  it("enregistre un paiement complet et passe en PAYE", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ totalTTC: 800, payments: [] }) as never);
    prismaMock.payment.create.mockResolvedValue({ id: "payment-1" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await recordPayment(SOCIETY_ID, validPaymentInput);
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "PAYE" } })
    );
    expect(result.data?.id).toBe("payment-1");
  });

  it("prend en compte les paiements existants pour le calcul du total", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(
      makeInvoice({ totalTTC: 800, payments: [{ amount: 600 }] }) as never
    );
    prismaMock.payment.create.mockResolvedValue({ id: "payment-2" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    // Paiement de 200 → total = 800, donc PAYE
    const result = await recordPayment(SOCIETY_ID, { ...validPaymentInput, amount: 200 });
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "PAYE" } })
    );
  });

  it("retourne une erreur si rôle insuffisant pour recordPayment (ligne 95)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await recordPayment(SOCIETY_ID, validPaymentInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans recordPayment (lignes 96-97)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const result = await recordPayment(SOCIETY_ID, validPaymentInput);
    expect(result).toEqual({ success: false, error: "Erreur lors de l'enregistrement du paiement" });
  });

  it("tenantId null — revalidatePath locataire non appelé (B8 arm1 L82)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(
      makeInvoice({ tenantId: null, totalTTC: 800, payments: [], invoiceType: "CHARGES" }) as never
    );
    prismaMock.payment.create.mockResolvedValue({ id: "payment-no-tenant" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await recordPayment(SOCIETY_ID, validPaymentInput);
    expect(result.success).toBe(true);
  });

  it("facture en gestion de tiers soldée par le net saisi à la main : règlement agence de la part gardée et écriture 622 / 411", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const thirdParty = makeInvoice({ totalTTC: 1200, isThirdPartyManaged: true, expectedNetAmount: 1056, payments: [] });
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(thirdParty as never) // lecture sous verrou du règlement
      .mockResolvedValueOnce({ ...thirdParty, payments: [{ amount: 1056, collectedByAgency: false, reference: null }], creditNotes: [] } as never);
    prismaMock.payment.create.mockImplementation((async ({ data }: { data: { collectedByAgency?: boolean } }) =>
      ({ id: data.collectedByAgency ? "payment-agence" : "payment-net" })) as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.payment.findFirst.mockImplementation((async ({ where }: { where: { id: string } }) =>
      where.id === "payment-agence"
        ? {
            amount: 144,
            paidAt: new Date("2025-01-10"),
            invoice: {
              invoiceNumber: "FAC-2025-001",
              managementFeeTTC: 144,
              managementFeeVAT: 0,
              tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
            },
          }
        : null) as never);
    prismaMock.accountingAccount.findFirst.mockImplementation((async ({ where }: { where: { code: { startsWith: string } } }) =>
      ({ id: `acc-${where.code.startsWith}`, code: where.code.startsWith.padEnd(6, "0"), label: "Compte" })) as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy-2025", isClosed: false } as never);
    prismaMock.fiscalYear.count.mockResolvedValue(1 as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-part" } as never);

    const result = await recordPayment(SOCIETY_ID, { ...validPaymentInput, amount: 1056 });

    expect(result.success, result.error).toBe(true);
    const created = prismaMock.payment.create.mock.calls.map((c) => (c[0] as { data: Record<string, unknown> }).data);
    expect(created.map((p) => [p.amount, p.collectedByAgency ?? false])).toEqual([[1056, false], [144, true]]);
    const share = prismaMock.journalEntry.create.mock.calls
      .map((c) => (c[0] as { data: { reference?: string; lines: { create: Array<{ accountId: string; debit: number; credit: number }> } } }).data)
      .find((d) => d.reference === "payment:payment-agence");
    expect(share?.lines.create.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      ["acc-622", 144, 0],
      ["acc-411", 0, 144],
    ]);
  });
});

// ── sendInvoiceToTenant ────────────────────────────────────────

describe("sendInvoiceToTenant", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si facture introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si le locataire n'a pas d'email", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(
      makeInvoice({ tenant: { email: null, billingEmail: null, firstName: "Jean", lastName: "Dupont", entityType: "PERSONNE_PHYSIQUE", companyName: null } }) as never
    );

    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/email/);
  });

  it("envoie la facture avec succès", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ lines: [] }) as never);

    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
  });

  it("utilise le nom de société pour un locataire PERSONNE_MORALE avec billingEmail", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      lines: [],
      periodStart: null,
      tenant: {
        email: "contact@sci.fr",
        billingEmail: "billing@sci.fr",
        firstName: null,
        lastName: null,
        entityType: "PERSONNE_MORALE",
        companyName: "SCI Dupont",
      },
    }) as never);

    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
  });

  it("retourne une erreur si l'email échoue (ligne 409)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ lines: [] }) as never);
    vi.mocked(sendInvoiceEmail).mockResolvedValueOnce({ success: false, error: "SMTP error" });

    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si rôle insuffisant pour sendInvoiceToTenant (lignes 422-423)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans sendInvoiceToTenant (lignes 424-426)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("mappe les lignes de facture dans l'email (ligne 406)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      lines: [{ label: "Loyer mars 2025", totalTTC: 800 }],
    }) as never);

    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
  });

  it("PERSONNE_MORALE companyName null → tenantName '—' (B55 arm1 L391)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      tenant: { email: "contact@sci.fr", billingEmail: null, firstName: null, lastName: null, entityType: "PERSONNE_MORALE", companyName: null },
    }) as never);
    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
  });

  it("PERSONNE_PHYSIQUE firstName/lastName null → tenantName '—' (B56/B57/B58 L392)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      tenant: { email: "jean@example.com", billingEmail: null, firstName: null, lastName: null, entityType: "PERSONNE_PHYSIQUE", companyName: null },
    }) as never);
    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
  });

  it("society.name null → societyName '' (B60 arm1 L405)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ society: { name: null } }) as never);
    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
  });

  it("result.error absent → 'Erreur d'envoi' par défaut (B62 arm1 L409)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ lines: [] }) as never);
    vi.mocked(sendInvoiceEmail).mockResolvedValueOnce({ success: false } as never);
    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBe("Erreur d'envoi");
  });

  it("exception non-Error → String(error) (B65 arm1 L424)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockRejectedValue("raw string error" as never);
    const result = await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBe("raw string error");
  });
});

// ── validateInvoice ────────────────────────────────────────────

describe("validateInvoice", () => {
  it("refuse un avoir d’indexation non rattaché à sa facture", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({invoiceType:"AVOIR",status:"BROUILLON",totalTTC:-13.04,
      creditNoteForId:null,lines:[{label:"Indexation T3 2026"}]}) as never);
    expect((await validateInvoice(SOCIETY_ID,INVOICE_ID)).error).toContain("Rattachez");
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("refuse la validation et l’envoi d’un ancien montant", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const stale=makeInvoice({lines:[{label:"Loyer",totalHT:800}],lease:{...makeInvoice().lease,currentRentHT:790,
      rentRevisions:[{effectiveDate:new Date("2025-01-01"),previousRentHT:800,newRentHT:790}]}});
    prismaMock.invoice.findFirst.mockResolvedValue({...stale,status:"BROUILLON",invoiceNumber:null} as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock)=>Promise<unknown>)=>fn(prismaMock));
    expect((await validateInvoice(SOCIETY_ID,INVOICE_ID)).error).toContain("790.00");
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
    prismaMock.invoice.findFirst.mockResolvedValue(stale as never);
    expect((await sendInvoiceToTenant(SOCIETY_ID,INVOICE_ID)).error).toContain("790.00");
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si la facture n'est pas en brouillon", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null); // status != BROUILLON

    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable|validée/);
  });

  it("valide la facture avec succès et lui attribue un numéro", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "BROUILLON", invoiceNumber: null }) as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([
      { lastValue: 1, invoicePrefix: "FAC" },
    ] as never);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-je" } as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);

    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    // Transition conditionnée au statut BROUILLON (le perdant d'une validation simultanée n'écrit rien).
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: INVOICE_ID, societyId: SOCIETY_ID, status: "BROUILLON" },
      data: expect.objectContaining({ status: "VALIDEE", invoiceNumber: `FAC-${new Date().getFullYear()}-0001` }),
    });
  });

  it("refuse de valider un appel de loyer si un appel émis existe pour le même bail et la même période", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "BROUILLON", invoiceNumber: null }) as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "other", invoiceNumber: "FAC-2025-0003", status: "ENVOYEE", totalTTC: 800, leaseId: "lease-1", periodStart: new Date("2025-01-01"), periodEnd: new Date("2025-01-31"), creditNotes: [] },
    ] as never);

    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("FAC-2025-0003");
    const where = (prismaMock.invoice.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ societyId: SOCIETY_ID, leaseId: "lease-1", invoiceType: "APPEL_LOYER", status: { notIn: ["BROUILLON", "ANNULEE"] } });
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("lettre l'avoir validé sur sa facture d'origine : facture et avoir soldés", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    // Écriture comptable déjà présente : elle ne consomme pas les mocks invoice.findFirst.
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-je" } as never);
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID, invoiceNumber: null, invoiceType: "AVOIR", totalTTC: -800, creditNoteForId: "orig-1" } as never)
      // 1er chargement de l'origine : contrôle du surplus avant validation ; 2e : lettrage.
      .mockResolvedValueOnce({ id: "orig-1", status: "EN_RETARD", totalTTC: 800, payments: [], creditNotes: [] } as never)
      .mockResolvedValueOnce({ id: "orig-1", status: "EN_RETARD", totalTTC: 800, payments: [] } as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 3, invoicePrefix: "FAC" }] as never);
    prismaMock.invoice.update.mockResolvedValue({ invoiceNumber: "FAV-2026-0003" } as never);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.findFirst.mock.calls.at(-1)?.[0]?.select?.creditNotes).toMatchObject({
      where: { id: { not: INVOICE_ID } },
    });
    expect(prismaMock.invoice.update).toHaveBeenCalledWith({ where: { id: "orig-1" }, data: { status: "PAYE" } });
    expect(prismaMock.invoice.update).toHaveBeenCalledWith({ where: { id: INVOICE_ID }, data: { status: "PAYE" } });
  });

  it("avoir supérieur au reste dû (facture réglée en partie) : facture soldée, avoir laissé validé", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    // Écriture comptable déjà présente : elle ne consomme pas les mocks invoice.findFirst.
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-je" } as never);
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID, invoiceNumber: null, invoiceType: "AVOIR", totalTTC: -800, creditNoteForId: "orig-1" } as never)
      .mockResolvedValueOnce({ id: "orig-1", status: "PARTIELLEMENT_PAYE", totalTTC: 800, payments: [{ amount: 300 }], creditNotes: [] } as never)
      .mockResolvedValueOnce({ id: "orig-1", status: "PARTIELLEMENT_PAYE", totalTTC: 800, payments: [{ amount: 300 }] } as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 4, invoicePrefix: "FAC" }] as never);
    prismaMock.invoice.update.mockResolvedValue({ invoiceNumber: "FAV-2026-0004" } as never);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);

    // Surplus de 300 € : validé seulement après confirmation explicite.
    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID, { confirmerSurplusAvoir: true });
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith({ where: { id: "orig-1" }, data: { status: "PAYE" } });
    expect(prismaMock.invoice.update).not.toHaveBeenCalledWith({ where: { id: INVOICE_ID }, data: { status: "PAYE" } });
  });

  it("ne lettre rien quand la facture d'origine est déjà payée", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    // Écriture comptable déjà présente : elle ne consomme pas les mocks invoice.findFirst.
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-je" } as never);
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID, invoiceNumber: null, invoiceType: "AVOIR", totalTTC: -800, creditNoteForId: "orig-1" } as never)
      .mockResolvedValueOnce({ id: "orig-1", status: "PAYE", totalTTC: 800, payments: [{ amount: 800 }], creditNotes: [] } as never)
      .mockResolvedValueOnce({ id: "orig-1", status: "PAYE", totalTTC: 800, payments: [{ amount: 800 }] } as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 5, invoicePrefix: "FAC" }] as never);
    prismaMock.invoice.update.mockResolvedValue({ invoiceNumber: "FAV-2026-0005" } as never);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID, { confirmerSurplusAvoir: true });
    expect(result.success).toBe(true);
    // Seule la transition (updateMany) écrit : aucun lettrage.
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("garde-fou : refuse de valider un avoir de montant positif", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValueOnce({ id: INVOICE_ID, invoiceNumber: null, invoiceType: "AVOIR", totalTTC: 13.04, creditNoteForId: null } as never);
    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/montant négatif/);
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("garde-fou : avoir supérieur au reste dû sans confirmation → refus avec avertissement chiffré", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID, invoiceNumber: null, invoiceType: "AVOIR", totalTTC: -800, creditNoteForId: "orig-1" } as never)
      .mockResolvedValueOnce({ invoiceNumber: "FAC-2026-0009", status: "PARTIELLEMENT_PAYE", totalTTC: 800, payments: [{ amount: 300 }], creditNotes: [] } as never);
    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.surplusAvoir).toMatchObject({ resteDu: 500, credit: 800, surplus: 300 });
    expect(result.error).toMatch(/FAC-2026-0009/);
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("le contrôle du surplus charge l'origine dans la même société et exclut l'avoir examiné", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID, invoiceNumber: null, invoiceType: "AVOIR", totalTTC: -800, creditNoteForId: "orig-1" } as never)
      .mockResolvedValueOnce({ invoiceNumber: "F", status: "PAYE", totalTTC: 800, payments: [{ amount: 800 }], creditNotes: [] } as never);
    await validateInvoice(SOCIETY_ID, INVOICE_ID);
    const args = prismaMock.invoice.findFirst.mock.calls[1]![0] as { where: Record<string, unknown>; select: { creditNotes: { where: Record<string, unknown> } } };
    expect(args.where).toEqual({ id: "orig-1", societyId: SOCIETY_ID });
    expect(args.select.creditNotes.where.id).toEqual({ not: INVOICE_ID });
  });

  it("retourne une erreur si rôle insuffisant pour validateInvoice (lignes 463-464)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans validateInvoice (lignes 465-466)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de la validation" });
  });
});

// ── duplicateInvoiceAsDraft ───────────────────────────────────

describe("duplicateInvoiceAsDraft", () => {
  it("retourne une erreur si la facture source est introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await duplicateInvoiceAsDraft(SOCIETY_ID, INVOICE_ID);

    expect(result).toEqual({ success: false, error: "Facture introuvable" });
  });

  it("duplique une facture en brouillon sans numéro ni paiements", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      buildingId: "building-1",
      note: "Note interne",
      isThirdPartyManaged: true,
      managementFeeHT: 10,
      managementFeeVAT: 2,
      managementFeeTTC: 12,
      expectedNetAmount: 788,
      lines: [
        {
          label: "Loyer",
          quantity: 1,
          unitPrice: 800,
          vatRate: 0,
          totalHT: 800,
          totalVAT: 0,
          totalTTC: 800,
          accountingAccountCode: "706000",
        },
      ],
    }) as never);
    prismaMock.invoice.create.mockResolvedValue({ id: "draft-1", tenantId: "tenant-1" } as never);

    const result = await duplicateInvoiceAsDraft(SOCIETY_ID, INVOICE_ID);

    expect(result).toEqual({ success: true, data: { id: "draft-1" } });
    expect(prismaMock.invoice.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: "BROUILLON",
        tenantId: "tenant-1",
        leaseId: "lease-1",
        buildingId: "building-1",
        note: "Note interne",
        lines: {
          create: [
            expect.objectContaining({
              label: "Loyer",
              totalTTC: 800,
              accountingAccountCode: "706000",
            }),
          ],
        },
      }),
      select: { id: true, tenantId: true },
    }));
  });
});

// ── validateBatchInvoices ──────────────────────────────────────

describe("validateBatchInvoices", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await validateBatchInvoices(SOCIETY_ID, [INVOICE_ID]);
    expect(result.success).toBe(false);
  });

  it("valide en masse avec succès et attribue un numéro à chaque facture", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "id1", invoiceNumber: null },
      { id: "id2", invoiceNumber: null },
      { id: "id3", invoiceNumber: null },
    ] as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([
      { lastValue: 1, invoicePrefix: "FAC" },
    ] as never);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await validateBatchInvoices(SOCIETY_ID, ["id1", "id2", "id3"]);
    expect(result.success).toBe(true);
    expect(result.data?.validated).toBe(3);
  });

  it("écarte un second appel de loyer du même bail et de la même période (lot ou base)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const appel = (id: string) => ({
      id, invoiceNumber: null, invoiceType: "APPEL_LOYER", totalTTC: 800, creditNoteForId: null,
      leaseId: "lease-1", periodStart: new Date("2025-02-01"), periodEnd: new Date("2025-02-28"),
    });
    prismaMock.invoice.findMany
      .mockResolvedValueOnce([appel("d1"), appel("d2"), { ...appel("d3"), periodStart: new Date("2025-03-01"), periodEnd: new Date("2025-03-31") }] as never)
      // d1 : rien en base
      .mockResolvedValueOnce([] as never)
      // d3 : appel émis neutralisé par un avoir total → ne bloque pas
      .mockResolvedValueOnce([{ id: "old", invoiceNumber: "FAC-9", status: "PAYE", totalTTC: 800, leaseId: "lease-1", periodStart: new Date("2025-03-01"), periodEnd: new Date("2025-03-31"), creditNotes: [{ totalTTC: -800, status: "PAYE", invoiceType: "AVOIR" }] }] as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 1, invoicePrefix: "FAC" }] as never);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await validateBatchInvoices(SOCIETY_ID, ["d1", "d2", "d3"]);
    expect(result.success).toBe(true);
    expect(result.data?.validated).toBe(2);
    expect(result.data?.ecartes).toEqual([{ id: "d2", motif: expect.stringContaining("même période") }]);
  });

  it("retourne une erreur si rôle insuffisant pour validateBatchInvoices (lignes 497-498)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await validateBatchInvoices(SOCIETY_ID, [INVOICE_ID]);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans validateBatchInvoices (lignes 499-500)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findMany.mockRejectedValue(new Error("DB connection lost"));
    const result = await validateBatchInvoices(SOCIETY_ID, [INVOICE_ID]);
    expect(result).toEqual({ success: false, error: "Erreur lors de la validation en masse" });
  });
});

// ── cancelInvoice ──────────────────────────────────────────────

describe("cancelInvoice", () => {
  // L'ecriture de contre-passation de l'avoir (point 5) utilise
  // createCustomerInvoiceJournalEntry : on la fait early-return en
  // simulant une ecriture existante, pour isoler les tests du flux
  // d'annulation du flux comptable automatique (teste separement).
  beforeEach(() => {
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-je" } as never);
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await cancelInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si facture introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await cancelInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si la facture est déjà annulée", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "ANNULEE", creditNotes: [] }) as never);

    const result = await cancelInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/déjà annulée/);
  });

  it.each(["VALIDEE", "ENVOYEE", "EN_RETARD", "PARTIELLEMENT_PAYE", "PAYE"])(
    "refuse d'annuler une facture %s : seul un avoir la neutralise",
    async (status) => {
      mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
      prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status, creditNotes: [] }) as never);

      const result = await cancelInvoice(SOCIETY_ID, INVOICE_ID);
      expect(result).toEqual({
        success: false,
        error: "Une facture validée ne peut pas être annulée : émettez un avoir",
      });
      expect(prismaMock.invoice.update).not.toHaveBeenCalled();
      expect(prismaMock.invoice.create).not.toHaveBeenCalled();
    }
  );

  it("annule un brouillon sans créer d'avoir", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "BROUILLON", creditNotes: [], lines: [] }) as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await cancelInvoice(SOCIETY_ID, INVOICE_ID, "Erreur de saisie");
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "ANNULEE" }) })
    );
  });

  it("revue A299 — expire le lien de paiement Stripe mémorisé à l'annulation", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      status: "BROUILLON", creditNotes: [], lines: [],
      stripeCheckoutSessionId: "cs_brouillon", society: { stripeConnectId: "acct_bailleur" },
    }) as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);
    stripeConnectMocks.expireInvoiceCheckout.mockResolvedValue(undefined);

    const result = await cancelInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(stripeConnectMocks.expireInvoiceCheckout).toHaveBeenCalledWith("acct_bailleur", "cs_brouillon");
  });

  it("revue A299 — une erreur Stripe à l'expiration n'empêche pas l'annulation", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
      status: "BROUILLON", creditNotes: [], lines: [],
      stripeCheckoutSessionId: "cs_brouillon", society: { stripeConnectId: "acct_bailleur" },
    }) as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);
    stripeConnectMocks.expireInvoiceCheckout.mockRejectedValue(new Error("Stripe indisponible"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await cancelInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "ANNULEE" }) })
    );
    errors.mockRestore();
  });

  it("retourne une erreur si rôle insuffisant pour cancelInvoice", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await cancelInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans cancelInvoice", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const result = await cancelInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de l'annulation" });
  });

});

// ── markAsLitigious ────────────────────────────────────────────

describe("markAsLitigious", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await markAsLitigious(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si facture introuvable ou statut incompatible", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await markAsLitigious(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable|incompatible/);
  });

  it("marque la facture en litigieux avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "EN_RETARD" }) as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await markAsLitigious(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "LITIGIEUX" } })
    );
  });

  it("retourne une erreur si rôle insuffisant pour markAsLitigious", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await markAsLitigious(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans markAsLitigious", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const result = await markAsLitigious(SOCIETY_ID, INVOICE_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors du passage en litigieux" });
  });
});

// ── markAsIrrecoverable ────────────────────────────────────────

describe("markAsIrrecoverable", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await markAsIrrecoverable(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si facture introuvable ou statut incompatible", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await markAsIrrecoverable(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable|incompatible/);
  });

  it("marque la facture comme irrécouvrable avec succès", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status: "LITIGIEUX" }) as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await markAsIrrecoverable(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "IRRECOUVRABLE" } })
    );
  });

  it("retourne une erreur si rôle insuffisant pour markAsIrrecoverable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await markAsIrrecoverable(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans markAsIrrecoverable", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const result = await markAsIrrecoverable(SOCIETY_ID, INVOICE_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors du passage en irrécouvrable" });
  });
});

// ── generateAndSendQuittance ───────────────────────────────────

// Appel de loyer soldé : seule source valide d'une quittance.
function makePaidInvoice(overrides = {}) {
  return makeInvoice({
    status: "PAYE",
    payments: [{ amount: 800, paidAt: new Date("2025-01-10") }],
    ...overrides,
  });
}

// Exécuter la recherche sous verrou et l’attribution du numéro dans la
// même transaction que le code réel, même si le PDF est simulé.
function mockReceiptTransaction() {
  sendReceiptEmailMock.mockClear();
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
  prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 2, invoicePrefix: "QIT" }] as never);
}

describe("generateAndSendQuittance", () => {
  beforeEach(mockReceiptTransaction);
  // L'ecriture comptable automatique de la quittance (point 6) utilise
  // createCustomerInvoiceJournalEntry, qui commence par chercher une
  // ecriture existante par reference. On la fait renvoyer un id non-null
  // pour qu'elle early-return sans consommer les mocks invoice.findFirst
  // dedies au flux PDF arriere-plan.
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://storage.invalid";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture";
    prismaMock.invoice.updateMany.mockResolvedValue({count:1});
    sendReceiptEmailMock.mockClear().mockResolvedValue({success:true});
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-je" } as never);
  });

  it("retourne une erreur si la facture source est introuvable", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si ce n'est pas un appel de loyer", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(makePaidInvoice({ invoiceType: "AVOIR" }) as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/loyer/);
  });

  it.each([
    ["VALIDEE", [{ amount: 800, paidAt: new Date("2025-01-10") }]],
    ["PARTIELLEMENT_PAYE", [{ amount: 400, paidAt: new Date("2025-01-10") }]],
    ["PAYE", []],
  ])("refuse un appel de loyer non soldé (statut %s)", async (status, payments) => {
    prismaMock.invoice.findFirst.mockResolvedValueOnce(makeInvoice({ status, payments }) as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result).toEqual({
      success: false,
      error: "La quittance ne peut être émise que pour un loyer entièrement payé",
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("retourne la quittance existante si elle existe déjà", async () => {
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice() as never)
      .mockResolvedValueOnce({ id: "quittance-existante" } as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);
    expect(result.data?.quittanceId).toBe("quittance-existante");
    expect(prismaMock.$queryRaw).toHaveBeenCalledOnce();
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
    expect(sendReceiptEmailMock).not.toHaveBeenCalled();
  });

  it("génère une nouvelle quittance avec succès — PAYE dès la création, sans paiement propre (15/12/2026)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0002qh8g7z1y2v3t";
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice() as never)
      .mockResolvedValueOnce(null as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);
    expect(result.data?.quittanceId).toBe(QUITTANCE_ID);
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("exécute le callback $transaction pour créer une quittance (lignes 137-138, 154)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0003qh8g7z1y2v3t";
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({
        lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }],
      }) as never)
      .mockResolvedValueOnce(null as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([
      { lastValue: 5, invoicePrefix: "FAC" },
    ] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);
    expect(result.data?.quittanceId).toBe(QUITTANCE_ID);
    expect(prismaMock.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ invoiceType: "QUITTANCE", status: "PAYE" }) })
    );
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur générique si la BDD échoue dans generateAndSendQuittance (lignes 193-194)", async () => {
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice() as never)
      .mockRejectedValueOnce(new Error("DB connection lost"));

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result).toEqual({ success: false, error: "Erreur lors de la génération de la quittance" });
  });

  it("exécute generateQuittancePdfAndSend en arrière-plan — email envoyé (lignes 208-358)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0005qh8g7z1y2v3u";
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({
        lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }],
      }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(makeFullQuittance(QUITTANCE_ID) as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([
      { lastValue: 2, invoicePrefix: "QIT" },
    ] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({ id: "payment-1" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);

    await vi.waitFor(() => expect(sendReceiptEmailMock).toHaveBeenCalled(), { timeout: 5000 });
  });

  it.each([
    ["l'utilisateur à l'origine du paiement", "clh3x2z4k0009qh8g7z1y2v3z", "clh3x2z4k0009qh8g7z1y2v3z"],
    ["aucun utilisateur (jamais « system », clé étrangère vers User)", undefined, undefined],
  ])("journalise l'envoi automatique de la quittance avec %s", async (_label, actor, expectedUserId) => {
    const QUITTANCE_ID = "clh3x2z4k0008qh8g7z1y2v3y";
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({
        lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }],
      }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(makeFullQuittance(QUITTANCE_ID) as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 2, invoicePrefix: "QIT" }] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({ id: "payment-1" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date(), actor);
    expect(result.success).toBe(true);

    await vi.waitFor(
      () =>
        expect(vi.mocked(createAuditLog)).toHaveBeenCalledWith(
          expect.objectContaining({ action: "SEND_EMAIL", entityId: QUITTANCE_ID, userId: expectedUserId }),
        ),
      { timeout: 5000 },
    );
    for (const [params] of vi.mocked(createAuditLog).mock.calls) {
      expect(params.userId).not.toBe("system");
    }
  });

  it("tente le téléchargement du logo si logoUrl et supabase configurés (lignes 244-257)", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    try {
      const QUITTANCE_ID = "clh3x2z4k0007qh8g7z1y2v3w";
      const quittanceWithLogo = {
        ...makeFullQuittance(QUITTANCE_ID),
        society: { ...makeFullQuittance(QUITTANCE_ID).society, logoUrl: "logos/society-1/logo.png" },
      };
      prismaMock.invoice.findFirst
        .mockResolvedValueOnce(makePaidInvoice({
          lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }],
        }) as never)
        .mockResolvedValueOnce(null as never)
        .mockResolvedValueOnce(quittanceWithLogo as never);
      prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
      prismaMock.$queryRaw.mockResolvedValue([
        { lastValue: 2, invoicePrefix: "QIT" },
      ] as never);
      prismaMock.invoice.create.mockResolvedValue({ id: QUITTANCE_ID } as never);
      prismaMock.payment.create.mockResolvedValue({ id: "payment-1" } as never);
      prismaMock.invoice.update.mockResolvedValue({} as never);
      prismaMock.document.create.mockResolvedValue({} as never);

      const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
      expect(result.success).toBe(true);

      // sendReceiptEmail is called after the logo block — if it was called, logo code was reached
      await vi.waitFor(() => expect(sendReceiptEmailMock).toHaveBeenCalled(), { timeout: 5000 });
    } finally {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  it("upload PDF dans Supabase si configuré (lignes 328-356)", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    try {
      const QUITTANCE_ID = "clh3x2z4k0006qh8g7z1y2v3v";
      prismaMock.invoice.findFirst
        .mockResolvedValueOnce(makePaidInvoice({
          lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }],
        }) as never)
        .mockResolvedValueOnce(null as never)
        .mockResolvedValueOnce(makeFullQuittance(QUITTANCE_ID) as never);
      prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
      prismaMock.$queryRaw.mockResolvedValue([
        { lastValue: 2, invoicePrefix: "QIT" },
      ] as never);
      prismaMock.invoice.create.mockResolvedValue({ id: QUITTANCE_ID } as never);
      prismaMock.payment.create.mockResolvedValue({ id: "payment-1" } as never);
      prismaMock.invoice.update.mockResolvedValue({} as never);
      prismaMock.document.create.mockResolvedValue({} as never);

      const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
      expect(result.success).toBe(true);

      await vi.waitFor(() => expect(supabaseStorageMock.upload).toHaveBeenCalled(), { timeout: 5000 });
      expect(prismaMock.document.create).toHaveBeenCalled();
      expect(prismaMock.invoice.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: QUITTANCE_ID, societyId: SOCIETY_ID },
          data: expect.objectContaining({ sentAt: expect.any(Date) }),
        })
      );
    } finally {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  it("convertit le logo en base64 si download retourne un blob (lignes 253-257)", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    try {
      const QUITTANCE_ID = "clh3x2z4k0009qh8g7z1y2v3y";
      const fakeBlob = { arrayBuffer: vi.fn().mockResolvedValue(Buffer.from("fake-png-data").buffer) };
      supabaseStorageMock.download.mockResolvedValueOnce({ data: fakeBlob });

      const quittanceWithLogo = {
        ...makeFullQuittance(QUITTANCE_ID),
        society: { ...makeFullQuittance(QUITTANCE_ID).society, logoUrl: "logos/society-1/logo.png" },
      };
      prismaMock.invoice.findFirst
        .mockResolvedValueOnce(makePaidInvoice({
          lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }],
        }) as never)
        .mockResolvedValueOnce(null as never)
        .mockResolvedValueOnce(quittanceWithLogo as never);
      prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
      prismaMock.$queryRaw.mockResolvedValue([
        { lastValue: 2, invoicePrefix: "QIT" },
      ] as never);
      prismaMock.invoice.create.mockResolvedValue({ id: QUITTANCE_ID } as never);
      prismaMock.payment.create.mockResolvedValue({ id: "payment-1" } as never);
      prismaMock.invoice.update.mockResolvedValue({} as never);
      prismaMock.document.create.mockResolvedValue({} as never);

      const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
      expect(result.success).toBe(true);
      await vi.waitFor(() => expect(renderToBufferMock).toHaveBeenCalled(), { timeout: 5000 });
    } finally {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  it("ignore un ancien logo sans société et génère la quittance", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    try {
      const QUITTANCE_ID = "clh3x2z4k000aqh8g7z1y2v3z";
      const httpLogoUrl =
        "https://supabase.example.com/storage/v1/object/public/documents/logos/logo.jpeg";
      const fakeBlob = { arrayBuffer: vi.fn().mockResolvedValue(Buffer.from("jpeg-data").buffer) };
      supabaseStorageMock.download.mockResolvedValueOnce({ data: fakeBlob });

      const quittanceWithLogo = {
        ...makeFullQuittance(QUITTANCE_ID),
        society: { ...makeFullQuittance(QUITTANCE_ID).society, logoUrl: httpLogoUrl },
      };
      prismaMock.invoice.findFirst
        .mockResolvedValueOnce(makePaidInvoice({
          lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }],
        }) as never)
        .mockResolvedValueOnce(null as never)
        .mockResolvedValueOnce(quittanceWithLogo as never);
      prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
      prismaMock.$queryRaw.mockResolvedValue([
        { lastValue: 2, invoicePrefix: "QIT" },
      ] as never);
      prismaMock.invoice.create.mockResolvedValue({ id: QUITTANCE_ID } as never);
      prismaMock.payment.create.mockResolvedValue({ id: "payment-1" } as never);
      prismaMock.invoice.update.mockResolvedValue({} as never);
      prismaMock.document.create.mockResolvedValue({} as never);

      const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
      expect(result.success).toBe(true);
      await vi.waitFor(() => expect(renderToBufferMock).toHaveBeenCalled(), { timeout: 5000 });
      expect(supabaseStorageMock.download).not.toHaveBeenCalled();
    } finally {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  it("signale les échecs de traitement de la quittance", async () => {
    const QUITTANCE_ID = "clh3x2z4k0006qh8g7z1y2v3t";
    const spyError = vi.spyOn(console, "error").mockImplementation(() => {});

    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({
        lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }],
      }) as never)
      .mockResolvedValueOnce(null as never)
      .mockRejectedValueOnce(new Error("DB failure inside generateQuittancePdfAndSend"));

    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
    prismaMock.$queryRaw.mockResolvedValue([
      { lastValue: 2, invoicePrefix: "QIT" },
    ] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(false);

    await vi.waitFor(
      () => expect(spyError).toHaveBeenCalledWith(
        "[generateAndSendQuittance]",
        expect.any(Error)
      ),
      { timeout: 3000 }
    );

    spyError.mockRestore();
  });

  it("paidInvoice.tenantId null → ligne 187 FALSE, revalidatePath locataire non appelé (B16 arm1)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0011qh8g7z1y2v3b";
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ tenantId: null }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(null as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);
    expect(result.data?.quittanceId).toBe(QUITTANCE_ID);

    expect(prismaMock.invoice.findFirst.mock.calls).toHaveLength(3);
    expect(sendReceiptEmailMock).not.toHaveBeenCalled();
  });

  it("quittance sans paiement propre : PDF et courriel reprennent le règlement de l'appel de loyer", async () => {
    const QUITTANCE_ID = "clh3x2z4k0020qh8g7z1y2v3k";
    const sansPaiement = { ...makeFullQuittance(QUITTANCE_ID), payments: [] };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(sansPaiement as never)
      // Appel de loyer constaté (même locataire, même période).
      .mockResolvedValueOnce({ payments: [{ paidAt: new Date("2025-01-12T10:00:00Z"), method: "virement", amount: 800 }] } as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);
    await vi.waitFor(() => expect(sendReceiptEmailMock).toHaveBeenCalled(), { timeout: 5000 });
    expect(sendReceiptEmailMock).toHaveBeenCalledWith(expect.objectContaining({ paidAt: "12/01/2025" }));
    const rentCallQuery = prismaMock.invoice.findFirst.mock.calls[3]![0] as { where: Record<string, unknown> };
    expect(rentCallQuery.where).toMatchObject({ societyId: SOCIETY_ID, tenantId: "tenant-1", invoiceType: "APPEL_LOYER" });
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("archive même sans adresse et évite tout envoi", async () => {
    const QUITTANCE_ID = "clh3x2z4k0012qh8g7z1y2v3c";
    const noEmailQuittance = {
      ...makeFullQuittance(QUITTANCE_ID),
      tenant: { ...makeFullQuittance(QUITTANCE_ID).tenant, email: null, billingEmail: null },
    };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(noEmailQuittance as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);

    expect(prismaMock.document.create).toHaveBeenCalled();
    expect(sendReceiptEmailMock).not.toHaveBeenCalled();
  });

  it("ibanEncrypted/bicEncrypted non null → décryptage IBAN et BIC (B20/B21 arm0)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0013qh8g7z1y2v3d";
    const quittanceWithBank = {
      ...makeFullQuittance(QUITTANCE_ID),
      society: { ...makeFullQuittance(QUITTANCE_ID).society, ibanEncrypted: "enc-iban", bicEncrypted: "enc-bic" },
    };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(quittanceWithBank as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const callsBefore = sendReceiptEmailMock.mock.calls.length;
    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);

    await vi.waitFor(
      () => expect(sendReceiptEmailMock.mock.calls.length).toBeGreaterThan(callsBefore),
      { timeout: 5000 }
    );
  });

  it("tenant PERSONNE_MORALE dans generateQuittancePdfAndSend → tenantName depuis companyName (B32 arm0 L263)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0014qh8g7z1y2v3e";
    const moralQuittance = {
      ...makeFullQuittance(QUITTANCE_ID),
      tenant: {
        entityType: "PERSONNE_MORALE", companyName: "SCI Exemple",
        firstName: null, lastName: null,
        billingEmail: null, email: "contact@sci.fr",
        personalAddress: null, companyAddress: "10 rue Rivoli, 75001 Paris",
      },
    };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(moralQuittance as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const callsBefore = sendReceiptEmailMock.mock.calls.length;
    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);

    await vi.waitFor(
      () => expect(sendReceiptEmailMock.mock.calls.length).toBeGreaterThan(callsBefore),
      { timeout: 5000 }
    );
    const lastCall = sendReceiptEmailMock.mock.calls[sendReceiptEmailMock.mock.calls.length - 1][0];
    expect(lastCall.tenantName).toBe("SCI Exemple");
  });

  it("PERSONNE_MORALE companyName null → tenantName '—' dans background (B33 arm1 L264)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0015qh8g7z1y2v3f";
    const moralNullQuittance = {
      ...makeFullQuittance(QUITTANCE_ID),
      tenant: {
        entityType: "PERSONNE_MORALE", companyName: null,
        firstName: null, lastName: null,
        billingEmail: null, email: "contact@sci.fr",
        personalAddress: null, companyAddress: null,
      },
    };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(moralNullQuittance as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const callsBefore = sendReceiptEmailMock.mock.calls.length;
    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);

    await vi.waitFor(
      () => expect(sendReceiptEmailMock.mock.calls.length).toBeGreaterThan(callsBefore),
      { timeout: 5000 }
    );
    const lastCall = sendReceiptEmailMock.mock.calls[sendReceiptEmailMock.mock.calls.length - 1][0];
    expect(lastCall.tenantName).toBe("—");
  });

  it("PERSONNE_PHYSIQUE firstName/lastName null → tenantName '—' dans background (B34/B35/B36 arm1 L265)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0016qh8g7z1y2v3g";
    const physNullQuittance = {
      ...makeFullQuittance(QUITTANCE_ID),
      tenant: {
        entityType: "PERSONNE_PHYSIQUE", companyName: null,
        firstName: null, lastName: null,
        billingEmail: null, email: "jean@example.com",
        personalAddress: null, companyAddress: null,
      },
    };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(physNullQuittance as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const callsBefore = sendReceiptEmailMock.mock.calls.length;
    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);

    await vi.waitFor(
      () => expect(sendReceiptEmailMock.mock.calls.length).toBeGreaterThan(callsBefore),
      { timeout: 5000 }
    );
    const lastCall = sendReceiptEmailMock.mock.calls[sendReceiptEmailMock.mock.calls.length - 1][0];
    expect(lastCall.tenantName).toBe("—");
  });

  it("periodStart/periodEnd null + payments vide + leaseId null dans background (B38/B39/B47 arm1)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0017qh8g7z1y2v3h";
    const sparseQuittance = {
      ...makeFullQuittance(QUITTANCE_ID),
      periodStart: null,
      periodEnd: null,
      leaseId: null,
      lease: null,
      payments: [],
    };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(sparseQuittance as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const callsBefore = sendReceiptEmailMock.mock.calls.length;
    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);

    await vi.waitFor(
      () => expect(sendReceiptEmailMock.mock.calls.length).toBeGreaterThan(callsBefore),
      { timeout: 5000 }
    );
  });

  it("society null dans background → B40 arm1 L282 + societyName '' B48 arm1 L323", async () => {
    const QUITTANCE_ID = "clh3x2z4k0018qh8g7z1y2v3i";
    const noSocQuittance = { ...makeFullQuittance(QUITTANCE_ID), society: null };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(noSocQuittance as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const callsBefore = sendReceiptEmailMock.mock.calls.length;
    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);

    await vi.waitFor(
      () => expect(sendReceiptEmailMock.mock.calls.length).toBeGreaterThan(callsBefore),
      { timeout: 5000 }
    );
    const lastCall = sendReceiptEmailMock.mock.calls[sendReceiptEmailMock.mock.calls.length - 1][0];
    expect(lastCall.societyName).toBe("");
  });

  it("payment.method null dans background → B44 arm1 L297 (p.method ?? null right branch)", async () => {
    const QUITTANCE_ID = "clh3x2z4k0019qh8g7z1y2v3j";
    const quittanceNullMethod = {
      ...makeFullQuittance(QUITTANCE_ID),
      payments: [{ paidAt: new Date("2025-01-10"), method: null, amount: 800 }],
    };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(quittanceNullMethod as never);
    prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const callsBefore = sendReceiptEmailMock.mock.calls.length;
    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
    expect(result.success).toBe(true);

    await vi.waitFor(
      () => expect(sendReceiptEmailMock.mock.calls.length).toBeGreaterThan(callsBefore),
      { timeout: 5000 }
    );
  });

  it("URL http sans correspondance regex → storagePath vide → pas de download (B28 arm1, B29 arm1)", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    try {
      const QUITTANCE_ID = "clh3x2z4k001aqh8g7z1y2v30";
      const httpLogoNoMatch = "https://other.domain.com/logo.png";
      const quittanceHttpLogo = {
        ...makeFullQuittance(QUITTANCE_ID),
        society: { ...makeFullQuittance(QUITTANCE_ID).society, logoUrl: httpLogoNoMatch },
      };
      prismaMock.invoice.findFirst
        .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
        .mockResolvedValueOnce(null as never)
        .mockResolvedValueOnce(quittanceHttpLogo as never);
      prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
      prismaMock.payment.create.mockResolvedValue({} as never);
      prismaMock.invoice.update.mockResolvedValue({} as never);
      prismaMock.document.create.mockResolvedValue({} as never);

      const callsBefore = sendReceiptEmailMock.mock.calls.length;
      const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
      expect(result.success).toBe(true);
      await vi.waitFor(
        () => expect(sendReceiptEmailMock.mock.calls.length).toBeGreaterThan(callsBefore),
        { timeout: 5000 }
      );
      expect(supabaseStorageMock.download).not.toHaveBeenCalledWith("");
    } finally {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  it("logo PNG local avec blob → mime image/png (B27 arm1, B30 arm0, B31 arm0)", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    try {
      const QUITTANCE_ID = "clh3x2z4k001bqh8g7z1y2v31";
      const fakePngBlob = { arrayBuffer: vi.fn().mockResolvedValue(Buffer.from("png-data").buffer) };
      supabaseStorageMock.download.mockResolvedValueOnce({ data: fakePngBlob });

      const quittancePngLogo = {
        ...makeFullQuittance(QUITTANCE_ID),
        society: { ...makeFullQuittance(QUITTANCE_ID).society, logoUrl: "logos/logo.png" },
      };
      prismaMock.invoice.findFirst
        .mockResolvedValueOnce(makePaidInvoice({ lines: [] }) as never)
        .mockResolvedValueOnce(null as never)
        .mockResolvedValueOnce(quittancePngLogo as never);
      prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
      prismaMock.payment.create.mockResolvedValue({} as never);
      prismaMock.invoice.update.mockResolvedValue({} as never);
      prismaMock.document.create.mockResolvedValue({} as never);

      const callsBefore = renderToBufferMock.mock.calls.length;
      const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
      expect(result.success).toBe(true);
      await vi.waitFor(
        () => expect(renderToBufferMock.mock.calls.length).toBeGreaterThan(callsBefore),
        { timeout: 5000 }
      );
    } finally {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  it("quittance sans leaseId → spread vide dans document.create (B50 arm1 L346)", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    try {
      const QUITTANCE_ID = "clh3x2z4k001cqh8g7z1y2v32";
      const quittanceNoLease = {
        ...makeFullQuittance(QUITTANCE_ID),
        leaseId: null,
        lease: null,
      };
      prismaMock.invoice.findFirst
        .mockResolvedValueOnce(makePaidInvoice({ lines: [], leaseId: null, lease: null }) as never)
        .mockResolvedValueOnce(null as never)
        .mockResolvedValueOnce(quittanceNoLease as never);
      prismaMock.invoice.create.mockResolvedValueOnce({ id: QUITTANCE_ID } as never);
      prismaMock.payment.create.mockResolvedValue({} as never);
      prismaMock.invoice.update.mockResolvedValue({} as never);
      prismaMock.document.create.mockResolvedValue({} as never);

      const docCreateCallsBefore = prismaMock.document.create.mock.calls.length;
      const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date());
      expect(result.success).toBe(true);

      await vi.waitFor(
        () => expect(prismaMock.document.create.mock.calls.length).toBeGreaterThan(docCreateCallsBefore),
        { timeout: 5000 }
      );
      const lastCall = prismaMock.document.create.mock.calls.at(-1)?.[0];
      expect(lastCall?.data).not.toHaveProperty("leaseId");
    } finally {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });
});

// ── Rattrapage des quittances manquantes ───────────────────────

describe("generateQuittanceForPaidInvoice", () => {
  beforeEach(mockReceiptTransaction);
  it("refuse un utilisateur non authentifié", async () => {
    mockUnauthenticated();
    const result = await generateQuittanceForPaidInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("refuse un appel de loyer non soldé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValueOnce({
      id: INVOICE_ID, invoiceType: "APPEL_LOYER", status: "PARTIELLEMENT_PAYE", payments: [],
    } as never);
    const result = await generateQuittanceForPaidInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/entièrement payé/);
  });

  it("refuse une facture qui n'est pas un appel de loyer", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValueOnce({
      id: INVOICE_ID, invoiceType: "REFACTURATION", status: "PAYE", payments: [],
    } as never);
    const result = await generateQuittanceForPaidInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/appels de loyer/);
  });

  it("génère la quittance d'un appel de loyer payé (idempotent si elle existe)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({
        id: INVOICE_ID, invoiceType: "APPEL_LOYER", status: "PAYE",
        payments: [{ paidAt: new Date("2026-08-05") }, { paidAt: new Date("2026-08-20") }],
      } as never)
      .mockResolvedValueOnce(makePaidInvoice() as never)
      .mockResolvedValueOnce({ id: "quittance-existante" } as never);
    const result = await generateQuittanceForPaidInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(result.data?.quittanceId).toBe("quittance-existante");
    expect(prismaMock.$queryRaw).toHaveBeenCalledOnce();
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
    expect(sendReceiptEmailMock).not.toHaveBeenCalled();
  });
});

describe("Loyer encaissé par l'agence de gestion : aucune quittance", () => {
  it("émission à la main refusée, avec l'explication affichée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValueOnce({
      id: INVOICE_ID, invoiceType: "APPEL_LOYER", status: "PAYE",
      payments: [
        { paidAt: new Date("2026-08-05"), collectedByAgency: false },
        { paidAt: new Date("2026-08-05"), collectedByAgency: true },
      ],
    } as never);
    const result = await generateQuittanceForPaidInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/encaissé par l'agence de gestion/);
    expect(result.error).toMatch(/l'agence, mandataire du bailleur, qui délivre la quittance/);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("generateAndSendQuittance (paiement, rapprochement) refuse aussi, sans rien créer", async () => {
    prismaMock.invoice.findFirst.mockResolvedValueOnce(makePaidInvoice({
      payments: [
        { amount: 1056, paidAt: new Date("2025-01-10"), collectedByAgency: false },
        { amount: 144, paidAt: new Date("2025-01-10"), collectedByAgency: true },
      ],
    }) as never);
    const result = await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date("2025-01-10"));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/encaissé par l'agence/);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("le rattrapage en masse écarte ces loyers dès la requête", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findMany.mockResolvedValueOnce([] as never).mockResolvedValueOnce([] as never);
    const result = await generateMissingQuittances(SOCIETY_ID);
    expect(result.data).toEqual({ generated: 0, failed: 0, remaining: 0 });
    expect(prismaMock.invoice.findMany.mock.calls[0][0]?.where).toMatchObject({
      invoiceType: "APPEL_LOYER",
      status: "PAYE",
      AND: expect.arrayContaining([{ payments: { none: { collectedByAgency: true } } }]),
    });
  });
});

describe("generateMissingQuittances", () => {
  beforeEach(mockReceiptTransaction);
  it("distingue deux baux du même locataire sur le même mois", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const period = { tenantId: "t", periodStart: new Date("2026-03-01"), periodEnd: new Date("2026-03-31") };
    prismaMock.invoice.findMany
      .mockResolvedValueOnce([{ ...period, id: "appel-B", leaseId: "B", payments: [{ paidAt: new Date() }] }] as never)
      .mockResolvedValueOnce([{ ...period, leaseId: "A" }] as never);
    prismaMock.invoice.findFirst.mockResolvedValueOnce({ ...makePaidInvoice(), ...period, leaseId: "B" } as never)
      .mockResolvedValueOnce({ id: "recu-B" } as never);
    const result = await generateMissingQuittances(SOCIETY_ID);
    expect(result.data?.generated).toBe(1);
    expect(prismaMock.invoice.findFirst.mock.calls[1][0]?.where).toMatchObject({ leaseId: "B", invoiceType: "QUITTANCE" });
  });

  it("ne traite que les appels de loyer payés sans quittance pour la période", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const aug = { start: new Date("2026-08-01"), end: new Date("2026-08-31") };
    const sep = { start: new Date("2026-09-01"), end: new Date("2026-09-30") };
    prismaMock.invoice.findMany
      .mockResolvedValueOnce([
        { id: "inv-aug", tenantId: "tenant-1", periodStart: aug.start, periodEnd: aug.end, payments: [{ paidAt: new Date("2026-08-20") }] },
        { id: "inv-sep", tenantId: "tenant-1", periodStart: sep.start, periodEnd: sep.end, payments: [{ paidAt: new Date("2026-09-10") }] },
      ] as never)
      .mockResolvedValueOnce([
        { tenantId: "tenant-1", periodStart: sep.start, periodEnd: sep.end },
      ] as never);
    // generateAndSendQuittance(inv-aug) : facture source puis quittance déjà créée entre-temps
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce(makePaidInvoice({ id: "inv-aug" }) as never)
      .mockResolvedValueOnce({ id: "q-aug" } as never);

    const result = await generateMissingQuittances(SOCIETY_ID);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ generated: 1, failed: 0, remaining: 0 });
    expect(prismaMock.invoice.findFirst).toHaveBeenCalledTimes(2);
  });

  it("refuse un utilisateur non authentifié", async () => {
    mockUnauthenticated();
    const result = await generateMissingQuittances(SOCIETY_ID);
    expect(result.success).toBe(false);
  });
});

it("solde la facture après un avoir de 200 € et un paiement de 800 €", async () => {
  mockAuthSession("COMPTABLE", SOCIETY_ID);
  prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({
    totalTTC: 1000, status: "PARTIELLEMENT_PAYE",
    creditNotes: [{ invoiceType: "AVOIR", status: "PAYE", totalTTC: -200 }],
  }) as never);
  prismaMock.payment.create.mockResolvedValue({ id: "p" } as never);
  prismaMock.invoice.update.mockResolvedValue({} as never);
  expect((await recordPayment(SOCIETY_ID, validPaymentInput)).success).toBe(true);
  expect(prismaMock.invoice.update.mock.calls.at(-1)?.[0].data.status).toBe("PAYE");
});

it("deux avoirs de 300 et 500 € soldent une facture de 800 €", async () => {
  mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
  prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-je" } as never);
  const original = {
    id: "orig-1", status: "PARTIELLEMENT_PAYE", totalTTC: 800, payments: [],
    creditNotes: [{ invoiceType: "AVOIR", totalTTC: -300, status: "PAYE" }],
  };
  prismaMock.invoice.findFirst
    .mockResolvedValueOnce({
      id: INVOICE_ID, invoiceNumber: null, invoiceType: "AVOIR", totalTTC: -500, creditNoteForId: "orig-1",
    } as never)
    .mockResolvedValueOnce(original as never)
    .mockResolvedValueOnce(original as never);
  prismaMock.$transaction.mockImplementation(async (fn) => fn(prismaMock));
  prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 3, invoicePrefix: "FAC" }] as never);
  prismaMock.invoice.update.mockResolvedValue({ invoiceNumber: "FAV-2026-0003" } as never);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);
  const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
  expect(result.success).toBe(true);
  expect(prismaMock.invoice.update).toHaveBeenCalledWith({ where: { id: "orig-1" }, data: { status: "PAYE" } });
  expect(prismaMock.invoice.update).toHaveBeenCalledWith({ where: { id: INVOICE_ID }, data: { status: "PAYE" } });
});

it("refuse un paiement depuis la file si un règlement a modifié le reste dû", async () => {
  mockAuthSession("COMPTABLE", SOCIETY_ID);
  prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ payments: [{ amount: 100 }] }) as never);
  const result = await recordPayment(SOCIETY_ID, { ...validPaymentInput, amount: 500 }, 80000);
  expect(result.error).toContain("reste dû actualisé");
  expect(prismaMock.payment.create).not.toHaveBeenCalled();
});

describe("Contrôles de reprise et demandes concurrentes", () => {
  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockReceiptTransaction();
  });

  it.each(["PAYE", "PARTIELLEMENT_PAYE"])("refuse le paiement sur une ancienne fiche %s", async status => {
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ status, payments: [{ amount: 100 }] }) as never);
    const result = await recordPayment(SOCIETY_ID, { ...validPaymentInput, amount: 10 }, undefined, 80000);
    expect(result.error).toMatch(/solde a changé/);
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("accepte un petit paiement sur une fiche actualisée", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ payments: [{ amount: 100 }] }) as never);
    prismaMock.payment.create.mockResolvedValue({ id: "p" } as never);
    const result = await recordPayment(SOCIETY_ID, { ...validPaymentInput, amount: 10 }, undefined, 70000);
    expect(result.success).toBe(true);
    expect(prismaMock.payment.create).toHaveBeenCalledOnce();
  });

  it("bloque une nouvelle demande si la distribution reste incertaine", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(makeInvoice({ lines: [] }) as never);
    prismaMock.emailDeliveryProof.findFirst.mockResolvedValue({ id: "preuve" } as never);
    expect((await sendInvoiceToTenant(SOCIETY_ID, INVOICE_ID)).error).toMatch(/reste à confirmer/);
    expect(prismaMock.emailDeliveryProof.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ societyId: SOCIETY_ID, invoiceId: INVOICE_ID,
        status: { in: ["SENDING", "DELIVERY_DELAYED"] } }),
    }));
  });

  it("deux soldes du même avoir, une seule réservation simulée et un seul audit", async () => {
    vi.mocked(createAuditLog).mockClear();
    const { settleAvoir } = await import("./invoice-lifecycle");
    const updatedAt = new Date();
    prismaMock.invoice.findFirst.mockResolvedValue({ id: INVOICE_ID, status: "VALIDEE",
      totalTTC: -100, creditNoteForId: null, updatedAt } as never);
    prismaMock.invoice.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const results = await Promise.all([settleAvoir(SOCIETY_ID, INVOICE_ID), settleAvoir(SOCIETY_ID, INVOICE_ID)]);
    expect(results.filter(x => x.success)).toHaveLength(1);
    expect(results.some(x => x.error?.includes("déjà été soldé"))).toBe(true);
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ societyId: SOCIETY_ID, updatedAt, status: "VALIDEE" }),
    }));
    expect(createAuditLog).toHaveBeenCalledOnce();
  });

  const stale = { ...makePaidInvoice(), id: "q", fileUrl: null, sentAt: null, updatedAt: new Date(0) };
  it("signale deux reçus actifs sans inclure un autre bail ni tenter de reprise", async () => {
    prismaMock.invoice.findMany.mockResolvedValueOnce([makePaidInvoice()] as never)
      .mockResolvedValueOnce([stale, { ...stale, id: "q2" }, { ...stale, id: "q3", leaseId: "autre" }] as never);
    expect((await generateMissingQuittances(SOCIETY_ID)).data?.duplicates).toBe(1);
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.invoice.delete).not.toHaveBeenCalled();
  });

  it.each([null, { ...stale, id: "autre" }, { ...stale, updatedAt: new Date() }])(
    "ne recrée jamais le reçu si la cible disparaît ou change (%#)", async existing => {
      prismaMock.invoice.findFirst.mockResolvedValueOnce(makePaidInvoice() as never).mockResolvedValueOnce(existing as never)
        .mockResolvedValueOnce({ id: INVOICE_ID } as never);
      prismaMock.invoice.count.mockResolvedValue(1);
      expect((await generateAndSendQuittance(SOCIETY_ID, INVOICE_ID, new Date(), undefined, "q")).success).toBe(false);
      expect(prismaMock.invoice.create).not.toHaveBeenCalled();
      expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
      expect(sendReceiptEmailMock).not.toHaveBeenCalled();
    });

  it("reprend le fichier ancien avec le même numéro et sans courriel", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://storage.invalid";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture";
    prismaMock.invoice.findMany.mockResolvedValueOnce([makePaidInvoice()] as never).mockResolvedValueOnce([stale] as never);
    prismaMock.invoice.count.mockResolvedValue(1);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.invoice.findFirst.mockResolvedValueOnce(makePaidInvoice() as never).mockResolvedValueOnce(stale as never)
      .mockResolvedValueOnce({ id: INVOICE_ID } as never).mockResolvedValueOnce(makeFullQuittance("q") as never)
      .mockResolvedValueOnce(makePaidInvoice() as never).mockResolvedValueOnce({ id: "q" } as never);
    expect((await generateMissingQuittances(SOCIETY_ID)).data?.repaired).toBe(1);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
    expect(sendReceiptEmailMock).not.toHaveBeenCalled();
  });
});
