import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { getBillingDiagnostic } from "./billing-diagnostic";

const S = "clh3x2z4k0000qh8g7z1y2v3t";
const AUTRE = "clh3x2z4k0000qh8g7z1y2v9z";

describe("getBillingDiagnostic", () => {
  it("refuse un utilisateur non connecté", async () => {
    mockUnauthenticated();
    const result = await getBillingDiagnostic({});
    expect(result.success).toBe(false);
    expect(prismaMock.lease.findMany).not.toHaveBeenCalled();
  });

  it("ne lit que les sociétés où l'utilisateur est administrateur", async () => {
    mockAuthSession("ADMIN_SOCIETE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
    const result = await getBillingDiagnostic({ month: "2026-11" });
    expect(result).toEqual({ success: true, data: { month: "2026-11", societies: [], societyId: null, rows: [] } });
    const args = prismaMock.userSociety.findMany.mock.calls[0]![0] as { where: { role: { in: string[] } } };
    expect(args.where.role.in).toEqual(["SUPER_ADMIN", "ADMIN_SOCIETE"]);
    expect(prismaMock.lease.findMany).not.toHaveBeenCalled();
    // Plus de lecture des sociétés « accessibles » (propriétaire, simple membre).
    expect(prismaMock.society.findMany).not.toHaveBeenCalled();
  });

  it("écarte une société où le rôle n'est plus suffisant", async () => {
    mockAuthSession("LECTURE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: S, society: { name: "SCI Test" } }] as never);
    const result = await getBillingDiagnostic({});
    expect(result.success).toBe(true);
    expect(result.data!.societies).toEqual([]);
    expect(prismaMock.lease.findMany).not.toHaveBeenCalled();
  });

  it("ignore un filtre visant une société non administrée", async () => {
    mockAuthSession("ADMIN_SOCIETE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: S, society: { name: "SCI Test" } }] as never);
    const result = await getBillingDiagnostic({ societyId: AUTRE });
    expect(result.success).toBe(true);
    expect(result.data!.rows).toEqual([]);
    expect(prismaMock.lease.findMany).not.toHaveBeenCalled();
  });

  it("borne chaque requête à la société contrôlée et assemble les lignes", async () => {
    mockAuthSession("ADMIN_SOCIETE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: S, society: { name: "SCI Test" } }] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "l1",
        currentRentHT: 800,
        tenant: { firstName: "Ana", lastName: "Lopez", companyName: null, entityType: "PERSONNE_PHYSIQUE", email: "ana@example.com", billingEmail: null },
        lot: { number: "A1", building: { name: "Résidence" } },
      },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "f1", leaseId: "l1", invoiceNumber: "F-1", status: "ENVOYEE", sentAt: new Date("2026-11-02"), sentBy: "x", totalTTC: 800, emailDeliveryStatus: null, resendEmailId: null },
    ] as never);
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      { invoiceId: "f1", status: "DELIVERED", recipientEmail: "ana@example.com", sentAt: new Date("2026-11-02") },
    ] as never);
    prismaMock.reminder.findMany.mockResolvedValue([{ leaseId: "l1" }] as never);

    const result = await getBillingDiagnostic({ month: "2026-11", societyId: S });
    expect(result.success).toBe(true);
    const row = result.data!.rows[0]!;
    expect(row).toMatchObject({ leaseId: "l1", societyName: "SCI Test", tenantName: "Ana Lopez", lotLabel: "Résidence — Lot A1", reminders: 1 });
    expect(row.invoice?.id).toBe("f1");
    expect(row.proofs).toHaveLength(1);
    expect((prismaMock.lease.findMany.mock.calls[0]![0] as { where: { societyId: unknown } }).where.societyId).toBe(S);
    expect((prismaMock.invoice.findMany.mock.calls[0]![0] as { where: { societyId: unknown } }).where.societyId).toBe(S);
    expect((prismaMock.reminder.findMany.mock.calls[0]![0] as { where: { lease: { societyId: unknown } } }).where.lease.societyId).toBe(S);
  });

  it("remplace un mois mal formé par le mois courant", async () => {
    mockAuthSession("ADMIN_SOCIETE", S);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
    const result = await getBillingDiagnostic({ month: "2026-13" });
    expect(result.data!.month).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
    expect(result.data!.month).not.toBe("2026-13");
  });

  it("la page passe par l'action et ne lit plus la base directement", () => {
    const source = readFileSync(resolve(__dirname, "../app/(app)/administration/diagnostic-facturation/page.tsx"), "utf8");
    expect(source).toContain("getBillingDiagnostic(");
    expect(source).not.toMatch(/from "@\/lib\/prisma"/);
  });
});
