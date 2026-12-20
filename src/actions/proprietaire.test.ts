import { describe, it, expect, vi, beforeEach } from "vitest"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import {
  getProprietaires,
  createProprietaire,
  deleteProprietaire,
  getProprietaire,
  updateProprietaire,
  migrateOwnerToProprietaire,
  getProprietairesWithSocieties,
} from "@/actions/proprietaire"
import { UserRole } from "@/generated/prisma/client"
import { prismaMock } from "@/test/mocks/prisma"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
const bankMocks = vi.hoisted(() => ({ verifyUserPassword: vi.fn(), sendBankChangeAlerts: vi.fn() }))
vi.mock("@/lib/bank-change", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bank-change")>()),
  verifyUserPassword: bankMocks.verifyUserPassword,
  sendBankChangeAlerts: bankMocks.sendBankChangeAlerts,
}))
vi.mock("@/lib/encryption", () => ({ encrypt: (v: string) => `enc:${v}`, decrypt: (v: string) => v.replace(/^enc:/, "") }))

const buildProprietaire = (overrides = {}) => ({
  id: "prop-1",
  userId: "user-1",
  label: "SCI Test",
  entityType: "PERSONNE_MORALE",
  email: "sci@test.com",
  firstName: null,
  lastName: null,
  phone: null,
  birthDate: null,
  birthPlace: null,
  address: "1 rue du Test",
  postalCode: "75001",
  city: "Paris",
  profession: null,
  nationality: null,
  companyName: "SCI Test",
  legalForm: "SCI",
  siret: null,
  siren: null,
  vatNumber: null,
  shareCapital: null,
  registrationCity: null,
  representativeName: null,
  representativeRole: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  _count: { societies: 0 },
  ...overrides,
})

describe("getProprietaires", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getProprietaires()
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("retourne une liste vide si aucun propriétaire", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findMany.mockResolvedValue([] as never)
    const r = await getProprietaires()
    expect(r.success).toBe(true)
    expect(r.data).toEqual([])
  })

  it("retourne les propriétaires accessibles", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findMany.mockResolvedValue([
      buildProprietaire({ _count: { societies: 2 } }),
    ] as never)
    const r = await getProprietaires()
    expect(r.success).toBe(true)
    expect(r.data).toHaveLength(1)
    expect(r.data![0].label).toBe("SCI Test")
  })
})

describe("createProprietaire", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await createProprietaire({ label: "Test" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("refuse un IBAN à la création : il passe par la modification protégée (relecture du 20/12/2026)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createProprietaire({ label: "Usufruitier", iban: "FR7630006000011234567890189" })
    expect(r.success).toBe(false)
    expect(prismaMock.proprietaire.create).not.toHaveBeenCalled()
  })

  it("erreur si label vide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createProprietaire({ label: "" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("libellé")
  })

  it("erreur si label est uniquement des espaces", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createProprietaire({ label: "   " })
    expect(r.success).toBe(false)
    expect(r.error).toContain("libellé")
  })

  it("crée un propriétaire avec un label valide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.create.mockResolvedValue(buildProprietaire() as never)
    const r = await createProprietaire({ label: "SCI Test" })
    expect(r.success).toBe(true)
    expect(r.data?.id).toBe("prop-1")
    expect(prismaMock.proprietaire.create).toHaveBeenCalled()
  })

  it("crée un propriétaire personne physique", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.create.mockResolvedValue(
      buildProprietaire({ id: "prop-2", entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Martin" }) as never
    )
    const r = await createProprietaire({
      label: "Jean Martin",
      entityType: "PERSONNE_PHYSIQUE" as never,
      firstName: "Jean",
      lastName: "Martin",
    })
    expect(r.success).toBe(true)
  })
})

