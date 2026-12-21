import { beforeEach, describe, it, expect, vi } from "vitest";
import { mockDeep } from "vitest-mock-extended";
import type { PrismaClient } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
const bankMocks = vi.hoisted(() => ({ verifyUserPassword: vi.fn(), sendBankChangeAlerts: vi.fn() }));
const securityMocks = vi.hoisted(() => ({ recentAdminRefusal: vi.fn(), alertBankNameChanged: vi.fn() }));
vi.mock("@/lib/security-alerts", () => ({
  recentAdminRefusal: securityMocks.recentAdminRefusal.mockResolvedValue(null),
  alertBankNameChanged: securityMocks.alertBankNameChanged.mockResolvedValue(1),
}));
vi.mock("@/lib/bank-change", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bank-change")>()),
  verifyUserPassword: bankMocks.verifyUserPassword,
  sendBankChangeAlerts: bankMocks.sendBankChangeAlerts,
}));
const cookieSet = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ set: cookieSet, get: vi.fn() }),
}));
vi.mock("@/lib/encryption", () => ({
  encrypt: vi.fn().mockReturnValue("encrypted"),
  decrypt: vi.fn().mockReturnValue("decrypted"),
}));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { auth } from "@/lib/auth";
import { checkSocietyLimit, willSocietyBeBillingExempt } from "@/lib/plan-limits";
import { createSociety, updateSociety, getSocieties, getSocietyById, deleteSociety } from "./society";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";

const validCreateInput = {
  name: "Ma SCI",
  legalForm: "SCI" as const,
  addressLine1: "10 rue de la Paix",
  city: "Paris",
  postalCode: "75001",
  country: "France",
  taxRegime: "IS" as const,
  vatRegime: "TVA" as const,
};

function mockAuthUser() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(auth as any).mockResolvedValue({
    user: { id: "user-1", email: "test@example.com", name: "Test User" },
    expires: new Date(Date.now() + 86400000).toISOString(),
  });
}

function makeSociety(overrides = {}) {
  return {
    id: SOCIETY_ID,
    name: "Ma SCI",
    legalForm: "SCI",
    siret: null,
    city: "Paris",
    isActive: true,
    logoUrl: null,
    ownerId: "user-1",
    proprietaire: null,
    ...overrides,
  };
}

describe("createSociety", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await createSociety(validCreateInput);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si validation Zod échoue (nom trop court)", async () => {
    mockAuthUser();
    const result = await createSociety({ ...validCreateInput, name: "X" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si limite de sociétés atteinte", async () => {
    mockAuthUser();
    vi.mocked(checkSocietyLimit).mockResolvedValueOnce({ allowed: false, message: "Limite atteinte" });
    const result = await createSociety(validCreateInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Limite/);
  });

  it("retourne une erreur si SIRET déjà enregistré", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(makeSociety({ siret: "12345678901234" }) as never);
    const result = await createSociety({ ...validCreateInput, siret: "12345678901234" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/SIRET/);
  });

  it("crée la société avec succès", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.society.create.mockResolvedValue(makeSociety() as never);
    prismaMock.userSociety.create.mockResolvedValue({} as never);
    prismaMock.subscription.create.mockResolvedValue({} as never);

    const result = await createSociety(validCreateInput);
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(SOCIETY_ID);
    expect(prismaMock.userSociety.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ role: "ADMIN_SOCIETE" }) })
    );
    expect(prismaMock.subscription.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ planId: "STARTER", status: "TRIALING" }) })
    );
  });

  it("réserve la saisie du IBAN au parcours protégé", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    const result = await createSociety({ ...validCreateInput, iban: "TEST" });
    expect(result.success).toBe(false);
    expect(prismaMock.society.create).not.toHaveBeenCalled();
  });

  it("continue si le SIRET est unique (if existing arm1 — ligne 56)", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null); // SIRET unique
    prismaMock.society.create.mockResolvedValue(makeSociety() as never);
    prismaMock.userSociety.create.mockResolvedValue({} as never);
    prismaMock.subscription.create.mockResolvedValue({} as never);
    const result = await createSociety({ ...validCreateInput, siret: "12345678901234" });
    expect(result.success).toBe(true);
  });

  it("réserve la saisie du BIC au parcours protégé", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    const result = await createSociety({ ...validCreateInput, bic: "TEST" });
    expect(result.success).toBe(false);
    expect(prismaMock.society.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur générique si la BDD échoue dans createSociety (lignes 136-137)", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.society.create.mockRejectedValue(new Error("DB error"));
    const result = await createSociety(validCreateInput);
    expect(result).toEqual({ success: false, error: "Erreur lors de la création de la société" });
  });
});

