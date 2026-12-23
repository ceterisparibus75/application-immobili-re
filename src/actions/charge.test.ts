import { describe, it, expect, vi, beforeEach } from "vitest"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"
import {
  createChargeCategory,
  updateChargeCategory,
  getChargeCategories,
  createCharge,
  updateCharge,
  deleteCharge,
  getCharges,
  getChargesPaginated,
  getChargeById,
  getSocietyChargeCategories,
  createSocietyChargeCategory,
  updateSocietyChargeCategory,
  deleteSocietyChargeCategory,
  getChargeRegularizations,
  finalizeChargeReport,
  generateAnnualChargeReport,
  autoRegularizeCharges,
} from "@/actions/charge"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({
  createAuditLog: vi.fn().mockResolvedValue(undefined),
}))

const VALID_CUID = "clh3x2z4k0000qh8g7z1y2v3t"
const VALID_CUID_2 = "clh3x2z4k0001qh8g7z1y2v3u"

const validChargeCategoryInput = {
  buildingId: VALID_CUID,
  name: "Entretien parties communes",
  nature: "RECUPERABLE" as const,
  recoverableRate: 100,
  allocationMethod: "TANTIEME" as const,
}

const validChargeInput = {
  buildingId: VALID_CUID,
  categoryId: VALID_CUID_2,
  description: "Nettoyage cage escalier",
  amount: 250,
  date: "2025-01-15",
  periodStart: "2025-01-01",
  periodEnd: "2025-03-31",
  isPaid: false,
}

const validSocietyCategoryInput = {
  name: "Eau froide",
  nature: "RECUPERABLE" as const,
  allocationMethod: "TANTIEME" as const,
}

// ─── createChargeCategory ────────────────────────────────────────────────────

describe("createChargeCategory", () => {
  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await createChargeCategory("society-1", validChargeCategoryInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await createChargeCategory("society-1", validChargeCategoryInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si role COMPTABLE", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await createChargeCategory("society-1", validChargeCategoryInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si nom vide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createChargeCategory("society-1", {
      ...validChargeCategoryInput,
      name: "",
    })
    expect(r.success).toBe(false)
    expect(r.error).toContain("requis")
  })

  it("erreur si nature invalide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createChargeCategory("society-1", {
      ...validChargeCategoryInput,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      nature: "INVALIDE" as any,
    })
    expect(r.success).toBe(false)
  })

  it("erreur si buildingId invalide (pas un cuid)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createChargeCategory("society-1", {
      ...validChargeCategoryInput,
      buildingId: "not-a-cuid",
    })
    expect(r.success).toBe(false)
  })

  it("erreur si immeuble introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue(null)
    const r = await createChargeCategory("society-1", validChargeCategoryInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Immeuble introuvable")
  })

  it("erreur si recoverableRate hors bornes (> 100)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createChargeCategory("society-1", {
      ...validChargeCategoryInput,
      recoverableRate: 150,
    })
    expect(r.success).toBe(false)
  })

  it("succes avec role ADMIN_SOCIETE", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.building.findFirst.mockResolvedValue({
      id: VALID_CUID,
      societyId: "society-1",
    } as never)
    prismaMock.chargeCategory.create.mockResolvedValue({
      id: "cat-admin",
      name: "Entretien parties communes",
    } as never)

    const r = await createChargeCategory("society-1", validChargeCategoryInput)
    expect(r.success).toBe(true)
  })

  it("succes avec audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue({
      id: VALID_CUID,
      societyId: "society-1",
    } as never)
    prismaMock.chargeCategory.create.mockResolvedValue({
      id: "cat-1",
      name: "Entretien parties communes",
    } as never)

    const r = await createChargeCategory("society-1", validChargeCategoryInput)
    expect(r.success).toBe(true)
    expect(r.data).toEqual({ id: "cat-1" })
    expect(prismaMock.chargeCategory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: "society-1",
          name: "Entretien parties communes",
          nature: "RECUPERABLE",
        }),
      })
    )

    const { createAuditLog } = await import("@/lib/audit")
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: "society-1",
        action: "CREATE",
        entity: "ChargeCategory",
        entityId: "cat-1",
      })
    )
  })
})

// ─── createCharge ────────────────────────────────────────────────────────────

describe("createCharge", () => {
  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await createCharge("society-1", validChargeInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await createCharge("society-1", validChargeInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si description vide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createCharge("society-1", {
      ...validChargeInput,
      description: "",
    })
    expect(r.success).toBe(false)
    expect(r.error).toContain("description")
  })

  it("erreur si montant negatif", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createCharge("society-1", {
      ...validChargeInput,
      amount: -10,
    })
    expect(r.success).toBe(false)
    expect(r.error).toContain("positif")
  })

  it("erreur si date manquante", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createCharge("society-1", {
      ...validChargeInput,
      date: "",
    })
    expect(r.success).toBe(false)
    expect(r.error).toContain("date")
  })

  it("erreur si periodStart manquante", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createCharge("society-1", {
      ...validChargeInput,
      periodStart: "",
    })
    expect(r.success).toBe(false)
  })

  it("erreur si immeuble introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue(null)
    prismaMock.chargeCategory.findFirst.mockResolvedValue({
      id: VALID_CUID_2,
    } as never)
    const r = await createCharge("society-1", validChargeInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Immeuble introuvable")
  })

  it("erreur si categorie introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue({
      id: VALID_CUID,
    } as never)
    prismaMock.chargeCategory.findFirst.mockResolvedValue(null)
    const r = await createCharge("society-1", validChargeInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Catégorie introuvable")
  })

  it("erreur si periodEnd manquante", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createCharge("society-1", {
      ...validChargeInput,
      periodEnd: "",
    })
    expect(r.success).toBe(false)
  })

  it("transforme isPaid string 'true' en boolean", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue({ id: VALID_CUID } as never)
    prismaMock.chargeCategory.findFirst.mockResolvedValue({ id: VALID_CUID_2 } as never)
    prismaMock.charge.findMany.mockResolvedValue([])
    prismaMock.charge.create.mockResolvedValue({ id: "charge-str" } as never)

    await createCharge("society-1", {
      ...validChargeInput,
      isPaid: "true" as unknown as boolean,
    })
    expect(prismaMock.charge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isPaid: true }),
      })
    )
  })

  it("n’ajoute une dépense identique qu’après confirmation des lignes inchangées", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue({ id: VALID_CUID } as never)
    prismaMock.chargeCategory.findFirst.mockResolvedValue({ id: VALID_CUID_2 } as never)
    const row = { id: "existante", buildingId: validChargeInput.buildingId, amount: 250, description: "Syndic" }
    prismaMock.charge.findMany.mockResolvedValue([row] as never)
    prismaMock.charge.create.mockResolvedValue({ id: "nouvelle" } as never)
    const first = await createCharge("society-1", validChargeInput)
    expect(first.duplicate?.id).toBe("existante")
    expect(prismaMock.charge.create).not.toHaveBeenCalled()
    prismaMock.charge.findMany.mockResolvedValue([{ ...row, updatedAt: new Date() }] as never)
    const changed = await createCharge("society-1", validChargeInput, first.duplicate!.token)
    expect(changed.success).toBe(false)
    expect((await createCharge("society-1", validChargeInput, changed.duplicate!.token)).success).toBe(true)
    expect(prismaMock.charge.create).toHaveBeenCalledOnce()
  })

  it("succes avec creation et audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue({
      id: VALID_CUID,
      societyId: "society-1",
    } as never)
    prismaMock.chargeCategory.findFirst.mockResolvedValue({
      id: VALID_CUID_2,
      societyId: "society-1",
    } as never)
    prismaMock.charge.findMany.mockResolvedValue([])
    prismaMock.charge.create.mockResolvedValue({ id: "charge-1" } as never)

    const r = await createCharge("society-1", validChargeInput)
    expect(r.success).toBe(true)
    expect(r.data).toEqual({ id: "charge-1" })
    expect(prismaMock.charge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: "society-1",
          amount: 250,
          description: "Nettoyage cage escalier",
        }),
      })
    )
  })
})

