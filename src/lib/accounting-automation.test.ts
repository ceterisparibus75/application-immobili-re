import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import {
  classifyInvoiceLine,
  agencyFeeDebitLines,
  createAgencyCollectionJournalEntry,
  createAgencyShareJournalEntry,
  createCustomerInvoiceJournalEntry,
  createCustomerPaymentJournalEntry,
  ensureNatureAccount,
  InvoiceJournalEntryError,
  type InvoiceLineNature,
  rentNatureForLease,
} from "./accounting-automation";
import { NoOpenFiscalYearError } from "./accounting-period";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const INVOICE_ID = "clh3x2z4k0001qh8g7z1y2v3t";
const PAYMENT_ID = "clh3x2z4k0002qh8g7z1y2v3t";

describe("accounting automation", () => {
  it("crée une écriture de vente équilibrée pour une facture client", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_ID,
      invoiceNumber: "FAC-2026-0001",
      invoiceType: "APPEL_LOYER",
      issueDate: new Date("2026-01-01"),
      totalTTC: 1200,
      totalVAT: 200,
      tenant: {
        entityType: "PERSONNE_PHYSIQUE",
        firstName: "Jean",
        lastName: "Dupont",
        companyName: null,
      },
      lines: [
        {
          label: "Loyer janvier",
          totalHT: 1000,
          totalVAT: 200,
          accountingAccountCode: null,
        },
      ],
    } as never);
    prismaMock.accountingAccount.findFirst
      .mockResolvedValueOnce({ id: "acc-411", code: "411000", label: "Locataires" } as never)
      .mockResolvedValueOnce({ id: "acc-4457", code: "445710", label: "TVA collectée" } as never)
      .mockResolvedValueOnce({ id: "acc-706", code: "706100", label: "Loyers" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-sale" } as never);

    const result = await createCustomerInvoiceJournalEntry(
      prismaMock as never,
      SOCIETY_ID,
      INVOICE_ID
    );

    expect(result).toBe("entry-sale");
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "VT",
          piece: "FAC-2026-0001",
          reference: `invoice:${INVOICE_ID}:validation`,
          lines: {
            create: expect.arrayContaining([
              expect.objectContaining({ accountId: "acc-411", debit: 1200, credit: 0 }),
              expect.objectContaining({ accountId: "acc-706", debit: 0, credit: 1000 }),
              expect.objectContaining({ accountId: "acc-4457", debit: 0, credit: 200 }),
            ]),
          },
        }),
        select: { id: true },
      })
    );
  });

  it("ne passe aucune écriture de vente pour une quittance (reçu, produit déjà constaté)", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_ID,
      invoiceNumber: "QUI-2026-0001",
      invoiceType: "QUITTANCE",
      issueDate: new Date("2026-01-31"),
      totalTTC: 800,
      totalVAT: 0,
      tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
      lines: [{ label: "Loyer janvier", totalHT: 800, totalVAT: 0, accountingAccountCode: null }],
    } as never);

    const result = await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID);

    expect(result).toBeNull();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("crée une écriture bancaire pour un paiement client", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.payment.findFirst.mockResolvedValue({
      id: PAYMENT_ID,
      amount: 1200,
      paidAt: new Date("2026-01-05"),
      method: "virement",
      reference: "VIR-001",
      invoice: {
        invoiceNumber: "FAC-2026-0001",
        tenant: {
          entityType: "PERSONNE_PHYSIQUE",
          firstName: "Jean",
          lastName: "Dupont",
          companyName: null,
        },
      },
    } as never);
    prismaMock.accountingAccount.findFirst
      .mockResolvedValueOnce({ id: "acc-411", code: "411000", label: "Locataires" } as never)
      .mockResolvedValueOnce({ id: "acc-512", code: "512000", label: "Banque" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-bank" } as never);

    const result = await createCustomerPaymentJournalEntry(
      prismaMock as never,
      SOCIETY_ID,
      PAYMENT_ID
    );

    expect(result).toBe("entry-bank");
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "BQUE",
          piece: "VIR-001",
          reference: `payment:${PAYMENT_ID}`,
          lines: {
            create: [
              expect.objectContaining({ accountId: "acc-512", debit: 1200, credit: 0 }),
              expect.objectContaining({ accountId: "acc-411", debit: 0, credit: 1200 }),
            ],
          },
        }),
      })
    );
  });

  it("aucune écriture de banque pour la part retenue par une agence (aucune somme reçue en banque)", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.payment.findFirst.mockResolvedValue({
      id: PAYMENT_ID,
      collectedByAgency: true,
      amount: 144,
      paidAt: new Date("2026-01-05"),
      method: "Encaissé par l'agence",
      reference: "CRG janvier 2026 - janvier 2026",
      invoice: {
        invoiceNumber: "FAC-2026-0001",
        tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
      },
    } as never);
    const result = await createCustomerPaymentJournalEntry(prismaMock as never, SOCIETY_ID, PAYMENT_ID);
    expect(result).toBeNull();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("contre-passe le rejet SEPA au débit locataire et au crédit banque", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.payment.findFirst.mockResolvedValue({
      amount: -300, paidAt: new Date("2026-01-05"), reference: "GC-REV:PM1", method: "SEPA",
      invoice: { invoiceNumber: "F1", tenant: { firstName: "Test" } },
    } as never);
    prismaMock.accountingAccount.findFirst.mockResolvedValueOnce({ id: "411" } as never)
      .mockResolvedValueOnce({ id: "512" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "rejet" } as never);
    await createCustomerPaymentJournalEntry(prismaMock as never, SOCIETY_ID, PAYMENT_ID);
    expect(prismaMock.journalEntry.create.mock.calls[0][0].data.lines?.create).toMatchObject([
      { accountId: "512", debit: 0, credit: 300 },
      { accountId: "411", debit: 300, credit: 0 },
    ]);
  });

  it("ne duplique pas une écriture déjà créée", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-entry" } as never);

    const result = await createCustomerPaymentJournalEntry(
      prismaMock as never,
      SOCIETY_ID,
      PAYMENT_ID
    );

    expect(result).toBe("existing-entry");
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});