describe("createSociety — atomicité et société active (audit A263, A266)", () => {
  function txMock() {
    const tx = mockDeep<PrismaClient>();
    tx.society.create.mockResolvedValue(makeSociety() as never);
    tx.userSociety.create.mockResolvedValue({} as never);
    tx.subscription.create.mockResolvedValue({} as never);
    return tx;
  }

  it("crée la société, l'affectation et l'essai dans une seule transaction", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    const tx = txMock();
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);

    const result = await createSociety(validCreateInput);

    expect(result.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.society.create).toHaveBeenCalledTimes(1);
    expect(tx.userSociety.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ societyId: SOCIETY_ID, role: "ADMIN_SOCIETE" }) })
    );
    expect(tx.subscription.create).toHaveBeenCalledTimes(1);
    // Aucune écriture hors transaction.
    expect(prismaMock.society.create).not.toHaveBeenCalled();
    expect(prismaMock.userSociety.create).not.toHaveBeenCalled();
    expect(prismaMock.subscription.create).not.toHaveBeenCalled();
  });

  it("honore le plan choisi à l'inscription et le consomme une fois", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    const tx = txMock();
    tx.user.findUnique.mockResolvedValue({ trialPlan: "PRO" } as never);
    tx.user.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);
    const result = await createSociety(validCreateInput);
    expect(result.success).toBe(true);
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: "user-1", trialPlan: "PRO" },
      data: { trialPlan: null },
    });
    expect(tx.subscription.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ planId: "PRO", status: "TRIALING" }) })
    );
  });

  it("plan déjà consommé par une création concurrente : essai Starter", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    const tx = txMock();
    tx.user.findUnique.mockResolvedValue({ trialPlan: "ENTERPRISE" } as never);
    tx.user.updateMany.mockResolvedValue({ count: 0 } as never);
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);
    const result = await createSociety(validCreateInput);
    expect(result.success).toBe(true);
    expect(tx.subscription.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ planId: "STARTER" }) })
    );
  });

  it("si l'affectation échoue, rien n'est validé et ni journal ni cookie ne sont écrits", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    const tx = txMock();
    tx.userSociety.create.mockRejectedValue(new Error("échec affectation"));
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);
    const { createAuditLog } = await import("@/lib/audit");
    vi.mocked(createAuditLog).mockClear();
    cookieSet.mockClear();

    const result = await createSociety(validCreateInput);

    expect(result).toEqual({ success: false, error: "Erreur lors de la création de la société" });
    expect(tx.subscription.create).not.toHaveBeenCalled();
    expect(createAuditLog).not.toHaveBeenCalled();
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it("un SIRET pris entre la vérification et l'écriture répond « SIRET déjà enregistré »", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.$transaction.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta: { target: ["siret"] } }) as never
    );
    const result = await createSociety({ ...validCreateInput, siret: "12345678901234" });
    expect(result).toEqual({ success: false, error: "Ce SIRET est déjà enregistré" });
  });

  it("sélectionne la nouvelle société comme société active (cookie)", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.society.create.mockResolvedValue(makeSociety() as never);
    cookieSet.mockClear();

    const result = await createSociety(validCreateInput);

    expect(result.success).toBe(true);
    expect(cookieSet).toHaveBeenCalledWith(
      "active-society-id",
      SOCIETY_ID,
      expect.objectContaining({ path: "/", sameSite: "lax", secure: true, httpOnly: false })
    );
  });
});