// ─── updateCharge ────────────────────────────────────────────────────────────

describe("updateCharge", () => {
  const updateInput = { id: VALID_CUID, description: "Mise a jour" }

  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await updateCharge("society-1", updateInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await updateCharge("society-1", updateInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si charge introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findFirst.mockResolvedValue(null)
    const r = await updateCharge("society-1", updateInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Charge introuvable")
  })

  it("succes avec mise a jour", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findFirst.mockResolvedValue({
      id: VALID_CUID,
      societyId: "society-1",
    } as never)
    prismaMock.charge.update.mockResolvedValue({} as never)

    const r = await updateCharge("society-1", updateInput)
    expect(r.success).toBe(true)
    expect(prismaMock.charge.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: VALID_CUID, societyId: "society-1" },
        data: expect.objectContaining({ description: "Mise a jour" }),
      })
    )
  })

  it("convertit les dates en objets Date", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findFirst.mockResolvedValue({
      id: VALID_CUID,
      societyId: "society-1",
    } as never)
    prismaMock.charge.update.mockResolvedValue({} as never)

    const r = await updateCharge("society-1", {
      id: VALID_CUID,
      date: "2026-06-15",
      periodStart: "2026-04-01",
      periodEnd: "2026-06-30",
    })
    expect(r.success).toBe(true)
    expect(prismaMock.charge.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          date: expect.any(Date),
          periodStart: expect.any(Date),
          periodEnd: expect.any(Date),
        }),
      })
    )
  })
})

// ─── deleteCharge ────────────────────────────────────────────────────────────

describe("deleteCharge", () => {
  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await deleteCharge("society-1", VALID_CUID)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await deleteCharge("society-1", VALID_CUID)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si charge introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { charges: ["delete"] })
    prismaMock.charge.findFirst.mockResolvedValue(null)
    const r = await deleteCharge("society-1", VALID_CUID)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Charge introuvable")
  })

  it("succes avec suppression et audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { charges: ["delete"] })
    prismaMock.charge.findFirst.mockResolvedValue({
      id: VALID_CUID,
      societyId: "society-1",
      buildingId: VALID_CUID_2,
      amount: 300,
    } as never)
    prismaMock.charge.delete.mockResolvedValue({} as never)

    const r = await deleteCharge("society-1", VALID_CUID)
    expect(r.success).toBe(true)
    expect(prismaMock.charge.delete).toHaveBeenCalledWith({
      where: { id: VALID_CUID, societyId: "society-1", mergedChargeIds: { isEmpty: true } },
    })

    const { createAuditLog } = await import("@/lib/audit")
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "DELETE",
        entity: "Charge",
        entityId: VALID_CUID,
        details: expect.objectContaining({ buildingId: VALID_CUID_2, amount: 300 }),
      })
    )
  })
})

// ─── createSocietyChargeCategory ─────────────────────────────────────────────

describe("createSocietyChargeCategory", () => {
  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await createSocietyChargeCategory("society-1", validSocietyCategoryInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await createSocietyChargeCategory("society-1", validSocietyCategoryInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si nom trop court (min 2)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createSocietyChargeCategory("society-1", {
      ...validSocietyCategoryInput,
      name: "X",
    })
    expect(r.success).toBe(false)
  })

  it("erreur si nom trop long (max 100)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createSocietyChargeCategory("society-1", {
      ...validSocietyCategoryInput,
      name: "A".repeat(101),
    })
    expect(r.success).toBe(false)
  })

  it("erreur si nature invalide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createSocietyChargeCategory("society-1", {
      ...validSocietyCategoryInput,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      nature: "INVALIDE" as any,
    })
    expect(r.success).toBe(false)
  })

  it("succes avec creation et audit log", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.societyChargeCategory.create.mockResolvedValue({
      id: "scc-1",
      name: "Eau froide",
      societyId: "society-1",
    } as never)

    const r = await createSocietyChargeCategory("society-1", validSocietyCategoryInput)
    expect(r.success).toBe(true)
    expect(r.data).toEqual({ id: "scc-1" })
    expect(prismaMock.societyChargeCategory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: "society-1",
          name: "Eau froide",
          nature: "RECUPERABLE",
        }),
      })
    )

    const { createAuditLog } = await import("@/lib/audit")
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE",
        entity: "SocietyChargeCategory",
        entityId: "scc-1",
      })
    )
  })
})

// ─── deleteSocietyChargeCategory ─────────────────────────────────────────────

describe("deleteSocietyChargeCategory", () => {
  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await deleteSocietyChargeCategory("society-1", "scc-1")
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await deleteSocietyChargeCategory("society-1", "scc-1")
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si categorie globale", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { charges: ["delete"] })
    prismaMock.societyChargeCategory.findUnique.mockResolvedValue({
      id: "scc-1",
      isGlobal: true,
    } as never)

    const r = await deleteSocietyChargeCategory("society-1", "scc-1")
    expect(r.success).toBe(false)
    expect(r.error).toBe("Les catégories standards ne peuvent pas être supprimées")
  })

  it("succes pour categorie non-globale", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { charges: ["delete"] })
    prismaMock.societyChargeCategory.findUnique.mockResolvedValue({
      id: "scc-1",
      isGlobal: false,
      societyId: "society-1",
    } as never)
    prismaMock.societyChargeCategory.delete.mockResolvedValue({} as never)

    const r = await deleteSocietyChargeCategory("society-1", "scc-1")
    expect(r.success).toBe(true)
    expect(prismaMock.societyChargeCategory.delete).toHaveBeenCalledWith({
      where: { id: "scc-1" },
    })
  })
})

const SOCIETY_ID = "society-1"
const VALID_CUID_3 = "clh3x2z4k0002qh8g7z1y2v3v"

// ─── updateChargeCategory ────────────────────────────────────────────────────

describe("updateChargeCategory", () => {
  const validUpdate = { id: VALID_CUID, name: "Entretien modifié" }

  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await updateChargeCategory(SOCIETY_ID, validUpdate)
    expect(r.success).toBe(false)
  })

  it("erreur si catégorie introuvable", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.chargeCategory.findFirst.mockResolvedValue(null as never)
    const r = await updateChargeCategory(SOCIETY_ID, validUpdate)
    expect(r.success).toBe(false)
    expect(r.error).toContain("introuvable")
  })

  it("met à jour la catégorie avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.chargeCategory.findFirst.mockResolvedValue({ id: VALID_CUID } as never)
    prismaMock.chargeCategory.update.mockResolvedValue({} as never)
    const r = await updateChargeCategory(SOCIETY_ID, validUpdate)
    expect(r.success).toBe(true)
    expect(prismaMock.chargeCategory.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: VALID_CUID } })
    )
  })
})

// ─── getChargeCategories ─────────────────────────────────────────────────────

describe("getChargeCategories", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getChargeCategories(SOCIETY_ID)
    expect(r).toEqual([])
  })

  it("retourne les catégories de charges", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.chargeCategory.findMany.mockResolvedValue([{ id: VALID_CUID, name: "Eau" }] as never)
    const r = await getChargeCategories(SOCIETY_ID)
    expect(r).toHaveLength(1)
  })
})

// ─── getCharges ───────────────────────────────────────────────────────────────