describe("deleteProprietaire", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await deleteProprietaire("prop-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("erreur si propriétaire introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue(null as never)
    const r = await deleteProprietaire("prop-999")
    expect(r.success).toBe(false)
    expect(r.error).toContain("introuvable")
  })

  it("erreur si des sociétés sont rattachées", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue(
      buildProprietaire({ _count: { societies: 2 } }) as never
    )
    const r = await deleteProprietaire("prop-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("sociétés rattachées")
  })

  it("supprime un propriétaire sans sociétés", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue(
      buildProprietaire({ _count: { societies: 0 } }) as never
    )
    prismaMock.proprietaire.delete.mockResolvedValue(buildProprietaire() as never)
    const r = await deleteProprietaire("prop-1")
    expect(r.success).toBe(true)
    expect(prismaMock.proprietaire.delete).toHaveBeenCalled()
  })
})

// ── getProprietaire ───────────────────────────────────────────────

describe("getProprietaire", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getProprietaire("prop-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("retourne une erreur si introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue(null as never)
    const r = await getProprietaire("prop-999")
    expect(r.success).toBe(false)
    expect(r.error).toContain("introuvable")
  })

  it("retourne le propriétaire si trouvé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue({
      ...buildProprietaire(),
      associes: [],
    } as never)
    const r = await getProprietaire("prop-1")
    expect(r.success).toBe(true)
    expect(r.data?.id).toBe("prop-1")
    expect(r.data?.label).toBe("SCI Test")
    expect(r.data?.associes).toEqual([])
  })
})

// ── updateProprietaire ────────────────────────────────────────────