describe("updateSociety", () => {
  it("retourne une erreur si validation Zod échoue (id manquant)", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await updateSociety({ name: "Test" } as any);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await updateSociety({ id: SOCIETY_ID, name: "Nouveau nom" });
    expect(result.success).toBe(false);
  });

  it("met à jour la société avec succès", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.update.mockResolvedValue(makeSociety({ name: "Nouveau nom" }) as never);

    const result = await updateSociety({ id: SOCIETY_ID, name: "Nouveau nom" });
    expect(result.success).toBe(true);
    expect(prismaMock.society.update).toHaveBeenCalled();
  });

  it("convertit IBAN et BIC vides en null (lignes 161, 164)", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.update.mockResolvedValue(makeSociety() as never);

    bankMocks.verifyUserPassword.mockResolvedValue(null);
    prismaMock.society.findUnique.mockResolvedValue({ name: "SCI", ibanEncrypted: null, bicEncrypted: null } as never);
    prismaMock.society.updateMany.mockResolvedValue({ count: 1 });
    await updateSociety({ id: SOCIETY_ID, iban: "", bic: "", currentPassword: "pw" });
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: SOCIETY_ID, ibanEncrypted: null, bicEncrypted: null }),
        data: expect.objectContaining({ pendingIbanEncrypted: null, pendingBicEncrypted: null }),
      })
    );
  });

  describe("changement d'IBAN protégé (revue de sécurité du 20/12/2026)", () => {
    beforeEach(() => {
      bankMocks.verifyUserPassword.mockReset();
      bankMocks.sendBankChangeAlerts.mockReset().mockResolvedValue(1);
    });

    it("administrateur ajouté depuis moins de 48 h : refus, rien n'est écrit", async () => {
      mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
      bankMocks.verifyUserPassword.mockResolvedValue(null);
      securityMocks.recentAdminRefusal.mockResolvedValueOnce("administrateur depuis moins de 48 heures");
      const result = await updateSociety({ id: SOCIETY_ID, iban: "FR7630006000011234567890189", currentPassword: "pw" });
      expect(result).toEqual({ success: false, error: "administrateur depuis moins de 48 heures" });
      expect(prismaMock.society.update).not.toHaveBeenCalled();
    });

    it.each(["legalMentions", "signatoryName"])("protège la modification de %s", async field => {
      mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
      prismaMock.society.findUnique.mockResolvedValue({ legalMentions: null, signatoryName: null } as never);
      bankMocks.verifyUserPassword.mockResolvedValueOnce("Mot de passe requis");
      expect(await updateSociety({ id: SOCIETY_ID, [field]: "Texte modifié" })).toEqual({ success: false, error: "Mot de passe requis" });
      expect(prismaMock.society.update).not.toHaveBeenCalled();
    });

    it("nom de banque identique aux espaces près : ni mot de passe ni alerte, valeur écrite nettoyée", async () => {
      mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
      prismaMock.society.findUnique.mockResolvedValue({ bankName: "Crédit Agricole  " } as never);
      prismaMock.society.update.mockResolvedValue(makeSociety() as never);
      const result = await updateSociety({ id: SOCIETY_ID, bankName: " Crédit Agricole " });
      expect(result.success).toBe(true);
      expect(bankMocks.verifyUserPassword).not.toHaveBeenCalled();
      expect(prismaMock.society.update.mock.calls[0][0].data).toMatchObject({ bankName: "Crédit Agricole" });
    });

    it("nom de la banque modifié : mot de passe exigé puis alerte aux administrateurs", async () => {
      mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
      prismaMock.society.findUnique.mockResolvedValue({ bankName: "Banque A" } as never);
      bankMocks.verifyUserPassword.mockResolvedValueOnce("Mot de passe requis");
      expect(await updateSociety({ id: SOCIETY_ID, bankName: "Banque B" })).toEqual({ success: false, error: "Mot de passe requis" });
      bankMocks.verifyUserPassword.mockResolvedValue(null);
      prismaMock.society.update.mockResolvedValue(makeSociety() as never);
      const ok = await updateSociety({ id: SOCIETY_ID, bankName: "Banque B", currentPassword: "pw" });
      expect(ok.success).toBe(true);
      expect(securityMocks.alertBankNameChanged).toHaveBeenCalledWith(expect.objectContaining({ oldName: "Banque A", newName: "Banque B" }));
    });

    it("mot de passe refusé : rien n'est écrit", async () => {
      mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
      bankMocks.verifyUserPassword.mockResolvedValue("Mot de passe incorrect");
      const result = await updateSociety({ id: SOCIETY_ID, iban: "FR7630006000011234567890189", currentPassword: "faux" });
      expect(result).toEqual({ success: false, error: "Mot de passe incorrect" });
      expect(prismaMock.society.update).not.toHaveBeenCalled();
      expect(bankMocks.sendBankChangeAlerts).not.toHaveBeenCalled();
    });

    it("IBAN existant : nouvel IBAN en attente 48 h, ancien conservé, administrateurs prévenus", async () => {
      mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
      bankMocks.verifyUserPassword.mockResolvedValue(null);
      prismaMock.society.findUnique.mockResolvedValue({ name: "SCI", ibanEncrypted: "ancien", bicEncrypted: null } as never);
      prismaMock.society.update.mockResolvedValue(makeSociety() as never);
      const before = Date.now();
      prismaMock.society.updateMany.mockResolvedValue({ count: 1 });
      const result = await updateSociety({ id: SOCIETY_ID, iban: "FR7630006000011234567890189", currentPassword: "pw" });
      expect(result.success).toBe(true);
      const data = prismaMock.society.updateMany.mock.calls[0][0].data as Record<string, unknown>;
      expect(data).not.toHaveProperty("ibanEncrypted");
      expect(data.pendingIbanEncrypted).toBeTruthy();
      expect((data.pendingBankEffectiveAt as Date).getTime()).toBeGreaterThanOrEqual(before + 48 * 3600 * 1000);
      // Le délai repart de l’acceptation de l’alerte, qui peut arriver après la réservation.
      const notified = prismaMock.society.updateMany.mock.calls[1][0].data as Record<string, Date>;
      expect(notified.pendingBankEffectiveAt.getTime()).toBe(notified.pendingBankAlertSentAt.getTime() + 48 * 3600 * 1000);
      expect(notified.pendingBankEffectiveAt.getTime()).toBeGreaterThanOrEqual((data.pendingBankEffectiveAt as Date).getTime());
      expect(result.data?.bankChangeEffectiveAt).toBe(notified.pendingBankEffectiveAt.toISOString());
      expect(bankMocks.sendBankChangeAlerts).toHaveBeenCalledWith(expect.objectContaining({ event: "pending" }));
    });

    it("coordonnées modifiées entre la lecture et l'écriture : refus, rien n'est annoncé", async () => {
      mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
      bankMocks.verifyUserPassword.mockResolvedValue(null);
      prismaMock.society.findUnique.mockResolvedValue({ name: "SCI", ibanEncrypted: "ancien", bicEncrypted: null } as never);
      prismaMock.society.update.mockResolvedValue(makeSociety() as never);
      prismaMock.society.updateMany.mockResolvedValue({ count: 0 });
      const result = await updateSociety({ id: SOCIETY_ID, bic: "BNPAFRPP", currentPassword: "pw" });
      expect(result.success).toBe(false);
      expect(result.error).toContain("modifiées entre-temps");
      expect(bankMocks.sendBankChangeAlerts).not.toHaveBeenCalled();
    });
  });

  it("chiffre IBAN et BIC non vides dans updateSociety (arm0 lignes 161, 164)", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.update.mockResolvedValue(makeSociety() as never);
    bankMocks.verifyUserPassword.mockResolvedValue(null);
    prismaMock.society.findUnique.mockResolvedValue({ name: "SCI", ibanEncrypted: null, bicEncrypted: null } as never);
    await updateSociety({ id: SOCIETY_ID, iban: "FR7630006000011234567890189", bic: "BNPAFRPP", currentPassword: "pw" });
    const { encrypt } = await import("@/lib/encryption");
    expect(vi.mocked(encrypt)).toHaveBeenCalledWith("FR7630006000011234567890189");
    expect(vi.mocked(encrypt)).toHaveBeenCalledWith("BNPAFRPP");
  });

  it("retourne ForbiddenError si rôle insuffisant pour updateSociety (lignes 199-200)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await updateSociety({ id: SOCIETY_ID, name: "Test" });
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne une erreur générique si la BDD échoue dans updateSociety (lignes 202-203)", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.update.mockRejectedValue(new Error("DB error"));
    const result = await updateSociety({ id: SOCIETY_ID, name: "Test" });
    expect(result).toEqual({ success: false, error: "Erreur lors de la mise à jour" });
  });

  it("convertit les chaînes vides en null", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.update.mockResolvedValue(makeSociety() as never);

    await updateSociety({ id: SOCIETY_ID, phone: "" });
    expect(prismaMock.society.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ phone: null }) })
    );
  });
});

