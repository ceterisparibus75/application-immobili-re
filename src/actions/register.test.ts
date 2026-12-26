import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({ getMailRequestRatelimit: () => ({ limit: async () => ({ success: true }) }) }));
vi.mock("bcryptjs", () => ({ hash: vi.fn().mockResolvedValue("hashed-password") }));
vi.mock("@/lib/email", () => ({
  sendSignupCodeEmail: vi.fn().mockResolvedValue(undefined),
  sendMail: vi.fn().mockResolvedValue({ success: true }),
}));

import { hashResetToken, signupCodeScope } from "@/lib/reset-token";
import { prismaMock } from "@/test/mocks/prisma";
import { registerUser } from "./register";
import { sendMail, sendSignupCodeEmail } from "@/lib/email";

const validInput = {
  email: "jean@example.com",
  name: "Dupont",
  firstName: "Jean",
  plan: "STARTER" as const,
};

describe("registerUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retourne une erreur si validation Zod échoue (email invalide)", async () => {
    const result = await registerUser({ ...validInput, email: "not-an-email" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si nom trop court", async () => {
    const result = await registerUser({ ...validInput, name: "D" });
    expect(result.success).toBe(false);
  });

  it("compte actif existant : même réponse qu'une inscription, titulaire prévenu, rien n'est modifié", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "jean@example.com",
      isActive: true,
      resetToken: null,
    } as never);

    const result = await registerUser(validInput);
    expect(result).toEqual({ success: true, data: { email: "jean@example.com" } });
    expect(result.code).toBeUndefined();
    expect(sendMail).toHaveBeenCalledWith("jean@example.com", expect.any(String), expect.any(String));
    expect(sendSignupCodeEmail).not.toHaveBeenCalled();
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("inscription en attente : n'est jamais supprimée, un nouveau code est envoyé à l'adresse", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "jean@example.com",
      name: "Jean Dupont",
      isActive: false,
      emailVerified: null,
      lastLoginAt: null,
      resetToken: "123456",
    } as never);
    prismaMock.user.update.mockResolvedValue({} as never);

    const result = await registerUser({ ...validInput, firstName: "Pirate" });
    expect(result).toEqual({ success: true, data: { email: "jean@example.com" } });
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "user-1", isActive: false }),
      // Seule l'empreinte du code est stockée (revue de sécurité du 20/12/2026).
      data: { trialPlan: "STARTER", resetToken: expect.stringMatching(/^h1:[0-9a-f]{64}$/), resetTokenExpiresAt: expect.any(Date) },
    });
    expect(sendSignupCodeEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "jean@example.com", name: "Jean Dupont" })
    );
    const sentCode = vi.mocked(sendSignupCodeEmail).mock.calls[0][0].code;
    expect(sentCode).toMatch(/^\d{6}$/);
    const stored = prismaMock.user.update.mock.calls[0][0].data.resetToken as string;
    expect(stored).toBe(hashResetToken(sentCode, signupCodeScope("jean@example.com")));
  });

  it("compte désactivé : même réponse, aucun code ni modification", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "jean@example.com",
      isActive: false,
      emailVerified: new Date("2025-01-01"),
      lastLoginAt: new Date("2025-02-01"),
      resetToken: null,
    } as never);

    const result = await registerUser(validInput);
    expect(result.success).toBe(true);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
    expect(sendSignupCodeEmail).not.toHaveBeenCalled();
  });

  it("crée un nouvel utilisateur inactif avec succès", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "jean@example.com",
    } as never);

    const result = await registerUser(validInput);
    expect(result.success).toBe(true);
    expect(result.data?.email).toBe("jean@example.com");
    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isActive: false,
          resetToken: expect.any(String),
        }),
      })
    );
  });

  it("persiste le plan choisi à l'inscription (trialPlan)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "user-1", email: "jean@example.com" } as never);
    await registerUser({ ...validInput, plan: "PRO" });
    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ trialPlan: "PRO" }) })
    );
  });

  it("inscription en attente rafraîchie : le plan choisi est mis à jour", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1", email: "jean@example.com", name: "Jean Dupont",
      isActive: false, emailVerified: null, lastLoginAt: null, resetToken: "123456",
    } as never);
    prismaMock.user.update.mockResolvedValue({} as never);
    await registerUser({ ...validInput, plan: "ENTERPRISE" });
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ trialPlan: "ENTERPRISE" }) })
    );
  });

  it("normalise l'email en minuscules", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "user-1", email: "jean@example.com" } as never);

    const result = await registerUser({ ...validInput, email: "JEAN@EXAMPLE.COM" });
    expect(result.success).toBe(true);
    expect(result.data?.email).toBe("jean@example.com");
  });

  it("envoie l'email de confirmation", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "user-1", email: "jean@example.com" } as never);

    await registerUser(validInput);

    expect(vi.mocked(sendSignupCodeEmail)).toHaveBeenCalledWith(
      expect.objectContaining({ to: "jean@example.com" })
    );
  });

  it("utilise le fallback create si la première tentative échoue avec 'Unknown arg'", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create
      .mockRejectedValueOnce(new Error("Unknown arg firstName"))
      .mockResolvedValueOnce({ id: "user-fallback", email: "jean@example.com" } as never);

    const result = await registerUser(validInput);
    expect(result.success).toBe(true);
    expect(prismaMock.user.create).toHaveBeenCalledTimes(2);
  });

  it("inscription concurrente (Unique constraint) : même réponse qu'un succès", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    // Message sans 'column'/'field'/'Unknown arg' → re-throw de l'inner catch
    prismaMock.user.create.mockRejectedValue(new Error("Unique constraint violation on email"));

    const result = await registerUser(validInput);
    expect(result).toEqual({ success: true, data: { email: "jean@example.com" } });
  });

  it("autre exception : message générique, sans le texte brut de l'erreur", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockRejectedValue(new Error("Connection timeout on db.internal:5432"));

    const result = await registerUser(validInput);
    expect(result.success).toBe(false);
    expect(result.error).not.toContain("timeout");
    expect(result.error).not.toContain("5432");
  });

  it("create lance une chaîne de caractères — message générique", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockRejectedValue("string error non-Error");

    const result = await registerUser(validInput);
    expect(result.success).toBe(false);
    expect(result.error).not.toContain("string error");
  });

  it("continue avec succès même si l'envoi d'email échoue", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "user-1", email: "jean@example.com" } as never);
    vi.mocked(sendSignupCodeEmail).mockRejectedValueOnce(new Error("SMTP error"));

    const result = await registerUser(validInput);
    expect(result.success).toBe(true);
  });
});