describe("updateProprietaire", () => {
  const validInput = { id: "prop-1", label: "SCI Modifiée" }

  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await updateProprietaire(validInput)
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("erreur si label vide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await updateProprietaire({ id: "prop-1", label: "" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("libellé")
  })

  it("erreur si propriétaire introuvable ou accès refusé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findUnique.mockResolvedValue(null as never)
    const r = await updateProprietaire(validInput)
    expect(r.success).toBe(false)
    expect(r.error).toContain("introuvable")
  })

  it("met à jour le propriétaire avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1" } as never)
    prismaMock.proprietaire.update.mockResolvedValue(buildProprietaire({ label: "SCI Modifiée" }) as never)
    const r = await updateProprietaire(validInput)
    expect(r.success).toBe(true)
    expect(prismaMock.proprietaire.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "prop-1" }, data: expect.objectContaining({ label: "SCI Modifiée" }) })
    )
  })

  describe("accord de l'usufruitier pour son IBAN (décision du 20/12/2026)", () => {
    beforeEach(() => {
      mockAuthSession(UserRole.GESTIONNAIRE)
      prismaMock.proprietaire.update.mockResolvedValue(buildProprietaire() as never)
      prismaMock.proprietaire.updateMany.mockResolvedValue({ count: 1 })
      prismaMock.society.findMany.mockResolvedValue([] as never)
      bankMocks.verifyUserPassword.mockReset().mockResolvedValue(null)
      bankMocks.sendBankChangeAlerts.mockReset().mockResolvedValue(1)
    })
    const dataOf = () => prismaMock.proprietaire.update.mock.calls[0][0].data as Record<string, unknown>
    const bankDataOf = () => prismaMock.proprietaire.updateMany.mock.calls[0][0].data as Record<string, unknown>

    it("donne l'accord : date posée", async () => {
      prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1", invoiceIbanConsentAt: null } as never)
      await updateProprietaire({ ...validInput, invoiceIbanConsent: true })
      expect(dataOf().invoiceIbanConsentAt).toBeInstanceOf(Date)
    })

    it("accord déjà donné : date d'origine conservée", async () => {
      const origine = new Date("2026-12-01")
      prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1", invoiceIbanConsentAt: origine } as never)
      await updateProprietaire({ ...validInput, invoiceIbanConsent: true })
      expect(dataOf().invoiceIbanConsentAt).toBe(origine)
    })

    it("retrait de l'accord : date effacée", async () => {
      prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1", invoiceIbanConsentAt: new Date() } as never)
      await updateProprietaire({ ...validInput, invoiceIbanConsent: false })
      expect(dataOf().invoiceIbanConsentAt).toBeNull()
    })

    it("changer l'IBAN sans redonner l'accord l'annule", async () => {
      prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1", invoiceIbanConsentAt: new Date("2026-12-01") } as never)
      prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never)
      bankMocks.verifyUserPassword.mockResolvedValue(null)
      await updateProprietaire({ ...validInput, iban: "FR7630006000011234567890189", currentPassword: "pw" })
      expect(dataOf().invoiceIbanConsentAt).toBeNull()
    })

    it("changer l'IBAN en redonnant l'accord : nouvelle date, journalisée dans les sociétés du propriétaire", async () => {
      const ancienne = new Date("2026-12-01")
      prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1", invoiceIbanConsentAt: ancienne } as never)
      prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }, { id: "soc-2" }] as never)
      const { createAuditLog } = await import("@/lib/audit")
      vi.mocked(createAuditLog).mockClear()
      bankMocks.verifyUserPassword.mockResolvedValue(null)
      await updateProprietaire({ ...validInput, iban: "FR7630006000011234567890189", invoiceIbanConsent: true, currentPassword: "pw" })
      expect(dataOf().invoiceIbanConsentAt).not.toBe(ancienne)
      // 2 sociétés × (accord + première saisie de l'IBAN)
      expect(createAuditLog).toHaveBeenCalledTimes(4)
      expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({
        societyId: "soc-2",
        entity: "Proprietaire",
        details: expect.objectContaining({ event: "INVOICE_IBAN_CONSENT_GIVEN", ibanChanged: true }),
      }))
    })

    it("IBAN existant : changement en attente 48 h, accord de l'IBAN actuel conservé, titulaire prévenu", async () => {
      const origine = new Date("2026-12-01")
      prismaMock.proprietaire.findUnique.mockResolvedValue({
        id: "prop-1", userId: "user-1", label: "M. X", invoiceIbanConsentAt: origine,
        ibanEncrypted: "enc:ANCIEN", bicEncrypted: null, user: { email: "x@example.test" },
      } as never)
      bankMocks.verifyUserPassword.mockResolvedValue(null)
      bankMocks.sendBankChangeAlerts.mockClear()
      await updateProprietaire({ ...validInput, iban: "FR7630006000011234567890189", currentPassword: "pw" })
      const data = bankDataOf()
      expect(data).not.toHaveProperty("ibanEncrypted")
      expect(data.pendingIbanEncrypted).toBe("enc:FR7630006000011234567890189")
      expect(dataOf()).not.toHaveProperty("invoiceIbanConsentAt")
      expect(bankMocks.sendBankChangeAlerts).toHaveBeenCalledWith(expect.objectContaining({ event: "pending" }))
    })

    it("sans mot de passe : refus, rien n'est écrit", async () => {
      prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1", invoiceIbanConsentAt: null, ibanEncrypted: "enc:A", bicEncrypted: null } as never)
      bankMocks.verifyUserPassword.mockResolvedValue("Pour modifier les coordonnées bancaires, saisissez votre mot de passe.")
      const r = await updateProprietaire({ ...validInput, iban: "FR7630006000011234567890189" })
      expect(r.success).toBe(false)
      expect(prismaMock.proprietaire.update).not.toHaveBeenCalled()
    })

    it("donner l'accord sans mot de passe : refus (relecture du 20/12/2026)", async () => {
      prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1", invoiceIbanConsentAt: null } as never)
      bankMocks.verifyUserPassword.mockResolvedValue("Pour modifier les coordonnées bancaires, saisissez votre mot de passe.")
      const r = await updateProprietaire({ ...validInput, invoiceIbanConsent: true })
      expect(r.success).toBe(false)
      expect(prismaMock.proprietaire.update).not.toHaveBeenCalled()
    })

    it("refuse une valeur d'accord qui n'est pas un booléen", async () => {
      prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1", invoiceIbanConsentAt: null } as never)
      const r = await updateProprietaire({ ...validInput, invoiceIbanConsent: "false" as unknown as boolean })
      expect(r.success).toBe(false)
      expect(prismaMock.proprietaire.update).not.toHaveBeenCalled()
    })

    it("champ absent : accord inchangé", async () => {
      prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1", invoiceIbanConsentAt: null } as never)
      await updateProprietaire(validInput)
      expect(dataOf()).not.toHaveProperty("invoiceIbanConsentAt")
    })
  })
})