describe("getSocieties", () => {
  it("retourne un tableau vide si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getSocieties();
    expect(result).toEqual([]);
  });

  it("retourne les sociétés via les memberships", async () => {
    mockAuthUser();
    prismaMock.userSociety.findMany.mockResolvedValue([
      { societyId: SOCIETY_ID, role: "GESTIONNAIRE", society: makeSociety() },
    ] as never);
    prismaMock.society.findMany.mockResolvedValue([] as never);

    const result = await getSocieties();
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("Ma SCI");
    expect(result[0].role).toBe("GESTIONNAIRE");
  });

  it("inclut les sociétés dont l'utilisateur est propriétaire sans membership", async () => {
    mockAuthUser();
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
    prismaMock.society.findMany.mockResolvedValue([makeSociety()] as never);

    const result = await getSocieties();
    expect(result).toHaveLength(1);
    expect(result[0].role).toBe("ADMIN_SOCIETE");
  });

  it("combine memberships et sociétés propres", async () => {
    mockAuthUser();
    prismaMock.userSociety.findMany.mockResolvedValue([
      { societyId: SOCIETY_ID, role: "GESTIONNAIRE", society: makeSociety() },
    ] as never);
    prismaMock.society.findMany.mockResolvedValue([
      makeSociety({ id: "other-society", name: "Autre SCI" }),
    ] as never);

    const result = await getSocieties();
    expect(result).toHaveLength(2);
  });
});