describe("ventilation des produits par nature de ligne (B3)", () => {
  /** Plan comptable simulé : recherche par préfixe, création au besoin. */
  function installChartOfAccounts(existingCodes: string[]) {
    const accounts = new Map(existingCodes.map((code) => [code, { id: `acc-${code}`, code, label: code }]));
    prismaMock.accountingAccount.findFirst.mockImplementation((async (args: {
      where: { code: { startsWith: string } };
    }) => {
      const prefix = args.where.code.startsWith;
      return [...accounts.values()].sort((a, b) => a.code.localeCompare(b.code)).find((a) => a.code.startsWith(prefix)) ?? null;
    }) as never);
    prismaMock.accountingAccount.findUnique.mockImplementation((async (args: {
      where: { societyId_code: { code: string } };
    }) => accounts.get(args.where.societyId_code.code) ?? null) as never);
    prismaMock.accountingAccount.upsert.mockImplementation((async (args: {
      create: { code: string; label: string };
    }) => {
      const created = { id: `acc-${args.create.code}`, code: args.create.code, label: args.create.label };
      accounts.set(created.code, created);
      return created;
    }) as never);
    return accounts;
  }

  function invoiceWith(overrides: Record<string, unknown>) {
    return {
      id: INVOICE_ID,
      invoiceNumber: "FAC-2026-0002",
      invoiceType: "APPEL_LOYER",
      issueDate: new Date("2026-02-01"),
      totalVAT: 0,
      lease: { leaseType: "HABITATION", destination: "HABITATION" },
      creditNoteFor: null,
      tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
      ...overrides,
    };
  }

  function createdLines(): Array<{ accountId: string; debit: number; credit: number }> {
    const call = prismaMock.journalEntry.create.mock.calls[0]?.[0] as unknown as {
      data: { lines: { create: Array<{ accountId: string; debit: number; credit: number }> } };
    };
    return call.data.lines.create;
  }

  it("bail d'habitation : loyer en 706100, provision sur charges en 708100", async () => {
    installChartOfAccounts(["411000", "706100"]);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry" } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(invoiceWith({
      totalTTC: 900,
      lines: [
        { label: "Loyer Lot 3 — Février 2026", totalHT: 800, totalVAT: 0, accountingAccountCode: null },
        { label: "Provision sur charges — Février 2026", totalHT: 100, totalVAT: 0, accountingAccountCode: null },
      ],
    }) as never);

    await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID);

    expect(createdLines()).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountId: "acc-411000", debit: 900 }),
      expect.objectContaining({ accountId: "acc-706100", credit: 800 }),
      expect.objectContaining({ accountId: "acc-708100", credit: 100 }),
    ]));
  });

  it("bail commercial : loyer en 706200 (créé s'il manque), TVA inchangée", async () => {
    installChartOfAccounts(["411000", "445710", "706100"]);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry" } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(invoiceWith({
      totalTTC: 2400,
      totalVAT: 400,
      lease: { leaseType: "COMMERCIAL_369", destination: "COMMERCE" },
      lines: [{ label: "Loyer Boutique — T1 2026", totalHT: 2000, totalVAT: 400, accountingAccountCode: null }],
    }) as never);

    await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID);

    expect(prismaMock.accountingAccount.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ code: "706200", type: "7" }),
    }));
    expect(createdLines()).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountId: "acc-706200", credit: 2000 }),
      expect.objectContaining({ accountId: "acc-445710", credit: 400 }),
    ]));
  });

  it("dépôt de garantie : 165000 (dette), jamais un produit", async () => {
    installChartOfAccounts(["411000"]);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry" } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(invoiceWith({
      invoiceType: "DEPOT_DE_GARANTIE",
      totalTTC: 800,
      lines: [{ label: "Dépôt de garantie", totalHT: 800, totalVAT: 0, accountingAccountCode: null }],
    }) as never);

    await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID);

    const lines = createdLines();
    expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({ accountId: "acc-165000", credit: 800 })]));
    expect(lines.some((l) => l.accountId.startsWith("acc-7"))).toBe(false);
  });

  it("avoir d'un dépôt de garantie : débit 165000 (type de la facture d'origine)", async () => {
    installChartOfAccounts(["411000", "165000"]);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry" } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(invoiceWith({
      invoiceType: "AVOIR",
      creditNoteFor: { invoiceType: "DEPOT_DE_GARANTIE" },
      totalTTC: -800,
      lines: [{ label: "Versement", totalHT: -800, totalVAT: 0, accountingAccountCode: null }],
    }) as never);

    await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID);

    expect(createdLines()).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountId: "acc-165000", debit: 800, credit: 0 }),
      expect.objectContaining({ accountId: "acc-411000", debit: 0, credit: 800 }),
    ]));
  });

  it("le compte saisi sur la ligne prime, et il est créé s'il manque au plan", async () => {
    installChartOfAccounts(["411000", "706100"]);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry" } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(invoiceWith({
      totalTTC: 50,
      lines: [{ label: "Loyer parking", totalHT: 50, totalVAT: 0, accountingAccountCode: "706300" }],
    }) as never);

    await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID);

    expect(createdLines()).toEqual(expect.arrayContaining([expect.objectContaining({ accountId: "acc-706300", credit: 50 })]));
  });

  it("charges : reprend le 706500 du plan par défaut s'il existe et qu'aucun 7081 n'est ouvert", async () => {
    installChartOfAccounts(["411000", "706100", "706500"]);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry" } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(invoiceWith({
      invoiceType: "REGULARISATION_CHARGES",
      totalTTC: 120,
      lines: [{ label: "Régularisation 2025", totalHT: 120, totalVAT: 0, accountingAccountCode: null }],
    }) as never);

    await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID);

    expect(createdLines()).toEqual(expect.arrayContaining([expect.objectContaining({ accountId: "acc-706500", credit: 120 })]));
  });

  it("classe les natures par bail et libellé", () => {
    expect(rentNatureForLease(null)).toBe("LOYER_HABITATION");
    expect(rentNatureForLease({ leaseType: "BAIL_PROFESSIONNEL", destination: null })).toBe("LOYER_COMMERCIAL");
    expect(rentNatureForLease({ leaseType: "CIVIL", destination: "BUREAU" })).toBe("LOYER_COMMERCIAL");
    expect(rentNatureForLease({ leaseType: "CIVIL", destination: "PARKING" })).toBe("LOYER_PARKING");
    expect(rentNatureForLease({ leaseType: "MIXTE", destination: "MIXTE" })).toBe("LOYER_HABITATION");
    const lease = { leaseType: "HABITATION", destination: null };
    expect(classifyInvoiceLine({ label: "Avoir : Loyer Lot 1", invoiceType: "AVOIR", lease })).toBe("LOYER_HABITATION");
    expect(classifyInvoiceLine({ label: "Taxe d'enlèvement des ordures ménagères", invoiceType: "APPEL_LOYER", lease })).toBe("CHARGES");
    expect(classifyInvoiceLine({ label: "Remplacement serrure", invoiceType: "REFACTURATION", lease })).toBe("CHARGES");
    expect(classifyInvoiceLine({ label: "Complément dépôt de garantie", invoiceType: "APPEL_LOYER", lease })).toBe("DEPOT_GARANTIE");
  });
});

