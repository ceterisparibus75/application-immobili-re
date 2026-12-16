import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { restoreTenant, getArchivedTenant } from "./tenant-restore";
import { createAuditLog } from "@/lib/audit";

const SOCIETY_ID = "society-1";
const TENANT_ID = "tenant-1";
const ARCHIVED_AT = new Date("2026-12-10T10:00:00Z");

function lockedRow(overrides: Record<string, unknown> = {}) {
  return [{ id: TENANT_ID, email: "camille@example.invalid", billingEmail: null, displayName: null, deletedAt: ARCHIVED_AT, ...overrides }];
}

function rawSql(): string {
  const call = prismaMock.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
  return call[0].join("?");
}

describe("restoreTenant", () => {
  beforeEach(() => {
    vi.mocked(createAuditLog).mockClear();
    prismaMock.$queryRaw.mockResolvedValue(lockedRow() as never);
    prismaMock.gdprRequest.findFirst.mockResolvedValue(null as never);
    prismaMock.tenant.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.tenant.count.mockResolvedValue(0 as never);
  });

  it("restaure un locataire archivé sous verrou, sans rouvrir le portail, avec journal d'audit", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);

    const r = await restoreTenant(SOCIETY_ID, TENANT_ID);

    expect(r).toEqual({ success: true, data: { tenantId: TENANT_ID } });
    expect(rawSql()).toMatch(/FROM "Tenant"[\s\S]*"societyId" = \?[\s\S]*FOR UPDATE/);
    const [, idArg, societyArg] = prismaMock.$queryRaw.mock.calls[0] as unknown as [unknown, string, string];
    expect([idArg, societyArg]).toEqual([TENANT_ID, SOCIETY_ID]);
    expect(prismaMock.tenant.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: TENANT_ID, societyId: SOCIETY_ID, deletedAt: { not: null }, NOT: expect.any(Array) }),
      data: { deletedAt: null, deletedBy: null, archivedReason: null, isActive: true },
    });
    expect(prismaMock.tenantPortalAccess.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.tenantPortalAccess.update).not.toHaveBeenCalled();
    expect(prismaMock.tenantPortalAccess.upsert).not.toHaveBeenCalled();
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      societyId: SOCIETY_ID,
      action: "UPDATE",
      entity: "Tenant",
      entityId: TENANT_ID,
      details: expect.objectContaining({ action: "RESTORE_TENANT", portalAccessRestored: false }),
    }));
  });

  it("refuse un locataire d'une autre société (anti-IDOR) sans rien écrire", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.$queryRaw.mockResolvedValue([] as never);

    const r = await restoreTenant(SOCIETY_ID, "tenant-autre-societe");

    expect(r).toEqual({ success: false, error: "Locataire introuvable" });
    expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("refuse un locataire qui n'est pas archivé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.$queryRaw.mockResolvedValue(lockedRow({ deletedAt: null }) as never);

    const r = await restoreTenant(SOCIETY_ID, TENANT_ID);

    expect(r).toEqual({ success: false, error: "Ce locataire n'est pas archivé." });
    expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["courriel anonymisé", { email: "anonymized_tenant-1@purge.rgpd" }],
    ["ancien préfixe d'anonymisation", { email: "anonymise-tenant-1@exemple.fr" }],
    ["nom anonymisé", { displayName: "Locataire anonymisé" }],
  ])("ne restaure JAMAIS un locataire anonymisé (%s)", async (_label, overrides) => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.$queryRaw.mockResolvedValue(lockedRow(overrides) as never);

    const r = await restoreTenant(SOCIETY_ID, TENANT_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/anonymisé au titre du RGPD/);
    expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
  });

  it("refuse si une demande d'effacement RGPD non refusée vise son courriel", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.gdprRequest.findFirst.mockResolvedValue({ id: "gdpr-1" } as never);

    const r = await restoreTenant(SOCIETY_ID, TENANT_ID);

    expect(prismaMock.gdprRequest.findFirst).toHaveBeenCalledWith({
      where: {
        societyId: SOCIETY_ID,
        requestType: "deletion",
        status: { in: ["pending", "processing", "interrupted", "files_pending", "completed"] },
        OR: [{ requesterEmail: { equals: "camille@example.invalid", mode: "insensitive" } }],
      },
      select: { id: true },
    });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/demande d'effacement RGPD/);
    expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
  });

  it("relecture adverse — la demande d'effacement est aussi rapprochée par le courriel de facturation", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.$queryRaw.mockResolvedValue(lockedRow({ billingEmail: " Compta@Exemple.invalid " }) as never);
    prismaMock.gdprRequest.findFirst.mockResolvedValue({ id: "gdpr-2" } as never);

    const r = await restoreTenant(SOCIETY_ID, TENANT_ID);

    expect(prismaMock.gdprRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: [
          { requesterEmail: { equals: "camille@example.invalid", mode: "insensitive" } },
          { requesterEmail: { equals: "compta@exemple.invalid", mode: "insensitive" } },
        ],
      }),
    }));
    expect(r.success).toBe(false);
    expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
  });

  it("relecture adverse — un locataire actif au même courriel : restauration faite, avertissement renvoyé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.tenant.count.mockResolvedValue(1 as never);

    const r = await restoreTenant(SOCIETY_ID, TENANT_ID);

    expect(r).toEqual({
      success: true,
      data: { tenantId: TENANT_ID, warning: "Un locataire actif a déjà ce courriel : vérifiez qu'il ne s'agit pas d'un doublon." },
    });
    expect(prismaMock.tenant.count).toHaveBeenCalledWith({
      where: {
        societyId: SOCIETY_ID,
        id: { not: TENANT_ID },
        deletedAt: null,
        email: { equals: "camille@example.invalid", mode: "insensitive" },
      },
    });
    expect(prismaMock.tenant.updateMany).toHaveBeenCalled();
  });

  it("concurrence : la mise à jour conditionnelle ne trouve plus la ligne → refus, pas d'audit", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.tenant.updateMany.mockResolvedValue({ count: 0 } as never);

    const r = await restoreTenant(SOCIETY_ID, TENANT_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/n'est plus archivé/);
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("refuse le rôle LECTURE (GESTIONNAIRE minimum, comme l'archivage)", async () => {
    mockAuthSession(UserRole.LECTURE);

    const r = await restoreTenant(SOCIETY_ID, TENANT_ID);

    expect(r.success).toBe(false);
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    expect(prismaMock.tenant.updateMany).not.toHaveBeenCalled();
  });
});

describe("getArchivedTenant", () => {
  it("ne lit que les locataires archivés de la société et signale l'anonymisation", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.tenant.findFirst.mockResolvedValue({
      id: TENANT_ID, entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: null, lastName: null,
      displayName: "Locataire anonymisé", email: "anonymized_tenant-1@purge.rgpd", deletedAt: ARCHIVED_AT, archivedReason: null,
    } as never);

    const tenant = await getArchivedTenant(SOCIETY_ID, TENANT_ID);

    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: TENANT_ID, societyId: SOCIETY_ID, deletedAt: { not: null } },
    }));
    expect(tenant?.anonymized).toBe(true);
  });
});
