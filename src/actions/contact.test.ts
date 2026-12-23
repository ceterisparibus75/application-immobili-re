import { buildMembership } from "@/test/factories";
vi.mock("@/lib/admin-grant", () => ({ adminGrantError: vi.fn().mockResolvedValue(null) }));
import { describe, it, expect, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("bcryptjs", () => ({ hash: vi.fn().mockResolvedValue("hashed-password") }));
vi.mock("@/lib/email", () => ({ sendNewUserEmail: vi.fn().mockResolvedValue({ success: true, emailId: "email-1" }) }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.example.com" } }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { createContact, updateContact, getContacts, getContactById, inviteContactAsUser } from "./contact";
import { sendNewUserEmail } from "@/lib/email";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const CONTACT_ID = "clh3x2z4k0001qh8g7z1y2v3u";

const validInput = {
  contactType: "PRESTATAIRE" as const,
  name: "Plomberie Martin",
  email: "martin@plomberie.fr",
};

const buildContact = (overrides = {}) => ({
  id: CONTACT_ID,
  societyId: SOCIETY_ID,
  contactType: "PRESTATAIRE",
  name: "Plomberie Martin",
  company: null,
  specialty: null,
  email: "martin@plomberie.fr",
  phone: null,
  mobile: null,
  addressLine1: null,
  city: null,
  postalCode: null,
  notes: null,
  isActive: true,
  userId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

describe("createContact", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await createContact(SOCIETY_ID, validInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/authentif/i);
  });

  it("crée un contact avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.contact.create.mockResolvedValue(buildContact() as never);

    const result = await createContact(SOCIETY_ID, validInput);

    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(CONTACT_ID);
    expect(prismaMock.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: "Plomberie Martin", societyId: SOCIETY_ID }),
      })
    );
  });

  it("retourne une erreur si validation Zod échoue (nom vide)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);

    const result = await createContact(SOCIETY_ID, { ...validInput, name: "" });
    expect(result.success).toBe(false);
  });

  it("retourne ForbiddenError si rôle insuffisant pour createContact (ligne 68)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await createContact(SOCIETY_ID, validInput);
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne une erreur générique si la BDD échoue dans createContact (lignes 69-70)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.contact.create.mockRejectedValue(new Error("DB error"));
    const result = await createContact(SOCIETY_ID, validInput);
    expect(result).toEqual({ success: false, error: "Erreur lors de la création" });
  });

  it("convertit email vide en null (ligne 45)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.contact.create.mockResolvedValue(buildContact({ email: null }) as never);

    const result = await createContact(SOCIETY_ID, { ...validInput, email: "" });

    expect(result.success).toBe(true);
    expect(prismaMock.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: null }),
      })
    );
  });
});

describe("updateContact", () => {
  it("respecte la restriction du module malgré un rôle suffisant", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership("GESTIONNAIRE", {
      societyId: SOCIETY_ID, modulePermissions: { contacts: ["read"] },
    }));
    expect(await updateContact(SOCIETY_ID, { id: CONTACT_ID, name: "Test" })).toEqual({
      success: false,
      error: "Permissions insuffisantes pour cette action",
    });
    expect(prismaMock.contact.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.contact.update).not.toHaveBeenCalled();
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await updateContact(SOCIETY_ID, { id: CONTACT_ID, name: "Nouveau nom" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si contact introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.contact.findFirst.mockResolvedValue(null);

    const result = await updateContact(SOCIETY_ID, { id: CONTACT_ID, name: "Nouveau nom" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("A59 — une modification sans courriel garde le courriel ; null le retire", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
    prismaMock.contact.update.mockResolvedValue(buildContact() as never);

    await updateContact(SOCIETY_ID, { id: CONTACT_ID, name: "Nouveau nom" });
    expect(prismaMock.contact.update.mock.calls[0][0].data).not.toHaveProperty("email");

    await updateContact(SOCIETY_ID, { id: CONTACT_ID, email: null });
    expect(prismaMock.contact.update.mock.calls[1][0].data).toHaveProperty("email", null);
  });

  it("met à jour le contact avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
    prismaMock.contact.update.mockResolvedValue(buildContact({ name: "Nouveau nom" }) as never);

    const result = await updateContact(SOCIETY_ID, { id: CONTACT_ID, name: "Nouveau nom" });
    expect(result.success).toBe(true);
    expect(prismaMock.contact.update).toHaveBeenCalled();
  });

  it("retourne une erreur Zod si id invalide (lignes 83-85)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await updateContact(SOCIETY_ID, { id: "not-a-cuid", name: "Test" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si rôle insuffisant pour updateContact (ForbiddenError ligne 115)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await updateContact(SOCIETY_ID, { id: CONTACT_ID, name: "Test" });
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne une erreur générique si la BDD échoue dans updateContact (lignes 116-117)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.contact.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await updateContact(SOCIETY_ID, { id: CONTACT_ID, name: "Test" });
    expect(result).toEqual({ success: false, error: "Erreur lors de la mise à jour" });
  });
});

describe("getContacts", () => {
  it("retourne un tableau vide si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getContacts(SOCIETY_ID);
    expect(result).toEqual([]);
  });

  it("retourne les contacts actifs de la société", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    prismaMock.contact.findMany.mockResolvedValue([buildContact()] as never);

    const result = await getContacts(SOCIETY_ID);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("Plomberie Martin");
  });
});

describe("getContactById", () => {
  it("retourne null si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getContactById(SOCIETY_ID, CONTACT_ID);
    expect(result).toBeNull();
  });

  it("retourne le contact si trouvé", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);

    const result = await getContactById(SOCIETY_ID, CONTACT_ID);
    expect(result?.id).toBe(CONTACT_ID);
  });
});

