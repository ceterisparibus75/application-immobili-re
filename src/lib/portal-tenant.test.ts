// @vitest-environment node
import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { resolvePortalTenant } from "./portal-tenant";

const SESSION = { tenantId: "tenant-1", societyId: "society-1", email: "Locataire@Test.fr" };

const tenantRow = (overrides = {}) => ({
  id: "tenant-1",
  societyId: "society-1",
  email: "locataire@test.fr",
  billingEmail: null,
  mandataires: [],
  ...overrides,
});

describe("resolvePortalTenant", () => {
  it("résout le locataire du JWT (tenantId), actif, non supprimé, accès portail actif", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(tenantRow() as never);

    const ctx = await resolvePortalTenant(SESSION);

    expect(ctx).toEqual({ tenantId: "tenant-1", societyId: "society-1", email: "locataire@test.fr" });
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "tenant-1",
          societyId: "society-1",
          isActive: true,
          deletedAt: null,
          portalAccess: { is: { isActive: true } },
        },
      })
    );
    // Jamais de recherche par email à travers les sociétés.
    expect(prismaMock.tenant.findMany).not.toHaveBeenCalled();
  });

  it("retourne null si l'accès portail est révoqué / le locataire supprimé", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    expect(await resolvePortalTenant(SESSION)).toBeNull();
  });

  it("retourne null si l'email de session n'est plus habilité pour ce locataire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(tenantRow({ email: "nouvel-email@test.fr" }) as never);
    expect(await resolvePortalTenant(SESSION)).toBeNull();
  });

  it("accepte l'email de facturation du locataire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(
      tenantRow({ email: "autre@test.fr", billingEmail: "locataire@test.fr" }) as never
    );
    expect(await resolvePortalTenant(SESSION)).not.toBeNull();
  });

  it("accepte un mandataire encore habilité (canAccessPortal)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(
      tenantRow({ email: "autre@test.fr", mandataires: [{ id: "m-1" }] }) as never
    );
    const ctx = await resolvePortalTenant({ tenantId: "tenant-1", societyId: "society-1", email: "comptable@cabinet.fr" });
    expect(ctx?.tenantId).toBe("tenant-1");
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          mandataires: expect.objectContaining({
            where: { email: { equals: "comptable@cabinet.fr", mode: "insensitive" }, canAccessPortal: true },
          }),
        }),
      })
    );
  });

  it("refuse un changement de société du locataire en cours de session", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(tenantRow({ societyId: "society-2" }) as never);
    expect(await resolvePortalTenant(SESSION)).toBeNull();
  });

  it("retourne null sans session", async () => {
    expect(await resolvePortalTenant(null)).toBeNull();
    expect(prismaMock.tenant.findFirst).not.toHaveBeenCalled();
  });
});
