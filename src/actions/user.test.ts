// @vitest-environment node
vi.mock("@/lib/admin-grant", () => ({ adminGrantError: vi.fn().mockResolvedValue(null) }));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { buildMembership } from "@/test/factories";
import { UserRole } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { auth } from "@/lib/auth";

const { revalidatePath, checkSubscriptionActive, checkUserLimit, getUserSeatLimit } = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  checkSubscriptionActive: vi.fn(),
  checkUserLimit: vi.fn(),
  getUserSeatLimit: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/plan-limits", () => ({
  checkSubscriptionActive,
  checkUserLimit,
  getUserSeatLimit,
  userEndOfPeriodWarning: vi.fn(async () => null),
}));
vi.mock("@/lib/email", () => ({
  sendNewUserInviteEmail: vi.fn().mockResolvedValue({ success: true, emailId: "email-test" }),
}));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/env", () => ({
  env: { AUTH_URL: "https://app.test" },
}));

const mockBcryptCompare = vi.hoisted(() => vi.fn().mockResolvedValue(true));
const mockBcryptHash = vi.hoisted(() => vi.fn().mockResolvedValue("hashed-password"));
vi.mock("bcryptjs", () => ({ compare: mockBcryptCompare, hash: mockBcryptHash }));

const mockRandomBytes = vi.hoisted(() => vi.fn().mockReturnValue({ toString: () => "random-token" }));
vi.mock("crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("crypto")>()),
  randomBytes: mockRandomBytes,
}));

import { sendNewUserInviteEmail } from "@/lib/email";
import { hashResetToken, RESET_LINK_SCOPE } from "@/lib/reset-token";
import { env } from "@/lib/env";

import {
  assignUserToSociety,
  removeUserFromSociety,
  toggleEmailCopy,
  updateModulePermissions,
  changePassword,
  createUser,
  deleteUser,
  getUsersNotInSociety,
  getUsers,
  getModulePermissions,
  resetModulePermissions,
  getAllManagedUsers,
  resendInvitation,
} from "./user";

const SOCIETY_ID = "cm8m6m6m6000008l2a1bcdefg";
const USER_ID = "cm8m6m6m6000008l2a1bcdefh";

/** La cible n'est pas encore membre de la société (l'appelant, « user-1 », en est administrateur). */
function targetNotYetMember() {
  const admin = buildMembership(UserRole.ADMIN_SOCIETE, { societyId: SOCIETY_ID });
  prismaMock.userSociety.findUnique.mockImplementation((async (args: { where: { userId_societyId: { userId: string } } }) =>
    args.where.userId_societyId.userId === "user-1" ? admin : null) as never);
}

describe("user admin actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkSubscriptionActive.mockResolvedValue({ active: true });
    checkUserLimit.mockResolvedValue({ allowed: true });
  });

  it("retourne une erreur si non authentifié pour assigner un utilisateur", async () => {
    mockUnauthenticated();

    const result = await assignUserToSociety({
      userId: USER_ID,
      societyId: SOCIETY_ID,
      role: "GESTIONNAIRE",
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("authentifié");
  });

  it("change le rôle d'un membre existant sans contrôler le plafond (A234)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    // Cloisonnement : la cible est membre d'une société administrée par l'appelant.
    prismaMock.userSociety.findMany
      .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never)
      .mockResolvedValueOnce([{ userId: USER_ID }] as never);

    const result = await assignUserToSociety({
      userId: USER_ID,
      societyId: SOCIETY_ID,
      role: "GESTIONNAIRE",
    });

    expect(result).toEqual({ success: true });
    expect(checkSubscriptionActive).toHaveBeenCalledWith(SOCIETY_ID);
    expect(checkUserLimit).not.toHaveBeenCalled();
    expect(prismaMock.userSociety.upsert).toHaveBeenCalledWith({
      where: {
        userId_societyId: { userId: USER_ID, societyId: SOCIETY_ID },
      },
      create: { userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" },
      update: { role: "GESTIONNAIRE" },
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        entity: "UserSociety",
        entityId: `${USER_ID}-${SOCIETY_ID}`,
      })
    );
  });

  it("refuse de rattacher un utilisateur d'un autre client (cloisonnement)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findMany
      .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never)
      .mockResolvedValueOnce([{ userId: "user-1" }] as never);

    const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
    expect(result).toEqual({ success: false, error: "Utilisateur introuvable" });
    expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
  });

  it("refuse à un administrateur de société de retirer un super-administrateur", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValueOnce({ role: "ADMIN_SOCIETE" } as never);
    prismaMock.userSociety.findUnique.mockResolvedValueOnce({ role: "SUPER_ADMIN" } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ role: "ADMIN_SOCIETE" }] as never);

    const result = await removeUserFromSociety(USER_ID, SOCIETY_ID);
    expect(result.success).toBe(false);
    expect(prismaMock.userSociety.delete).not.toHaveBeenCalled();
  });

  it("empêche de se retirer soi-même d'une société", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);

    const result = await removeUserFromSociety("user-1", SOCIETY_ID);

    expect(result).toEqual({
      success: false,
      error: "Vous ne pouvez pas vous retirer vous-même",
    });
    expect(prismaMock.userSociety.delete).not.toHaveBeenCalled();
  });

  it("empêche de modifier ses propres permissions module", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(auth as any).mockResolvedValue({
      user: { id: USER_ID, email: "admin@example.com", name: "Admin" },
      expires: new Date(Date.now() + 86400000).toISOString(),
    });
    prismaMock.userSociety.findUnique.mockResolvedValue({
      userId: USER_ID,
      societyId: SOCIETY_ID,
      role: "ADMIN_SOCIETE",
      modulePermissions: null,
    } as never);

    const result = await updateModulePermissions({
      userId: USER_ID,
      societyId: SOCIETY_ID,
      modulePermissions: {
        rapports: ["read"],
      },
    });

    expect(result).toEqual({
      success: false,
      error: "Vous ne pouvez pas modifier vos propres permissions",
    });
  });

  it("retourne UnauthenticatedActionError si non authentifié pour toggleEmailCopy (ligne 811)", async () => {
    mockUnauthenticated();
    const result = await toggleEmailCopy(USER_ID, SOCIETY_ID, true);
    expect(result.success).toBe(false);
  });

  it("retourne Accès refusé si l'utilisateur n'est pas membre de la société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null);

    const result = await toggleEmailCopy(USER_ID, SOCIETY_ID, true);
    expect(result).toEqual({ success: false, error: "Accès refusé" });
  });

  it("empêche un non-admin de modifier la copie email d'un autre utilisateur", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue({
      userId: "user-1",
      societyId: SOCIETY_ID,
      role: "GESTIONNAIRE",
    } as never);

    const result = await toggleEmailCopy(USER_ID, SOCIETY_ID, true);

    expect(result).toEqual({
      success: false,
      error: "Vous ne pouvez modifier cette option que pour votre propre compte",
    });
  });

  it("permet à un admin de modifier la copie email d'un autre utilisateur", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue({
      userId: "user-1",
      societyId: SOCIETY_ID,
      role: "ADMIN_SOCIETE",
    } as never);

    const result = await toggleEmailCopy(USER_ID, SOCIETY_ID, true);

    expect(result).toEqual({ success: true });
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { emailCopyEnabled: true },
    });
  });

  it("toggleEmailCopy retourne une erreur generique si la BDD echoue (lignes 813-814)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockRejectedValue(new Error("DB crash"));
    const result = await toggleEmailCopy(USER_ID, SOCIETY_ID, true);
    expect(result.success).toBe(false);
    expect(result.error).toContain("modification");
  });

  it("assignUserToSociety passe par requireSuperAdmin si role=SUPER_ADMIN (ligne 226)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValue([
      { userId: "user-1", societyId: SOCIETY_ID, role: "SUPER_ADMIN" },
    ] as never);

    const result = await assignUserToSociety({
      userId: USER_ID,
      societyId: SOCIETY_ID,
      role: "SUPER_ADMIN",
    });
    expect(result.success).toBe(true);
  });

  it("assignUserToSociety retourne une erreur si abonnement inactif (ligne 220)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    checkSubscriptionActive.mockResolvedValueOnce({ active: false, message: "Abonnement expiré" });
    const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Abonnement");
  });

  it("assignUserToSociety retourne une erreur si quota utilisateurs dépassé pour un nouveau membre", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    targetNotYetMember();
    prismaMock.userSociety.findMany
      .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never)
      .mockResolvedValueOnce([{ userId: USER_ID }] as never);
    checkUserLimit.mockResolvedValueOnce({ allowed: false, message: "Quota atteint" });
    const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Quota");
  });

  it("assignUserToSociety retourne une erreur si input Zod invalide (lignes 207-209)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    const result = await assignUserToSociety({ userId: "not-a-cuid", societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
    expect(result.success).toBe(false);
  });

  it("assignUserToSociety retourne une erreur ForbiddenError (ligne 253-254)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
    expect(result.success).toBe(false);
  });

  it("assignUserToSociety retourne une erreur generique si la BDD echoue (lignes 256-257)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.upsert.mockRejectedValue(new Error("DB crash"));
    const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("assignation");
  });
});

