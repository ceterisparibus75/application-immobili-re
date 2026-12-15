import { describe, it, expect } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { getBillingConsistencyReport } from "./billing-consistency";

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
    ]);
    for (const call of prismaMock.invoice.findMany.mock.calls) {
      const where = (call[0] as { where: { societyId: unknown } }).where;
      expect(where.societyId).toBe(S);
    }
    // Lecture seule : aucune écriture.
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("écarte une société où le rôle n'est plus suffisant", async () => {
    mockAuthSession("GESTIONNAIRE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: S, society: { name: "SCI Test" } }] as never);
    const result = await getBillingConsistencyReport();
    expect(result).toEqual({ success: true, data: [] });
    expect(prismaMock.invoice.findMany).not.toHaveBeenCalled();
  });
});