// ── migrateOwnerToProprietaire ────────────────────────────────────

describe("migrateOwnerToProprietaire", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await migrateOwnerToProprietaire()
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("crée un propriétaire et migre les sociétés si aucun n'existe", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue(null as never)
    prismaMock.user.findUnique.mockResolvedValue({
      firstName: "Jean", lastName: "Martin", phone: null,
      birthDate: null, birthPlace: null, address: null,
      postalCode: null, ownerCity: null, profession: null, nationality: null,
    } as never)
    prismaMock.proprietaire.create.mockResolvedValue({ id: "prop-new" } as never)
    prismaMock.society.updateMany.mockResolvedValue({ count: 2 } as never)

    const r = await migrateOwnerToProprietaire()
    expect(r.success).toBe(true)
    expect(r.data?.proprietaireId).toBe("prop-new")
    expect(prismaMock.proprietaire.create).toHaveBeenCalledOnce()
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { proprietaireId: "prop-new" } })
    )
  })

  it("utilise le propriétaire existant s'il en existe un", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-existing" } as never)
    prismaMock.society.updateMany.mockResolvedValue({ count: 0 } as never)

    const r = await migrateOwnerToProprietaire()
    expect(r.success).toBe(true)
    expect(r.data?.proprietaireId).toBe("prop-existing")
    expect(prismaMock.proprietaire.create).not.toHaveBeenCalled()
  })
})

// ── getProprietairesWithSocieties ─────────────────────────────────

describe("getProprietairesWithSocieties", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getProprietairesWithSocieties()
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("retourne la liste avec displayName calculé pour personne morale", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-1" } as never)
    prismaMock.society.findMany.mockResolvedValue([] as never)
    prismaMock.proprietaire.findMany.mockResolvedValue([
      {
        id: "prop-1", userId: "user-1", label: "SCI Test", entityType: "PERSONNE_MORALE",
        firstName: null, lastName: null, companyName: "SCI Test SARL", legalForm: "SARL",
        societies: [{ id: "soc-1", name: "Société A", legalForm: "SCI", city: "Paris", isActive: true, logoUrl: null }],
      },
    ] as never)

    const r = await getProprietairesWithSocieties()
    expect(r.success).toBe(true)
    expect(r.data).toHaveLength(1)
    expect(r.data![0].displayName).toBe("SCI Test SARL")
    expect(r.data![0].societies).toHaveLength(1)
  })

  it("calcule le displayName pour personne physique", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-1" } as never)
    prismaMock.society.findMany.mockResolvedValue([] as never)
    prismaMock.proprietaire.findMany.mockResolvedValue([
      {
        id: "prop-2", label: "Jean Martin", entityType: "PERSONNE_PHYSIQUE",
        firstName: "Jean", lastName: "Martin", companyName: null, legalForm: null,
        societies: [],
      },
    ] as never)

    const r = await getProprietairesWithSocieties()
    expect(r.success).toBe(true)
    expect(r.data![0].displayName).toBe("Jean Martin")
  })
})


// ─── createProprietaire — avec associes ──────────────────────────────────────

