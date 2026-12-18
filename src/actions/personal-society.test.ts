import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { checkSocietyLimit } from "@/lib/plan-limits";

const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { createPersonalSociety } from "./personal-society";

describe("personal-society actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retourne une erreur si l'utilisateur n'est pas authentifié", async () => {
    mockUnauthenticated();

    const result = await createPersonalSociety();

    expect(result).toEqual({
      success: false,
      error: "Non authentifie",
    });
  });

  it("valide le format du SIRET", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);

    const result = await createPersonalSociety({
      siret: "1234",
      taxRegime: "IR",
      vatRegime: "FRANCHISE",
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("Le SIRET doit contenir exactement 14 chiffres");
  });

  it("refuse de créer un espace si le SIRET existe déjà", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "Test User",
      firstName: "Test",
      lastName: "User",
      address: "1 rue de Paris",
      postalCode: "75001",
      ownerCity: "Paris",
      phone: "0102030405",
      email: "test@example.com",
    } as never);
    prismaMock.society.findUnique.mockResolvedValue({ id: "society-existing" } as never);

    const result = await createPersonalSociety({
      siret: "12345678901234",
      taxRegime: "IR",
      vatRegime: "FRANCHISE",
    });

    expect(result).toEqual({
      success: false,
      error: "Ce SIRET est deja enregistre",
    });
    expect(prismaMock.society.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si l'utilisateur est introuvable en BDD (ligne 65)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockResolvedValue(null);

    const result = await createPersonalSociety({
      siret: "12345678901234",
      taxRegime: "IR",
      vatRegime: "FRANCHISE",
    });

    expect(result).toEqual({ success: false, error: "Utilisateur introuvable" });
  });

  it("retourne une erreur générique si la BDD échoue (lignes 142-143)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockRejectedValue(new Error("DB error"));

    const result = await createPersonalSociety();

    expect(result).toEqual({
      success: false,
      error: "Erreur lors de la création de l'espace propriétaire",
    });
  });

  it("crée l'espace propriétaire, l'adhésion, l'abonnement d'essai et l'audit", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "Test User",
      firstName: "Jeanne",
      lastName: "Martin",
      address: "1 rue de Paris",
      postalCode: "75001",
      ownerCity: "Paris",
      phone: "0102030405",
      email: "test@example.com",
    } as never);
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.society.create.mockResolvedValue({
      id: "society-pp",
      name: "Jeanne Martin",
    } as never);

    const result = await createPersonalSociety({
      siret: "12345678901234",
      addressLine1: "  12 avenue Victor Hugo  ",
      postalCode: " 75016 ",
      city: " Paris ",
      taxRegime: "IS",
      vatRegime: "TVA",
      fiscalRegime: "LMNP_REEL",
    });

    expect(result).toEqual({
      success: true,
      data: { id: "society-pp" },
    });
    expect(prismaMock.society.create).toHaveBeenCalledWith({
      data: {
        name: "Jeanne Martin",
        legalForm: "PERSONNE_PHYSIQUE",
        naturalPersonLessor: true,
        siret: "12345678901234",
        addressLine1: "12 avenue Victor Hugo",
        city: "Paris",
        postalCode: "75016",
        country: "France",
        taxRegime: "IS",
        vatRegime: "TVA",
        fiscalRegime: "LMNP_REEL",
        phone: "0102030405",
        signatoryName: "Jeanne Martin",
        ownerId: "user-1",
        proprietaireId: null,
      },
    });
    expect(prismaMock.userSociety.create).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        societyId: "society-pp",
        role: "ADMIN_SOCIETE",
      },
    });
    expect(prismaMock.subscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        societyId: "society-pp",
        planId: "STARTER",
        status: "TRIALING",
        trialUsed: true,
        trialStart: expect.any(Date),
        trialEnd: expect.any(Date),
      }),
    });
    expect(createAuditLog).toHaveBeenCalledWith({
      societyId: "society-pp",
      userId: "user-1",
      action: "CREATE",
      entity: "Society",
      entityId: "society-pp",
      details: { name: "Jeanne Martin", type: "PERSONNE_PHYSIQUE" },
    });
    expect(revalidatePath).toHaveBeenNthCalledWith(1, "/", "layout");
    expect(revalidatePath).toHaveBeenNthCalledWith(2, "/societes");
    expect(revalidatePath).toHaveBeenNthCalledWith(3, "/dashboard");
  });

  it("honore le plan choisi à l'inscription et le consomme une fois", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1", name: "Test User", firstName: "Jeanne", lastName: "Martin",
      address: "1 rue de Paris", postalCode: "75001", ownerCity: "Paris",
      phone: "0102030405", email: "test@example.com", trialPlan: "PRO",
    } as never);
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.society.create.mockResolvedValue({ id: "society-pp", name: "Jeanne Martin" } as never);
    prismaMock.user.updateMany.mockResolvedValue({ count: 1 } as never);
    const result = await createPersonalSociety();
    expect(result.success).toBe(true);
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith({
      where: { id: "user-1", trialPlan: "PRO" },
      data: { trialPlan: null },
    });
    expect(prismaMock.subscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ planId: "PRO", status: "TRIALING" }),
    });
  });

  it("utilise user.name si firstName/lastName sont absents + fallbacks user.address/ownerCity/postalCode (lignes 70, 88-90)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "John Doe",
      firstName: null,
      lastName: null,
      address: "10 rue de la Paix",
      postalCode: "69001",
      ownerCity: "Lyon",
      phone: "0600000000",
      email: "john@example.com",
    } as never);
    prismaMock.society.create.mockResolvedValue({ id: "society-1", name: "John Doe" } as never);

    const result = await createPersonalSociety({ taxRegime: "IR", vatRegime: "FRANCHISE" });

    expect(result.success).toBe(true);
    expect(prismaMock.society.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "John Doe",
          signatoryName: "John Doe",
          addressLine1: "10 rue de la Paix",
          city: "Lyon",
          postalCode: "69001",
          phone: "0600000000",
        }),
      })
    );
  });

  it("utilise 'Proprietaire' si name null et couvre fallbacks 'A completer'/'00000'/phone null/fiscalRegime null (lignes 70, 88-95)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: null,
      firstName: null,
      lastName: null,
      address: null,
      postalCode: null,
      ownerCity: null,
      phone: null,
      email: "anon@example.com",
    } as never);
    prismaMock.society.create.mockResolvedValue({ id: "society-anon", name: "Proprietaire" } as never);

    const result = await createPersonalSociety({ taxRegime: "IR", vatRegime: "FRANCHISE" });

    expect(result.success).toBe(true);
    expect(prismaMock.society.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Proprietaire",
          signatoryName: "Proprietaire",
          addressLine1: "A completer",
          city: "A completer",
          postalCode: "00000",
          fiscalRegime: null,
          phone: null,
        }),
      })
    );
  });

  it("utilise les valeurs par défaut IR/FRANCHISE si taxRegime/vatRegime absents (B lignes 92-93)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "Jean Dupont",
      firstName: "Jean",
      lastName: "Dupont",
      address: "1 rue de Paris",
      postalCode: "75001",
      ownerCity: "Paris",
      phone: null,
      email: "jean@example.com",
    } as never);
    prismaMock.society.create.mockResolvedValue({ id: "society-default", name: "Jean Dupont" } as never);

    const result = await createPersonalSociety();

    expect(result.success).toBe(true);
    expect(prismaMock.society.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ taxRegime: "IR", vatRegime: "FRANCHISE" }),
      })
    );
  });

  it("refuse la création si la limite de sociétés du plan est atteinte", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    vi.mocked(checkSocietyLimit).mockResolvedValueOnce({ allowed: false, message: "Limite de 1 sociétés atteinte." });

    const result = await createPersonalSociety({ taxRegime: "IR", vatRegime: "FRANCHISE" });

    expect(result).toEqual({ success: false, error: "Limite de 1 sociétés atteinte." });
    expect(checkSocietyLimit).toHaveBeenCalledWith("user-1");
    expect(prismaMock.society.create).not.toHaveBeenCalled();
  });

  it("refuse le rattachement au Proprietaire d'un autre utilisateur", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.proprietaire.findUnique.mockResolvedValue({ userId: "victim" } as never);
    prismaMock.userSociety.findFirst.mockResolvedValue(null);

    const result = await createPersonalSociety({
      taxRegime: "IR",
      vatRegime: "FRANCHISE",
      proprietaireId: "clh3x2z4k0009qh8g7z1y2v3p",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/propriétaire que vous avez créé/);
    expect(prismaMock.society.create).not.toHaveBeenCalled();
  });
});
