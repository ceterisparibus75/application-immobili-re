import { beforeEach, describe, it, expect, vi } from "vitest"
import { prismaMock } from "@/test/mocks/prisma"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import {
  createBuilding,
  updateBuilding,
  deleteBuilding,
  getBuildings,
  getBuildingList,
  getBuildingById,
  createAdditionalAcquisition,
  deleteAdditionalAcquisition,
} from "@/actions/building"
import { UserRole } from "@/generated/prisma/client"
import { checkSubscriptionActive } from "@/lib/plan-limits"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/after-response", () => ({ runAfterResponse: vi.fn() }))

const VALID_CUID = "clh3x2z4k0000qh8g7z1y2v3t"

const validInput = {
  name: "Immeuble Central",
  addressLine1: "10 rue de la Paix",
  city: "Paris",
  postalCode: "75001",
  country: "France",
  buildingType: "BUREAU" as const,
}

const buildBuilding = (overrides = {}) => ({
  id: VALID_CUID,
  societyId: "society-1",
  name: "Immeuble Central",
  addressLine1: "10 rue de la Paix",
  addressLine2: null,
  city: "Paris",
  postalCode: "75001",
  country: "France",
  buildingType: "BUREAU",
  yearBuilt: null,
  totalArea: null,
  marketValue: null,
  netBookValue: null,
  acquisitionPrice: null,
  acquisitionFees: null,
  acquisitionTaxes: null,
  acquisitionOtherCosts: null,
  acquisitionDate: null,
  description: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
})

describe("createBuilding", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated()
    const result = await createBuilding("society-1", validInput)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Non authentifié")
  })

  it("retourne une erreur si role LECTURE (insuffisant)", async () => {
    mockAuthSession(UserRole.LECTURE)
    const result = await createBuilding("society-1", validInput)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("retourne une erreur si nom trop court", async () => {
    mockAuthSession()
    const result = await createBuilding("society-1", { ...validInput, name: "A" })
    expect(result.success).toBe(false)
    expect(result.error).toContain("2 caractères")
  })

  it("retourne une erreur si adresse trop courte", async () => {
    mockAuthSession()
    const result = await createBuilding("society-1", { ...validInput, addressLine1: "abc" })
    expect(result.success).toBe(false)
    expect(result.error).toContain("adresse")
  })

  it("retourne une erreur si ville trop courte", async () => {
    mockAuthSession()
    const result = await createBuilding("society-1", { ...validInput, city: "X" })
    expect(result.success).toBe(false)
    expect(result.error).toContain("ville")
  })

  it("retourne une erreur si code postal invalide", async () => {
    mockAuthSession()
    const result = await createBuilding("society-1", { ...validInput, postalCode: "123" })
    expect(result.success).toBe(false)
    expect(result.error).toContain("Code postal")
  })

  it("retourne une erreur si code postal contient des lettres", async () => {
    mockAuthSession()
    const result = await createBuilding("society-1", { ...validInput, postalCode: "7500A" })
    expect(result.success).toBe(false)
    expect(result.error).toContain("Code postal")
  })

  it("retourne une erreur si buildingType invalide", async () => {
    mockAuthSession()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await createBuilding("society-1", { ...validInput, buildingType: "INVALIDE" as any })
    expect(result.success).toBe(false)
  })

  it("retourne une erreur si abonnement inactif (ligne 30)", async () => {
    mockAuthSession()
    vi.mocked(checkSubscriptionActive).mockResolvedValueOnce({ active: false, message: "Abonnement inactif" } as never)
    const result = await createBuilding("society-1", validInput)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Abonnement inactif")
  })

  it("crée l'immeuble et retourne son id", async () => {
    mockAuthSession()
    const building = buildBuilding()
    prismaMock.building.create.mockResolvedValue(building as never)
    const result = await createBuilding("society-1", validInput)
    expect(result.success).toBe(true)
    expect(result.data?.id).toBe(VALID_CUID)
    expect(prismaMock.building.create).toHaveBeenCalledOnce()
  })

  it("émet l'événement de webhook building.created vers les webhooks abonnés de la société (API publique)", async () => {
    mockAuthSession()
    prismaMock.building.create.mockResolvedValue(buildBuilding({ acquisitionPdfStoragePath: "acte/secret.pdf" }) as never)
    prismaMock.webhook.findMany.mockResolvedValue([{ id: "wh-1" }] as never)
    prismaMock.webhookDelivery.createManyAndReturn.mockResolvedValue([{ id: "del-1" }] as never)
    const result = await createBuilding("society-1", validInput)
    expect(result.success).toBe(true)
    expect(prismaMock.webhook.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societyId: "society-1", isActive: true, events: { has: "building.created" }, society: { isDemo: false } } })
    )
    const args = vi.mocked(prismaMock.webhookDelivery.createManyAndReturn).mock.calls[0][0] as unknown as {
      data: Array<{ societyId: string; webhookId: string; event: string; payload: { type: string; data: Record<string, unknown> } }>
    }
    expect(args.data[0]).toEqual(expect.objectContaining({ societyId: "society-1", webhookId: "wh-1", event: "building.created" }))
    expect(args.data[0].payload.type).toBe("building.created")
    expect(args.data[0].payload.data).toEqual(expect.objectContaining({ id: VALID_CUID, name: "Immeuble Central", lotsCount: 0 }))
    expect(JSON.stringify(args.data[0].payload)).not.toContain("acte/secret.pdf")
  })

  it("crée l'immeuble avec acquisitionDate converti en Date", async () => {
    mockAuthSession()
    const building = buildBuilding({ acquisitionDate: new Date("2025-01-01") })
    prismaMock.building.create.mockResolvedValue(building as never)
    const result = await createBuilding("society-1", { ...validInput, acquisitionDate: "2025-01-01" })
    expect(result.success).toBe(true)
    const call = prismaMock.building.create.mock.calls[0][0]
    expect(call.data.acquisitionDate).toBeInstanceOf(Date)
  })

  it("retourne une erreur générique si la BDD échoue dans createBuilding", async () => {
    mockAuthSession()
    prismaMock.building.create.mockRejectedValue(new Error("DB connection lost"))
    const result = await createBuilding("society-1", validInput)
    expect(result).toEqual({ success: false, error: "Erreur lors de la création de l'immeuble" })
  })
})