describe("getCharges", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getCharges(SOCIETY_ID)
    expect(r).toEqual([])
  })

  it("retourne les charges", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([{ id: VALID_CUID_2, amount: 150 }] as never)
    const r = await getCharges(SOCIETY_ID)
    expect(r).toHaveLength(1)
  })
})

// ─── getChargeById ────────────────────────────────────────────────────────────

describe("getChargeById", () => {
  it("retourne null si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getChargeById(SOCIETY_ID, VALID_CUID_2)
    expect(r).toBeNull()
  })

  it("retourne la charge si trouvée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findFirst.mockResolvedValue({ id: VALID_CUID_2, amount: 150 } as never)
    const r = await getChargeById(SOCIETY_ID, VALID_CUID_2)
    expect(r?.id).toBe(VALID_CUID_2)
  })
})

// ─── getSocietyChargeCategories ───────────────────────────────────────────────

describe("getSocietyChargeCategories", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getSocietyChargeCategories(SOCIETY_ID)
    expect(r).toEqual([])
  })

  it("retourne les catégories incluant les globales", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.societyChargeCategory.findMany.mockResolvedValue([
      { id: "scc-1", name: "Eau froide", isGlobal: true },
      { id: "scc-2", name: "Gardiennage", isGlobal: false },
    ] as never)
    const r = await getSocietyChargeCategories(SOCIETY_ID)
    expect(r).toHaveLength(2)
  })
})

// ─── updateSocietyChargeCategory ─────────────────────────────────────────────

describe("updateSocietyChargeCategory", () => {
  const validUpdate = { id: VALID_CUID_3, name: "Eau modifiée" }

  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await updateSocietyChargeCategory(SOCIETY_ID, validUpdate)
    expect(r.success).toBe(false)
  })

  it("bloque la modification d'une catégorie globale", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.societyChargeCategory.findUnique.mockResolvedValue({ id: VALID_CUID_3, isGlobal: true } as never)
    const r = await updateSocietyChargeCategory(SOCIETY_ID, validUpdate)
    expect(r.success).toBe(false)
    expect(r.error).toContain("standards")
  })

  it("met à jour avec succès une catégorie non globale", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.societyChargeCategory.findUnique.mockResolvedValue({ id: VALID_CUID_3, isGlobal: false, societyId: SOCIETY_ID } as never)
    prismaMock.societyChargeCategory.update.mockResolvedValue({} as never)
    const r = await updateSocietyChargeCategory(SOCIETY_ID, validUpdate)
    expect(r.success).toBe(true)
  })
})

// ─── getChargeRegularizations ─────────────────────────────────────────────────

describe("getChargeRegularizations", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getChargeRegularizations(SOCIETY_ID)
    expect(r).toEqual([])
  })

  it("retourne les régularisations", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.chargeRegularization.findMany.mockResolvedValue([
      { id: "reg-1", fiscalYear: 2024 },
    ] as never)
    const r = await getChargeRegularizations(SOCIETY_ID)
    expect(r).toHaveLength(1)
  })
})

// ─── finalizeChargeReport ─────────────────────────────────────────────────────

describe("finalizeChargeReport", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await finalizeChargeReport(SOCIETY_ID, "reg-1")
    expect(r.success).toBe(false)
  })

  it("finalise le rapport avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({
      id: "reg-1", leaseId: "lease-1", fiscalYear: 2025, totalCharges: 0, balance: 0,
      periodStart: new Date("2025-01-01"), periodEnd: new Date("2025-12-31"),
      details: { categories: [] }, lease: { leaseType: "HABITATION", lot: { building: { id: "b" } } },
    } as never)
    prismaMock.building.findMany.mockResolvedValue([{ id: "b", name: "B" }] as never)
    prismaMock.charge.findMany.mockResolvedValue([])
    prismaMock.chargeStatementDelivery.findMany.mockResolvedValue([])
    prismaMock.leaseAmendment.findMany.mockResolvedValue([])
    prismaMock.document.findMany.mockResolvedValue([])
    prismaMock.chargeRegularization.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await finalizeChargeReport(SOCIETY_ID, "reg-1")
    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "reg-1", societyId: SOCIETY_ID, isFinalized: false, lease: { leaseType: { not: "MOBILITE" } } },
        data: expect.objectContaining({ isFinalized: true }),
      })
    )
  })

  it("retourne une erreur si rôle insuffisant pour finalizeChargeReport", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await finalizeChargeReport(SOCIETY_ID, "reg-1")
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/insuffisantes|refus/i)
  })

  it("retourne une erreur générique si la BDD échoue dans finalizeChargeReport", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.chargeRegularization.findFirst.mockRejectedValue(new Error("DB error"))
    const r = await finalizeChargeReport(SOCIETY_ID, "reg-1")
    expect(r).toEqual({ success: false, error: "Erreur lors de la finalisation" })
  })
})

// ─── getChargesPaginated ──────────────────────────────────────────────────────

describe("getChargesPaginated", () => {
  it("retourne { data: [], total: 0 } si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getChargesPaginated(SOCIETY_ID)
    expect(r.data).toEqual([])
    expect(r.total).toBe(0)
  })

  it("retourne les charges paginées", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([{ id: VALID_CUID }] as never)
    prismaMock.charge.count.mockResolvedValue(1 as never)

    const r = await getChargesPaginated(SOCIETY_ID, { page: 1, pageSize: 10 })
    expect(r.data).toHaveLength(1)
    expect(r.total).toBe(1)
  })

  it("applique le filtre de recherche", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([] as never)
    prismaMock.charge.count.mockResolvedValue(0 as never)

    await getChargesPaginated(SOCIETY_ID, { search: "plomberie" })

    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ OR: expect.any(Array) }) })
    )
  })
})

// ─── generateAnnualChargeReport ───────────────────────────────────────────────

const BUILDING_ID = "clh3x2z4k0002qh8g7z1y2v3v"
const LEASE_ID = "clh3x2z4k0003qh8g7z1y2v3w"

function makeCharge() {
  return {
    id: VALID_CUID,
    societyId: SOCIETY_ID,
    buildingId: BUILDING_ID,
    categoryId: "cat-1",
    amount: 1200,
    date: new Date("2024-06-01"),
    category: {
      id: "cat-1",
      name: "Entretien",
      nature: "RECUPERABLE",
      recoverableRate: 100,
      allocationMethod: "TANTIEME",
    },
  }
}

function makeLot() {
  return {
    id: VALID_CUID_2,
    area: 50,
    commonShares: 100,
    number: "A101",
  }
}

function makeLease() {
  return {
    id: LEASE_ID,
    lotId: VALID_CUID_2,
    status: "EN_COURS",
    leaseType: "COMMERCIAL_369",
    leaseLots: [] as Array<{ lotId: string }>,
    startDate: new Date("2024-01-01"),
    endDate: null,
    lot: { ...makeLot(), building: { id: BUILDING_ID } },
    tenant: { firstName: "Jean", lastName: "Dupont", companyName: null, entityType: "PERSONNE_PHYSIQUE" },
    chargeProvisions: [],
  }
}

/** Appel de loyer validé portant une ligne de provision sur charges. */
function makeCalledInvoice(amountHT: number, periodStart: string, periodEnd: string, leaseId = LEASE_ID) {
  return {
    leaseId,
    periodStart: new Date(periodStart),
    periodEnd: new Date(periodEnd),
    lines: [
      { label: "Loyer A101 — période", totalHT: 3000 },
      { label: "Provision sur charges — période", totalHT: amountHT },
    ],
  }
}

// Régularisation : immeuble de la société, un lot loué, aucun appel par défaut.
beforeEach(() => {
  prismaMock.chargeRegularization.findMany.mockResolvedValue([])
  prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never)
  prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
  prismaMock.invoice.findMany.mockResolvedValue([] as never)
})

