import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";

const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import {
  createStatement,
  deleteStatement,
  getStatementById,
  getThirdPartyManagedLeases,
  markStatementConforme,
  reconcileWithStatement,
  recordStatementPayment,
  updateStatement,
  validateStatement,
} from "./third-party-statement";

const SOCIETY_ID = "society-1";
const BUILDING_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const STATEMENT_ID = "clh3x2z4k0002qh8g7z1y2v3v";
const CATEGORY_ID = "clh3x2z4k0003qh8g7z1y2v3w";

describe("third-party-statement actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retourne une erreur si la lecture des baux gérés par un tiers est non authentifiée", async () => {
    mockUnauthenticated();

    const result = await getThirdPartyManagedLeases(SOCIETY_ID);

    expect(result).toEqual({
      success: false,
      error: "Non authentifié",
    });
  });

  it("refuse la création d'un relevé syndic si l'immeuble est introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.building.findFirst.mockResolvedValue(null);

    const result = await createStatement(SOCIETY_ID, {
      type: "APPEL_FONDS",
      buildingId: BUILDING_ID,
      thirdPartyName: "Syndic Alpha",
      periodStart: "2026-01-01",
      periodEnd: "2026-01-31",
      receivedDate: "2026-02-01",
      totalAmount: 1200,
      lines: [
        {
          lineType: "CHARGE",
          label: "Appel trimestriel",
          amount: 1200,
          categoryId: CATEGORY_ID,
        },
      ],
    });

    expect(result).toEqual({
      success: false,
      error: "Immeuble introuvable",
    });
  });

  it("crée un relevé, ses lignes et ses charges liées", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.chargeCategory.count.mockResolvedValue(1 as never);
    prismaMock.$transaction.mockImplementation(async (callback) =>
      callback(prismaMock as never)
    );
    prismaMock.thirdPartyStatement.create.mockResolvedValue({
      id: STATEMENT_ID,
    } as never);

    const result = await createStatement(SOCIETY_ID, {
      type: "APPEL_FONDS",
      buildingId: BUILDING_ID,
      thirdPartyName: "Syndic Alpha",
      periodStart: "2026-01-01",
      periodEnd: "2026-01-31",
      receivedDate: "2026-02-01",
      totalAmount: 1200,
      lines: [
        {
          lineType: "CHARGE",
          label: "Appel trimestriel",
          amount: 1200,
          categoryId: CATEGORY_ID,
        },
      ],
    });

    expect(result).toEqual({
      success: true,
      data: { id: STATEMENT_ID },
    });
    expect(prismaMock.thirdPartyStatement.create).toHaveBeenCalledWith({
      data: {
        societyId: SOCIETY_ID,
        buildingId: BUILDING_ID,
        leaseId: null,
        type: "APPEL_FONDS",
        thirdPartyName: "Syndic Alpha",
        contactId: null,
        reference: null,
        periodStart: new Date("2026-01-01"),
        periodEnd: new Date("2026-01-31"),
        periodLabel: null,
        receivedDate: new Date("2026-02-01"),
        dueDate: null,
        totalAmount: 1200,
        netAmount: null,
        notes: null,
        lines: {
          create: [
            {
              lineType: "CHARGE",
              label: "Appel trimestriel",
              amount: 1200,
              categoryId: CATEGORY_ID,
              nature: null,
              recoverableRate: null,
              leaseId: null,
            },
          ],
        },
      },
    });
    expect(prismaMock.charge.create).toHaveBeenCalledWith({
      data: {
        societyId: SOCIETY_ID,
        buildingId: BUILDING_ID,
        categoryId: CATEGORY_ID,
        description: "Appel trimestriel",
        amount: 1200,
        date: new Date("2026-02-01"),
        periodStart: new Date("2026-01-01"),
        periodEnd: new Date("2026-01-31"),
        supplierName: "Syndic Alpha",
        statementId: STATEMENT_ID,
      },
    });
    expect(createAuditLog).toHaveBeenCalledWith({
      societyId: SOCIETY_ID,
      userId: "user-1",
      action: "CREATE",
      entity: "ThirdPartyStatement",
      entityId: STATEMENT_ID,
      details: {
        type: "APPEL_FONDS",
        thirdPartyName: "Syndic Alpha",
        totalAmount: 1200,
        linesCount: 1,
        leasesCount: 0,
      },
    });
  });

  it("retourne une erreur si le relevé demandé est introuvable", async () => {
    mockAuthSession(UserRole.COMPTABLE, SOCIETY_ID);
    prismaMock.thirdPartyStatement.findFirst.mockResolvedValue(null);

    const result = await getStatementById(SOCIETY_ID, STATEMENT_ID);

    expect(result).toEqual({
      success: false,
      error: "Relevé introuvable",
    });
  });

  it("valide un brouillon de relevé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.thirdPartyStatement.findFirst.mockResolvedValue({
      id: STATEMENT_ID,
      status: "BROUILLON",
    } as never);

    const result = await validateStatement(SOCIETY_ID, STATEMENT_ID);

    expect(result).toEqual({ success: true });
    expect(prismaMock.thirdPartyStatement.update).toHaveBeenCalledWith({
      where: { id: STATEMENT_ID },
      data: { status: "VALIDE" },
    });
  });

  it("enregistre un paiement total d'appel de fonds et marque les charges comme payées", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.thirdPartyStatement.findFirst.mockResolvedValue({
      id: STATEMENT_ID,
      type: "APPEL_FONDS",
      paidAmount: 200,
      totalAmount: 500,
    } as never);
    prismaMock.$transaction.mockImplementation(async (callback) =>
      callback(prismaMock as never)
    );

    const result = await recordStatementPayment(SOCIETY_ID, {
      statementId: STATEMENT_ID,
      amount: 300,
      paidAt: "2026-02-15",
      method: "virement",
      reference: "VIR-123",
    });

    expect(result).toEqual({ success: true });
    expect(prismaMock.thirdPartyStatement.update).toHaveBeenCalledWith({
      where: { id: STATEMENT_ID },
      data: {
        paidAmount: 500,
        paidAt: new Date("2026-02-15"),
        paymentMethod: "virement",
        paymentReference: "VIR-123",
        status: "PAYE",
      },
    });
    expect(prismaMock.charge.updateMany).toHaveBeenCalledWith({
      where: { statementId: STATEMENT_ID },
      data: { isPaid: true },
    });
  });

  it("marque un relevé vérifié comme conforme", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.thirdPartyStatement.findFirst.mockResolvedValue({
      id: STATEMENT_ID,
      status: "VERIFIE",
    } as never);

    const result = await markStatementConforme(SOCIETY_ID, STATEMENT_ID);

    expect(result).toEqual({ success: true });
    expect(prismaMock.thirdPartyStatement.update).toHaveBeenCalledWith({
      where: { id: STATEMENT_ID },
      data: { status: "CONFORME" },
    });
  });

  it("supprime un brouillon et ses dépendances", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID, { charges: ["delete"] });
    prismaMock.thirdPartyStatement.findFirst.mockResolvedValue({
      id: STATEMENT_ID,
      status: "BROUILLON",
      type: "APPEL_FONDS",
      thirdPartyName: "Syndic Alpha",
      totalAmount: 1200,
    } as never);
    prismaMock.$transaction.mockImplementation(async (callback) =>
      callback(prismaMock as never)
    );

    const result = await deleteStatement(SOCIETY_ID, STATEMENT_ID);

    expect(result).toEqual({ success: true });
    expect(prismaMock.charge.deleteMany).toHaveBeenCalledWith({
      where: { statementId: STATEMENT_ID },
    });
    expect(prismaMock.thirdPartyStatementLease.deleteMany).toHaveBeenCalledWith({
      where: { statementId: STATEMENT_ID },
    });
    expect(prismaMock.thirdPartyStatementLine.deleteMany).toHaveBeenCalledWith({
      where: { statementId: STATEMENT_ID },
    });
    expect(prismaMock.thirdPartyStatement.delete).toHaveBeenCalledWith({
      where: { id: STATEMENT_ID },
    });
  });
});

