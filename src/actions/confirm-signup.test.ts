import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("bcryptjs", () => ({ hash: vi.fn().mockResolvedValue("hashed-password") }));
vi.mock("@/lib/email", () => ({
  sendSignupCodeEmail: vi.fn().mockResolvedValue(undefined),
}));

const rateLimit = vi.hoisted(() => ({
  limit: vi.fn(),
  resetUsedTokens: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({
  getMailRequestRatelimit: () => rateLimit,
  getSignupConfirmAttemptRatelimit: () => rateLimit,
}));

import { prismaMock } from "@/test/mocks/prisma";
import { confirmSignup, resendConfirmationCode } from "./confirm-signup";
import { sendSignupCodeEmail } from "@/lib/email";
import { hashResetToken, signupCodeScope } from "@/lib/reset-token";

const FUTURE = new Date(Date.now() + 60 * 60 * 1000); // dans 1h

function makeUser(overrides = {}) {
  return {
    id: "user-1",
    email: "jean@example.com",
    name: "Jean Dupont",
    isActive: false,
    // Empreinte du code « 123456 » pour cette adresse (revue de sécurité du 20/12/2026).
    resetToken: hashResetToken("123456", signupCodeScope("jean@example.com")),
    resetTokenExpiresAt: FUTURE,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  rateLimit.limit.mockResolvedValue({ success: true, reset: 0 });
  rateLimit.resetUsedTokens.mockResolvedValue(undefined);
});

const validInput = {
  email: "jean@example.com",
  code: "123456",
  password: "SecurePass1!",
  confirmPassword: "SecurePass1!",
};

describe("confirmSignup", () => {
  it("retourne une erreur si validation Zod échoue (code non numérique)", async () => {
    const result = await confirmSignup({ ...validInput, code: "ABCDEF" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si mot de passe trop court", async () => {
    const result = await confirmSignup({ ...validInput, password: "short", confirmPassword: "short" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si les mots de passe ne correspondent pas", async () => {
    const result = await confirmSignup({ ...validInput, confirmPassword: "DifferentPass1!" });
    expect(result.success).toBe(false);
  });

  it("utilisateur introuvable : même message qu'un code invalide (pas d'énumération)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const result = await confirmSignup(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Code de confirmation invalide ou expiré/);
  });

  it("compte déjà activé : même message qu'un code invalide, rien n'est modifié", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser({ isActive: true }) as never);
    const result = await confirmSignup(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Code de confirmation invalide ou expiré/);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("compte désactivé (déjà vérifié) : ne peut pas être réactivé par un code", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      makeUser({ emailVerified: new Date("2025-01-01"), lastLoginAt: new Date("2025-02-01") }) as never
    );
    const result = await confirmSignup(validInput);
    expect(result.success).toBe(false);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("après 5 essais : invalide le code en cours et exige un nouveau code", async () => {
    rateLimit.limit.mockResolvedValue({ success: false, reset: Date.now() + 60_000 });
    prismaMock.user.findUnique.mockResolvedValue(makeUser() as never);
    prismaMock.user.update.mockResolvedValue(makeUser() as never);

    const result = await confirmSignup(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Trop de tentatives/);
    expect(rateLimit.limit).toHaveBeenCalledWith(expect.stringMatching(/^email:[a-f0-9]{64}$/));
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "user-1", isActive: false }),
      data: { resetToken: null, resetTokenExpiresAt: null },
    });
    // Le bon code ne suffit plus : aucune activation
    expect(prismaMock.user.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isActive: true }) })
    );
  });

  it("retourne une erreur si le code de confirmation est invalide", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser({ resetToken: "999999" }) as never);
    const result = await confirmSignup(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/invalide/);
  });

  it("retourne une erreur si le code a expiré", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      makeUser({ resetTokenExpiresAt: new Date(Date.now() - 1000) }) as never
    );
    const result = await confirmSignup(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/expiré/);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("active le compte avec succès", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser() as never);
    prismaMock.user.updateMany.mockResolvedValue({ count: 1 });

    const result = await confirmSignup(validInput);
    expect(result.success).toBe(true);
    expect(result.data?.email).toBe("jean@example.com");
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "user-1", resetToken: makeUser().resetToken, isActive: false }),
        data: expect.objectContaining({ isActive: true, resetToken: null }),
      })
    );
    expect(rateLimit.resetUsedTokens).toHaveBeenCalledWith(expect.stringMatching(/^email:[a-f0-9]{64}$/));
  });

  it("normalise l'email en minuscules", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser() as never);
    prismaMock.user.updateMany.mockResolvedValue({ count: 1 });

    const result = await confirmSignup({ ...validInput, email: "JEAN@EXAMPLE.COM" });
    expect(result.success).toBe(true);
    expect(result.data?.email).toBe("jean@example.com");
  });

  it("retourne une erreur générique si la BDD échoue dans confirmSignup (lignes 80-81)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser() as never);
    prismaMock.user.updateMany.mockRejectedValue(new Error("DB error"));
    const result = await confirmSignup(validInput);
    expect(result).toEqual({ success: false, error: "Erreur lors de la confirmation du compte" });
  });

  it("deux confirmations simultanées : la seconde est refusée (relecture du 20/12/2026)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser() as never);
    prismaMock.user.updateMany.mockResolvedValue({ count: 0 });
    const result = await confirmSignup(validInput);
    expect(result.success).toBe(false);
    expect(rateLimit.resetUsedTokens).not.toHaveBeenCalled();
  });

  it("le code d'une autre adresse ne confirme pas ce compte", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      makeUser({ resetToken: hashResetToken("123456", signupCodeScope("autre@example.com")) }) as never,
    );
    const result = await confirmSignup(validInput);
    expect(result.success).toBe(false);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });

  it("transition close (20/12/2026) : un code stocké en clair n'est plus accepté", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser({ resetToken: "123456" }) as never);
    expect((await confirmSignup(validInput)).success).toBe(false);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });
});