describe("updateBuilding", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated()
    const result = await updateBuilding("society-1", { id: VALID_CUID, name: "Nouveau nom" })
    expect(result.success).toBe(false)
    expect(result.error).toBe("Non authentifié")
  })

  it("retourne une erreur Zod si l'id n'est pas un CUID valide", async () => {
    mockAuthSession()
    const result = await updateBuilding("society-1", { id: "not-a-cuid", name: "Nouveau nom" })
    expect(result.success).toBe(false)
  })

  it("retourne une erreur si immeuble introuvable", async () => {
    mockAuthSession()
    prismaMock.building.findFirst.mockResolvedValue(null)
    const result = await updateBuilding("society-1", { id: VALID_CUID, name: "Nouveau nom" })
    expect(result.success).toBe(false)
    expect(result.error).toBe("Immeuble introuvable")
  })

  it("met à jour l'immeuble avec succès", async () => {
    mockAuthSession()
    const building = buildBuilding()
    prismaMock.building.findFirst.mockResolvedValue(building as never)
    prismaMock.building.update.mockResolvedValue(building as never)
    const result = await updateBuilding("society-1", { id: VALID_CUID, name: "Nouveau nom" })
    expect(result.success).toBe(true)
    expect(prismaMock.building.update).toHaveBeenCalledOnce()
  })

  it("A59 — une modification partielle ne vide pas les champs absents", async () => {
    mockAuthSession()
    const building = buildBuilding()
    prismaMock.building.findFirst.mockResolvedValue(building as never)
    prismaMock.building.update.mockResolvedValue(building as never)
    await updateBuilding("society-1", { id: VALID_CUID, name: "Nouveau nom", yearBuilt: null, totalArea: undefined, description: undefined })
    const call = prismaMock.building.update.mock.calls[0][0]
    expect(call.data).toEqual({ name: "Nouveau nom", yearBuilt: null })
  })

  it("convertit les champs vides en null et acquisitionDate en Date", async () => {
    mockAuthSession()
    const building = buildBuilding()
    prismaMock.building.findFirst.mockResolvedValue(building as never)
    prismaMock.building.update.mockResolvedValue(building as never)
    const result = await updateBuilding("society-1", {
      id: VALID_CUID,
      description: "",
      acquisitionDate: "2025-06-01",
    })
    expect(result.success).toBe(true)
    const call = prismaMock.building.update.mock.calls[0][0]
    expect(call.data.description).toBeNull()
    expect(call.data.acquisitionDate).toBeInstanceOf(Date)
  })

  it("retourne une erreur si rôle insuffisant pour updateBuilding", async () => {
    mockAuthSession(UserRole.LECTURE)
    const result = await updateBuilding("society-1", { id: VALID_CUID, name: "Nom" })
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/insuffisantes|refus/i)
  })

  it("retourne une erreur générique si la BDD échoue dans updateBuilding", async () => {
    mockAuthSession()
    prismaMock.building.findFirst.mockRejectedValue(new Error("DB connection lost"))
    const result = await updateBuilding("society-1", { id: VALID_CUID, name: "Nom" })
    expect(result).toEqual({ success: false, error: "Erreur lors de la mise à jour" })
  })
})