// ── changePassword ────────────────────────────────────────────────

describe("changePassword", () => {
  const validInput = {
    currentPassword: "OldPassword123!",
    newPassword: "NewPassword456!",
    confirmPassword: "NewPassword456!",
  };

  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    mockBcryptCompare.mockResolvedValue(true);
    mockBcryptHash.mockResolvedValue("new-hashed-password");
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await changePassword(validInput);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si les mots de passe ne correspondent pas", async () => {
    const result = await changePassword({ ...validInput, confirmPassword: "DifferentPassword999!" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("correspondent pas");
  });

  it("retourne une erreur si le mot de passe actuel est incorrect", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      passwordHash: "old-hash",
    } as never);
    mockBcryptCompare.mockResolvedValue(false);

    const result = await changePassword(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toContain("incorrect");
  });

  it("change le mot de passe avec succès", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      passwordHash: "old-hash",
    } as never);
    prismaMock.user.update.mockResolvedValue({ id: "user-1" } as never);

    const result = await changePassword(validInput);
    expect(result.success).toBe(true);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { passwordHash: "new-hashed-password", sessionVersion: { increment: 1 }, resetToken:null, resetTokenExpiresAt:null } })
    );
  });

  it("retourne une erreur si l'utilisateur est introuvable (ligne 371)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null as never);
    const result = await changePassword(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toContain("introuvable");
  });

  it("retourne une erreur generique si la BDD echoue (lignes 390-391)", async () => {
    prismaMock.user.findUnique.mockRejectedValue(new Error("DB crash"));
    const result = await changePassword(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toContain("mot de passe");
  });
});

// ── deleteUser ────────────────────────────────────────────────────

describe("deleteUser", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    // Simuler un accès SUPER_ADMIN via userSociety
    prismaMock.userSociety.findMany.mockResolvedValue([
      { userId: "user-1", societyId: SOCIETY_ID, role: "SUPER_ADMIN" },
    ] as never);
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await deleteUser(USER_ID);
    expect(result.success).toBe(false);
  });

  it("bloque la suppression de son propre compte (user-1 = session courante)", async () => {
    // "user-1" est l'ID de la session active dans mockAuthSession
    const result = await deleteUser("user-1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("propre compte");
  });

  it("retourne une erreur si l'utilisateur est introuvable", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const result = await deleteUser(USER_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("introuvable");
  });

  it("supprime l'utilisateur avec succès", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: USER_ID,
      email: "target@example.com",
    } as never);
    prismaMock.$transaction.mockResolvedValue([]);

    const result = await deleteUser(USER_ID);
    expect(result.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
  });

  it("retourne une erreur ForbiddenError si non SUPER_ADMIN (lignes 341-342)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValue([
      { userId: "user-1", societyId: SOCIETY_ID, role: "GESTIONNAIRE" },
    ] as never);
    const result = await deleteUser(USER_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (lignes 344-345)", async () => {
    prismaMock.user.findUnique.mockRejectedValue(new Error("DB crash"));
    const result = await deleteUser(USER_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("suppression");
  });
});

// ── getUsersNotInSociety ──────────────────────────────────────────

