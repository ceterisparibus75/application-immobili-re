import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { setTenantInsuranceExpiry } from "./tenant-insurance";

const SOCIETY_ID = "society-1";

describe("setTenantInsuranceExpiry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "t-1", insuranceUploadedAt: new Date("2026-10-01"), insuranceExpiresAt: null } as never);
    prismaMock.tenant.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("le gestionnaire complète l'échéance d'une attestation déposée sans date ; les relances repartent", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);

    const result = await setTenantInsuranceExpiry(SOCIETY_ID, "t-1", "2027-09-30");

    expect(result).toEqual({ success: true });
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "t-1", societyId: SOCIETY_ID, deletedAt: null } })
    );
    expect(prismaMock.tenant.updateMany).toHaveBeenCalledWith({
      where: { id: "t-1", societyId: SOCIETY_ID, insuranceUploadedAt: { not: null } },
      data: { insuranceExpiresAt: new Date("2027-09-30T00:00:00.000Z"), insuranceReminderSentAt: null },
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "Tenant", entityId: "t-1", action: "UPDATE" })
    );
  });

  it("mêmes contrôles que le portail : date absente, échue ou trop lointaine refusée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    for (const value of ["", "2026-12-16", "2030-01-01", "31/12/2027"]) {
      const result = await setTenantInsuranceExpiry(SOCIETY_ID, "t-1", value);
      expect(result.success).toBe(false);
    }
    expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
  });

  it("aucune attestation déposée : refus", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "t-1", insuranceUploadedAt: null, insuranceExpiresAt: null } as never);
    const result = await setTenantInsuranceExpiry(SOCIETY_ID, "t-1", "2027-09-30");
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/Aucune attestation/) });
    expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
  });

  it("locataire d'une autre société : introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    const result = await setTenantInsuranceExpiry(SOCIETY_ID, "t-x", "2027-09-30");
    expect(result).toEqual({ success: false, error: "Locataire introuvable" });
  });

  it("rôle insuffisant ou non connecté : refus", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    expect((await setTenantInsuranceExpiry(SOCIETY_ID, "t-1", "2027-09-30")).success).toBe(false);
    mockUnauthenticated();
    expect((await setTenantInsuranceExpiry(SOCIETY_ID, "t-1", "2027-09-30")).success).toBe(false);
    expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
  });
});