describe("relevés tiers — cloisonnement des rattachements (anti-IDOR)", () => {
  const FOREIGN_ID = "clh3x2z4k0009qh8g7z1y2v9z";
  const baseCreate = {
    type: "APPEL_FONDS" as const,
    buildingId: BUILDING_ID,
    thirdPartyName: "Tiers",
    periodStart: "2026-01-01",
    periodEnd: "2026-01-31",
    receivedDate: "2026-02-01",
    totalAmount: 100,
    lines: [{ lineType: "CHARGE" as const, label: "Ligne", amount: 100 }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.$transaction.mockImplementation(async (callback) => callback(prismaMock as never));
    prismaMock.thirdPartyStatement.create.mockResolvedValue({ id: STATEMENT_ID } as never);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
  });

  it("createStatement cherche le contact dans la société et refuse un contact étranger", async () => {
    prismaMock.contact.findFirst.mockResolvedValue(null);
    const result = await createStatement(SOCIETY_ID, { ...baseCreate, contactId: FOREIGN_ID } as never);
    expect(result).toEqual({ success: false, error: "Contact introuvable" });
    expect(prismaMock.contact.findFirst).toHaveBeenCalledWith({ where: { id: FOREIGN_ID, societyId: SOCIETY_ID } });
    expect(prismaMock.thirdPartyStatement.create).not.toHaveBeenCalled();
  });

  it("createStatement refuse une catégorie de ligne d'une autre société", async () => {
    prismaMock.chargeCategory.count.mockResolvedValue(0 as never);
    const result = await createStatement(SOCIETY_ID, {
      ...baseCreate,
      lines: [{ lineType: "CHARGE", label: "Ligne", amount: 100, categoryId: FOREIGN_ID }],
    } as never);
    expect(result).toEqual({ success: false, error: "Catégorie de charge introuvable dans cette société" });
    expect(prismaMock.thirdPartyStatement.create).not.toHaveBeenCalled();
  });

  it("updateStatement refuse immeuble, contact ou baux d'une autre société", async () => {
    prismaMock.thirdPartyStatement.findFirst.mockResolvedValue({ id: STATEMENT_ID, status: "BROUILLON" } as never);
    prismaMock.building.count.mockResolvedValue(0 as never);
    let result = await updateStatement(SOCIETY_ID, { id: STATEMENT_ID, buildingId: FOREIGN_ID } as never);
    expect(result).toEqual({ success: false, error: "Immeuble introuvable dans cette société" });

    prismaMock.contact.count.mockResolvedValue(0 as never);
    result = await updateStatement(SOCIETY_ID, { id: STATEMENT_ID, contactId: FOREIGN_ID } as never);
    expect(result).toEqual({ success: false, error: "Contact introuvable dans cette société" });

    prismaMock.lease.count.mockResolvedValue(0 as never);
    result = await updateStatement(SOCIETY_ID, { id: STATEMENT_ID, leaseIds: [FOREIGN_ID] } as never);
    expect(result).toEqual({ success: false, error: "Bail introuvable dans cette société" });
    result = await updateStatement(SOCIETY_ID, { id: STATEMENT_ID, leaseId: FOREIGN_ID } as never);
    expect(result).toEqual({ success: false, error: "Bail introuvable dans cette société" });

    expect(prismaMock.thirdPartyStatement.update).not.toHaveBeenCalled();
  });

  it("updateStatement accepte des rattachements de la société", async () => {
    prismaMock.thirdPartyStatement.findFirst.mockResolvedValue({ id: STATEMENT_ID, status: "BROUILLON" } as never);
    prismaMock.building.count.mockResolvedValue(1 as never);
    prismaMock.contact.count.mockResolvedValue(1 as never);
    prismaMock.lease.count.mockResolvedValue(1 as never);
    const result = await updateStatement(SOCIETY_ID, {
      id: STATEMENT_ID,
      buildingId: BUILDING_ID,
      contactId: FOREIGN_ID,
      leaseIds: [FOREIGN_ID],
    } as never);
    expect(result.success).toBe(true);
    expect(prismaMock.thirdPartyStatement.update).toHaveBeenCalled();
  });
});