describe("generateAnnualChargeReport", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(false)
  })

  it("retourne une erreur si aucune charge trouvée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([] as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/Aucune charge/)
  })

  it("retourne une erreur si aucun bail actif", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([] as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/Aucun bail/)
  })

  it("exige l’écriture pour créer les régularisations du rapport annuel", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.userSociety.findUnique.mockResolvedValue({
      role: "GESTIONNAIRE", modulePermissions: { charges: ["read"] },
    } as never)
    const result = await generateAnnualChargeReport("society-1", "building-1", 2025)
    expect(result.success).toBe(false)
    expect(prismaMock.building.findFirst).not.toHaveBeenCalled()
  })

  it("génère les régularisations annuelles avec succès", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([makeLease()] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
    expect(r.data?.created).toBe(1)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledTimes(1)
  })

  it("sélectionne les charges par période couverte et pas seulement par date de facture", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([makeLease()] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)

    expect(r.success).toBe(true)
    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          periodStart: { lte: expect.any(Date) },
          periodEnd: { gte: expect.any(Date) },
        }),
      })
    )
  })

  it("calcule les provisions avec startDate > periodStart et endDate non-null < periodEnd (lignes 595-598)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      chargeProvisions: [
        // startDate > periodStart (2024-01-01) → provStart = startDate
        // endDate < periodEnd (2024-12-31) → provEnd = endDate
        { monthlyAmount: 100, startDate: new Date("2024-03-01"), endDate: new Date("2024-09-30") },
      ],
    }] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("proratise les charges et stocke la période d'occupation quand le locataire arrive en cours d'année", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([
      {
        ...makeCharge(),
        amount: 1200,
        periodStart: new Date("2024-01-01"),
        periodEnd: new Date("2024-12-31"),
      },
    ] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      {
        ...makeLease(),
        startDate: new Date("2024-07-01"),
        chargeProvisions: [{ label: "Provision sur charges" }],
      },
    ] as never)
    // 6 mois × 100 € appelés : 600 €
    prismaMock.invoice.findMany.mockResolvedValue([makeCalledInvoice(600, "2024-07-01", "2024-12-31")] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)

    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          totalCharges: 603.28,
          totalProvisions: 600,
          balance: 3.28,
          details: expect.objectContaining({
            prorataDays: 184,
            occupancyStart: "2024-07-01",
            occupancyEnd: "2024-12-31",
          }),
        }),
      })
    )
  })

  it("retourne une erreur si rôle insuffisant pour generateAnnualChargeReport (ForbiddenError lignes 663-665)", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/insuffisantes|refus/i)
  })

  it("retourne une erreur générique si la BDD échoue dans generateAnnualChargeReport", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockRejectedValue(new Error("DB connection lost"))
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(false)
    expect(r.error).toContain("Erreur lors de la génération")
  })

  it("locataire PERSONNE_MORALE avec companyName — branche TRUE ligne 603 + LEFT ligne 604", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      tenant: { firstName: null, lastName: null, companyName: "SCI Test", entityType: "PERSONNE_MORALE" },
    }] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ details: expect.objectContaining({ tenantName: "SCI Test" }) }),
      })
    )
  })

  it("locataire PERSONNE_MORALE sans companyName — branche ?? 'Locataire' (ligne 604 RIGHT)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      tenant: { firstName: null, lastName: null, companyName: null, entityType: "PERSONNE_MORALE" },
    }] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ details: expect.objectContaining({ tenantName: "Locataire" }) }),
      })
    )
  })

  it("locataire PERSONNE_PHYSIQUE firstName null + lastName null — branches ?? '' (ligne 605 RIGHT)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      tenant: { firstName: null, lastName: null, companyName: null, entityType: "PERSONNE_PHYSIQUE" },
    }] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ details: expect.objectContaining({ tenantName: "" }) }),
      })
    )
  })

  it("lance une non-Error — branche String(error) dans le catch (ligne 665 FALSE)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockRejectedValue("string error non-Error")
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(false)
    expect(r.error).toContain("string error non-Error")
  })
})

// ─── Régularisation : calcul unique (B4) ──────────────────────────────────────

describe("régularisation — implémentation unique pour l'écran et l'automatisme", () => {
  function setupBuilding() {
    // Lot A loué (100 tantièmes) + parking P (50) en lot secondaire du même bail
    // + lot V vacant (850) : total 1 000 tantièmes.
    prismaMock.lot.findMany.mockResolvedValue([
      { id: "A", area: 50, commonShares: 100, number: "A" },
      { id: "P", area: 12, commonShares: 50, number: "P" },
      { id: "V", area: 200, commonShares: 850, number: "V" },
    ] as never)
    prismaMock.charge.findMany.mockResolvedValue([
      { ...makeCharge(), amount: 10000, periodStart: new Date(2024, 0, 1), periodEnd: new Date(2024, 11, 31) },
    ] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      {
        ...makeLease(),
        lotId: "A",
        status: "CONTENTIEUX",
        endDate: new Date(2023, 11, 31),
        leaseLots: [{ lotId: "A" }, { lotId: "P" }],
        chargeProvisions: [{ label: "Provision sur charges" }],
      },
    ] as never)
    prismaMock.invoice.findMany.mockResolvedValue([makeCalledInvoice(1200, "2024-01-01", "2024-12-31")] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
  }

  // 10 000 € × (100 + 50) / 1 000 = 1 500 € ; provisions appelées 1 200 € → solde 300 €.
  const expected = expect.objectContaining({
    update: expect.objectContaining({ totalCharges: 1500, totalProvisions: 1200, balance: 300 }),
  })

  it("generateAnnualChargeReport : vacants au dénominateur, lot secondaire, contentieux, provisions appelées", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    setupBuilding()
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(expected)
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: { in: ["EN_COURS", "RESILIE", "RENOUVELE", "CONTENTIEUX"] },
        OR: [
          { lotId: { in: ["A", "P", "V"] } },
          { leaseLots: { some: { lotId: { in: ["A", "P", "V"] } } } },
        ],
      }),
    }))
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: { notIn: ["BROUILLON", "ANNULEE"] } }),
    }))
  })

  it("déduit une seule fois les provisions externes et ignore janvier suivant",async()=>{
    mockAuthSession(UserRole.GESTIONNAIRE)
    setupBuilding()
    prismaMock.lease.findMany.mockResolvedValue([{...makeLease(),lotId:"A",leaseLots:[{lotId:"P"}],
      chargeYearReviews:[{status:"IMPORTED",calledCents:120001,version:2}]}] as never)
    prismaMock.invoice.findMany.mockResolvedValue([makeCalledInvoice(200,"2025-01-01","2025-01-31")] as never)
    await generateAnnualChargeReport(SOCIETY_ID,BUILDING_ID,2024)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update:expect.objectContaining({totalProvisions:1200.01,balance:299.99,details:expect.objectContaining({reviewVersion:2})})
    }))
    prismaMock.chargeRegularization.upsert.mockClear()
    prismaMock.invoice.findMany.mockResolvedValue([makeCalledInvoice(200,"2024-01-01","2024-01-31")] as never)
    await generateAnnualChargeReport(SOCIETY_ID,BUILDING_ID,2024)
    expect(prismaMock.chargeRegularization.upsert).not.toHaveBeenCalled()
  })

  it("autoRegularizeCharges donne exactement le même résultat", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    setupBuilding()
    const r = await autoRegularizeCharges(SOCIETY_ID, {
      buildingId: BUILDING_ID, fiscalYear: 2024, periodStart: "2024-01-01", periodEnd: "2024-12-31",
    })
    expect(r.success).toBe(true)
    expect(r.data?.totalBalance).toBe(300)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(expected)
  })

  it("refuse un immeuble d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue(null)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r).toEqual({ success: false, error: "Immeuble introuvable" })
  })

  it("bail d'habitation : la taxe foncière est exclue et signalée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([
      { ...makeCharge(), categoryId: "tf", amount: 900, category: { ...makeCharge().category, id: "tf", name: "Taxe foncière" } },
    ] as never)
    prismaMock.lease.findMany.mockResolvedValue([{ ...makeLease(), leaseType: "HABITATION" }] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
    expect(r.data?.warnings[0]).toContain("taxe foncière n'est pas récupérable")
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({ totalCharges: 0 }),
    }))
  })
})

