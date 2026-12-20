import { describe, it, expect, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ auth: authMock }));

import {
  requireAuthenticatedActionContext,
  getOptionalAuthenticatedActionContext,
  requirePendingTwoFactorActionContext,
} from "./action-auth";
import { UnauthenticatedActionError } from "./action-society";

describe("requireAuthenticatedActionContext", () => {
  it("retourne le contexte si session valide", async () => {
    authMock.mockResolvedValue({ user: { id: "user-123" } });

    const ctx = await requireAuthenticatedActionContext();

    expect(ctx.userId).toBe("user-123");
    expect(ctx.session.user.id).toBe("user-123");
  });

  it("lève UnauthenticatedActionError si session null", async () => {
    authMock.mockResolvedValue(null);

    await expect(requireAuthenticatedActionContext()).rejects.toThrow(UnauthenticatedActionError);
  });

  it("lève UnauthenticatedActionError si user.id absent", async () => {
    authMock.mockResolvedValue({ user: {} });

    await expect(requireAuthenticatedActionContext()).rejects.toThrow(UnauthenticatedActionError);
  });
});

describe("getOptionalAuthenticatedActionContext", () => {
  it("retourne le contexte si session valide", async () => {
    authMock.mockResolvedValue({ user: { id: "user-456" } });

    const ctx = await getOptionalAuthenticatedActionContext();

    expect(ctx).not.toBeNull();
    expect(ctx!.userId).toBe("user-456");
  });

  it("retourne null si session null", async () => {
    authMock.mockResolvedValue(null);

    const ctx = await getOptionalAuthenticatedActionContext();
    expect(ctx).toBeNull();
  });

  it("retourne null si user.id absent", async () => {
    authMock.mockResolvedValue({ user: {} });

    const ctx = await getOptionalAuthenticatedActionContext();
    expect(ctx).toBeNull();
  });
});

describe("session à moitié ouverte (second facteur en attente)", () => {
  const halfLogged = {
    user: { id: "user-2fa" },
    requires2FA: true,
    twoFactorVerified: false,
    twoFactorNonce: "nonce-1",
  };

  it("requireAuthenticatedActionContext la traite comme non authentifiée", async () => {
    authMock.mockResolvedValue(halfLogged);
    await expect(requireAuthenticatedActionContext()).rejects.toThrow(UnauthenticatedActionError);
  });

  it("getOptionalAuthenticatedActionContext retourne null", async () => {
    authMock.mockResolvedValue(halfLogged);
    expect(await getOptionalAuthenticatedActionContext()).toBeNull();
  });

  it("requirePendingTwoFactorActionContext l'accepte et fournit le nonce", async () => {
    authMock.mockResolvedValue(halfLogged);
    const ctx = await requirePendingTwoFactorActionContext();
    expect(ctx.userId).toBe("user-2fa");
    expect(ctx.twoFactorNonce).toBe("nonce-1");
  });

  it("requirePendingTwoFactorActionContext refuse une session complète, absente ou sans nonce", async () => {
    authMock.mockResolvedValue({ user: { id: "u" }, requires2FA: false, twoFactorVerified: true });
    await expect(requirePendingTwoFactorActionContext()).rejects.toThrow(UnauthenticatedActionError);
    authMock.mockResolvedValue(null);
    await expect(requirePendingTwoFactorActionContext()).rejects.toThrow(UnauthenticatedActionError);
    authMock.mockResolvedValue({ ...halfLogged, twoFactorNonce: undefined });
    await expect(requirePendingTwoFactorActionContext()).rejects.toThrow(UnauthenticatedActionError);
  });

  it("une session 2FA vérifiée reste authentifiée", async () => {
    authMock.mockResolvedValue({ user: { id: "u" }, requires2FA: false, twoFactorVerified: true });
    expect((await requireAuthenticatedActionContext()).userId).toBe("u");
  });
});

it("inscription administrateur limitée au paramétrage, sans accès métier ni validation de connexion", async () => {
  authMock.mockResolvedValue({ user: { id: "admin" }, requires2FA: true, enrollmentRequired: true });
  await expect(requireAuthenticatedActionContext()).rejects.toThrow();
  expect(await getOptionalAuthenticatedActionContext()).toBeNull();
  await expect(requirePendingTwoFactorActionContext()).rejects.toThrow();
  expect((await requireAuthenticatedActionContext(true)).userId).toBe("admin");
  authMock.mockResolvedValue({ user: { id: "admin" }, requires2FA: true, twoFactorNonce: "nonce" });
  await expect(requireAuthenticatedActionContext(true)).rejects.toThrow();
});