describe("signe des lignes de vente (audit A274)", () => {
  function chart() {
    const accounts = new Map<string, { id: string; code: string; label: string }>([
      ["411000", { id: "acc-411", code: "411000", label: "Locataires" }],
      ["706100", { id: "acc-706", code: "706100", label: "Loyers" }],
      ["708100", { id: "acc-708", code: "708100", label: "Charges" }],
      ["445710", { id: "acc-4457", code: "445710", label: "TVA" }],
    ]);
    prismaMock.accountingAccount.findFirst.mockImplementation((async (args: { where: { code: { startsWith: string } } }) =>
      [...accounts.values()].find((a) => a.code.startsWith(args.where.code.startsWith)) ?? null) as never);
    prismaMock.accountingAccount.findUnique.mockImplementation((async (args: { where: { societyId_code: { code: string } } }) =>
      accounts.get(args.where.societyId_code.code) ?? null) as never);
  }

  function invoice(overrides: Record<string, unknown>) {
    return {
      id: INVOICE_ID,
      invoiceNumber: "FAC-2026-0010",
      invoiceType: "REFACTURATION",
      issueDate: new Date("2026-11-01"),
      totalVAT: 0,
      lease: { leaseType: "HABITATION", destination: "HABITATION" },
      creditNoteFor: null,
      tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
      ...overrides,
    };
  }

  function createdLines(): Array<{ accountId: string; debit: number; credit: number; label: string }> {
    const call = prismaMock.journalEntry.create.mock.calls[0]?.[0] as unknown as {
      data: { lines: { create: Array<{ accountId: string; debit: number; credit: number; label: string }> } };
    };
    return call.data.lines.create;
  }

  function totals(lines: Array<{ debit: number; credit: number }>) {
    return {
      debit: Math.round(lines.reduce((s, l) => s + l.debit, 0) * 100) / 100,
      credit: Math.round(lines.reduce((s, l) => s + l.credit, 0) * 100) / 100,
    };
  }

  it("facture 1 000 € + remise −100 € : écriture équilibrée à 900 €, remise au débit du produit", async () => {
    chart();
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-remise" } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({
      totalTTC: 900,
      lines: [
        { label: "Refacturation travaux", totalHT: 1000, totalVAT: 0, accountingAccountCode: null },
        { label: "Remise commerciale", totalHT: -100, totalVAT: 0, accountingAccountCode: null },
      ],
    }) as never);

    const result = await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID);

    expect(result).toBe("entry-remise");
    const lines = createdLines();
    expect(totals(lines)).toEqual({ debit: 1000, credit: 1000 });
    expect(lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountId: "acc-411", debit: 900, credit: 0 }),
      expect.objectContaining({ label: "Refacturation travaux", debit: 0, credit: 1000 }),
      expect.objectContaining({ label: "Remise commerciale", debit: 100, credit: 0 }),
    ]));
  });

  it("ligne unique de 900 € : écriture 411 au débit / produit au crédit", async () => {
    chart();
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-unique" } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({
      totalTTC: 900,
      lines: [{ label: "Refacturation travaux", totalHT: 900, totalVAT: 0, accountingAccountCode: null }],
    }) as never);

    expect(await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID)).toBe("entry-unique");
    expect(createdLines()).toEqual([
      expect.objectContaining({ accountId: "acc-411", debit: 900, credit: 0 }),
      expect.objectContaining({ label: "Refacturation travaux", debit: 0, credit: 900 }),
    ]);
  });

  it("avoir d'une facture avec remise (−1 000 € et +100 €) : 900 € au crédit du 411", async () => {
    chart();
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-avoir" } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({
      invoiceType: "AVOIR",
      invoiceNumber: "FACAV-2026-0001",
      creditNoteFor: { invoiceType: "REFACTURATION" },
      totalTTC: -900,
      lines: [
        { label: "Refacturation travaux", totalHT: -1000, totalVAT: 0, accountingAccountCode: null },
        { label: "Remise commerciale", totalHT: 100, totalVAT: 0, accountingAccountCode: null },
      ],
    }) as never);

    await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID);
    const lines = createdLines();
    expect(totals(lines)).toEqual({ debit: 1000, credit: 1000 });
    expect(lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountId: "acc-411", debit: 0, credit: 900 }),
      expect.objectContaining({ label: "Refacturation travaux", debit: 1000, credit: 0 }),
      expect.objectContaining({ label: "Remise commerciale", debit: 0, credit: 100 }),
    ]));
  });

  it("lignes qui ne rejoignent pas le total : erreur explicite, aucune écriture créée", async () => {
    chart();
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({
      totalTTC: 900,
      lines: [{ label: "Refacturation travaux", totalHT: 1000, totalVAT: 0, accountingAccountCode: null }],
    }) as never);

    await expect(createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID)).rejects.toBeInstanceOf(InvoiceJournalEntryError);
    await expect(createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID)).rejects.toThrow(/FAC-2026-0010.*déséquilibrée/);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("facture à zéro : aucune écriture requise (null), sans erreur", async () => {
    chart();
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({
      totalTTC: 0,
      lines: [{ label: "Geste commercial", totalHT: 0, totalVAT: 0, accountingAccountCode: null }],
    }) as never);
    expect(await createCustomerInvoiceJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID)).toBeNull();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});