// ─── Régularisation : bail sur plusieurs immeubles (A12, audit du 17/12/2026) ─

describe("régularisation — bail portant sur plusieurs immeubles (A12)", () => {
  // Bail sur le lot A1 (immeuble A) et le lot B1 (immeuble B), seuls lots de
  // leur immeuble : 1 000 € de charges sur A, 500 € sur B, 600 € de provisions
  // appelées → une seule régularisation de 1 500 − 600 = 900 €.
  function setupTwoBuildings() {
    const chargeOf = (buildingId: string, amount: number) => ({
      ...makeCharge(),
      id: `ch-${buildingId}`,
      buildingId,
      categoryId: `cat-${buildingId}`,
      amount,
      periodStart: new Date(2024, 0, 1),
      periodEnd: new Date(2024, 11, 31),
      category: { ...makeCharge().category, id: `cat-${buildingId}`, name: `Entretien ${buildingId}` },
    })
    const lots = [
      { id: "A1", area: 50, commonShares: 100, number: "A1", buildingId: "bA" },
      { id: "B1", area: 40, commonShares: 100, number: "B1", buildingId: "bB" },
    ]
    const matches = (where: { buildingId?: string | { in: string[] } }, id: string) =>
      typeof where.buildingId === "string" ? where.buildingId === id : (where.buildingId?.in ?? []).includes(id)
    prismaMock.charge.findMany.mockImplementation(((args: { where: { buildingId?: string | { in: string[] } } }) =>
      Promise.resolve([chargeOf("bA", 1000), chargeOf("bB", 500)].filter((c) => matches(args.where, c.buildingId)))) as never)
    prismaMock.lot.findMany.mockImplementation(((args: { where: { buildingId?: string | { in: string[] } } }) =>
      Promise.resolve(lots.filter((l) => matches(args.where, l.buildingId)))) as never)
    prismaMock.building.findMany.mockResolvedValue([
      { id: "bA", name: "Immeuble A" },
      { id: "bB", name: "Immeuble B" },
    ] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      {
        ...makeLease(),
        lotId: "A1",
        lot: { number: "A1", buildingId: "bA" },
        leaseLots: [
          { lotId: "A1", lot: { buildingId: "bA" } },
          { lotId: "B1", lot: { buildingId: "bB" } },
        ],
        chargeProvisions: [{ label: "Provision sur charges" }],
      },
    ] as never)
    prismaMock.invoice.findMany.mockResolvedValue([makeCalledInvoice(600, "2024-01-01", "2024-12-31")] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
  }

  it.each([["bA"], ["bB"]])("lancée depuis l'immeuble %s : charges des deux immeubles, provisions déduites une fois", async (buildingId) => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    setupTwoBuildings()
    prismaMock.building.findFirst.mockResolvedValue({ id: buildingId } as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, buildingId, 2024)

    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledTimes(1)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({
        totalCharges: 1500,
        totalProvisions: 600,
        balance: 900,
        details: expect.objectContaining({
          buildings: [
            expect.objectContaining({ buildingId: "bA", buildingName: "Immeuble A", totalCharges: 1000 }),
            expect.objectContaining({ buildingId: "bB", buildingName: "Immeuble B", totalCharges: 500 }),
          ],
        }),
      }),
    }))
  })
})

// ─── autoRegularizeCharges ────────────────────────────────────────────────────

describe("autoRegularizeCharges", () => {
  const validInput = {
    buildingId: BUILDING_ID,
    fiscalYear: 2024,
    periodStart: "2024-01-01",
    periodEnd: "2024-12-31",
  }

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
  })

  it("régularise les charges avec succès", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      {
        ...makeLease(),
        chargeProvisions: [{ monthlyAmount: 100, startDate: new Date("2024-01-01"), endDate: null }],
      },
    ] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)
    expect(r.success).toBe(true)
    expect(r.data?.regularizations).toBe(1)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledTimes(1)
  })

  it("stocke un solde positif quand le locataire doit un complément et ignore les charges propriétaire", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    prismaMock.charge.findMany.mockResolvedValue([
      { ...makeCharge(), id: "charge-rec", amount: 1200, category: { nature: "RECUPERABLE", recoverableRate: 100 } },
      { ...makeCharge(), id: "charge-owner", amount: 10000, category: { nature: "PROPRIETAIRE", recoverableRate: 100 } },
    ] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      {
        ...makeLease(),
        chargeProvisions: [{ label: "Provision sur charges" }],
      },
    ] as never)
    // 12 × 50 € appelés = 600 €
    prismaMock.invoice.findMany.mockResolvedValue([makeCalledInvoice(600, "2024-01-01", "2024-12-31")] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)

    expect(r.success).toBe(true)
    expect(r.data?.totalBalance).toBe(600)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          totalCharges: 1200,
          totalProvisions: 600,
          balance: 600,
        }),
      })
    )
  })

  it("retient les provisions réellement appelées, pas la provision configurée", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      {
        ...makeLease(),
        // Provision configurée aujourd'hui à 300 €/mois : sans effet sur le calcul.
        chargeProvisions: [{ label: "Provision sur charges" }],
      },
    ] as never)
    // Deux semestres appelés à 300 € chacun = 600 €
    prismaMock.invoice.findMany.mockResolvedValue([
      makeCalledInvoice(300, "2024-01-01", "2024-06-30"),
      makeCalledInvoice(300, "2024-07-01", "2024-12-31"),
    ] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)

    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          totalCharges: 1200,
          totalProvisions: 600,
          balance: 600,
        }),
      })
    )
  })

  it("proratise les charges automatiques quand le bail commence en cours d'exercice", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    prismaMock.charge.findMany.mockResolvedValue([
      {
        ...makeCharge(),
        amount: 1200,
        periodStart: new Date("2024-01-01"),
        periodEnd: new Date("2024-12-31"),
      },
    ] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      {
        ...makeLease(),
        startDate: new Date("2024-07-01"),
        chargeProvisions: [{ label: "Provision sur charges" }],
      },
    ] as never)
    prismaMock.invoice.findMany.mockResolvedValue([makeCalledInvoice(600, "2024-07-01", "2024-12-31")] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)

    expect(r.success).toBe(true)
    expect(r.data?.totalBalance).toBe(3.28)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          totalCharges: 603.28,
          totalProvisions: 600,
          balance: 3.28,
          details: expect.objectContaining({
            prorataDays: 184,
            occupancyStart: "2024-07-01",
            occupancyEnd: "2024-12-31",
          }),
        }),
      })
    )
  })

  it("répartit la régularisation automatique selon la méthode de la catégorie", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    prismaMock.charge.findMany.mockResolvedValue([
      {
        ...makeCharge(),
        amount: 1000,
        category: { name: "Entretien", nature: "RECUPERABLE", recoverableRate: 100, allocationMethod: "SURFACE", allocationKeys: [] },
      },
    ] as never)
    prismaMock.lot.findMany.mockResolvedValue([
      { ...makeLot(), id: "lot-small", area: 25 },
      { ...makeLot(), id: "lot-large", area: 75 },
    ] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      {
        ...makeLease(),
        id: "lease-small",
        lotId: "lot-small",
        lot: { ...makeLot(), id: "lot-small", area: 25, commonShares: 100, number: "A101" },
        chargeProvisions: [],
      },
      {
        ...makeLease(),
        id: "lease-large",
        lotId: "lot-large",
        lot: { ...makeLot(), id: "lot-large", area: 75, commonShares: 100, number: "A102" },
        chargeProvisions: [],
      },
    ] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)

    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        update: expect.objectContaining({ totalCharges: 250, balance: 250 }),
      })
    )
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        update: expect.objectContaining({ totalCharges: 750, balance: 750 }),
      })
    )
  })

  it("retourne une erreur si rôle insuffisant pour autoRegularizeCharges", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/insuffisantes|refus/i)
  })

  it("retourne une erreur générique si la BDD échoue dans autoRegularizeCharges", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    prismaMock.charge.findMany.mockRejectedValue(new Error("DB connection lost"))
    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)
    expect(r).toEqual({ success: false, error: "Erreur lors de la régularisation" })
  })

  it("recoverableRate null → ?? 100, endDate set, deux charges même nature — lignes 720,764,787,789", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    prismaMock.charge.findMany.mockResolvedValue([
      { ...makeCharge(), id: "c1", category: { nature: "RECUPERABLE", recoverableRate: null } },
      { ...makeCharge(), id: "c2", category: { nature: "RECUPERABLE", recoverableRate: null } },
    ] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      endDate: new Date("2024-12-31"),
      chargeProvisions: [],
    }] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)
    expect(r.success).toBe(true)
  })

  it("commonShares null → ?? 1 (lignes 747 RIGHT, 756 RIGHT)", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      lot: { ...makeLease().lot, commonShares: null },
      chargeProvisions: [],
    }] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)
    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ totalCharges: expect.any(Number) }),
      })
    )
  })

  it("commonShares 0 et surface 0 → fallback par nombre de lots", async () => {
    mockAuthSession(UserRole.COMPTABLE, undefined, { charges: ["write"] })
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([{ ...makeLot(), area: 0, commonShares: 0 }] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      lot: { ...makeLease().lot, area: 0, commonShares: 0 },
      chargeProvisions: [],
    }] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)

    const r = await autoRegularizeCharges(SOCIETY_ID, validInput)
    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ totalCharges: 1200 }),
      })
    )
  })
})