describe("getUsersNotInSociety", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getUsersNotInSociety(SOCIETY_ID);
    expect(result).toEqual([]);
  });

  it("retourne les utilisateurs non membres de la société", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findMany
      .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never) // sociétés administrées
      .mockResolvedValueOnce([{ userId: "user-1" }, { userId: USER_ID }] as never) // leurs membres
      .mockResolvedValueOnce([{ userId: "user-1" }] as never); // déjà dans la société
    prismaMock.user.findMany.mockResolvedValue([
      { id: USER_ID, email: "other@example.com", name: "Other User" },
    ] as never);

    const result = await getUsersNotInSociety(SOCIETY_ID);
    expect(result).toHaveLength(1);
    // Cloisonnement : seuls les membres des sociétés administrées par l'appelant sont proposés.
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { notIn: ["user-1"], in: ["user-1", USER_ID] } }),
      })
    );
  });
});

// ── getUsers ──────────────────────────────────────────────────────

describe("getUsers", () => {
  it("retourne [] si societyId fourni mais accès refusé (ligne 425)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await getUsers(SOCIETY_ID);
    expect(result).toEqual([]);
  });

  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getUsers(SOCIETY_ID);
    expect(result).toEqual([]);
  });

  it("retourne les membres d'une société donnée", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValue([
      {
        role: "GESTIONNAIRE",
        user: { id: USER_ID, email: "u@example.com", name: "U", firstName: null, isActive: true, lastLoginAt: null, createdAt: new Date(), emailCopyEnabled: false },
      },
    ] as never);

    const result = await getUsers(SOCIETY_ID);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: USER_ID, role: "GESTIONNAIRE" });
  });

  it("retourne tous les utilisateurs en mode SUPER_ADMIN sans societyId (lignes 453-455)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValue([
      { userId: "user-1", societyId: SOCIETY_ID, role: "SUPER_ADMIN" },
    ] as never);
    prismaMock.user.findMany.mockResolvedValue([
      { id: USER_ID, email: "u@example.com", name: "U", firstName: null, isActive: true, lastLoginAt: null, createdAt: new Date() },
    ] as never);
    const result = await getUsers();
    expect(Array.isArray(result)).toBe(true);
  });
});

// ── getModulePermissions ──────────────────────────────────────────

describe("getModulePermissions", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si l'utilisateur n'est pas membre", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE", modulePermissions: null } as never)
      .mockResolvedValueOnce(null as never);
    const r = await getModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("non membre");
  });

  it("retourne les permissions par défaut si aucune personnalisation", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE", modulePermissions: null } as never)
      .mockResolvedValueOnce({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE", modulePermissions: null } as never);
    const r = await getModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(true);
    expect(r.data?.role).toBe("GESTIONNAIRE");
    expect(r.data?.isCustom).toBe(false);
  });

  it("retourne une erreur ForbiddenError (lignes 508-509)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const r = await getModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (lignes 511-512)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockRejectedValue(new Error("DB crash"));
    const r = await getModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("permissions");
  });
});

// ── resetModulePermissions ────────────────────────────────────────

describe("resetModulePermissions – erreurs supplémentaires", () => {
  it("retourne ForbiddenError si rôle insuffisant (ligne 632)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    const r = await resetModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("retourne une erreur générique si la BDD échoue (lignes 635-636)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockRejectedValue(new Error("DB crash"));
    const r = await resetModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("permissions");
  });
});

describe("resetModulePermissions", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await resetModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si l'utilisateur n'est pas membre", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE", modulePermissions: null } as never)
      .mockResolvedValueOnce(null as never);
    const r = await resetModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("non membre");
  });

  it("réinitialise les permissions avec succès", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE", modulePermissions: null } as never)
      .mockResolvedValueOnce({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE", modulePermissions: { locataires: ["read"] } } as never);
    prismaMock.userSociety.update.mockResolvedValue({} as never);
    const r = await resetModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.userSociety.update).toHaveBeenCalledOnce();
  });
});

// ── getAllManagedUsers ─────────────────────────────────────────────

describe("getAllManagedUsers", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getAllManagedUsers();
    expect(r.success).toBe(false);
  });

  it("retourne une liste vide si aucun propriétaire", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.proprietaire.findMany.mockResolvedValue([] as never);
    const r = await getAllManagedUsers();
    expect(r.success).toBe(true);
    expect(r.data?.users).toHaveLength(0);
    expect(r.data?.societies).toHaveLength(0);
  });
});

// ── resendInvitation ──────────────────────────────────────────────

/** L'appelant administre SOCIETY_ID, dont USER_ID est membre (visibilité). */
function mockAdminVisibility(memberIds: string[] = [USER_ID]) {
  prismaMock.userSociety.findMany.mockImplementation((async (args: { where: { userId?: string } }) =>
    args.where.userId
      ? [{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }]
      : memberIds.map((userId) => ({ userId }))) as never);
}

describe("resendInvitation", () => {
  beforeEach(() => {
    vi.mocked(sendNewUserInviteEmail).mockResolvedValue({ success: true } as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await resendInvitation(USER_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si pas de droits admin", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
    const r = await resendInvitation(USER_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("insuffisants");
  });

  it("erreur si utilisateur introuvable", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    mockAdminVisibility();
    prismaMock.user.findUnique.mockResolvedValue(null as never);
    const r = await resendInvitation(USER_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("introuvable");
  });

  it("erreur si l'utilisateur a déjà activé son compte", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    mockAdminVisibility();
    prismaMock.user.findUnique.mockResolvedValue({
      id: USER_ID, email: "u@example.com", name: "U", firstName: null,
      lastLoginAt: new Date(),
    } as never);
    const r = await resendInvitation(USER_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("activé son compte");
  });

  it("renvoie l'invitation avec succès et note l'envoi sur le rattachement", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    mockAdminVisibility();
    prismaMock.user.findUnique.mockResolvedValue({
      id: USER_ID, email: "u@example.com", name: "Alice", firstName: "Marie", lastLoginAt: null,
    } as never);
    prismaMock.user.update.mockResolvedValue({ id: USER_ID } as never);

    const r = await resendInvitation(USER_ID);

    expect(r).toEqual({ success: true });
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: USER_ID } })
    );
    expect(sendNewUserInviteEmail).toHaveBeenCalledWith(expect.objectContaining({ name: "Alice Marie" }));
    expect(prismaMock.userSociety.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, societyId: { in: [SOCIETY_ID] } },
      data: { invitationSentAt: expect.any(Date), invitationError: null },
    });
  });

  it("tombe sur l'adresse si nom et prénom sont absents", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    mockAdminVisibility();
    prismaMock.user.findUnique.mockResolvedValue({
      id: USER_ID, email: "u@example.com", name: null, firstName: null, lastLoginAt: null,
    } as never);
    const r = await resendInvitation(USER_ID);
    expect(r).toEqual({ success: true });
    expect(sendNewUserInviteEmail).toHaveBeenCalledWith(expect.objectContaining({ name: "u@example.com" }));
  });

  it("retourne une erreur generique si la BDD echoue dans resendInvitation", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findMany.mockRejectedValue(new Error("DB crash"));
    const r = await resendInvitation(USER_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("invitation");
  });
});