describe("création des comptes de repli : classe du numéro (décision du 17/12/2026)", () => {
  it("ensureNatureAccount crée chaque compte de repli avec le premier chiffre de son numéro", async () => {
    const natures: InvoiceLineNature[] = ["LOYER_HABITATION", "LOYER_COMMERCIAL", "LOYER_PARKING", "LOYER_DIVERS", "CHARGES", "DEPOT_GARANTIE"];
    prismaMock.accountingAccount.findFirst.mockResolvedValue(null);
    prismaMock.accountingAccount.upsert.mockImplementation((async ({ create }: { create: { code: string } }) => ({ id: create.code, code: create.code, label: "x" })) as never);
    for (const nature of natures) await ensureNatureAccount(prismaMock as never, SOCIETY_ID, nature);
    const created = prismaMock.accountingAccount.upsert.mock.calls.map((call) => (call[0] as { create: { code: string; type: string } }).create);
    expect(created).toHaveLength(natures.length);
    for (const account of created) expect(account.type, account.code).toBe(account.code.trim()[0]);
  });
});

describe("écriture « encaissement par l'agence » d'une facture de compte rendu", () => {
  const setupAgency = (existing467: { id: string; code: string; label: string } | null) => {
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findFirst.mockResolvedValue({
      invoiceNumber: "FAC-2026-0042",
      totalTTC: 1200,
      tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
    } as never);
    prismaMock.accountingAccount.findFirst.mockImplementation((async ({ where }: { where: { code: { startsWith: string } } }) => {
      const prefix = where.code.startsWith;
      if (prefix === "411") return { id: "acc-411", code: "411000", label: "Locataires" };
      if (prefix === "4671") return existing467;
      if (prefix === "622") return { id: "acc-622", code: "622000", label: "Honoraires" };
      return null;
    }) as never);
    prismaMock.accountingAccount.upsert.mockImplementation((async ({ create }: { create: { code: string; label: string } }) => ({
      id: `acc-${create.code}`,
      code: create.code,
      label: create.label,
    })) as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy-2026", isClosed: false } as never);
    prismaMock.fiscalYear.count.mockResolvedValue(1 as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-agence" } as never);
  };
  const createdLines = () =>
    ((prismaMock.journalEntry.create.mock.calls[0]![0] as { data: { lines: { create: Array<{ accountId: string; debit: number; credit: number }> } } }).data.lines.create)
      .map((l) => [l.accountId, l.debit, l.credit]);

  it("net positif : 467 agence au débit, 411 locataire au crédit du TTC, honoraires 622 / 467 dès la confirmation (« Honoraires à la fin ») ; compte 467100 créé s'il n'existe aucun 4671", async () => {
    setupAgency(null);
    const id = await createAgencyCollectionJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID, {
      entryDate: new Date("2026-02-05"),
      netTransfer: 1056,
      feeAmountTTC: 144,
    });
    expect(id).toBe("entry-agence");
    expect(createdLines()).toEqual([
      ["acc-467100", 1200, 0],
      ["acc-411", 0, 1200],
      ["acc-622", 144, 0],
      ["acc-467100", 0, 144],
    ]);
    const data = (prismaMock.journalEntry.create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ journalType: "OD", reference: `invoice:${INVOICE_ID}:agence`, fiscalYearId: "fy-2026", piece: "FAC-2026-0042" });
    expect(prismaMock.accountingAccount.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ code: "467100", label: "Agence de gestion (mandataire)" }) }),
    );
  });

  it("net nul ou négatif : les honoraires passent aussi (622 au débit, 467 au crédit) ; le premier compte 4671 de la société est repris", async () => {
    setupAgency({ id: "acc-467150", code: "467150", label: "Agence Foncia" });
    await createAgencyCollectionJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID, {
      entryDate: new Date("2026-02-05"),
      netTransfer: -50,
      feeAmountTTC: 144,
    });
    expect(createdLines()).toEqual([
      ["acc-467150", 1200, 0],
      ["acc-411", 0, 1200],
      ["acc-622", 144, 0],
      ["acc-467150", 0, 144],
    ]);
    expect(prismaMock.accountingAccount.upsert).not.toHaveBeenCalled();
  });

  it("idempotente, et refusée sans exercice ouvert à la date", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "deja-la" } as never);
    expect(await createAgencyCollectionJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID, {
      entryDate: new Date("2026-02-05"), netTransfer: 1056, feeAmountTTC: 144,
    })).toBe("deja-la");
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();

    setupAgency(null);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null as never);
    await expect(createAgencyCollectionJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID, {
      entryDate: new Date("2026-02-05"), netTransfer: 1056, feeAmountTTC: 144,
    })).rejects.toThrow(NoOpenFiscalYearError);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("société assujettie à la TVA, net négatif : 622 au HT et 44566 pour la TVA des honoraires", async () => {
    setupAgency({ id: "acc-467150", code: "467150", label: "Agence Foncia" });
    prismaMock.invoice.findFirst.mockResolvedValue({
      invoiceNumber: "FAC-2026-0042",
      totalTTC: 1200,
      managementFeeVAT: 24,
      tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
    } as never);
    prismaMock.society.findUnique.mockResolvedValue({ vatRegime: "TVA" } as never);
    await createAgencyCollectionJournalEntry(prismaMock as never, SOCIETY_ID, INVOICE_ID, {
      entryDate: new Date("2026-02-05"),
      netTransfer: -50,
      feeAmountTTC: 144,
    });
    expect(createdLines()).toEqual([
      ["acc-467150", 1200, 0],
      ["acc-411", 0, 1200],
      ["acc-622", 120, 0],
      ["acc-445660", 24, 0],
      ["acc-467150", 0, 144],
    ]);
  });
});

