import { describe, it, expect, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ auth: authMock }));

import {
  requireAuthenticatedRouteContext,
  getOptionalAuthenticatedRouteContext,
} from "./api-auth";

describe("requireAuthenticatedRouteContext", () => {
  it("retourne le contexte si session valide", async () => {
    authMock.mockResolvedValue({ user: { id: "user-123" } });

    const result = await requireAuthenticatedRouteContext();

    expect(result).toEqual({ userId: "user-123" });
  });

  it("retourne 401 si session null", async () => {
    authMock.mockResolvedValue(null);

    const result = await requireAuthenticatedRouteContext();

    expect(result).toBeInstanceOf(Response);
    const res = result as Response;
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toMatch(/authentif/i);
  });

  it("retourne 401 si user.id absent", async () => {
    authMock.mockResolvedValue({ user: {} });

    const result = await requireAuthenticatedRouteContext();

    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(401);
  });
});

describe("getOptionalAuthenticatedRouteContext", () => {
  it("retourne le contexte si session valide", async () => {
    authMock.mockResolvedValue({ user: { id: "user-456" } });

    const result = await getOptionalAuthenticatedRouteContext();

    expect(result).toEqual({ userId: "user-456" });
  });

  it("retourne null si session null", async () => {
    authMock.mockResolvedValue(null);

    const result = await getOptionalAuthenticatedRouteContext();
    expect(result).toBeNull();
  });

  it("retourne null si user.id absent", async () => {
    authMock.mockResolvedValue({ user: {} });

    const result = await getOptionalAuthenticatedRouteContext();
    expect(result).toBeNull();
  });
});

describe("session à moitié ouverte (second facteur en attente)", () => {
  const halfLogged = { user: { id: "user-2fa" }, requires2FA: true, twoFactorVerified: false };

  it("requireAuthenticatedRouteContext retourne 401", async () => {
    authMock.mockResolvedValue(halfLogged);
    const result = await requireAuthenticatedRouteContext();
    expect((result as Response).status).toBe(401);
  });

  it("getOptionalAuthenticatedRouteContext retourne null", async () => {
    authMock.mockResolvedValue(halfLogged);
    expect(await getOptionalAuthenticatedRouteContext()).toBeNull();
  });

  it("session 2FA vérifiée acceptée", async () => {
    authMock.mockResolvedValue({ user: { id: "u" }, requires2FA: false, twoFactorVerified: true });
    expect(await getOptionalAuthenticatedRouteContext()).toEqual({ userId: "u" });
  });
});