describe("getSocietyById", () => {
  it("retourne null si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getSocietyById(SOCIETY_ID);
    expect(result).toBeNull();
  });

  it("retourne la société si trouvée", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue(makeSociety() as never);

    const result = await getSocietyById(SOCIETY_ID);
    expect(result?.id).toBe(SOCIETY_ID);
  });
});

describe("deleteSociety – erreurs supplémentaires", () => {
  it("retourne une erreur générique si la BDD échoue dans deleteSociety (lignes 319-320)", async () => {
    mockAuthSession("SUPER_ADMIN", SOCIETY_ID);
    prismaMock.lease.count.mockRejectedValue(new Error("DB error"));
    const result = await deleteSociety(SOCIETY_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de la suppression" });
  });
});

describe("deleteSociety", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await deleteSociety(SOCIETY_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si permissions insuffisantes", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await deleteSociety(SOCIETY_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Permissions/);
  });

  it("retourne une erreur si baux actifs", async () => {
    mockAuthSession("SUPER_ADMIN", SOCIETY_ID);
    prismaMock.lease.count.mockResolvedValue(2 as never);

    const result = await deleteSociety(SOCIETY_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/bail/);
  });

  it("supprime (soft delete) la société avec succès", async () => {
    mockAuthSession("SUPER_ADMIN", SOCIETY_ID);
    prismaMock.lease.count.mockResolvedValue(0 as never);
    prismaMock.society.update.mockResolvedValue(makeSociety({ isActive: false }) as never);
    prismaMock.reportSchedule.updateMany.mockResolvedValue({ count: 0 } as never);

    const result = await deleteSociety(SOCIETY_ID);
    expect(result.success).toBe(true);
    expect(prismaMock.society.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isActive: false } })
    );
  });

  it("A564 — désactive les planifications de rapports de la société dans la même transaction", async () => {
    mockAuthSession("SUPER_ADMIN", SOCIETY_ID);
    prismaMock.lease.count.mockResolvedValue(0 as never);
    prismaMock.society.update.mockResolvedValue(makeSociety({ isActive: false }) as never);
    prismaMock.reportSchedule.updateMany.mockResolvedValue({ count: 2 } as never);

    const result = await deleteSociety(SOCIETY_ID);

    expect(result.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.reportSchedule.updateMany).toHaveBeenCalledWith({
      where: { societyId: SOCIETY_ID, isActive: true },
      data: { isActive: false },
    });
  });
});