describe("lignes des honoraires de l'agence selon le régime de TVA", () => {
  const setup = () => {
    prismaMock.accountingAccount.findFirst.mockImplementation((async ({ where }: { where: { code: { startsWith: string } } }) =>
      where.code.startsWith === "44566" ? { id: "acc-445662", code: "445662", label: "TVA déductible" } : null) as never);
    prismaMock.accountingAccount.upsert.mockImplementation((async ({ create }: { create: { code: string; label: string } }) => ({
      id: `acc-${create.code}`, code: create.code, label: create.label,
    })) as never);
  };
  const pairs = (lines: Array<{ accountId: string; debit: number }>) => lines.map((l) => [l.accountId, l.debit]);

  it("TVA récupérable : 622 au HT, TVA sur le premier 44566 du plan", async () => {
    setup();
    expect(pairs(await agencyFeeDebitLines(prismaMock as never, SOCIETY_ID, { feeTTC: 144, feeVAT: 24, vatRecoverable: true })))
      .toEqual([["acc-622", 120], ["acc-445662", 24]]);
  });

  it("franchise en base ou TVA non récupérable : 622 au TTC, aucun 44566", async () => {
    setup();
    expect(pairs(await agencyFeeDebitLines(prismaMock as never, SOCIETY_ID, { feeTTC: 144, feeVAT: 24, vatRecoverable: false })))
      .toEqual([["acc-622", 144]]);
  });

  it("aucune ligne sans honoraires", async () => {
    setup();
    expect(await agencyFeeDebitLines(prismaMock as never, SOCIETY_ID, { feeTTC: 0, feeVAT: 0, vatRecoverable: true })).toEqual([]);
  });
});