describe("createProprietaire — avec associes (ligne 277)", () => {
  it("cree un proprietaire avec des associes", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.proprietaire.create.mockResolvedValue({ id: "prop-new" } as never);

    const r = await createProprietaire({
      label: "SCI Test",
      entityType: "PERSONNE_MORALE",
      associes: [
        { firstName: "Alice", lastName: "Durand", email: "alice@test.com" },
        { firstName: "Bob", lastName: "Martin" },
      ],
    });
    expect(r.success).toBe(true);
    expect(prismaMock.proprietaire.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          associes: expect.objectContaining({ create: expect.any(Array) }),
        }),
      })
    );
  });
});

// ─── updateProprietaire — branches associes (lignes 363-415) ─────────────────

describe("updateProprietaire — associes delete + update + create", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1" } as never);
    prismaMock.proprietaire.update.mockResolvedValue({} as never);
  });

  it("supprime les associes retires et cree les nouveaux (lignes 373-415)", async () => {
    prismaMock.proprietaireAssocie.findMany.mockResolvedValue([
      { id: "assoc-old" },
    ] as never);
    prismaMock.proprietaireAssocie.deleteMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.proprietaireAssocie.update.mockResolvedValue({} as never);
    prismaMock.proprietaireAssocie.create.mockResolvedValue({} as never);

    const r = await updateProprietaire({
      id: "prop-1",
      label: "SCI Modifiee",
      associes: [
        // nouvel associe (pas d'id -> create)
        { firstName: "Alice", lastName: "Durand" },
      ],
    });
    expect(r.success).toBe(true);
    // assoc-old est supprime (pas dans la liste de mise a jour)
    expect(prismaMock.proprietaireAssocie.deleteMany).toHaveBeenCalled();
    // Le nouvel associe est cree
    expect(prismaMock.proprietaireAssocie.create).toHaveBeenCalled();
  });

  it("met a jour un associe existant (ligne 384)", async () => {
    prismaMock.proprietaireAssocie.findMany.mockResolvedValue([
      { id: "assoc-1" },
    ] as never);
    prismaMock.proprietaireAssocie.update.mockResolvedValue({} as never);

    const r = await updateProprietaire({
      id: "prop-1",
      label: "SCI Modifiee",
      associes: [
        // associe existant avec id -> update
        { id: "assoc-1", firstName: "Alice", lastName: "Durand" },
      ],
    });
    expect(r.success).toBe(true);
    expect(prismaMock.proprietaireAssocie.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "assoc-1" } })
    );
  });
});

// ─── migrateOwnerToProprietaire — orphans avec proprietaire existant ──────────

describe("migrateOwnerToProprietaire — orphan societies avec proprietaire existant", () => {
  it("rattache les societes orphelines si un proprietaire existe deja (lignes 529-530)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    // proprietaire existe deja
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-existing" } as never);
    // societés orphelines trouvées pour l'associer
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-orphan" }] as never);
    prismaMock.society.updateMany.mockResolvedValue({ count: 1 } as never);

    const r = await migrateOwnerToProprietaire();
    expect(r.success).toBe(true);
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { proprietaireId: "prop-existing" } })
    );
  });
});


// ─── getProprietairesWithSocieties — auto-migration branches ─────────────────

describe("getProprietairesWithSocieties — auto-migration", () => {
  it("declenche migrateOwnerToProprietaire si pas de proprietaire et societes orphelines (lignes 525,529,530)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // Pas de proprietaire existant
    prismaMock.proprietaire.findFirst.mockResolvedValue(null);
    // Societes orphelines trouvees
    prismaMock.society.findMany
      .mockResolvedValueOnce([{ id: "soc-orphan" }] as never) // orphanSocieties check
      .mockResolvedValueOnce([] as never); // inside migrateOwnerToProprietaire
    prismaMock.proprietaire.create.mockResolvedValue({ id: "prop-new", societies: [] } as never);
    prismaMock.society.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.proprietaire.findMany.mockResolvedValue([] as never);

    const r = await getProprietairesWithSocieties();
    expect(r.success).toBe(true);
  });

  it("rattache les societes orphelines si proprietaire existe deja (lignes 538-539)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    // Proprietaire existant
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-existing" } as never);
    // Societes orphelines trouvees pour le proprietaire existant
    prismaMock.society.findMany
      .mockResolvedValueOnce([{ id: "soc-orphan" }] as never) // orphans check
      .mockResolvedValueOnce([] as never); // second findMany call
    prismaMock.society.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.proprietaire.findMany.mockResolvedValue([] as never);

    const r = await getProprietairesWithSocieties();
    expect(r.success).toBe(true);
    expect(prismaMock.society.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { proprietaireId: "prop-existing" } })
    );
  });
});