// ── createUser ────────────────────────────────────────────────────

/** Société et rôle de rattachement, désormais fournis à la création (17/12/2026). */
const RATTACHEMENT = { societyId: SOCIETY_ID, role: "GESTIONNAIRE" as const };

describe("createUser", () => {
  const base = { name: "Alice", email: "alice@example.com", societyId: SOCIETY_ID, role: "GESTIONNAIRE" as const };

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: SOCIETY_ID, userId: USER_ID, role: "ADMIN_SOCIETE" }] as never);
    checkSubscriptionActive.mockResolvedValue({ active: true });
    checkUserLimit.mockResolvedValue({ allowed: true });
    getUserSeatLimit.mockResolvedValue({ limited: false });
    vi.mocked(sendNewUserInviteEmail).mockResolvedValue({ success: true, emailId: "email-test" } as never);
    mockBcryptHash.mockResolvedValue("hashed-pwd");
    mockRandomBytes.mockReturnValue({ toString: () => "random-token" });
    prismaMock.society.findUnique.mockResolvedValue({ name: "SCI Soleil" } as never);
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await createUser(base);
    expect(r.success).toBe(false);
  });

  it("retourne une erreur si l'appelant n'administre pas la société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
    const r = await createUser(base);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Permissions insuffisantes pour cette action");
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur de validation si l'email est invalide ou la société absente", async () => {
    expect((await createUser({ ...base, email: "not-an-email" })).success).toBe(false);
    expect((await createUser({ ...base, societyId: "" })).success).toBe(false);
  });

  it("retourne une erreur de validation sans société de rattachement", async () => {
    const r = await createUser({ name: "Alice", email: "alice@example.com" } as never);
    expect(r.success).toBe(false);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("un administrateur de société ne crée pas de super-administrateur", async () => {
    prismaMock.userSociety.findFirst.mockResolvedValue(null as never);
    const r = await createUser({ name: "Alice", email: "alice@example.com", societyId: SOCIETY_ID, role: "SUPER_ADMIN" });
    expect(r.success).toBe(false);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("protège une invitation en attente hors du périmètre administré", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, lastLoginAt: null } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([]);
    expect((await createUser(base)).success).toBe(false);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
    expect(sendNewUserInviteEmail).not.toHaveBeenCalled();
  });

  it("renvoie l'invitation (nouveau lien) si l'email existe mais sans lastLoginAt", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, lastLoginAt: null } as never);
    prismaMock.user.update.mockResolvedValue({ id: USER_ID } as never);

    const r = await createUser({ name: "Alice", firstName: "Marie", email: "alice@example.com", ...RATTACHEMENT });

    expect(r).toEqual({ success: true, data: { id: USER_ID } });
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: USER_ID, lastLoginAt: null }), data: expect.objectContaining({ resetToken: hashResetToken("random-token", RESET_LINK_SCOPE) }) })
    );
    expect(vi.mocked(sendNewUserInviteEmail)).toHaveBeenCalledWith(
      expect.objectContaining({ to: "alice@example.com", name: "Alice Marie", resetUrl: "https://app.test/reset-password#token=random-token" })
    );
  });

  it("retourne l'utilisateur existant si l'email est déjà actif", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, lastLoginAt: new Date() } as never);

    const r = await createUser({ name: "Alice", email: "alice@example.com", ...RATTACHEMENT });

    expect(r).toEqual({ success: true, data: { id: USER_ID, alreadyActive: true } });
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(vi.mocked(sendNewUserInviteEmail)).not.toHaveBeenCalled();
  });

  it("compte déjà actif non membre : sans courriel, rattachement laissé à assignUserToSociety (cloisonnement)", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: USER_ID, lastLoginAt: new Date() } as never);
    prismaMock.userSociety.findUnique.mockImplementation((async (args: { where: { userId_societyId: { userId: string } } }) =>
      args.where.userId_societyId.userId === USER_ID ? null : { role: "ADMIN_SOCIETE", societyId: SOCIETY_ID, userId: "user-1" }) as never);

    const r = await createUser(base);

    expect(r).toEqual({ success: true, data: { id: USER_ID, alreadyActive: true } });
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
    expect(sendNewUserInviteEmail).not.toHaveBeenCalled();
  });

  it("crée un nouvel utilisateur, le rattache et envoie l'invitation", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null as never);
    prismaMock.user.create.mockResolvedValue({ id: USER_ID } as never);

    const r = await createUser({ ...base, firstName: "Marie" });

    expect(r).toEqual({ success: true, data: { id: USER_ID } });
    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: "alice@example.com", name: "Alice", firstName: "Marie" }),
      })
    );
    expect(prismaMock.userSociety.upsert).toHaveBeenCalledWith({
      where: { userId_societyId: { userId: USER_ID, societyId: SOCIETY_ID } },
      update: {},
      create: { userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" },
    });
    expect(sendNewUserInviteEmail).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Alice Marie", societyName: "SCI Soleil", resetUrl: "https://app.test/reset-password#token=random-token" })
    );
  });

  it("crée un nouvel utilisateur, le rattache à la société et envoie l'invitation", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null as never);
    prismaMock.user.create.mockResolvedValue({ id: USER_ID } as never);

    const r = await createUser({ name: "Alice", email: "Alice@Example.com", ...RATTACHEMENT });

    expect(r).toEqual({ success: true, data: { id: USER_ID } });
    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: "alice@example.com", name: "Alice", passwordHash: "hashed-pwd" }),
      })
    );
    expect(prismaMock.userSociety.upsert).toHaveBeenCalledWith({
      where: { userId_societyId: { userId: USER_ID, societyId: SOCIETY_ID } },
      update: {},
      create: { userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" },
    });
    expect(checkUserLimit).toHaveBeenCalledWith(SOCIETY_ID);
    expect(prismaMock.userSociety.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, societyId: SOCIETY_ID },
      data: expect.objectContaining({ invitationSentAt: expect.any(Date), invitationError: null }),
    });
  });

  it("plafond d'utilisateurs atteint : rien n'est créé", async () => {
    getUserSeatLimit.mockResolvedValue({ limited: true, maxUsers: 1, message: "Limite de 1 utilisateurs atteinte" });
    prismaMock.user.findUnique.mockResolvedValue(null as never);
    prismaMock.userSociety.count.mockResolvedValue(1 as never);
    const r = await createUser(base);
    expect(r).toEqual({ success: false, error: "Limite de 1 utilisateurs atteinte" });
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  // Même cas des deux branches fusionnées (A233 et dernier lot) : la trace d'échec porte sur
  // le rattachement de la société de création (`societyId` simple).
  it("exception de la messagerie : erreur avec le motif, invitation à renvoyer", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null as never);
    prismaMock.user.create.mockResolvedValue({ id: USER_ID } as never);
    vi.mocked(sendNewUserInviteEmail).mockRejectedValueOnce(new Error("SMTP KO"));

    const r = await createUser(base);

    expect(r.success).toBe(false);
    expect(r.error).toContain("SMTP KO");
    expect(r.error).toContain("reste à renvoyer");
    expect(r.data).toEqual({ id: USER_ID });
    expect(prismaMock.userSociety.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, societyId: SOCIETY_ID },
      data: { invitationError: "SMTP KO" },
    });
  });

  it("utilise localhost:3000 si AUTH_URL absent", async () => {
    (env as Record<string, unknown>).AUTH_URL = undefined;
    try {
      prismaMock.user.findUnique.mockResolvedValue(null as never);
      prismaMock.user.create.mockResolvedValue({ id: USER_ID } as never);
      const r = await createUser(base);
      expect(r.success).toBe(true);
      expect(vi.mocked(sendNewUserInviteEmail)).toHaveBeenCalledWith(
        expect.objectContaining({ appUrl: "http://localhost:3000" })
      );
    } finally {
      (env as Record<string, unknown>).AUTH_URL = "https://app.test";
    }
  });

  it("retourne une erreur generique si la BDD echoue dans createUser", async () => {
    prismaMock.user.findUnique.mockRejectedValue(new Error("DB crash"));
    const r = await createUser(base);
    expect(r.success).toBe(false);
    expect(r.error).toContain("utilisateur");
  });
});

