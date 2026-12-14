import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  createAuditLogsForUserSocieties: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/auth", () => ({
  auth: vi.fn().mockResolvedValue(null),
  update: vi.fn().mockResolvedValue(undefined),
}));
const rateLimit = vi.hoisted(() => ({
  limit: vi.fn().mockResolvedValue({ success: true, reset: 0 }),
  resetUsedTokens: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/rate-limit", () => ({
  getTotpAttemptRatelimit: () => rateLimit,
}));
vi.mock("@/lib/two-factor", () => ({
  verifyTOTP: vi.fn().mockReturnValue(true),
  decryptRecoveryCodes: vi.fn().mockReturnValue([]),
}));

import { prismaMock } from "@/test/mocks/prisma";
import { auth, update } from "@/lib/auth";
import { verifyTwoFactorProof } from "@/lib/auth-jwt";
import { verifyTOTP, decryptRecoveryCodes } from "@/lib/two-factor";
import { completeTwoFactorLogin } from "./auth";

function mockAuthWith2FA(requires2FA: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(auth as any).mockResolvedValue({
    user: { id: "user-1", email: "test@example.com" },
    requires2FA,
    twoFactorVerified: false,
    ...(requires2FA ? { twoFactorNonce: "nonce-1" } : {}),
    expires: new Date(Date.now() + 86400000).toISOString(),
  });
}

describe("completeTwoFactorLogin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retourne une erreur si non authentifié", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(auth as any).mockResolvedValue(null);
    const result = await completeTwoFactorLogin("123456");
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si 2FA non requis", async () => {
    mockAuthWith2FA(false);
    const result = await completeTwoFactorLogin("123456");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Non authentifie/);
  });

  it("refuse une session déjà complète (pas de second facteur en attente)", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(auth as any).mockResolvedValue({
      user: { id: "user-1" },
      requires2FA: false,
      twoFactorVerified: true,
      expires: new Date(Date.now() + 86400000).toISOString(),
    });
    const result = await completeTwoFactorLogin("123456");
    expect(result.success).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it("bloque après 5 essais par compte (limite par utilisateur)", async () => {
    mockAuthWith2FA(true);
    rateLimit.limit.mockResolvedValueOnce({ success: false, reset: Date.now() + 60_000 });
    const result = await completeTwoFactorLogin("123456");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Trop de tentatives/);
    expect(rateLimit.limit).toHaveBeenCalledWith("user:user-1");
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("retourne une erreur si utilisateur introuvable", async () => {
    mockAuthWith2FA(true);
    prismaMock.user.findUnique.mockResolvedValue(null);

    const result = await completeTwoFactorLogin("123456");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si pas de secret 2FA configuré", async () => {
    mockAuthWith2FA(true);
    prismaMock.user.findUnique.mockResolvedValue({
      twoFactorSecret: null,
      twoFactorRecoveryCodes: [],
    } as never);

    const result = await completeTwoFactorLogin("123456");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si code TOTP invalide et pas de code de récupération valide", async () => {
    mockAuthWith2FA(true);
    prismaMock.user.findUnique.mockResolvedValue({
      twoFactorSecret: "encrypted-secret",
      twoFactorRecoveryCodes: ["encrypted-code"],
    } as never);

    vi.mocked(verifyTOTP).mockReturnValueOnce(false);
    vi.mocked(decryptRecoveryCodes).mockReturnValueOnce(["AAAAA-BBBBB"]);

    const result = await completeTwoFactorLogin("000000");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/invalide/);
  });

  it("valide avec succès via TOTP", async () => {
    mockAuthWith2FA(true);
    prismaMock.user.findUnique.mockResolvedValue({
      twoFactorSecret: "encrypted-secret",
      twoFactorRecoveryCodes: [],
    } as never);

    vi.mocked(verifyTOTP).mockReturnValueOnce(true);

    const result = await completeTwoFactorLogin("123456");
    expect(result.success).toBe(true);
    expect(result.data?.redirectTo).toBe("/proprietaire");
    // Seule une preuve signée côté serveur est transmise (jamais les drapeaux eux-mêmes)
    const payload = vi.mocked(update).mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(["twoFactorProof"]);
    expect(verifyTwoFactorProof(payload.twoFactorProof, "user-1", "nonce-1")).toBe(true);
    expect(verifyTwoFactorProof(payload.twoFactorProof, "user-2", "nonce-1")).toBe(false);
    expect(rateLimit.resetUsedTokens).toHaveBeenCalledWith("user:user-1");
  });

  it("valide avec un code de récupération et le supprime", async () => {
    mockAuthWith2FA(true);
    prismaMock.user.findUnique.mockResolvedValue({
      twoFactorSecret: "encrypted-secret",
      twoFactorRecoveryCodes: ["encrypted-AAAAA-BBBBB"],
    } as never);
    prismaMock.user.update.mockResolvedValue({} as never);

    vi.mocked(verifyTOTP).mockReturnValueOnce(false);
    vi.mocked(decryptRecoveryCodes).mockReturnValueOnce(["AAAAA-BBBBB"]);

    const result = await completeTwoFactorLogin("AAAAA-BBBBB");
    expect(result.success).toBe(true);
    // Le code doit être supprimé de la liste
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { twoFactorRecoveryCodes: [] } })
    );
  });

  it("retourne false dans findIndex si timingSafeEqual lève une erreur (ligne 40)", async () => {
    mockAuthWith2FA(true);
    prismaMock.user.findUnique.mockResolvedValue({
      twoFactorSecret: "encrypted-secret",
      twoFactorRecoveryCodes: ["encrypted"],
    } as never);

    vi.mocked(verifyTOTP).mockReturnValueOnce(false);
    // "AAÀ" a la même longueur de caractères que "AAB" (3) mais une longueur d'octets différente
    vi.mocked(decryptRecoveryCodes).mockReturnValueOnce(["AAÀ"]);

    const result = await completeTwoFactorLogin("AAB");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/invalide/);
  });

  it("retourne une erreur générique si la BDD échoue dans completeTwoFactorLogin (lignes 68-69)", async () => {
    mockAuthWith2FA(true);
    prismaMock.user.findUnique.mockRejectedValue(new Error("DB error"));

    const result = await completeTwoFactorLogin("123456");
    expect(result).toEqual({ success: false, error: "Erreur lors de la verification" });
  });
});