// ─── birthDate truthy → new Date() (B10, B30, B44, B66, B74 arm0) ────────────

describe("createProprietaire — birthDate fournie (B10 arm0 L256)", () => {
  it("convertit birthDate en Date si fournie", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.proprietaire.create.mockResolvedValue({ id: "prop-bd" } as never);
    const r = await createProprietaire({ label: "Jean Dupont", birthDate: "1990-05-15" });
    expect(r.success).toBe(true);
    expect(prismaMock.proprietaire.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ birthDate: new Date("1990-05-15") }),
      })
    );
  });
});

describe("createProprietaire — associé avec birthDate (B30 arm0 L282)", () => {
  it("convertit birthDate de l'associé en Date si fournie", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.proprietaire.create.mockResolvedValue({ id: "prop-bd2" } as never);
    const r = await createProprietaire({
      label: "SCI Test",
      entityType: "PERSONNE_MORALE",
      associes: [{ firstName: "Alice", lastName: "Durand", birthDate: "1985-03-10" }],
    });
    expect(r.success).toBe(true);
    const createCall = prismaMock.proprietaire.create.mock.calls[0][0] as { data: { associes: { create: Array<{ birthDate: Date }> } } };
    expect(createCall.data.associes.create[0].birthDate).toEqual(new Date("1985-03-10"));
  });
});

describe("updateProprietaire — birthDate fournie (B44 arm0 L342)", () => {
  it("convertit birthDate en Date si fournie lors de la mise à jour", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1" } as never);
    prismaMock.proprietaire.update.mockResolvedValue({} as never);
    const r = await updateProprietaire({ id: "prop-1", label: "Jean", birthDate: "1988-07-20" });
    expect(r.success).toBe(true);
    expect(prismaMock.proprietaire.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ birthDate: new Date("1988-07-20") }),
      })
    );
  });
});

describe("updateProprietaire — associé update avec birthDate (B66 arm0 L391)", () => {
  it("convertit birthDate de l'associé lors de la mise à jour", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1" } as never);
    prismaMock.proprietaire.update.mockResolvedValue({} as never);
    prismaMock.proprietaireAssocie.findMany.mockResolvedValue([{ id: "assoc-1" }] as never);
    prismaMock.proprietaireAssocie.update.mockResolvedValue({} as never);
    const r = await updateProprietaire({
      id: "prop-1",
      label: "SCI",
      associes: [{ id: "assoc-1", firstName: "Alice", lastName: "Durand", birthDate: "1980-01-01" }],
    });
    expect(r.success).toBe(true);
    expect(prismaMock.proprietaireAssocie.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ birthDate: new Date("1980-01-01") }),
      })
    );
  });
});

describe("updateProprietaire — nouvel associé avec birthDate (B74 arm0 L408)", () => {
  it("convertit birthDate du nouvel associé lors de la création", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE);
    prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1" } as never);
    prismaMock.proprietaire.update.mockResolvedValue({} as never);
    prismaMock.proprietaireAssocie.findMany.mockResolvedValue([] as never);
    prismaMock.proprietaireAssocie.create.mockResolvedValue({} as never);
    const r = await updateProprietaire({
      id: "prop-1",
      label: "SCI",
      associes: [{ firstName: "Bob", lastName: "Martin", birthDate: "1975-12-25" }],
    });
    expect(r.success).toBe(true);
    expect(prismaMock.proprietaireAssocie.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ birthDate: new Date("1975-12-25") }),
      })
    );
  });
});

