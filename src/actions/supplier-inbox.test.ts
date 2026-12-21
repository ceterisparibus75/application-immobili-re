// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

const { revalidatePath, randomUUID, hash } = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  randomUUID: vi.fn()
    .mockReturnValueOnce("uuid-seed-1234")
    .mockReturnValueOnce("uuid-secret-5678")
    .mockReturnValue("uuid-generic"),
  hash: vi.fn().mockResolvedValue("hashed-secret"),
}));

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("crypto", () => ({ randomUUID }));
vi.mock("bcryptjs", () => ({
  default: { hash },
}));

import {
  getSupplierInboxConfig,
  reviewInbound,
  upsertSupplierInboxConfig,
} from "./supplier-inbox";

const SOCIETY_ID = "cm8m6m6m6000008l2a1bcdefg";

describe("supplier-inbox actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    randomUUID
      .mockReset()
      .mockReturnValueOnce("uuid-seed-1234")
      .mockReturnValueOnce("uuid-secret-5678")
      .mockReturnValue("uuid-generic");
    hash.mockResolvedValue("hashed-secret");
  });

  it("retourne une erreur de validation si un email est invalide", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);

    const result = await upsertSupplierInboxConfig(SOCIETY_ID, {
      notifyEmails: ["invalid-email"],
      isActive: true,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("Email invalide");
  });

  it("crée une config inbox si aucune n'existe", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.supplierInboxConfig.findUnique.mockResolvedValue(null);
    prismaMock.supplierInboxConfig.create.mockResolvedValue({
      id: "inbox-1",
      inboxEmail: "factures-1bcdefg-uuid@inbox.mygestia.immo",
    } as never);

    const result = await upsertSupplierInboxConfig(SOCIETY_ID, {
      notifyEmails: ["finance@example.com"],
      isActive: true,
    });

    expect(result).toEqual({
      success: true,
      data: {
        id: "inbox-1",
        inboxEmail: "factures-1bcdefg-uuid@inbox.mygestia.immo",
      },
    });
    expect(prismaMock.supplierInboxConfig.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        societyId: SOCIETY_ID,
        inboxSlug: "uuidseed1234",
        inboxEmail: "factures-uuidseed1234@inbox.mygestia.immo",
        notifyEmails: ["finance@example.com"],
        isActive: true,
      }),
    });
    expect(revalidatePath).toHaveBeenCalledWith("/parametres/facturation");
  });

  it("retourne null en lecture silencieuse si non authentifié", async () => {
    mockUnauthenticated();

    const result = await getSupplierInboxConfig(SOCIETY_ID);

    expect(result).toBeNull();
  });

  it("refuse la validation sans session", async () => {
    mockUnauthenticated();
    await expect(reviewInbound(SOCIETY_ID,"a","trust")).rejects.toThrow();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("refuse une décision inconnue", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    await expect(reviewInbound(SOCIETY_ID,"a","trust")).rejects.toThrow("Choix invalide");
    await expect(reviewInbound(SOCIETY_ID,"a","other")).rejects.toThrow("Choix invalide");
  });

  it("met à jour la config inbox si elle existe déjà", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.supplierInboxConfig.findUnique.mockResolvedValue({
      id: "inbox-1",
      inboxEmail: "factures-existing@inbox.mygestia.immo",
    } as never);
    prismaMock.supplierInboxConfig.update.mockResolvedValue({
      id: "inbox-1",
      inboxEmail: "factures-existing@inbox.mygestia.immo",
    } as never);

    const result = await upsertSupplierInboxConfig(SOCIETY_ID, {
      notifyEmails: ["updated@example.com"],
      isActive: false,
    });

    expect(result).toEqual({
      success: true,
      data: { id: "inbox-1", inboxEmail: "factures-existing@inbox.mygestia.immo" },
    });
    expect(prismaMock.supplierInboxConfig.update).toHaveBeenCalledWith({
      where: { societyId: SOCIETY_ID },
      data: { notifyEmails: ["updated@example.com"], isActive: false },
    });
    expect(prismaMock.supplierInboxConfig.create).not.toHaveBeenCalled();
  });

  it("retourne non authentifié pour upsertSupplierInboxConfig (ligne 73)", async () => {
    mockUnauthenticated();
    const result = await upsertSupplierInboxConfig(SOCIETY_ID, { notifyEmails: [], isActive: true });
    expect(result.success).toBe(false);
  });

  it("retourne ForbiddenError pour upsertSupplierInboxConfig (ligne 74)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const result = await upsertSupplierInboxConfig(SOCIETY_ID, { notifyEmails: [], isActive: true });
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne une erreur générique si la BDD échoue dans upsertSupplierInboxConfig (lignes 75-76)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.supplierInboxConfig.findUnique.mockRejectedValue(new Error("DB error"));
    const result = await upsertSupplierInboxConfig(SOCIETY_ID, { notifyEmails: [], isActive: true });
    expect(result).toEqual({ success: false, error: "Erreur lors de la mise à jour de la configuration" });
  });

  it("retourne null si la BDD échoue dans getSupplierInboxConfig (lignes 108-109)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.supplierInboxConfig.findUnique.mockRejectedValue(new Error("DB error"));
    const result = await getSupplierInboxConfig(SOCIETY_ID);
    expect(result).toBeNull();
  });

  it("retourne la config inbox si authentifié", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.supplierInboxConfig.findUnique.mockResolvedValue({
      id: "inbox-1",
      inboxEmail: "factures-abc@inbox.mygestia.immo",
      inboxSlug: "abc",
      isActive: true,
      notifyEmails: ["admin@example.com"],
    } as never);

    const result = await getSupplierInboxConfig(SOCIETY_ID);

    expect(result).toEqual({
      id: "inbox-1",
      inboxEmail: "factures-abc@inbox.mygestia.immo",
      inboxSlug: "abc",
      isActive: true,
      notifyEmails: ["admin@example.com"],
    });
  });
});
