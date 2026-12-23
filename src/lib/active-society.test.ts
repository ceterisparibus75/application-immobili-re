import { describe, it, expect, vi } from "vitest";

const mockCookies = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue(mockCookies),
}));

const mockAuth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ auth: mockAuth }));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/permissions", () => ({
  requireSocietyAccess: vi.fn(),
  requireSocietyMembership: vi.fn().mockResolvedValue({ userId: "user-1", societyId: "society-1", role: "GESTIONNAIRE" }),
  ForbiddenError: class ForbiddenError extends Error {
    constructor(msg = "Forbidden") { super(msg); this.name = "ForbiddenError"; }
  },
}));

import { requireSocietyAccess, requireSocietyMembership, ForbiddenError } from "@/lib/permissions";
import { getOptionalAccessibleActiveSocietyId, requirePageSocietyAccess } from "./active-society";

const USER_ID = "user-1";
const SOCIETY_ID = "society-1";
const ACCESS = { userId: USER_ID, societyId: SOCIETY_ID, role: "GESTIONNAIRE" as const };

const access = { module: "charges", permission: "read" } as const;

describe("getOptionalAccessibleActiveSocietyId", () => {
  it("retourne null si aucun cookie de société active", async () => {
    mockCookies.get.mockReturnValue(undefined);

    const result = await getOptionalAccessibleActiveSocietyId(USER_ID, access);
    expect(result).toBeNull();
  });

  it("retourne le societyId si l'utilisateur a accès", async () => {
    mockCookies.get.mockReturnValue({ value: SOCIETY_ID });
    vi.mocked(requireSocietyAccess).mockResolvedValue(ACCESS);

    const result = await getOptionalAccessibleActiveSocietyId(USER_ID, access);
    expect(result).toBe(SOCIETY_ID);
  });

  it("retourne null si requireSocietyAccess lève ForbiddenError", async () => {
    mockCookies.get.mockReturnValue({ value: SOCIETY_ID });
    vi.mocked(requireSocietyAccess).mockRejectedValue(new ForbiddenError("Accès refusé"));

    const result = await getOptionalAccessibleActiveSocietyId(USER_ID, access);
    expect(result).toBeNull();
  });

  it("propage les autres erreurs (non-ForbiddenError)", async () => {
    mockCookies.get.mockReturnValue({ value: SOCIETY_ID });
    vi.mocked(requireSocietyAccess).mockRejectedValue(new Error("Erreur DB"));

    await expect(getOptionalAccessibleActiveSocietyId(USER_ID, access)).rejects.toThrow("Erreur DB");
  });

  it("passe le minRole à requireSocietyAccess", async () => {
    mockCookies.get.mockReturnValue({ value: SOCIETY_ID });
    vi.mocked(requireSocietyAccess).mockResolvedValue(ACCESS);

    await getOptionalAccessibleActiveSocietyId(USER_ID, { ...access, minRole: "GESTIONNAIRE" });
    expect(requireSocietyAccess).toHaveBeenCalledWith(USER_ID, SOCIETY_ID, { ...access, minRole: "GESTIONNAIRE" });
  });
});

describe("requirePageSocietyAccess", () => {
  it("redirige vers /societes si aucune société n'est sélectionnée", async () => {
    await expect(requirePageSocietyAccess(null)).rejects.toThrow("NEXT_REDIRECT:/societes");
    await expect(requirePageSocietyAccess(undefined)).rejects.toThrow("NEXT_REDIRECT:/societes");
  });

  it("redirige vers /login sans session", async () => {
    mockAuth.mockResolvedValueOnce(null);
    await expect(requirePageSocietyAccess(SOCIETY_ID)).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  it("retourne la société quand l'utilisateur en est membre", async () => {
    mockAuth.mockResolvedValueOnce({ user: { id: USER_ID } });
    vi.mocked(requireSocietyMembership).mockResolvedValue(ACCESS);

    await expect(requirePageSocietyAccess(SOCIETY_ID)).resolves.toBe(SOCIETY_ID);
    expect(requireSocietyMembership).toHaveBeenCalledWith(USER_ID, SOCIETY_ID, undefined);
  });

  it("renvoie une 404 si l'utilisateur n'est pas membre (cookie forgé)", async () => {
    mockAuth.mockResolvedValueOnce({ user: { id: USER_ID } });
    vi.mocked(requireSocietyMembership).mockRejectedValue(new ForbiddenError("Accès refusé"));

    await expect(requirePageSocietyAccess("societe-d-un-autre-client")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("renvoie une 404 pour un membre sans droit de lecture du module", async () => {
    mockAuth.mockResolvedValueOnce({ user: { id: USER_ID } });
    vi.mocked(requireSocietyAccess).mockRejectedValueOnce(new ForbiddenError());
    await expect(requirePageSocietyAccess(SOCIETY_ID, access)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(requireSocietyAccess).toHaveBeenCalledWith(USER_ID, SOCIETY_ID, access);
  });

  it("propage les autres erreurs", async () => {
    mockAuth.mockResolvedValueOnce({ user: { id: USER_ID } });
    vi.mocked(requireSocietyMembership).mockRejectedValue(new Error("Erreur DB"));

    await expect(requirePageSocietyAccess(SOCIETY_ID)).rejects.toThrow("Erreur DB");
  });
});

describe("requirePageSocietyAccess — session à moitié ouverte", () => {
  it("redirige vers la saisie du second facteur", async () => {
    mockAuth.mockResolvedValue({ user: { id: USER_ID }, requires2FA: true, twoFactorVerified: false });
    await expect(requirePageSocietyAccess(SOCIETY_ID)).rejects.toThrow("NEXT_REDIRECT:/login/two-factor");
  });
});