// ─── Sécurité : rattachement à un Proprietaire ───────────────────────────────

describe("createSociety — rattachement au Proprietaire", () => {
  const PROP_ID = "clh3x2z4k0009qh8g7z1y2v3p";

  it("refuse un Proprietaire appartenant à un autre utilisateur", async () => {
    mockAuthUser();
    prismaMock.proprietaire.findUnique.mockResolvedValue({ userId: "victim" } as never);
    prismaMock.userSociety.findFirst.mockResolvedValue(null);
    const result = await createSociety({ ...validCreateInput, proprietaireId: PROP_ID });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/propriétaire que vous avez créé/);
    expect(prismaMock.society.create).not.toHaveBeenCalled();
  });

  it("refuse un Proprietaire inexistant", async () => {
    mockAuthUser();
    prismaMock.proprietaire.findUnique.mockResolvedValue(null);
    const result = await createSociety({ ...validCreateInput, proprietaireId: PROP_ID });
    expect(result).toEqual({ success: false, error: "Propriétaire introuvable" });
  });

  it("accepte son propre Proprietaire", async () => {
    mockAuthUser();
    prismaMock.proprietaire.findUnique.mockResolvedValue({ userId: "user-1" } as never);
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.society.create.mockResolvedValue(makeSociety() as never);
    const result = await createSociety({ ...validCreateInput, proprietaireId: PROP_ID });
    expect(result.success).toBe(true);
    expect(prismaMock.society.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ proprietaireId: PROP_ID }) })
    );
  });

  it("un SUPER_ADMIN peut rattacher le Proprietaire d'un autre", async () => {
    mockAuthUser();
    prismaMock.proprietaire.findUnique.mockResolvedValue({ userId: "other" } as never);
    prismaMock.userSociety.findFirst.mockResolvedValue({ id: "m-sa" } as never);
    prismaMock.society.create.mockResolvedValue(makeSociety() as never);
    const result = await createSociety({ ...validCreateInput, proprietaireId: PROP_ID });
    expect(result.success).toBe(true);
  });
});

describe("updateSociety — changement de Proprietaire", () => {
  const OWN_PROP = "clh3x2z4k0009qh8g7z1y2v3p";
  const OTHER_PROP = "clh3x2z4k0008qh8g7z1y2v3o";

  it("un ADMIN_SOCIETE non propriétaire ne peut pas changer le rattachement", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({
      ownerId: "owner-real", proprietaireId: OTHER_PROP, proprietaire: { userId: "owner-real" },
    } as never);
    prismaMock.userSociety.findFirst.mockResolvedValue(null);
    const result = await updateSociety({ id: SOCIETY_ID, proprietaireId: OWN_PROP });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Seul le propriétaire/);
    expect(prismaMock.society.update).not.toHaveBeenCalled();
  });

  it("un ADMIN_SOCIETE ne peut pas s'approprier une société sans Proprietaire créée par un autre", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({
      ownerId: "owner-real", proprietaireId: null, proprietaire: null,
    } as never);
    prismaMock.userSociety.findFirst.mockResolvedValue(null);
    const result = await updateSociety({ id: SOCIETY_ID, proprietaireId: OWN_PROP });
    expect(result.success).toBe(false);
    expect(prismaMock.society.update).not.toHaveBeenCalled();
  });

  it("le propriétaire ne peut rattacher qu'à son propre Proprietaire", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({
      ownerId: "user-1", proprietaireId: null, proprietaire: null,
    } as never);
    prismaMock.proprietaire.findUnique.mockResolvedValue({ userId: "victim" } as never);
    prismaMock.userSociety.findFirst.mockResolvedValue(null);
    const result = await updateSociety({ id: SOCIETY_ID, proprietaireId: OTHER_PROP });
    expect(result.success).toBe(false);
    expect(prismaMock.society.update).not.toHaveBeenCalled();
  });

  it("le propriétaire peut rattacher à son propre Proprietaire", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({
      ownerId: "user-1", proprietaireId: null, proprietaire: null,
    } as never);
    prismaMock.proprietaire.findUnique.mockResolvedValue({ userId: "user-1" } as never);
    const result = await updateSociety({ id: SOCIETY_ID, proprietaireId: OWN_PROP });
    expect(result.success).toBe(true);
    expect(prismaMock.society.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ proprietaireId: OWN_PROP }) })
    );
  });

  it("renvoyer le même proprietaireId ne déclenche pas de contrôle", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.findUnique.mockResolvedValue({
      ownerId: "owner-real", proprietaireId: OTHER_PROP, proprietaire: { userId: "owner-real" },
    } as never);
    const result = await updateSociety({ id: SOCIETY_ID, name: "Nouveau nom", proprietaireId: OTHER_PROP });
    expect(result.success).toBe(true);
    expect(prismaMock.proprietaire.findUnique).not.toHaveBeenCalled();
  });
});