// ─── createChargeCategory — erreur DB (lignes 70-71) ─────────────────────────

describe("createChargeCategory — erreur générique DB", () => {
  it("retourne une erreur générique si la BDD échoue (lignes 70-71)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue({ id: VALID_CUID, societyId: "society-1" } as never)
    prismaMock.chargeCategory.create.mockRejectedValue(new Error("DB error"))
    const r = await createChargeCategory("society-1", validChargeCategoryInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Erreur lors de la création")
  })
})

// ─── updateChargeCategory — Zod + ForbiddenError + erreur DB ─────────────────

describe("updateChargeCategory — branches manquantes", () => {
  it("retourne une erreur Zod si l'input est invalide (lignes 84,86)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await updateChargeCategory("society-1", {} as any)
    expect(r.success).toBe(false)
  })

  it("retourne ForbiddenError si rôle LECTURE (ligne 112)", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await updateChargeCategory("society-1", { id: VALID_CUID, name: "Modif" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("insuffisantes")
  })

  it("retourne une erreur générique si la BDD échoue (lignes 113-114)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.chargeCategory.findFirst.mockResolvedValue({ id: VALID_CUID } as never)
    prismaMock.chargeCategory.update.mockRejectedValue(new Error("DB error"))
    const r = await updateChargeCategory("society-1", { id: VALID_CUID, name: "Modif" })
    expect(r.success).toBe(false)
    expect(r.error).toBe("Erreur lors de la mise à jour")
  })
})

// ─── createCharge — erreur DB (lignes 198-199) ───────────────────────────────

describe("createCharge — erreur générique DB", () => {
  it("retourne une erreur générique si la BDD échoue (lignes 198-199)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue({ id: VALID_CUID } as never)
    prismaMock.chargeCategory.findFirst.mockResolvedValue({ id: VALID_CUID_2 } as never)
    prismaMock.charge.findMany.mockResolvedValue([])
    prismaMock.charge.create.mockRejectedValue(new Error("DB error"))
    const r = await createCharge("society-1", validChargeInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Erreur lors de la création")
  })
})

// ─── updateCharge — Zod + erreur DB ──────────────────────────────────────────

describe("updateCharge — branches manquantes", () => {
  it("retourne une erreur Zod si l'input est invalide (lignes 212,214)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await updateCharge("society-1", {} as any)
    expect(r.success).toBe(false)
  })

  it("retourne une erreur générique si la BDD échoue (lignes 244-245)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findFirst.mockResolvedValue({ id: VALID_CUID } as never)
    prismaMock.charge.update.mockRejectedValue(new Error("DB error"))
    const r = await updateCharge("society-1", { id: VALID_CUID, description: "test" })
    expect(r.success).toBe(false)
    expect(r.error).toBe("Erreur lors de la mise à jour")
  })
})

// ─── deleteCharge — erreur DB (lignes 277-278) ───────────────────────────────

describe("deleteCharge — erreur générique DB", () => {
  it("retourne une erreur générique si la BDD échoue (lignes 277-278)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { charges: ["delete"] })
    prismaMock.charge.findFirst.mockResolvedValue({ id: VALID_CUID, buildingId: VALID_CUID_2, amount: 100 } as never)
    prismaMock.charge.delete.mockRejectedValue(new Error("DB error"))
    const r = await deleteCharge("society-1", VALID_CUID)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Erreur lors de la suppression")
  })
})

// ─── getChargesPaginated — filtres et tri (lignes 311-314, 319) ──────────────

describe("getChargesPaginated — filtres et tri", () => {
  it("filtre par buildingId (ligne 311)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([] as never)
    prismaMock.charge.count.mockResolvedValue(0 as never)
    await getChargesPaginated(SOCIETY_ID, { filters: { buildingId: BUILDING_ID } })
    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ buildingId: BUILDING_ID }) })
    )
  })

  it("filtre isPaid=true (ligne 312)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([] as never)
    prismaMock.charge.count.mockResolvedValue(0 as never)
    await getChargesPaginated(SOCIETY_ID, { filters: { isPaid: "true" } })
    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ isPaid: true }) })
    )
  })

  it("filtre isPaid=false (ligne 313)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([] as never)
    prismaMock.charge.count.mockResolvedValue(0 as never)
    await getChargesPaginated(SOCIETY_ID, { filters: { isPaid: "false" } })
    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ isPaid: false }) })
    )
  })

  it("filtre par nature (ligne 314)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([] as never)
    prismaMock.charge.count.mockResolvedValue(0 as never)
    await getChargesPaginated(SOCIETY_ID, { filters: { nature: "RECUPERABLE" } })
    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ category: { nature: "RECUPERABLE" } }) })
    )
  })

  it("tri personnalisé (ligne 319)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([] as never)
    prismaMock.charge.count.mockResolvedValue(0 as never)
    await getChargesPaginated(SOCIETY_ID, { sortBy: "amount", sortOrder: "asc" })
    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: [{ amount: "asc" }] })
    )
  })
})

// ─── createSocietyChargeCategory — erreur DB (lignes 403-404) ────────────────

describe("createSocietyChargeCategory — erreur générique DB", () => {
  it("retourne une erreur générique si la BDD échoue (lignes 403-404)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.societyChargeCategory.create.mockRejectedValue(new Error("DB error"))
    const r = await createSocietyChargeCategory("society-1", validSocietyCategoryInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Erreur lors de la création")
  })
})