describe("getProprietairesWithSocieties — pas de propriétaire, pas d'orphelins (B99 arm1 L529)", () => {
  it("ne déclenche pas la migration si pas de sociétés orphelines", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.proprietaire.findFirst.mockResolvedValue(null);
    prismaMock.society.findMany.mockResolvedValue([] as never);
    prismaMock.proprietaire.findMany.mockResolvedValue([] as never);
    const r = await getProprietairesWithSocieties();
    expect(r.success).toBe(true);
    expect(prismaMock.proprietaire.create).not.toHaveBeenCalled();
  });
});

describe("getProprietairesWithSocieties — displayName fallbacks (B102 arm1, B103 arm1)", () => {
  it("PERSONNE_MORALE sans companyName → utilise label (B102 arm1 L584)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-1" } as never);
    prismaMock.society.findMany.mockResolvedValue([] as never);
    prismaMock.proprietaire.findMany.mockResolvedValue([
      {
        id: "prop-1", label: "SCI Fallback", entityType: "PERSONNE_MORALE",
        firstName: null, lastName: null, companyName: null, legalForm: null, societies: [],
      },
    ] as never);
    const r = await getProprietairesWithSocieties();
    expect(r.success).toBe(true);
    expect(r.data![0].displayName).toBe("SCI Fallback");
  });

  it("PERSONNE_PHYSIQUE sans nom ni prénom → utilise label (B103 arm1 L585)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-2" } as never);
    prismaMock.society.findMany.mockResolvedValue([] as never);
    prismaMock.proprietaire.findMany.mockResolvedValue([
      {
        id: "prop-2", label: "Propriétaire Inconnu", entityType: "PERSONNE_PHYSIQUE",
        firstName: null, lastName: null, companyName: null, legalForm: null, societies: [],
      },
    ] as never);
    const r = await getProprietairesWithSocieties();
    expect(r.success).toBe(true);
    expect(r.data![0].displayName).toBe("Propriétaire Inconnu");
  });
});


// ─── Sécurité : propriété de la fiche, SIRET mandataire ──────────────────────

describe("updateProprietaire — réservé au propriétaire ou SUPER_ADMIN", () => {
  it("refuse un administrateur d'une société rattachée qui n'est pas le propriétaire", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "owner-real" } as never)
    prismaMock.userSociety.findFirst.mockResolvedValue(null)
    const r = await updateProprietaire({ id: "prop-1", label: "Piraté", iban: "FR7630006000011234567890189" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("accès refusé")
    expect(prismaMock.proprietaire.update).not.toHaveBeenCalled()
  })

  it("autorise un SUPER_ADMIN", async () => {
    mockAuthSession(UserRole.SUPER_ADMIN)
    prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "owner-real" } as never)
    prismaMock.userSociety.findFirst.mockResolvedValue({ id: "m-sa" } as never)
    const r = await updateProprietaire({ id: "prop-1", label: "SCI" })
    expect(r.success).toBe(true)
  })
})