describe("createSociety — bailleur personne physique ou assimilé (art. 10, décision du 16/12/2026)", () => {
  function mockCreation() {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.society.create.mockResolvedValue(makeSociety() as never);
    prismaMock.userSociety.create.mockResolvedValue({} as never);
    prismaMock.subscription.create.mockResolvedValue({} as never);
  }
  const createdData = () => prismaMock.society.create.mock.calls.at(-1)?.[0]?.data as Record<string, unknown>;

  it("valeur par défaut déduite de la forme juridique : SCI décochée, personne physique et EI cochées", async () => {
    mockCreation();
    await createSociety(validCreateInput);
    expect(createdData().naturalPersonLessor).toBe(false);
    await createSociety({ ...validCreateInput, legalForm: "EI" });
    expect(createdData().naturalPersonLessor).toBe(true);
    await createSociety({ ...validCreateInput, legalForm: "PERSONNE_PHYSIQUE" });
    expect(createdData().naturalPersonLessor).toBe(true);
  });

  it("valeur transmise conservée (SCI familiale cochée)", async () => {
    mockCreation();
    await createSociety({ ...validCreateInput, naturalPersonLessor: true });
    expect(createdData().naturalPersonLessor).toBe(true);
  });

  it("modifiable sur la fiche : la case est enregistrée par updateSociety", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.society.update.mockResolvedValue(makeSociety() as never);
    const result = await updateSociety({ id: SOCIETY_ID, naturalPersonLessor: true });
    expect(result.success).toBe(true);
    expect(prismaMock.society.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ naturalPersonLessor: true }) }),
    );
  });
});