describe("inviteContactAsUser", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result.success).toBe(false);
  });

  it("refuse le rôle SUPER_ADMIN (élévation de privilège)", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "SUPER_ADMIN");
    expect(result).toEqual({ success: false, error: "Rôle non autorisé pour une invitation" });
    expect(prismaMock.userSociety.create).not.toHaveBeenCalled();
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it.each(["SUPER_ADMIN", "super_admin", "SUPER_ADMIN ", "", "PROPRIETAIRE", "__proto__", "toString"])(
    "refuse le rôle hors liste %j sans rien lire ni créer",
    async (role) => {
      mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
      const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, role);
      expect(result).toEqual({ success: false, error: "Rôle non autorisé pour une invitation" });
      expect(prismaMock.contact.findFirst).not.toHaveBeenCalled();
      expect(prismaMock.user.create).not.toHaveBeenCalled();
      expect(prismaMock.userSociety.create).not.toHaveBeenCalled();
    }
  );

  it("refuse SUPER_ADMIN même pour un utilisateur déjà inscrit (pas de rattachement)", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
    prismaMock.user.findUnique.mockResolvedValue({ id: "existing-user-id" } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue(null);

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "SUPER_ADMIN");
    expect(result.success).toBe(false);
    expect(prismaMock.userSociety.create).not.toHaveBeenCalled();
  });

  it.each(["ADMIN_SOCIETE", "GESTIONNAIRE", "COMPTABLE", "LECTURE"])(
    "accepte le rôle %s et l'enregistre tel quel (nouvel utilisateur)",
    async (role) => {
      mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
      prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
      prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
      prismaMock.user.findUnique.mockResolvedValue(null);
      prismaMock.user.create.mockResolvedValue({ id: "new-user-id" } as never);

      const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, role);
      expect(result.success).toBe(true);
      expect(prismaMock.userSociety.upsert).toHaveBeenCalledWith({
        where: { userId_societyId: { userId: "new-user-id", societyId: SOCIETY_ID } },
        update: {},
        create: { userId: "new-user-id", societyId: SOCIETY_ID, role },
      });
    }
  );

  it("accepte le rôle LECTURE pour un utilisateur déjà inscrit et l'enregistre tel quel", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
    prismaMock.userSociety.findMany
      .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never)
      .mockResolvedValueOnce([{ userId: "existing-user-id" }] as never);
    prismaMock.user.findUnique.mockResolvedValue({ id: "existing-user-id", lastLoginAt: new Date("2026-10-01") } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue(null);
    prismaMock.userSociety.createMany.mockResolvedValue({ count: 1 } as never);

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");
    expect(result.success).toBe(true);
    expect(prismaMock.userSociety.createMany).toHaveBeenCalledWith({
      data: [{ userId: "existing-user-id", societyId: SOCIETY_ID, role: "LECTURE" }],
      skipDuplicates: true,
    });
  });

  it("mot de passe temporaire tiré d'un aléa cryptographique (jamais Math.random)", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "new-user-id" } as never);
    const randomSpy = vi.spyOn(Math, "random");
    const { hash } = await import("bcryptjs");
    vi.mocked(hash).mockClear();

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "LECTURE");
    expect(result.success).toBe(true);
    expect(randomSpy).not.toHaveBeenCalled();
    const tempPassword = vi.mocked(hash).mock.calls[0][0] as string;
    expect(tempPassword).toMatch(/^[A-Za-z0-9_-]{16}A1!$/);
    randomSpy.mockRestore();
  });

  it("le contrôle d'accès passe avant le contrôle du rôle (GESTIONNAIRE + SUPER_ADMIN)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID, "SUPER_ADMIN");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur si contact introuvable", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.contact.findFirst.mockResolvedValue(null);

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si contact sans email", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact({ email: null }) as never);

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/email/);
  });

  it("associe un utilisateur existant si email déjà enregistré", async () => {
    // Faire passer requireSocietyAccess via ownerId pour libérer userSociety.findUnique
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
    prismaMock.userSociety.findMany
      .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never)
      .mockResolvedValueOnce([{ userId: "existing-user-id" }] as never);
    prismaMock.user.findUnique.mockResolvedValue({ id: "existing-user-id", lastLoginAt: new Date("2026-10-01") } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue(null);
    prismaMock.userSociety.createMany.mockResolvedValue({ count: 1 } as never);

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result.success).toBe(true);
    expect(result.data?.userId).toBe("existing-user-id");
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si utilisateur déjà membre", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
    prismaMock.userSociety.findMany
      .mockResolvedValueOnce([{ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }] as never)
      .mockResolvedValueOnce([{ userId: "existing-user-id" }] as never);
    prismaMock.user.findUnique.mockResolvedValue({ id: "existing-user-id", lastLoginAt: new Date("2026-10-01") } as never);
    prismaMock.userSociety.findUnique.mockResolvedValue({ id: "membership-1" } as never);

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/déjà membre/);
  });

  it("crée un nouvel utilisateur si email non enregistré", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "new-user-id" } as never);

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result.success).toBe(true);
    expect(result.data?.userId).toBe("new-user-id");
    expect(prismaMock.user.create).toHaveBeenCalled();
  });

  it("renvoie une erreur si l'envoi de l'invitation lève une exception (A165)", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never);
    prismaMock.contact.findFirst.mockResolvedValue(buildContact() as never);
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "new-user-id" } as never);
    vi.mocked(sendNewUserEmail).mockRejectedValueOnce(new Error("SMTP error"));

    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/SMTP error/);
  });

  it("retourne une erreur si rôle insuffisant pour inviteContactAsUser", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans inviteContactAsUser", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.contact.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const result = await inviteContactAsUser(SOCIETY_ID, CONTACT_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de l'invitation" });
  });
});