describe("SIRET du groupe mandataire (PA_MANDATAIRE_SIRET)", () => {
  const MANDATAIRE = "12345678900011"
  let previous: string | undefined

  beforeEach(async () => {
    const { env } = await import("@/lib/env")
    previous = env.PA_MANDATAIRE_SIRET
    ;(env as { PA_MANDATAIRE_SIRET?: string }).PA_MANDATAIRE_SIRET = MANDATAIRE
    return () => {
      ;(env as { PA_MANDATAIRE_SIRET?: string }).PA_MANDATAIRE_SIRET = previous
    }
  })

  it("createProprietaire refuse ce SIRET (même mis en forme) pour un non SUPER_ADMIN", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.userSociety.findFirst.mockResolvedValue(null)
    const r = await createProprietaire({ label: "Faux groupe", siret: "123 456 789 00011" })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/réservé au groupe mandataire/)
    expect(prismaMock.proprietaire.create).not.toHaveBeenCalled()
  })

  it("createProprietaire accepte ce SIRET pour un SUPER_ADMIN", async () => {
    mockAuthSession(UserRole.SUPER_ADMIN)
    prismaMock.userSociety.findFirst.mockResolvedValue({ id: "m-sa" } as never)
    prismaMock.proprietaire.create.mockResolvedValue({ id: "prop-sa" } as never)
    const r = await createProprietaire({ label: "Groupe", siret: MANDATAIRE })
    expect(r.success).toBe(true)
  })

  it("updateProprietaire refuse ce SIRET pour le propriétaire non SUPER_ADMIN", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.proprietaire.findUnique.mockResolvedValue({ id: "prop-1", userId: "user-1" } as never)
    prismaMock.userSociety.findFirst.mockResolvedValue(null)
    const r = await updateProprietaire({ id: "prop-1", label: "SCI", siret: MANDATAIRE })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/réservé au groupe mandataire/)
    expect(prismaMock.proprietaire.update).not.toHaveBeenCalled()
  })
})

describe("getProprietaire — données sensibles réservées au propriétaire", () => {
  const full = {
    ...buildProprietaire({ userId: "owner-real", birthDate: new Date("1970-01-01"), birthPlace: "Lyon", nationality: "FR", profession: "Médecin" }),
    bankName: "Banque", ibanEncrypted: "enc-iban", bicEncrypted: "enc-bic",
    associes: [{ id: "a1", firstName: "Paul", lastName: "Martin", birthDate: new Date("1980-01-01") }],
  }

  it("masque naissance, banque et associés pour un administrateur non propriétaire", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.proprietaire.findFirst.mockResolvedValue(full as never)
    prismaMock.userSociety.findFirst.mockResolvedValue(null)
    const r = await getProprietaire("prop-1")
    expect(r.success).toBe(true)
    expect(r.data).toMatchObject({
      canEdit: false, birthDate: null, birthPlace: null, nationality: null, profession: null,
      bankName: null, hasIban: false, hasBic: false, associes: [],
    })
    expect(r.data).not.toHaveProperty("userId")
    expect(r.data).not.toHaveProperty("ibanEncrypted")
  })

  it("renvoie tout au propriétaire", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.proprietaire.findFirst.mockResolvedValue({ ...full, userId: "user-1" } as never)
    const r = await getProprietaire("prop-1")
    expect(r.data).toMatchObject({ canEdit: true, birthPlace: "Lyon", hasIban: true, bankName: "Banque" })
    expect(r.data?.associes).toHaveLength(1)
  })
})

describe("getProprietairesWithSocieties — sociétés visibles", () => {
  it("un membre non propriétaire ne voit que ses propres sociétés du groupe", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.proprietaire.findFirst.mockResolvedValue({ id: "prop-mine" } as never)
    prismaMock.society.findMany.mockResolvedValue([] as never)
    prismaMock.proprietaire.findMany.mockResolvedValue([
      {
        id: "prop-x", userId: "owner-real", label: "Groupe", entityType: "PERSONNE_MORALE",
        firstName: null, lastName: null, companyName: "Groupe", legalForm: null,
        societies: [
          { id: "soc-1", name: "A", legalForm: "SCI", city: "Paris", isActive: true, logoUrl: null, userSocieties: [{ id: "m" }] },
          { id: "soc-2", name: "B", legalForm: "SCI", city: "Paris", isActive: true, logoUrl: null, userSocieties: [] },
        ],
      },
    ] as never)
    const r = await getProprietairesWithSocieties()
    expect(r.data![0].societies.map((s) => s.id)).toEqual(["soc-1"])
    expect(r.data![0].societies[0]).not.toHaveProperty("userSocieties")
  })
})