describe("createSociety — un abonnement par propriétaire (16/12/2026)", () => {
  function txMock() {
    const tx = mockDeep<PrismaClient>();
    tx.society.create.mockResolvedValue(makeSociety() as never);
    tx.userSociety.create.mockResolvedValue({} as never);
    tx.subscription.create.mockResolvedValue({} as never);
    return tx;
  }

  it("place restante dans la formule : couverte tout de suite, aucun essai ouvert", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    vi.mocked(checkSocietyLimit).mockResolvedValue({ allowed: true, coveredBySubscription: true });
    const tx = txMock();
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);

    const result = await createSociety(validCreateInput);

    expect(result.success).toBe(true);
    expect(tx.$executeRaw).toHaveBeenCalled(); // verrou du propriétaire
    // Contrôle du quota refait sous verrou, avec la transaction (fonction commune).
    expect(checkSocietyLimit).toHaveBeenLastCalledWith("user-1", tx);
    expect(tx.subscription.create).toHaveBeenCalledWith({
      data: { societyId: SOCIETY_ID, planId: "STARTER", status: "CANCELED", trialUsed: true },
    });
  });

  it("au-delà de la formule de l'état final (« Additionner, prévenir ») : accord demandé, puis création avec l'accord", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    const warning = "Au-delà de votre formule après le 10/01/2027 : …";
    vi.mocked(checkSocietyLimit).mockResolvedValue({ allowed: true, coveredBySubscription: true, endOfPeriodWarning: warning });
    const tx = txMock();
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);

    const refused = await createSociety(validCreateInput);
    expect(refused).toEqual({ success: false, error: warning, confirmationRequired: warning });
    expect(tx.society.create).not.toHaveBeenCalled();

    expect((await createSociety(validCreateInput, { acceptEndOfPeriodWarning: true })).success).toBe(true);
    expect(tx.society.create).toHaveBeenCalledTimes(1);
  });

  it("avertissement apparu sous le verrou (création concurrente) : rien n'est créé sans l'accord", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    vi.mocked(checkSocietyLimit)
      .mockResolvedValueOnce({ allowed: true, coveredBySubscription: true })
      .mockResolvedValueOnce({ allowed: true, coveredBySubscription: true, endOfPeriodWarning: "Au-delà de votre formule après le 10/01/2027 : …" });
    const tx = txMock();
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);

    const result = await createSociety(validCreateInput);
    expect(result.confirmationRequired).toContain("Au-delà de votre formule");
    expect(tx.society.create).not.toHaveBeenCalled();
  });

  it("première société sans abonnement : essai de 14 jours", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    vi.mocked(checkSocietyLimit).mockResolvedValue({ allowed: true, coveredBySubscription: false });
    const tx = txMock();
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);

    expect((await createSociety(validCreateInput)).success).toBe(true);
    expect(tx.subscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "TRIALING", trialEnd: expect.any(Date), trialUsed: true }),
    });
  });

  it("deux créations simultanées : la seconde, recontrôlée sous verrou, est refusée sans rien créer", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    vi.mocked(checkSocietyLimit)
      .mockResolvedValueOnce({ allowed: true, coveredBySubscription: true })
      .mockResolvedValueOnce({ allowed: false, message: "Votre formule Pro couvre 3 sociétés et vous en avez déjà 3. Passez à la formule supérieure depuis Compte › Abonnement pour créer une nouvelle société." });
    const tx = txMock();
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);

    const result = await createSociety(validCreateInput);

    expect(result.success).toBe(false);
    expect(result.error).toContain("formule supérieure");
    expect(tx.society.create).not.toHaveBeenCalled();
  });

  it("société qui sera exemptée (groupe mandataire), formule complète : « Laisser passer » — créée sans contrôle du quota (16/12/2026)", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.proprietaire.findUnique.mockResolvedValue({ userId: "user-1" } as never);
    vi.mocked(willSocietyBeBillingExempt).mockResolvedValueOnce(true);
    vi.mocked(checkSocietyLimit).mockClear();
    vi.mocked(checkSocietyLimit).mockResolvedValue({ allowed: false, message: "Votre formule Pro couvre 3 sociétés et vous en avez déjà 3." });
    const tx = txMock();
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);

    const result = await createSociety({ ...validCreateInput, proprietaireId: "clh3x2z4k0000qh8g7z1y2v9p" });

    expect(result.success).toBe(true);
    expect(willSocietyBeBillingExempt).toHaveBeenCalledWith("clh3x2z4k0000qh8g7z1y2v9p");
    expect(checkSocietyLimit).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalled(); // verrou du propriétaire tout de même
    expect(tx.subscription.create).toHaveBeenCalledWith({
      data: { societyId: SOCIETY_ID, planId: "STARTER", status: "CANCELED", trialUsed: true },
    });
  });

  it("changement d'abonnement en cours : création refusée avec un message clair (relecture R13)", async () => {
    mockAuthUser();
    prismaMock.society.findUnique.mockResolvedValue(null);
    vi.mocked(checkSocietyLimit).mockResolvedValue({ allowed: true, coveredBySubscription: true });
    const tx = txMock();
    tx.verificationToken.findFirst.mockResolvedValue({ identifier: "mygestia:owner-billing-change", token: "owner-billing-change:u#r", expires: new Date(Date.now() + 60_000) } as never);
    prismaMock.$transaction.mockImplementation(((fn: (t: typeof tx) => unknown) => fn(tx)) as never);

    const result = await createSociety(validCreateInput);

    expect(result).toEqual({ success: false, error: "Un changement d'abonnement est en cours, réessayez dans un instant." });
    expect(tx.society.create).not.toHaveBeenCalled();
  });
});
