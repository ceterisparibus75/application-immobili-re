import { describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ auth: authMock }));

import { getFullSession } from "./auth-session";

describe("getFullSession", () => {
  it("renvoie la session complète", async () => {
    const session = { user: { id: "u-1" }, requires2FA: true, twoFactorVerified: true };
    authMock.mockResolvedValue(session);
    expect(await getFullSession()).toBe(session);
  });

  it("renvoie la session sans 2FA", async () => {
    const session = { user: { id: "u-1" } };
    authMock.mockResolvedValue(session);
    expect(await getFullSession()).toBe(session);
  });

  it("refuse une session à moitié ouverte (second facteur en attente)", async () => {
    authMock.mockResolvedValue({ user: { id: "u-1" }, requires2FA: true, twoFactorVerified: false });
    expect(await getFullSession()).toBeNull();
  });

  it("refuse l'absence de session ou d'identifiant", async () => {
    authMock.mockResolvedValue(null);
    expect(await getFullSession()).toBeNull();
    authMock.mockResolvedValue({ user: {} });
    expect(await getFullSession()).toBeNull();
  });
});
