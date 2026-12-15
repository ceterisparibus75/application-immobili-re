import { describe, it, expect, type Mock } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { getBillingConsistencyReport } from "./billing-consistency";

const groupByMock = () => prismaMock.invoice.groupBy as unknown as Mock;

const S = "clh3x2z4k0000qh8g7z1y2v3t";

describe("getBillingConsistencyReport", () => {
  it("refuse un utilisateur non connecté", async () => {
    mockUnauthenticated();
    const result = await getBillingConsistencyReport();
    expect(result.success).toBe(false);
  });

  it("ne contrôle que les sociétés où l'utilisateur est administrateur", async () => {
    mockAuthSession("ADMIN_SOCIETE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
    const result = await getBillingConsistencyReport();
    expect(result).toEqual({ success: true, data: [] });
    const args = prismaMock.userSociety.findMany.mock.calls[0]![0] as { where: { role: { in: string[] } } };
    expect(args.where.role.in).toEqual(["SUPER_ADMIN", "ADMIN_SOCIETE"]);
    expect(prismaMock.invoice.findMany).not.toHaveBeenCalled();
  });

  it("chaque requête de facture est bornée à la société contrôlée et les anomalies sont regroupées", async () => {
    mockAuthSession("ADMIN_SOCIETE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: S, society: { name: "SCI Test" } }] as never);
    const tenant = { entityType: "PERSONNE_PHYSIQUE", firstName: "Ana", lastName: "Lopez", companyName: null };
    prismaMock.invoice.findMany
      // avoirs non lettrés
      .mockResolvedValueOnce([{ id: "av1", invoiceNumber: "AV-1", totalTTC: -100, status: "VALIDEE", tenant, creditNoteFor: { id: "f1", invoiceNumber: "F-1", status: "ENVOYEE", totalTTC: 100, payments: [] } }] as never)
      // avoirs positifs
      .mockResolvedValueOnce([{ id: "av2", invoiceNumber: "AV-2", totalTTC: 13.04, status: "VALIDEE", note: null, creditNoteForId: null, tenant }] as never)
      // factures payées
      .mockResolvedValueOnce([] as never)
      // factures non soldées
      .mockResolvedValueOnce([{ id: "f1", invoiceNumber: "F-1", status: "ENVOYEE", totalTTC: 100, payments: [], creditNotes: [{ totalTTC: -100, status: "VALIDEE" }], tenant }] as never)
      // quittances
      .mockResolvedValueOnce([] as never);

    const result = await getBillingConsistencyReport();
    expect(result.success).toBe(true);
    const society = result.data![0]!;
    expect(society.societyName).toBe("SCI Test");
    expect(society.totalAnomalies).toBe(3);
    expect(society.checks.map((c) => [c.kind, c.count])).toEqual([
      ["AVOIR_NON_LETTRE", 1],
      ["AVOIR_POSITIF", 1],
      ["PAYEE_NON_COUVERTE", 0],
      ["NON_SOLDEE_COUVERTE", 1],
      ["QUITTANCE_APPEL_NON_PAYE", 0],
      ["APPEL_LOYER_DOUBLE", 0],
    ]);
    for (const call of prismaMock.invoice.findMany.mock.calls) {
      const where = (call[0] as { where: { societyId: unknown } }).where;
      expect(where.societyId).toBe(S);
    }
    const groupBy = groupByMock().mock.calls[0]![0] as { where: { societyId: unknown } };
    expect(groupBy.where.societyId).toBe(S);
    // Lecture seule : aucune écriture.
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("appels de loyer en double : seuls les groupes repérés sont chargés, bornés à la société", async () => {
    mockAuthSession("ADMIN_SOCIETE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: S, society: { name: "SCI Test" } }] as never);
    const tenant = { entityType: "PERSONNE_MORALE", companyName: "ALTO", firstName: null, lastName: null };
    const g = { leaseId: "l1", periodStart: new Date("2026-04-01"), periodEnd: new Date("2026-04-30") };
    prismaMock.invoice.findMany
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([] as never)
      // appels des groupes en double
      .mockResolvedValueOnce([
        { id: "a", invoiceNumber: "F-1", status: "ENVOYEE", totalTTC: 500, payments: [], creditNotes: [], tenant, ...g },
        { id: "b", invoiceNumber: "F-2", status: "PAYE", totalTTC: 500, payments: [{ amount: 500 }], creditNotes: [], tenant, ...g },
      ] as never);
    groupByMock().mockResolvedValue([g]);

    const result = await getBillingConsistencyReport();
    const check = result.data![0]!.checks.find((c) => c.kind === "APPEL_LOYER_DOUBLE")!;
    expect(check.count).toBe(1);
    expect(check.rows[0]!.related!.map((r) => [r.invoiceNumber, r.status, r.paid])).toEqual([["F-1", "ENVOYEE", 0], ["F-2", "PAYE", 500]]);
    const last = prismaMock.invoice.findMany.mock.calls.at(-1)![0] as { where: { societyId: unknown; OR: unknown } };
    expect(last.where.societyId).toBe(S);
    expect(last.where.OR).toEqual([g]);
  });

  it("écarte une société où le rôle n'est plus suffisant", async () => {
    mockAuthSession("GESTIONNAIRE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: S, society: { name: "SCI Test" } }] as never);
    const result = await getBillingConsistencyReport();
    expect(result).toEqual({ success: true, data: [] });
    expect(prismaMock.invoice.findMany).not.toHaveBeenCalled();
  });
});