describe("deleteBuilding", () => {
  beforeEach(() => {
    prismaMock.building.findFirst.mockResolvedValue({ id: VALID_CUID } as never)
  })

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated()
    const result = await deleteBuilding("society-1", VALID_CUID)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Non authentifié")
  })

  it("retourne une erreur si role GESTIONNAIRE (insuffisant pour suppression)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const result = await deleteBuilding("society-1", VALID_CUID)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("retourne une erreur si des lots sont rattachés", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.lot.count.mockResolvedValue(2 as never)
    const result = await deleteBuilding("society-1", VALID_CUID)
    expect(result.success).toBe(false)
    expect(result.error).toContain("2 lot(s) rattaché(s)")
  })

  it("supprime l'immeuble avec succès", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.lot.count.mockResolvedValue(0 as never)
    prismaMock.building.deleteMany.mockResolvedValue({ count: 1 } as never)
    const result = await deleteBuilding("society-1", VALID_CUID)
    expect(result.success).toBe(true)
    expect(prismaMock.building.deleteMany).toHaveBeenCalledWith({
      where: { id: VALID_CUID, societyId: "society-1" },
    })
  })

  it("refuse la suppression d'un immeuble d'une autre société", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.building.findFirst.mockResolvedValue(null)
    const result = await deleteBuilding("society-1", VALID_CUID)
    expect(result).toEqual({ success: false, error: "Immeuble introuvable" })
    expect(prismaMock.building.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: VALID_CUID, societyId: "society-1" } })
    )
    expect(prismaMock.lot.count).not.toHaveBeenCalled()
    expect(prismaMock.building.deleteMany).not.toHaveBeenCalled()
    expect(prismaMock.building.delete).not.toHaveBeenCalled()
  })

  it("compte les lots uniquement dans la société", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.lot.count.mockResolvedValue(0 as never)
    prismaMock.building.deleteMany.mockResolvedValue({ count: 1 } as never)
    await deleteBuilding("society-1", VALID_CUID)
    expect(prismaMock.lot.count).toHaveBeenCalledWith({
      where: { buildingId: VALID_CUID, building: { societyId: "society-1" } },
    })
  })

  it("retourne une erreur générique si la BDD échoue dans deleteBuilding", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.lot.count.mockRejectedValue(new Error("DB connection lost"))
    const result = await deleteBuilding("society-1", VALID_CUID)
    expect(result).toEqual({ success: false, error: "Erreur lors de la suppression" })
  })
})