describe("resendConfirmationCode", () => {
  it("aucun compte en attente : même réponse, aucun envoi (pas d'énumération)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const result = await resendConfirmationCode("jean@example.com");
    expect(result).toEqual({ success: true, data: { email: "jean@example.com" } });
    expect(sendSignupCodeEmail).not.toHaveBeenCalled();
  });

  it("compte déjà activé : même réponse, aucun code généré", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser({ isActive: true }) as never);
    const result = await resendConfirmationCode("jean@example.com");
    expect(result.success).toBe(true);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(sendSignupCodeEmail).not.toHaveBeenCalled();
  });

  it("quota épuisé : réponse neutre sans écriture ni envoi", async () => {
    rateLimit.limit.mockResolvedValueOnce({ success: false });
    expect((await resendConfirmationCode("JEAN@example.com")).success).toBe(true);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(sendSignupCodeEmail).not.toHaveBeenCalled();
  });

  it("nouveau code : le compteur d'essais reste inchangé", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser() as never);
    prismaMock.user.update.mockResolvedValue(makeUser() as never);
    await resendConfirmationCode("jean@example.com");
    expect(rateLimit.resetUsedTokens).not.toHaveBeenCalled();
  });

  it("génère un nouveau code et met à jour l'utilisateur", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser() as never);
    prismaMock.user.update.mockResolvedValue(makeUser() as never);

    const result = await resendConfirmationCode("jean@example.com");
    expect(result.success).toBe(true);
    expect(result.data?.email).toBe("jean@example.com");
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ resetToken: expect.stringMatching(/^h1:[0-9a-f]{64}$/) }),
      })
    );
    const sentCode = vi.mocked(sendSignupCodeEmail).mock.calls[0][0].code;
    expect(prismaMock.user.update.mock.calls[0][0].data.resetToken).toBe(
      hashResetToken(sentCode, signupCodeScope("jean@example.com")),
    );
  });

  it("reste en succès si l'envoi d'email échoue (ligne 116 — .catch)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser() as never);
    prismaMock.user.update.mockResolvedValue(makeUser() as never);
    vi.mocked(sendSignupCodeEmail).mockRejectedValueOnce(new Error("SMTP error"));

    const result = await resendConfirmationCode("jean@example.com");
    expect(result.success).toBe(true);
  });

  it("retourne une erreur générique si la BDD échoue dans resendConfirmationCode (lignes 120-121)", async () => {
    prismaMock.user.findUnique.mockRejectedValue(new Error("DB error"));
    const result = await resendConfirmationCode("jean@example.com");
    expect(result).toEqual({ success: false, error: "Erreur lors du renvoi du code" });
  });

  it("utilise l'email comme nom si user.name est null → B9 arm1 L114", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser({ name: null }) as never);
    prismaMock.user.update.mockResolvedValue(makeUser({ name: null }) as never);
    const result = await resendConfirmationCode("jean@example.com");
    expect(result.success).toBe(true);
    expect(sendSignupCodeEmail).toHaveBeenCalledWith(
      expect.objectContaining({ name: "jean@example.com" })
    );
  });
});