// ── removeUserFromSociety success ────────────────────────────────

describe("removeUserFromSociety", () => {
  it("retourne UnauthenticatedActionError si non authentifié (ligne 293)", async () => {
    mockUnauthenticated();
    const result = await removeUserFromSociety(USER_ID, SOCIETY_ID);
    expect(result.success).toBe(false);
  });

  it("retire un autre utilisateur avec succès", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);

    const result = await removeUserFromSociety(USER_ID, SOCIETY_ID);

    expect(result).toEqual({ success: true });
    expect(prismaMock.userSociety.delete).toHaveBeenCalledWith({
      where: { userId_societyId: { userId: USER_ID, societyId: SOCIETY_ID } },
    });
  });

  it("retourne une erreur ForbiddenError (lignes 295-296)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await removeUserFromSociety(USER_ID, SOCIETY_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (lignes 298-299)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.delete.mockRejectedValue(new Error("DB crash"));
    const result = await removeUserFromSociety(USER_ID, SOCIETY_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("retrait");
  });
});

// ── updateModulePermissions success ─────────────────────────────

describe("updateModulePermissions success", () => {
  it("met à jour les permissions avec succès", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE", modulePermissions: null } as never)
      .mockResolvedValueOnce({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE", modulePermissions: null } as never);
    prismaMock.userSociety.update.mockResolvedValue({} as never);

    const result = await updateModulePermissions({
      userId: USER_ID,
      societyId: SOCIETY_ID,
      modulePermissions: { locataires: ["read", "write"] },
    });

    expect(result).toEqual({ success: true });
    expect(prismaMock.userSociety.update).toHaveBeenCalledWith({
      where: { userId_societyId: { userId: USER_ID, societyId: SOCIETY_ID } },
      data: { modulePermissions: { locataires: ["read", "write"] } },
    });
  });

  it("retourne une erreur Zod si input invalide (lignes 527-529)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    const result = await updateModulePermissions({ userId: "not-a-cuid", societyId: SOCIETY_ID, modulePermissions: {} });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si l'utilisateur n'est pas membre (ligne 543)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE", modulePermissions: null } as never)
      .mockResolvedValueOnce(null as never);
    const result = await updateModulePermissions({ userId: USER_ID, societyId: SOCIETY_ID, modulePermissions: {} });
    expect(result.success).toBe(false);
    expect(result.error).toContain("non membre");
  });

  it("passe par requireSuperAdmin si membership cible est SUPER_ADMIN (ligne 548)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findMany.mockResolvedValue([
      { userId: "user-1", societyId: SOCIETY_ID, role: "SUPER_ADMIN" },
    ] as never);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE", modulePermissions: null } as never)
      .mockResolvedValueOnce({ userId: USER_ID, societyId: SOCIETY_ID, role: "SUPER_ADMIN", modulePermissions: null } as never);
    prismaMock.userSociety.update.mockResolvedValue({} as never);
    const result = await updateModulePermissions({ userId: USER_ID, societyId: SOCIETY_ID, modulePermissions: {} });
    expect(result.success).toBe(true);
  });

  it("retourne UnauthenticatedActionError si non authentifié pour updateModulePermissions (ligne 580)", async () => {
    mockUnauthenticated();
    const result = await updateModulePermissions({ userId: USER_ID, societyId: SOCIETY_ID, modulePermissions: {} });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur ForbiddenError (lignes 582-583)", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await updateModulePermissions({ userId: USER_ID, societyId: SOCIETY_ID, modulePermissions: {} });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (lignes 585-586)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockRejectedValue(new Error("DB crash"));
    const result = await updateModulePermissions({ userId: USER_ID, societyId: SOCIETY_ID, modulePermissions: {} });
    expect(result.success).toBe(false);
    expect(result.error).toContain("permissions");
  });
});