describe("écriture de la part gardée par l'agence d'un règlement saisi à la main", () => {
  const AGENCY_PAYMENT_ID = "clh3x2z4k0009qh8g7z1y2v3t";
  const setup = (vatRegime: string) => {
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.payment.findFirst.mockResolvedValue({
      amount: 144,
      paidAt: new Date("2026-03-05"),
      invoice: {
        invoiceNumber: "FAC-2026-0042",
        managementFeeTTC: 144,
        managementFeeVAT: 24,
        tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
      },
    } as never);
    prismaMock.society.findUnique.mockResolvedValue({ vatRegime } as never);
    prismaMock.accountingAccount.findFirst.mockImplementation((async ({ where }: { where: { code: { startsWith: string } } }) =>
      where.code.startsWith === "411" ? { id: "acc-411", code: "411000", label: "Locataires" } : null) as never);
    prismaMock.accountingAccount.upsert.mockImplementation((async ({ create }: { create: { code: string; label: string } }) => ({
      id: `acc-${create.code}`, code: create.code, label: create.label,
    })) as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy-2026", isClosed: false } as never);
    prismaMock.fiscalYear.count.mockResolvedValue(1 as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-part" } as never);
  };
  const data = () => (prismaMock.journalEntry.create.mock.calls[0]![0] as { data: { entryDate: Date; reference: string; journalType: string; lines: { create: Array<{ accountId: string; debit: number; credit: number }> } } }).data;

  it("622 (et 44566 si la TVA est récupérable) au débit, 411 au crédit, à la date du règlement", async () => {
    setup("TVA");
    expect(await createAgencyShareJournalEntry(prismaMock as never, SOCIETY_ID, AGENCY_PAYMENT_ID)).toBe("entry-part");
    expect(data()).toMatchObject({ journalType: "OD", reference: `payment:${AGENCY_PAYMENT_ID}`, entryDate: new Date("2026-03-05") });
    expect(data().lines.create.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      ["acc-622", 120, 0],
      ["acc-445660", 24, 0],
      ["acc-411", 0, 144],
    ]);
  });

  it("compatibilité : honoraires déjà portés par l'écriture de banque d'un virement (ancienne règle) : aucune écriture de plus", async () => {
    setup("TVA");
    prismaMock.journalEntry.findFirst
      .mockResolvedValueOnce(null) // pas d'écriture payment:<id>
      .mockResolvedValueOnce({ bankTransaction: { id: "ctx-ancien", transactionDate: new Date("2026-02-05") } } as never);
    expect(await createAgencyShareJournalEntry(prismaMock as never, SOCIETY_ID, AGENCY_PAYMENT_ID)).toBeNull();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
    const where = (prismaMock.journalEntry.findFirst.mock.calls[1]![0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({
      societyId: SOCIETY_ID,
      journalType: "BQUE",
      lines: { some: { account: { code: { startsWith: "622" } } } },
      bankTransaction: { reconciliations: { some: { payment: { collectedByAgency: false } } } },
    });
  });

  it("franchise : 622 au TTC ; idempotente", async () => {
    setup("FRANCHISE");
    await createAgencyShareJournalEntry(prismaMock as never, SOCIETY_ID, AGENCY_PAYMENT_ID);
    expect(data().lines.create.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      ["acc-622", 144, 0],
      ["acc-411", 0, 144],
    ]);
    prismaMock.journalEntry.create.mockClear();
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "deja-la" } as never);
    expect(await createAgencyShareJournalEntry(prismaMock as never, SOCIETY_ID, AGENCY_PAYMENT_ID)).toBe("deja-la");
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});
