import { beforeEach, describe, expect, it } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { getHealthChecks } from "./health-check";
import { unpaidInvoiceWhere } from "@/lib/invoice-unpaid";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const DAY_MS = 24 * 60 * 60 * 1000;

type Row = Record<string, unknown>;

function invoice(overrides: Row): Row {
  return {
    id: "inv",
    invoiceNumber: "F-001",
    invoiceType: "APPEL_LOYER",
    status: "ENVOYEE",
    totalTTC: 1000,
    isThirdPartyManaged: false,
    expectedNetAmount: null,
    dueDate: new Date(Date.now() - 120 * DAY_MS),
    payments: [],
    creditNotes: [],
    tenant: { companyName: "SARL Dupont", firstName: null, lastName: null },
    ...overrides,
  };
}

function stubOtherChecks(overdueCandidates: Row[]) {
  prismaMock.lease.findMany.mockResolvedValue([] as never);
  prismaMock.invoice.findMany.mockImplementation(((args: { where?: { status?: unknown } }) =>
    Promise.resolve(args?.where?.status === "BROUILLON" ? [] : overdueCandidates)) as never);
  prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never);
  prismaMock.tenant.findMany.mockResolvedValue([] as never);
  prismaMock.society.findUnique.mockResolvedValue({ siret: "12345678900011", email: "a@b.fr", name: "S" } as never);
  prismaMock.$queryRaw.mockResolvedValue([] as never);
  prismaMock.journalEntryLine.findMany.mockResolvedValue([] as never);
}

function overdueQuery() {
  const call = prismaMock.invoice.findMany.mock.calls.find(
    ([args]) => (args as { where?: { status?: unknown } })?.where?.status !== "BROUILLON",
  );
  return call?.[0] as { where: Row; take?: number };
}

describe("getHealthChecks — factures impayées échues depuis plus de 90 jours", () => {
  beforeEach(() => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
  });

  it("interroge la base avec la règle unique des impayés et une échéance dépassée de plus de 90 jours", async () => {
    stubOtherChecks([]);
    const before = Date.now();
    await getHealthChecks(SOCIETY_ID);

    const query = overdueQuery();
    const overdueAt = (query.where.dueDate as { lt: Date }).lt;
    // Même filtre que tous les écrans d'impayés (types, statuts, société), plus de `sentAt`.
    expect(query.where).toEqual(unpaidInvoiceWhere({ societyId: SOCIETY_ID, overdueAt }));
    expect(query.where).not.toHaveProperty("sentAt");
    const limit = overdueAt.getTime();
    expect(before - limit).toBeGreaterThanOrEqual(90 * DAY_MS - 1000);
    expect(before - limit).toBeLessThanOrEqual(90 * DAY_MS + 1000);
    // Le nombre affiché porte sur toutes les factures concernées.
    expect(query.take).toBeUndefined();
  });

  it("écarte les factures soldées par paiements ou avoirs émis et affiche le reste dû", async () => {
    stubOtherChecks([
      invoice({ id: "a", invoiceNumber: "F-A", status: "ENVOYEE", payments: [{ amount: 400 }] }),
      invoice({ id: "b", invoiceNumber: "F-B", status: "RELANCEE", payments: [{ amount: 1000 }] }),
      invoice({
        id: "c",
        invoiceNumber: "F-C",
        status: "EN_RETARD",
        creditNotes: [{ totalTTC: -1000, status: "VALIDEE", invoiceType: "AVOIR" }],
      }),
      invoice({ id: "d", invoiceNumber: "F-D", status: "VALIDEE", totalTTC: 12500 }),
    ]);

    const result = await getHealthChecks(SOCIETY_ID);
    expect(result.success).toBe(true);
    const check = result.success ? result.data?.checks.find((c) => c.key === "invoices-overdue-long") : undefined;
    expect(check?.count).toBe(2);
    expect(check?.title).toBe("2 facture(s) impayée(s) échue(s) depuis plus de 90 jours");
    expect(check?.preview?.[0]).toBe("F-A — SARL Dupont — reste dû 600,00 €");
    expect(check?.preview?.[1]?.replace(/\s/g, " ")).toBe("F-D — SARL Dupont — reste dû 12 500,00 €");
  });

  it("ne signale rien quand aucune facture n'a de reste dû", async () => {
    stubOtherChecks([invoice({ payments: [{ amount: 1000 }] })]);
    const result = await getHealthChecks(SOCIETY_ID);
    const keys = result.success ? result.data?.checks.map((c) => c.key) : [];
    expect(keys).not.toContain("invoices-overdue-long");
  });
});