// ── getAllManagedUsers with data ──────────────────────────────────

describe("getAllManagedUsers with data", () => {
  it("retourne les utilisateurs avec leurs accès", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.proprietaire.findMany.mockResolvedValue([
      {
        id: "prop-1",
        label: "SCI Test",
        societies: [
          {
            id: SOCIETY_ID,
            name: "Ma Société",
            userSocieties: [
              {
                role: "GESTIONNAIRE",
                user: {
                  id: USER_ID,
                  email: "u@example.com",
                  name: "Bob",
                  firstName: null,
                  isActive: true,
                  lastLoginAt: null,
                  emailCopyEnabled: false,
                },
              },
            ],
          },
        ],
      },
    ] as never);

    const r = await getAllManagedUsers();

    expect(r.success).toBe(true);
    expect(r.data?.users).toHaveLength(1);
    expect(r.data?.users[0]).toMatchObject({ id: USER_ID, email: "u@example.com" });
    expect(r.data?.societies).toHaveLength(1);
    expect(r.data?.users[0].accesses).toHaveLength(1);
  });
  it("retourne une erreur generique si la BDD echoue (lignes 757-758)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.proprietaire.findMany.mockRejectedValue(new Error("DB crash"));
    const r = await getAllManagedUsers();
    expect(r.success).toBe(false);
    expect(r.error).toContain("cupération");
  });

  it("trie les utilisateurs par nom avec 2 utilisateurs (ligne 747)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.proprietaire.findMany.mockResolvedValue([
      {
        id: "prop-1", label: "SCI Test",
        societies: [{
          id: SOCIETY_ID, name: "Ma Société",
          userSocieties: [
            { role: "GESTIONNAIRE", user: { id: "u2", email: "z@example.com", name: "Zara", firstName: null, isActive: true, lastLoginAt: null, emailCopyEnabled: false } },
            { role: "GESTIONNAIRE", user: { id: USER_ID, email: "a@example.com", name: "Alice", firstName: null, isActive: true, lastLoginAt: null, emailCopyEnabled: false } },
          ],
        }],
      },
    ] as never);
    const r = await getAllManagedUsers();
    expect(r.success).toBe(true);
    expect(r.data?.users[0].name).toBe("Alice");
  });

  it("fusionne les accès si un user apparaît dans 2 sociétés (B52 arm1: userMap.has = true)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.proprietaire.findMany.mockResolvedValue([
      {
        id: "prop-1", label: "SCI Test",
        societies: [
          {
            id: "soc-1", name: "Société 1",
            userSocieties: [{ role: "GESTIONNAIRE", user: { id: USER_ID, email: "u@example.com", name: "Alice", firstName: null, isActive: true, lastLoginAt: null, emailCopyEnabled: false } }],
          },
          {
            id: "soc-2", name: "Société 2",
            userSocieties: [{ role: "COMPTABLE", user: { id: USER_ID, email: "u@example.com", name: "Alice", firstName: null, isActive: true, lastLoginAt: null, emailCopyEnabled: false } }],
          },
        ],
      },
    ] as never);
    const r = await getAllManagedUsers();
    expect(r.success).toBe(true);
    expect(r.data?.users).toHaveLength(1); // un seul user fusionné
    expect(r.data?.users[0].accesses).toHaveLength(2); // 2 accès
  });

  it("trie par name=null correctement — localeCompare avec fallback '' (B54/B55 arm1)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.proprietaire.findMany.mockResolvedValue([
      {
        id: "prop-1", label: "SCI Test",
        societies: [{
          id: SOCIETY_ID, name: "Soc",
          userSocieties: [
            { role: "GESTIONNAIRE", user: { id: "u1", email: "b@example.com", name: null, firstName: null, isActive: true, lastLoginAt: null, emailCopyEnabled: false } },
            { role: "GESTIONNAIRE", user: { id: "u2", email: "a@example.com", name: "Alice", firstName: null, isActive: true, lastLoginAt: null, emailCopyEnabled: false } },
          ],
        }],
      },
    ] as never);
    const r = await getAllManagedUsers();
    expect(r.success).toBe(true);
    // null name → "" → sort avant "Alice"
    expect(r.data?.users[0].name).toBeNull();
  });
});

describe("getModulePermissions — permissions personnalisées (B40 arm0)", () => {
  it("retourne les permissions custom si modulePermissions est non null", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    const customPerms = { documents: { read: true, write: false, delete: false } };
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE", modulePermissions: null } as never)
      .mockResolvedValueOnce({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE", modulePermissions: customPerms } as never);
    const r = await getModulePermissions(USER_ID, SOCIETY_ID);
    expect(r.success).toBe(true);
    expect(r.data?.isCustom).toBe(true);
    expect(r.data?.modulePermissions).toEqual(customPerms);
  });
});

describe("resendInvitation — branches restantes", () => {
  it("utilise firstName dans le nom si défini (B16 arm0)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findFirst.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    mockAdminVisibility(); // renvoi limité aux comptes visibles de l'administrateur (A233)
    prismaMock.user.findUnique.mockResolvedValue({
      id: USER_ID, email: "u@example.com", name: "Alice", firstName: "Marie", lastLoginAt: null,
    } as never);
    prismaMock.user.update.mockResolvedValue({ id: USER_ID } as never);
    const r = await resendInvitation(USER_ID);
    expect(r).toEqual({ success: true });
  });

  it("tombe sur email si name=null et firstName=null (B14 arm1, B15 arm1)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findFirst.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    mockAdminVisibility(); // renvoi limité aux comptes visibles de l'administrateur (A233)
    prismaMock.user.findUnique.mockResolvedValue({
      id: USER_ID, email: "u@example.com", name: null, firstName: null, lastLoginAt: null,
    } as never);
    prismaMock.user.update.mockResolvedValue({ id: USER_ID } as never);
    const r = await resendInvitation(USER_ID);
    expect(r).toEqual({ success: true }); // email utilisé comme name de fallback
  });
});