// ─── updateSocietyChargeCategory — Zod + ForbiddenError + erreur DB ──────────

describe("updateSocietyChargeCategory — branches manquantes", () => {
  it("retourne une erreur Zod si l'input est invalide (ligne 415)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await updateSocietyChargeCategory("society-1", {} as any)
    expect(r.success).toBe(false)
  })

  it("retourne ForbiddenError si rôle LECTURE (ligne 424)", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await updateSocietyChargeCategory("society-1", { id: VALID_CUID_3, name: "Test" })
    expect(r.success).toBe(false)
  })

  it("retourne une erreur générique si la BDD échoue (ligne 425)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.societyChargeCategory.findUnique.mockResolvedValue({ id: VALID_CUID_3, isGlobal: false, societyId: SOCIETY_ID } as never)
    prismaMock.societyChargeCategory.update.mockRejectedValue(new Error("DB error"))
    const r = await updateSocietyChargeCategory("society-1", { id: VALID_CUID_3, name: "Test" })
    expect(r.success).toBe(false)
    expect(r.error).toBe("Erreur lors de la mise à jour")
  })
})

// ─── deleteSocietyChargeCategory — erreur DB (ligne 440) ─────────────────────

describe("deleteSocietyChargeCategory — erreur générique DB", () => {
  it("retourne une erreur générique si la BDD échoue (ligne 440)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { charges: ["delete"] })
    prismaMock.societyChargeCategory.findUnique.mockResolvedValue({ id: "scc-1", isGlobal: false, societyId: SOCIETY_ID } as never)
    prismaMock.societyChargeCategory.delete.mockRejectedValue(new Error("DB error"))
    const r = await deleteSocietyChargeCategory("society-1", "scc-1")
    expect(r.success).toBe(false)
    expect(r.error).toBe("Erreur lors de la suppression")
  })
})

// ─── generateAnnualChargeReport — branches allocationMethod ──────────────────

describe("generateAnnualChargeReport — répartition PROPRIETAIRE, SURFACE, NB_LOTS, TANTIEME fallbacks", () => {
  it("ignore les charges PROPRIETAIRE (ligne 556)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const chargeProprietaire = {
      ...makeCharge(),
      category: { ...makeCharge().category, nature: "PROPRIETAIRE", allocationMethod: "TANTIEME" },
    }
    prismaMock.charge.findMany.mockResolvedValue([chargeProprietaire] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([makeLease()] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
    expect(prismaMock.chargeRegularization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ balance: 0 }) })
    )
  })

  it("répartit par SURFACE (ligne 565)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const chargeSurface = {
      ...makeCharge(),
      category: { ...makeCharge().category, nature: "RECUPERABLE", allocationMethod: "SURFACE" },
    }
    prismaMock.charge.findMany.mockResolvedValue([chargeSurface] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([makeLease()] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("répartit par NB_LOTS (ligne 567)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const chargeNbLots = {
      ...makeCharge(),
      category: { ...makeCharge().category, nature: "RECUPERABLE", allocationMethod: "NB_LOTS" },
    }
    prismaMock.charge.findMany.mockResolvedValue([chargeNbLots] as never)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.lease.findMany.mockResolvedValue([makeLease()] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("bloque une catégorie COMPTEUR sans clé de répartition explicite", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const chargeCompteur = {
      ...makeCharge(),
      category: { ...makeCharge().category, name: "Eau froide", nature: "RECUPERABLE", allocationMethod: "COMPTEUR", allocationKeys: [] },
    }
    prismaMock.charge.findMany.mockResolvedValue([chargeCompteur] as never)

    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)

    expect(r.success).toBe(false)
    expect(r.error).toContain("Eau froide")
    expect(prismaMock.chargeRegularization.upsert).not.toHaveBeenCalled()
  })

  it("TANTIEME fallback surface (ligne 573) : commonShares=0 mais area > 0", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([{ ...makeLot(), commonShares: 0 }] as never)
    const leaseNoShares = {
      ...makeLease(),
      lot: { ...makeLot(), commonShares: 0, area: 50, building: { id: BUILDING_ID } },
    }
    prismaMock.lease.findMany.mockResolvedValue([leaseNoShares] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("TANTIEME fallback 1/nbLots (ligne 575) : commonShares=0 et area=0", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lot.findMany.mockResolvedValue([{ ...makeLot(), commonShares: 0, area: 0 }] as never)
    const leaseNoAreaNoShares = {
      ...makeLease(),
      lot: { ...makeLot(), commonShares: 0, area: 0, building: { id: BUILDING_ID } },
    }
    prismaMock.lease.findMany.mockResolvedValue([leaseNoAreaNoShares] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })
})

// ─── branches simples — B9, B37, B39 ─────────────────────────────────────────

describe("getChargeCategories avec buildingId (B9 arm0 L125)", () => {
  it("filtre par buildingId quand fourni", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.chargeCategory.findMany.mockResolvedValue([{ id: "cat-1", name: "Eau" }] as never)
    const r = await getChargeCategories(SOCIETY_ID, BUILDING_ID)
    expect(r).toHaveLength(1)
    expect(prismaMock.chargeCategory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ buildingId: BUILDING_ID }) })
    )
  })
})

describe("getChargesPaginated avec sortBy sans sortOrder (B37 arm1 L319)", () => {
  it("utilise 'asc' par défaut quand sortOrder absent", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([] as never)
    prismaMock.charge.count.mockResolvedValue(0 as never)
    await getChargesPaginated(SOCIETY_ID, { sortBy: "amount" })
    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: [{ amount: "asc" }] })
    )
  })
})

describe("getCharges avec buildingId (B39 arm0 L346)", () => {
  it("filtre par buildingId quand fourni", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.charge.findMany.mockResolvedValue([{ id: VALID_CUID_2 }] as never)
    const r = await getCharges(SOCIETY_ID, BUILDING_ID)
    expect(r).toHaveLength(1)
    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ buildingId: BUILDING_ID }) })
    )
  })
})

// ─── generateAnnualChargeReport — branches dates et provisions ────────────────