describe("getBuildings", () => {
  it("retourne un tableau vide si non authentifié", async () => {
    mockUnauthenticated()
    const result = await getBuildings("society-1")
    expect(result).toEqual([])
  })

  it("retourne la liste des immeubles", async () => {
    mockAuthSession()
    const buildings = [
      buildBuilding({ lots: [], additionalAcquisitions: [] }),
      buildBuilding({ id: "clh3x2z4k0000qh8g7z1y2v4u", name: "Immeuble B", lots: [], additionalAcquisitions: [] }),
    ]
    prismaMock.building.findMany.mockResolvedValue(buildings as never)
    const result = await getBuildings("society-1")
    expect(result).toHaveLength(2)
  })

  it("calcule additionalCost et yieldRate quand acquisitions complémentaires et coût > 0", async () => {
    mockAuthSession()
    const building = buildBuilding({
      acquisitionPrice: 100000,
      lots: [
        { id: "lot-1", status: "OCCUPE", leases: [{ id: "bail-1", lotId: "lot-1", status: "EN_COURS", startDate: new Date(2020, 0, 1), currentRentHT: 1000, paymentFrequency: "MENSUEL" }] },
      ],
      additionalAcquisitions: [
        { acquisitionPrice: 10000, acquisitionFees: 500, acquisitionTaxes: 200, otherCosts: 100 },
      ],
    })
    prismaMock.building.findMany.mockResolvedValue([building] as never)
    const result = await getBuildings("society-1")
    expect(result).toHaveLength(1)
    // baseCost=100000, additionalCost=10000+500+200+100=10800 → totalCost=110800
    expect(result[0].totalCost).toBe(110800)
    expect(result[0].yieldRate).not.toBeNull()
  })

  it("additionalAcquisitions avec fees/taxes/otherCosts null → ?? 0 (ligne 270)", async () => {
    mockAuthSession()
    const building = buildBuilding({
      acquisitionPrice: 50000,
      lots: [],
      additionalAcquisitions: [
        { acquisitionPrice: 20000, acquisitionFees: null, acquisitionTaxes: null, otherCosts: null },
      ],
    })
    prismaMock.building.findMany.mockResolvedValue([building] as never)
    const result = await getBuildings("society-1")
    // additionalCost = 20000 + 0 + 0 + 0 = 20000 → totalCost = 70000
    expect(result[0].totalCost).toBe(70000)
  })

  it("fréquence de paiement inconnue → FREQ_MULT ?? 12 (ligne 257)", async () => {
    mockAuthSession()
    const building = buildBuilding({
      acquisitionPrice: 120000,
      lots: [
        { id: "lot-1", status: "OCCUPE", leases: [{ id: "bail-1", lotId: "lot-1", status: "EN_COURS", startDate: new Date(2020, 0, 1), currentRentHT: 1000, paymentFrequency: "INCONNU" }] },
      ],
      additionalAcquisitions: [],
    })
    prismaMock.building.findMany.mockResolvedValue([building] as never)
    const result = await getBuildings("society-1")
    // FREQ_MULT["INCONNU"] = undefined → ?? 12 → annualRent = 1000 × 12 = 12000
    // yieldRate = 12000 / 120000 × 100 = 10
    expect(result[0].yieldRate).toBeCloseTo(10, 1)
  })
})

describe("getBuildingById", () => {
  it("masque les analyses IA et les chemins au lecteur", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.building.findFirst.mockResolvedValue(buildBuilding({
      diagnostics: [{ id: "d", fileStoragePath: "diagnostics/society-1/a.pdf", aiAnalysis: "privé" }],
    }) as never)
    const result = await getBuildingById("society-1", VALID_CUID)
    expect(result?.diagnostics[0].aiAnalysis).toBeNull()
    expect(result?.diagnostics[0]).not.toHaveProperty("fileStoragePath")
  })

  it("affiche les liens internes et exclut une pièce bancaire versionnée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.building.findFirst.mockResolvedValue(buildBuilding({
      diagnostics: [{ id: "dpe", fileStoragePath: "diagnostics/society-1/dpe.pdf" }],
      documents: [{ id: "bank", versions: [{ category: "rib" }] }, { id: "doc", fileUrl: "documents/society-1/a.pdf" }],
    }) as never)
    const result = await getBuildingById("society-1", VALID_CUID)
    expect(result?.diagnostics[0]).not.toHaveProperty("fileStoragePath")
    expect(result?.diagnostics[0].fileUrl).toBe("/api/storage/view?kind=diagnostic&id=dpe&societyId=society-1")
    expect(result?.documents).toMatchObject([{ id: "doc", fileUrl: "/api/storage/view?kind=document&id=doc&societyId=society-1" }])
  })

  it("retourne null si non authentifié", async () => {
    mockUnauthenticated()
    const result = await getBuildingById("society-1", VALID_CUID)
    expect(result).toBeNull()
  })

  it("retourne null si immeuble introuvable", async () => {
    mockAuthSession()
    prismaMock.building.findFirst.mockResolvedValue(null)
    const result = await getBuildingById("society-1", VALID_CUID)
    expect(result).toBeNull()
  })

  it("retourne l'immeuble avec ses relations", async () => {
    mockAuthSession()
    const building = buildBuilding({ lots: [], diagnostics: [], maintenances: [], documents: [], _count: { lots: 3, diagnostics: 1, maintenances: 2, documents: 0 } })
    prismaMock.building.findFirst.mockResolvedValue(building as never)
    const result = await getBuildingById("society-1", VALID_CUID)
    expect(result).toBeDefined()
    expect(result?.name).toBe("Immeuble Central")
    expect(prismaMock.building.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: VALID_CUID, societyId: "society-1" },
        include: expect.objectContaining({
          lots: expect.anything(),
          diagnostics: expect.anything(),
        }),
      })
    )
  })
})