describe("décompte de gestion rapproché : part gardée par l'agence", () => {
  const LEASE_ID = "clh3x2z4k0005qh8g7z1y2v5a";
  const TX_ID = "clh3x2z4k0006qh8g7z1y2v6b";
  const INVOICE_ID = "clh3x2z4k0007qh8g7z1y2v7c";

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.COMPTABLE, SOCIETY_ID);
    prismaMock.$transaction.mockImplementation(async (callback) => callback(prismaMock as never));
    prismaMock.$queryRaw.mockResolvedValue([] as never);
    prismaMock.thirdPartyStatement.findFirst.mockResolvedValue({
      id: STATEMENT_ID,
      type: "DECOMPTE_GESTION",
      thirdPartyName: "Agence Martin",
      periodLabel: "mars 2026",
      reference: null,
      netAmount: 1056,
      leaseId: LEASE_ID,
      lease: { id: LEASE_ID, tenantId: "tenant-1", tenant: {} },
      leases: [],
    } as never);
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      id: TX_ID, amount: 1056, transactionDate: new Date("2026-03-05"), reference: "VIR AGENCE MARTIN",
    } as never);
    prismaMock.payment.aggregate.mockResolvedValue({ _sum: { amount: null } } as never);
    prismaMock.payment.create.mockImplementation((async ({ data }: { data: { collectedByAgency?: boolean } }) =>
      ({ id: data.collectedByAgency ? "cpayagence" : "cpaynet" })) as never);
  });

  it("facture soldée par le net : un règlement « encaissé par l'agence » de TTC − net est créé", async () => {
    const invoice = {
      id: INVOICE_ID, status: "ENVOYEE", invoiceType: "APPEL_LOYER", totalTTC: 1200,
      isThirdPartyManaged: true, expectedNetAmount: 1056,
    };
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID } as never) // facture visée, verrouillée avant tout règlement
      .mockResolvedValueOnce(invoice as never)
      .mockResolvedValueOnce({
        ...invoice,
        payments: [{ amount: 1056, collectedByAgency: false, reference: "VIR AGENCE MARTIN" }],
        creditNotes: [],
      } as never);
    const result = await reconcileWithStatement(SOCIETY_ID, STATEMENT_ID, TX_ID);
    expect(result.success, result.error).toBe(true);
    const created = prismaMock.payment.create.mock.calls.map((c) => (c[0] as { data: Record<string, unknown> }).data);
    expect(created.map((p) => [p.amount, p.collectedByAgency ?? false])).toEqual([[1056, false], [144, true]]);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith({ where: { id: INVOICE_ID }, data: { status: "PAYE" } });
  });

  it("verrouille la transaction bancaire puis la facture visée avant de créer un règlement", async () => {
    const order: string[] = [];
    prismaMock.$queryRaw.mockImplementation((async (query: unknown) => {
      const sql = (Array.isArray(query) ? query : ((query as { strings?: string[] })?.strings ?? [])).join("?");
      if (sql.includes('"BankTransaction"')) order.push("transaction");
      if (sql.includes('"Invoice"')) order.push("facture");
      return [];
    }) as never);
    prismaMock.payment.create.mockImplementation((async () => {
      order.push("règlement");
      return { id: "cpaynet" };
    }) as never);
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID } as never)
      .mockResolvedValueOnce({
        id: INVOICE_ID, status: "ENVOYEE", invoiceType: "APPEL_LOYER", totalTTC: 1200,
        isThirdPartyManaged: true, expectedNetAmount: 2000,
      } as never);
    const result = await reconcileWithStatement(SOCIETY_ID, STATEMENT_ID, TX_ID);
    expect(result.success, result.error).toBe(true);
    expect(order.slice(0, 3)).toEqual(["transaction", "facture", "règlement"]);
  });

  it("facture relue différente de celle verrouillée : refus, aucun règlement", async () => {
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID } as never)
      .mockResolvedValueOnce({
        id: "clh3x2z4k0099qh8g7z1y2v9z", status: "ENVOYEE", invoiceType: "APPEL_LOYER", totalTTC: 1200,
        isThirdPartyManaged: true, expectedNetAmount: 1056,
      } as never);
    const result = await reconcileWithStatement(SOCIETY_ID, STATEMENT_ID, TX_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/ont changé entre-temps/);
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("virement rapproché entre-temps (relu sous verrou) : refus, aucun règlement", async () => {
    prismaMock.bankTransaction.findFirst
      .mockResolvedValueOnce({ id: TX_ID, amount: 1056, transactionDate: new Date("2026-03-05"), reference: "VIR AGENCE MARTIN", isReconciled: false } as never)
      .mockResolvedValue({ id: TX_ID, amount: 1056, isReconciled: true, journalEntryId: null } as never);
    const result = await reconcileWithStatement(SOCIETY_ID, STATEMENT_ID, TX_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/déjà rapprochée/);
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("facture hors gestion de tiers ou paiement partiel : aucun règlement agence", async () => {
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID } as never)
      .mockResolvedValueOnce({
        id: INVOICE_ID, status: "ENVOYEE", invoiceType: "APPEL_LOYER", totalTTC: 1200,
        isThirdPartyManaged: true, expectedNetAmount: 2000,
      } as never);
    const result = await reconcileWithStatement(SOCIETY_ID, STATEMENT_ID, TX_ID);
    expect(result.success, result.error).toBe(true);
    expect(prismaMock.payment.create).toHaveBeenCalledTimes(1);
  });
});