describe("generateAnnualChargeReport — branches dates bail et provisions", () => {
  function setupBase() {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lot.findMany.mockResolvedValue([makeLot()] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
  }

  it("bail avec endDate non-null (B54 arm1) + startDate avant période (B57 arm1) + endDate < periodEnd (B59 arm0)", async () => {
    setupBase()
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      startDate: new Date(2023, 11, 1),
      endDate: new Date("2024-06-30"),
    }] as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("lot avec commonShares null → totalTantiemes 0 (B56 arm1 L519 + B70 arm1 L570)", async () => {
    setupBase()
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      lot: { ...makeLot(), commonShares: null, area: 50, building: { id: BUILDING_ID } },
    }] as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("deux charges même catégorie → accumulation (B60 arm1 L550)", async () => {
    setupBase()
    const charge1 = makeCharge()
    const charge2 = { ...makeCharge(), id: VALID_CUID_2, amount: 800 }
    prismaMock.charge.findMany.mockResolvedValue([charge1, charge2] as never)
    prismaMock.lease.findMany.mockResolvedValue([makeLease()] as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("nature non-RECUPERABLE avec recoverableRate fixé (B62 arm1 + B63 arm0 L559)", async () => {
    setupBase()
    const chargePartielle = {
      ...makeCharge(),
      category: { ...makeCharge().category, nature: "PARTIELLE", allocationMethod: "TANTIEME", recoverableRate: 75 },
    }
    prismaMock.charge.findMany.mockResolvedValue([chargePartielle] as never)
    prismaMock.lease.findMany.mockResolvedValue([makeLease()] as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("nature non-RECUPERABLE avec recoverableRate null → défaut 50 (B62 arm1 + B63 arm1 L559)", async () => {
    setupBase()
    const chargePartielle = {
      ...makeCharge(),
      category: { ...makeCharge().category, nature: "PARTIELLE", allocationMethod: "TANTIEME", recoverableRate: null },
    }
    prismaMock.charge.findMany.mockResolvedValue([chargePartielle] as never)
    prismaMock.lease.findMany.mockResolvedValue([makeLease()] as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("provision startDate <= periodStart → provStart = periodStart (B73 arm1 L595)", async () => {
    setupBase()
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      chargeProvisions: [
        { monthlyAmount: 100, startDate: new Date(2024, 0, 1), endDate: new Date("2024-09-30") },
      ],
    }] as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("provision endDate null → provEnd = periodEnd (B74 arm1 L596)", async () => {
    setupBase()
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      chargeProvisions: [
        { monthlyAmount: 100, startDate: new Date("2024-03-01"), endDate: null },
      ],
    }] as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("provision endDate >= periodEnd → provEnd = periodEnd (B75 arm1 L596)", async () => {
    setupBase()
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lease.findMany.mockResolvedValue([{
      ...makeLease(),
      chargeProvisions: [
        { monthlyAmount: 100, startDate: new Date("2024-03-01"), endDate: new Date(2025, 0, 15) },
      ],
    }] as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })

  it("bail avec commonShares null quand totalTantiemes > 0 → ?? 0 évalué (B70 arm1 L570)", async () => {
    // Two leases: lease1 (commonShares=100) makes totalTantiemes=100,
    // lease2 (commonShares=null) forces the ?? default when evaluating the condition
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lot.findMany.mockResolvedValue([
      makeLot(),
      { ...makeLot(), id: "lot-2", commonShares: null, area: 60 },
    ] as never)
    prismaMock.chargeRegularization.upsert.mockResolvedValue({} as never)
    prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      makeLease(),
      {
        ...makeLease(),
        id: "lease-2",
        lotId: "lot-2",
        lot: { ...makeLot(), id: "lot-2", commonShares: null, area: 60, building: { id: BUILDING_ID } },
        chargeProvisions: [],
      },
    ] as never)
    const r = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
    expect(r.success).toBe(true)
  })
})

// ─── Cloisonnement entre sociétés ────────────────────────────────────────────

describe("charges — identifiants d'une autre société refusés", () => {
  const FOREIGN = "clh3x2z4k0009qh8g7z1y2v3z"

  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { charges: ["delete"] })
  })

  it("updateSocietyChargeCategory refuse une catégorie d'une autre société", async () => {
    prismaMock.societyChargeCategory.findUnique.mockResolvedValue({
      id: VALID_CUID_3,
      isGlobal: false,
      societyId: "society-2",
    } as never)
    const r = await updateSocietyChargeCategory(SOCIETY_ID, { id: VALID_CUID_3, name: "Pirate" })
    expect(r).toEqual({ success: false, error: "Catégorie introuvable" })
    expect(prismaMock.societyChargeCategory.update).not.toHaveBeenCalled()
  })

  it("updateSocietyChargeCategory refuse une catégorie inexistante", async () => {
    prismaMock.societyChargeCategory.findUnique.mockResolvedValue(null)
    const r = await updateSocietyChargeCategory(SOCIETY_ID, { id: VALID_CUID_3, name: "Pirate" })
    expect(r.success).toBe(false)
    expect(prismaMock.societyChargeCategory.update).not.toHaveBeenCalled()
  })

  it("deleteSocietyChargeCategory refuse une catégorie d'une autre société", async () => {
    prismaMock.societyChargeCategory.findUnique.mockResolvedValue({
      id: "scc-1",
      isGlobal: false,
      societyId: "society-2",
    } as never)
    const r = await deleteSocietyChargeCategory(SOCIETY_ID, "scc-1")
    expect(r).toEqual({ success: false, error: "Catégorie introuvable" })
    expect(prismaMock.societyChargeCategory.delete).not.toHaveBeenCalled()
  })

  it("finalizeChargeReport refuse une régularisation d'une autre société", async () => {
    prismaMock.chargeRegularization.updateMany.mockResolvedValue({ count: 0 } as never)
    const r = await finalizeChargeReport(SOCIETY_ID, "reg-foreign")
    expect(r).toEqual({ success: false, error: "Régularisation introuvable" })
    expect(prismaMock.chargeRegularization.update).not.toHaveBeenCalled()
  })

  it("updateChargeCategory refuse un immeuble d'une autre société", async () => {
    prismaMock.chargeCategory.findFirst.mockResolvedValue({ id: VALID_CUID_3, buildingId: VALID_CUID } as never)
    prismaMock.building.findFirst.mockResolvedValue(null)
    const r = await updateChargeCategory(SOCIETY_ID, { id: VALID_CUID_3, buildingId: FOREIGN })
    expect(r).toEqual({ success: false, error: "Immeuble introuvable" })
    expect(prismaMock.building.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: FOREIGN, societyId: SOCIETY_ID } })
    )
    expect(prismaMock.chargeCategory.update).not.toHaveBeenCalled()
  })

  it("updateChargeCategory accepte un immeuble de la société", async () => {
    prismaMock.chargeCategory.findFirst.mockResolvedValue({ id: VALID_CUID_3, buildingId: VALID_CUID } as never)
    prismaMock.building.findFirst.mockResolvedValue({ id: VALID_CUID_2 } as never)
    prismaMock.chargeCategory.update.mockResolvedValue({} as never)
    const r = await updateChargeCategory(SOCIETY_ID, { id: VALID_CUID_3, buildingId: VALID_CUID_2 })
    expect(r.success).toBe(true)
  })

  it("updateCharge refuse un immeuble d'une autre société", async () => {
    prismaMock.charge.findFirst.mockResolvedValue({
      id: VALID_CUID_3,
      buildingId: VALID_CUID,
      categoryId: VALID_CUID_2,
    } as never)
    prismaMock.building.findFirst.mockResolvedValue(null)
    const r = await updateCharge(SOCIETY_ID, { id: VALID_CUID_3, buildingId: FOREIGN })
    expect(r).toEqual({ success: false, error: "Immeuble introuvable" })
    expect(prismaMock.charge.update).not.toHaveBeenCalled()
  })

  it("updateCharge refuse une catégorie d'une autre société", async () => {
    prismaMock.charge.findFirst.mockResolvedValue({
      id: VALID_CUID_3,
      buildingId: VALID_CUID,
      categoryId: VALID_CUID_2,
    } as never)
    prismaMock.chargeCategory.findFirst.mockResolvedValue(null)
    const r = await updateCharge(SOCIETY_ID, { id: VALID_CUID_3, categoryId: FOREIGN })
    expect(r).toEqual({ success: false, error: "Catégorie introuvable" })
    expect(prismaMock.chargeCategory.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: FOREIGN, societyId: SOCIETY_ID } })
    )
    expect(prismaMock.charge.update).not.toHaveBeenCalled()
  })
})

it("préserve une régularisation finalisée lors du recalcul annuel", async () => {
  mockAuthSession(UserRole.GESTIONNAIRE)
  prismaMock.charge.findMany.mockResolvedValue([makeCharge()] as never)
  prismaMock.lease.findMany.mockResolvedValue([makeLease()] as never)
  prismaMock.chargeRegularization.findMany.mockResolvedValue([{ leaseId: LEASE_ID, isFinalized: true }] as never)
  const result = await generateAnnualChargeReport(SOCIETY_ID, BUILDING_ID, 2024)
  expect(prismaMock.chargeRegularization.upsert).not.toHaveBeenCalled()
  expect(result.data?.created).toBe(0)
  expect(result.data?.warnings.join(" ")).toMatch(/finalisé/)
})