const BUILDING_ID = "clh3x2z4k0001qh8g7z1y2v3t"
const ACQ_ID = "clh3x2z4k0002qh8g7z1y2v3t"

const validAcqInput = {
  label: "Extension Sud",
  acquisitionDate: "2025-06-01",
  acquisitionPrice: 50000,
}

// ─── createAdditionalAcquisition ─────────────────────────────────────────────

describe("createAdditionalAcquisition", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never)
    prismaMock.additionalAcquisition.create.mockResolvedValue({ id: ACQ_ID } as never)
  })

  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await createAdditionalAcquisition("society-1", BUILDING_ID, validAcqInput)
    expect(r.success).toBe(false)
  })

  it("retourne une erreur si abonnement inactif (ligne 375)", async () => {
    vi.mocked(checkSubscriptionActive).mockResolvedValueOnce({ active: false, message: "Abonnement expiré" } as never)
    const r = await createAdditionalAcquisition("society-1", BUILDING_ID, validAcqInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Abonnement expiré")
  })

  it("erreur si l'immeuble est introuvable", async () => {
    prismaMock.building.findFirst.mockResolvedValue(null as never)
    const r = await createAdditionalAcquisition("society-1", BUILDING_ID, validAcqInput)
    expect(r.success).toBe(false)
    expect(r.error).toContain("introuvable")
  })

  it("crée l'acquisition avec succès", async () => {
    const r = await createAdditionalAcquisition("society-1", BUILDING_ID, validAcqInput)
    expect(r.success).toBe(true)
    expect(r.data?.id).toBe(ACQ_ID)
    expect(prismaMock.additionalAcquisition.create).toHaveBeenCalledOnce()
  })

  it("retourne une erreur si rôle insuffisant pour createAdditionalAcquisition", async () => {
    mockAuthSession(UserRole.LECTURE, "society-1")
    const r = await createAdditionalAcquisition("society-1", BUILDING_ID, validAcqInput)
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/insuffisantes|refus/i)
  })

  it("retourne une erreur générique si la BDD échoue dans createAdditionalAcquisition", async () => {
    prismaMock.building.findFirst.mockRejectedValue(new Error("DB error"))
    const r = await createAdditionalAcquisition("society-1", BUILDING_ID, validAcqInput)
    expect(r).toEqual({ success: false, error: "Erreur lors de l'ajout de l'acquisition" })
  })

  it("retourne une erreur Zod si le prix d'acquisition est négatif", async () => {
    const r = await createAdditionalAcquisition("society-1", BUILDING_ID, {
      ...validAcqInput,
      acquisitionPrice: -1,
    })
    expect(r.success).toBe(false)
    expect(r.error).toContain("positif")
  })

  it("retourne une erreur si la date d'acquisition est invalide", async () => {
    const r = await createAdditionalAcquisition("society-1", BUILDING_ID, {
      ...validAcqInput,
      acquisitionDate: "not-a-date",
    })
    expect(r.success).toBe(false)
    expect(r.error).toContain("invalide")
  })
})

// ─── deleteAdditionalAcquisition ──────────────────────────────────────────────

describe("deleteAdditionalAcquisition", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1", { patrimoine: ["delete"] })
    prismaMock.additionalAcquisition.findFirst.mockResolvedValue({ id: ACQ_ID, buildingId: BUILDING_ID } as never)
    prismaMock.additionalAcquisition.delete.mockResolvedValue({} as never)
  })

  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await deleteAdditionalAcquisition("society-1", ACQ_ID)
    expect(r.success).toBe(false)
  })

  it("erreur si acquisition introuvable", async () => {
    prismaMock.additionalAcquisition.findFirst.mockResolvedValue(null as never)
    const r = await deleteAdditionalAcquisition("society-1", "acq-inexistant")
    expect(r.success).toBe(false)
    expect(r.error).toContain("introuvable")
  })

  it("supprime l'acquisition avec succès", async () => {
    const r = await deleteAdditionalAcquisition("society-1", ACQ_ID)
    expect(r.success).toBe(true)
    expect(prismaMock.additionalAcquisition.delete).toHaveBeenCalledWith({ where: { id: ACQ_ID } })
  })

  it("retourne une erreur si rôle insuffisant pour deleteAdditionalAcquisition", async () => {
    mockAuthSession(UserRole.LECTURE, "society-1")
    const r = await deleteAdditionalAcquisition("society-1", ACQ_ID)
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/insuffisantes|refus/i)
  })

  it("retourne une erreur générique si la BDD échoue dans deleteAdditionalAcquisition", async () => {
    prismaMock.additionalAcquisition.findFirst.mockRejectedValue(new Error("DB error"))
    const r = await deleteAdditionalAcquisition("society-1", ACQ_ID)
    expect(r).toEqual({ success: false, error: "Erreur lors de la suppression" })
  })
})