describe("resendInvitation — AUTH_URL absent → localhost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    (env as Record<string, unknown>).AUTH_URL = undefined;
  });

  afterEach(() => {
    (env as Record<string, unknown>).AUTH_URL = "https://app.test";
  });

  it("utilise localhost:3000 si AUTH_URL absent — resendInvitation", async () => {
    prismaMock.userSociety.findFirst.mockResolvedValue({ role: "ADMIN_SOCIETE" } as never);
    mockAdminVisibility(); // renvoi limité aux comptes visibles de l'administrateur (A233)
    prismaMock.user.findUnique.mockResolvedValue({
      id: USER_ID, email: "u@example.com", name: "U", firstName: null, lastLoginAt: null,
    } as never);
    prismaMock.user.update.mockResolvedValue({ id: USER_ID } as never);
    const r = await resendInvitation(USER_ID);
    expect(r).toEqual({ success: true });
    expect(vi.mocked(sendNewUserInviteEmail)).toHaveBeenCalledWith(
      expect.objectContaining({ appUrl: "http://localhost:3000" })
    );
  });
});

// ── Cohérence des rôles et cloisonnement entre clients (audit du 14/12/2026) ──

describe("rôles : cloisonnement et protection des super-administrateurs", () => {
  const AUTRE_SOCIETE = "cm8m6m6m6000008l2a1zzzzzz";

  beforeEach(() => {
    vi.clearAllMocks();
    checkSubscriptionActive.mockResolvedValue({ active: true });
    checkUserLimit.mockResolvedValue({ allowed: true });
  });

  describe("assignUserToSociety", () => {
    it("interroge les seules sociétés où l'appelant est administrateur, puis leurs membres", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findMany
        .mockResolvedValueOnce([
          { societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" },
          { societyId: AUTRE_SOCIETE, role: "ADMIN_SOCIETE" },
        ] as never)
        .mockResolvedValueOnce([{ userId: USER_ID }] as never);

      await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "LECTURE" });

      expect(prismaMock.userSociety.findMany).toHaveBeenNthCalledWith(1, {
        where: { userId: "user-1", role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } },
        select: { societyId: true, role: true },
      });
      expect(prismaMock.userSociety.findMany).toHaveBeenNthCalledWith(2, {
        where: { societyId: { in: [SOCIETY_ID, AUTRE_SOCIETE] } },
        select: { userId: true },
      });
    });

    it("autorise à rattacher un membre d'une autre société que l'appelant administre", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findMany
        .mockResolvedValueOnce([
          { societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" },
          { societyId: AUTRE_SOCIETE, role: "ADMIN_SOCIETE" },
        ] as never)
        .mockResolvedValueOnce([{ userId: "user-1" }, { userId: USER_ID }] as never);

      const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "COMPTABLE" });
      expect(result).toEqual({ success: true });
      expect(prismaMock.userSociety.upsert).toHaveBeenCalled();
    });

    it("refuse tout rattachement si l'appelant n'administre aucune société listée", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findMany.mockResolvedValueOnce([] as never).mockResolvedValueOnce([] as never);

      const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "LECTURE" });
      expect(result).toEqual({ success: false, error: "Utilisateur introuvable" });
      expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
    });

    it("le refus de cloisonnement ne révèle pas l'existence du compte (même message qu'un identifiant inconnu)", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findMany
        .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never)
        .mockResolvedValueOnce([{ userId: "user-1" }] as never);

      const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "LECTURE" });
      expect(result.error).toBe("Utilisateur introuvable");
      expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    });

    it("un super-administrateur peut rattacher n'importe quel utilisateur (sans lecture des membres)", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findMany.mockResolvedValue([
        { societyId: AUTRE_SOCIETE, role: "SUPER_ADMIN" },
      ] as never);

      const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" });
      expect(result).toEqual({ success: true });
      expect(prismaMock.userSociety.findMany).toHaveBeenCalledTimes(1);
      expect(prismaMock.userSociety.upsert).toHaveBeenCalled();
    });

    it("refuse à un administrateur de société d'attribuer le rôle SUPER_ADMIN", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findMany.mockResolvedValue([
        { userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" },
      ] as never);

      const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "SUPER_ADMIN" });
      expect(result.success).toBe(false);
      expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
    });

    it("refuse à un administrateur de société de rétrograder un super-administrateur", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findUnique
        .mockResolvedValueOnce({ role: "ADMIN_SOCIETE", societyId: SOCIETY_ID, userId: "user-1" } as never) // appelant
        .mockResolvedValueOnce({ role: "SUPER_ADMIN" } as never); // rattachement existant de la cible
      prismaMock.userSociety.findMany
        .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never)
        .mockResolvedValueOnce([{ userId: USER_ID }] as never)
        .mockResolvedValue([{ role: "ADMIN_SOCIETE" }] as never); // requireSuperAdmin

      const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "LECTURE" });
      expect(result.success).toBe(false);
      expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
    });

    it("un super-administrateur peut modifier le rattachement d'un autre super-administrateur", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findUnique
        .mockResolvedValueOnce({ role: "ADMIN_SOCIETE", societyId: SOCIETY_ID, userId: "user-1" } as never)
        .mockResolvedValueOnce({ role: "SUPER_ADMIN" } as never);
      prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: AUTRE_SOCIETE, role: "SUPER_ADMIN" }] as never);

      const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" });
      expect(result).toEqual({ success: true });
      expect(prismaMock.userSociety.upsert).toHaveBeenCalled();
    });

    it.each([UserRole.GESTIONNAIRE, UserRole.COMPTABLE, UserRole.LECTURE])(
      "refuse à un %s de rattacher qui que ce soit",
      async (role) => {
        mockAuthSession(role, SOCIETY_ID);
        const result = await assignUserToSociety({ userId: USER_ID, societyId: SOCIETY_ID, role: "LECTURE" });
        expect(result.success).toBe(false);
        expect(prismaMock.userSociety.upsert).not.toHaveBeenCalled();
      }
    );
  });

  describe("removeUserFromSociety", () => {
    it("refuse de retirer quelqu'un qui n'est pas membre de la société", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findUnique
        .mockResolvedValueOnce({ role: "ADMIN_SOCIETE", societyId: SOCIETY_ID, userId: "user-1" } as never)
        .mockResolvedValueOnce(null);

      const result = await removeUserFromSociety(USER_ID, SOCIETY_ID);
      expect(result).toEqual({ success: false, error: "Utilisateur non membre de cette société" });
      expect(prismaMock.userSociety.delete).not.toHaveBeenCalled();
    });

    it("retire un gestionnaire sans exiger le rôle super-administrateur", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findUnique
        .mockResolvedValueOnce({ role: "ADMIN_SOCIETE", societyId: SOCIETY_ID, userId: "user-1" } as never)
        .mockResolvedValueOnce({ role: "GESTIONNAIRE" } as never);

      const result = await removeUserFromSociety(USER_ID, SOCIETY_ID);
      expect(result).toEqual({ success: true });
      expect(prismaMock.userSociety.findMany).not.toHaveBeenCalled();
      expect(prismaMock.userSociety.delete).toHaveBeenCalled();
    });

    it("un super-administrateur peut retirer un autre super-administrateur", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findUnique
        .mockResolvedValueOnce({ role: "ADMIN_SOCIETE", societyId: SOCIETY_ID, userId: "user-1" } as never)
        .mockResolvedValueOnce({ role: "SUPER_ADMIN" } as never);
      prismaMock.userSociety.findMany.mockResolvedValue([{ role: "SUPER_ADMIN" }] as never);

      const result = await removeUserFromSociety(USER_ID, SOCIETY_ID);
      expect(result).toEqual({ success: true });
      expect(prismaMock.userSociety.delete).toHaveBeenCalled();
    });
  });

  describe("getUsersNotInSociety", () => {
    it("un super-administrateur voit tous les utilisateurs actifs hors société", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findMany
        .mockResolvedValueOnce([{ societyId: AUTRE_SOCIETE, role: "SUPER_ADMIN" }] as never)
        .mockResolvedValueOnce([{ userId: "user-1" }] as never); // déjà dans la société
      prismaMock.user.findMany.mockResolvedValue([] as never);

      await getUsersNotInSociety(SOCIETY_ID);
      expect(prismaMock.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { isActive: true, id: { notIn: ["user-1"] } } })
      );
    });

    it("un administrateur sans autre société ne voit personne d'extérieur (liste fermée)", async () => {
      mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
      prismaMock.userSociety.findMany
        .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never)
        .mockResolvedValueOnce([{ userId: "user-1" }] as never)
        .mockResolvedValueOnce([{ userId: "user-1" }] as never);
      prismaMock.user.findMany.mockResolvedValue([] as never);

      await getUsersNotInSociety(SOCIETY_ID);
      expect(prismaMock.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { isActive: true, id: { notIn: ["user-1"], in: ["user-1"] } } })
      );
    });

    it.each([UserRole.GESTIONNAIRE, UserRole.COMPTABLE, UserRole.LECTURE])(
      "un %s n'obtient aucune liste",
      async (role) => {
        mockAuthSession(role, SOCIETY_ID);
        const result = await getUsersNotInSociety(SOCIETY_ID);
        expect(result).toEqual([]);
        expect(prismaMock.user.findMany).not.toHaveBeenCalled();
      }
    );
  });
});

