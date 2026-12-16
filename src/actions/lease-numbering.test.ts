import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { UserRole } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { getLeaseNumberingSettings, updateLeasePrefix } from "./lease-numbering";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getLeaseNumberingSettings", () => {
  it("renvoie le préfixe enregistré, le préfixe proposé et le compteur", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findUnique.mockResolvedValue({
      name: "SCI Les Orchidées",
      leasePrefix: null,
      nextLeaseNumber: 27,
      leaseNumberYear: 2026,
    } as never);
    const r = await getLeaseNumberingSettings("society-1");
    expect(r).toEqual({
      success: true,
      data: { leasePrefix: null, suggestedPrefix: "ORC", nextLeaseNumber: 27, leaseNumberYear: 2026 },
    });
  });

  it("refusé sans le rôle ADMIN_SOCIETE", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await getLeaseNumberingSettings("society-1");
    expect(r.success).toBe(false);
  });
});

describe("updateLeasePrefix", () => {
  it("non authentifié : refus", async () => {
    mockUnauthenticated();
    const r = await updateLeasePrefix({ societyId: "society-1", leasePrefix: "ORC" });
    expect(r.success).toBe(false);
    expect(prismaMock.society.update).not.toHaveBeenCalled();
  });

  it("préfixe invalide refusé côté serveur", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    for (const leasePrefix of ["O", "OR-C", "orc", "ABCDEFGHIJK", "OR C"]) {
      const r = await updateLeasePrefix({ societyId: "society-1", leasePrefix });
      expect(r.success).toBe(false);
      expect(r.error).toContain("2 à 10 caractères");
    }
    expect(prismaMock.society.update).not.toHaveBeenCalled();
  });

  it("GESTIONNAIRE : refus (ADMIN_SOCIETE au minimum)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    const r = await updateLeasePrefix({ societyId: "society-1", leasePrefix: "ORC" });
    expect(r.success).toBe(false);
    expect(prismaMock.society.update).not.toHaveBeenCalled();
  });

  it("enregistre le préfixe sans toucher aux baux ni au compteur, et l'inscrit au journal d'audit", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findUnique.mockResolvedValue({ leasePrefix: null } as never);
    prismaMock.society.update.mockResolvedValue({} as never);
    const r = await updateLeasePrefix({ societyId: "society-1", leasePrefix: "ORC" });
    expect(r).toEqual({ success: true, data: { leasePrefix: "ORC" } });
    expect(prismaMock.society.update).toHaveBeenCalledWith({ where: { id: "society-1" }, data: { leasePrefix: "ORC" } });
    expect(prismaMock.lease.updateMany).not.toHaveBeenCalled();
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: "society-1",
        action: "UPDATE",
        entity: "Society",
        details: expect.objectContaining({ field: "leasePrefix", previousLeasePrefix: null, leasePrefix: "ORC" }),
      }),
    );
  });

  it("préfixe inchangé : rien n'est écrit", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.society.findUnique.mockResolvedValue({ leasePrefix: "ORC" } as never);
    const r = await updateLeasePrefix({ societyId: "society-1", leasePrefix: "ORC" });
    expect(r.success).toBe(true);
    expect(prismaMock.society.update).not.toHaveBeenCalled();
    expect(createAuditLog).not.toHaveBeenCalled();
  });
});