describe("getBuildingList (liste paginée côté serveur)", () => {
  it("null si non authentifié", async () => {
    mockUnauthenticated()
    const { parseBuildingListQuery } = await import("@/lib/lists/building-list")
    expect(await getBuildingList("society-1", parseBuildingListQuery({}))).toBeNull()
  })

  it("filtre par société, découpe la page et calcule les indicateurs sur tout l'ensemble filtré", async () => {
    mockAuthSession(UserRole.LECTURE)
    const { parseBuildingListQuery } = await import("@/lib/lists/building-list")
    const building = (id: string, occupied: boolean) => ({
      id,
      name: id,
      acquisitionPrice: 100000,
      acquisitionFees: null,
      acquisitionTaxes: null,
      acquisitionOtherCosts: null,
      worksCost: null,
      additionalAcquisitions: [],
      propertyValuations: [],
      lots: [
        {
          id: `${id}-lot`,
          status: occupied ? "OCCUPE" : "VACANT",
          leases: occupied ? [{ id: `${id}-bail`, lotId: `${id}-lot`, status: "EN_COURS", startDate: new Date(2020, 0, 1), currentRentHT: 1000, paymentFrequency: "MENSUEL", endDate: null, rentRevisions: [] }] : [],
        },
      ],
    })
    prismaMock.building.findMany
      .mockResolvedValueOnce([building("a", true), building("b", false), building("c", true)] as never)
      .mockResolvedValueOnce([{ city: "Lyon" }] as never)

    const r = await getBuildingList("society-1", parseBuildingListQuery({ taille: "10" }))
    expect(r).toMatchObject({ total: 3, page: 1, cities: ["Lyon"] })
    expect(r?.kpis).toMatchObject({ buildingCount: 3, totalLots: 3, occupiedLots: 2, totalAnnualRent: 24000, totalCost: 300000 })
    const args = prismaMock.building.findMany.mock.calls[0][0] as { where: { societyId: string } }
    expect(args.where.societyId).toBe("society-1")
  })
})

describe("liste des immeubles — bail qui n'a pas commencé (A349)", () => {
  it("un lot OCCUPE par un bail futur est vacant aujourd'hui et ne porte aucun loyer ; un lot sans bail déclaré OCCUPE reste occupé", async () => {
    mockAuthSession()
    const future = new Date(new Date().getFullYear() + 1, 0, 1)
    prismaMock.building.findMany.mockResolvedValueOnce([{
      id: "b-1", name: "Atlas", acquisitionPrice: 100000, acquisitionFees: null, acquisitionTaxes: null,
      acquisitionOtherCosts: null, worksCost: null, additionalAcquisitions: [], propertyValuations: [],
      lots: [
        { id: "lot-1", status: "OCCUPE", leases: [{ id: "bail-futur", lotId: "lot-1", status: "EN_COURS", startDate: future, currentRentHT: 1000, paymentFrequency: "MENSUEL", endDate: null, rentRevisions: [] }], leaseLots: [], _count: { leases: 1, leaseLots: 1 } },
        { id: "lot-2", status: "OCCUPE", leases: [], leaseLots: [], _count: { leases: 0, leaseLots: 0 } },
      ],
    }] as never)
    const [b] = await getBuildings("society-1")
    expect(b.occupiedLots).toBe(1)
    expect(b.lots.map((l) => l.occupiedNow)).toEqual([false, true])
    expect(b.lots[0].leases).toEqual([])
    expect(b.annualRent).toBe(0)
    const args = prismaMock.building.findMany.mock.calls.at(-1)![0] as { include: { lots: { select: { leases: { where: Record<string, unknown> } } } } }
    expect(args.include.lots.select.leases.where).toMatchObject({ deletedAt: null, startDate: { lte: expect.any(Date) } })
  })
})