// ── Cloisonnement toggleEmailCopy / resetModulePermissions ──────────

describe("toggleEmailCopy — cible hors société ou SUPER_ADMIN", () => {
  it("refuse de modifier un utilisateur qui n'est pas membre de la société", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" } as never)
      .mockResolvedValueOnce(null as never);

    const result = await toggleEmailCopy(USER_ID, SOCIETY_ID, true);

    expect(result).toEqual({ success: false, error: "Utilisateur non membre de cette société" });
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("refuse qu'un ADMIN_SOCIETE modifie un SUPER_ADMIN", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" } as never)
      .mockResolvedValueOnce({ role: "SUPER_ADMIN" } as never);

    const result = await toggleEmailCopy(USER_ID, SOCIETY_ID, true);

    expect(result).toEqual({ success: false, error: "Accès refusé" });
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("permet à un admin de modifier un membre de sa société", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" } as never)
      .mockResolvedValueOnce({ role: "GESTIONNAIRE" } as never);

    const result = await toggleEmailCopy(USER_ID, SOCIETY_ID, false);

    expect(result).toEqual({ success: true });
    expect(prismaMock.userSociety.findUnique).toHaveBeenLastCalledWith({
      where: { userId_societyId: { userId: USER_ID, societyId: SOCIETY_ID } },
      select: { role: true },
    });
  });
});

describe("resetModulePermissions — garde-fous", () => {
  it("refuse la réinitialisation de ses propres permissions", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    const r = await resetModulePermissions("user-1", SOCIETY_ID);
    expect(r).toEqual({ success: false, error: "Vous ne pouvez pas réinitialiser vos propres permissions" });
    expect(prismaMock.userSociety.update).not.toHaveBeenCalled();
  });

  it("refuse qu'un ADMIN_SOCIETE réinitialise les permissions d'un SUPER_ADMIN", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
    prismaMock.userSociety.findUnique
      .mockResolvedValueOnce({ userId: "user-1", societyId: SOCIETY_ID, role: "ADMIN_SOCIETE", modulePermissions: null } as never)
      .mockResolvedValueOnce({ userId: USER_ID, societyId: SOCIETY_ID, role: "SUPER_ADMIN", modulePermissions: null } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ role: "ADMIN_SOCIETE" }] as never);

    const r = await resetModulePermissions(USER_ID, SOCIETY_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/super administrateurs/);
    expect(prismaMock.userSociety.update).not.toHaveBeenCalled();
  });
});
