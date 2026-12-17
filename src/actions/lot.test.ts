import { describe, it, expect, vi } from "vitest"
import { prismaMock } from "@/test/mocks/prisma"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import { createLot, updateLot, deleteLot, getLots, getLotById, getLotList } from "@/actions/lot"
import { UserRole } from "@/generated/prisma/client"
import { checkSubscriptionActive, checkLotLimit } from "@/lib/plan-limits"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))

const VALID_CUID = "clh3x2z4k0000qh8g7z1y2v3t"
const BUILDING_CUID = "clh3x2z4k0000qh8g7z1y2v4u"

const validInput = {
  buildingId: BUILDING_CUID,
  number: "A-101",
  lotType: "BUREAUX" as const,
  area: 75.5,
  status: "VACANT" as const,
}

const buildLot = (overrides = {}) => ({
  id: VALID_CUID,
  buildingId: BUILDING_CUID,
  number: "A-101",
  lotType: "BUREAUX",
  area: 75.5,
  commonShares: 0,
  floor: null,
  position: null,
  description: null,
  status: "VACANT",
  marketRentValue: null,
  currentRent: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
})

describe("createLot", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated()
    const result = await createLot("society-1", validInput)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Non authentifié")
  })

  it("retourne une erreur si role LECTURE (insuffisant)", async () => {
    mockAuthSession(UserRole.LECTURE)
    const result = await createLot("society-1", validInput)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("retourne une erreur si validation échoue (numéro manquant)", async () => {
    mockAuthSession()
    const result = await createLot("society-1", { ...validInput, number: "" })
    expect(result.success).toBe(false)
    expect(result.error).toContain("requis")
  })

  it("retourne une erreur si validation échoue (surface négative)", async () => {
    mockAuthSession()
    const result = await createLot("society-1", { ...validInput, area: -10 })
    expect(result.success).toBe(false)
    expect(result.error).toContain("positive")
  })

  it("retourne une erreur si buildingId invalide", async () => {
    mockAuthSession()
    const result = await createLot("society-1", { ...validInput, buildingId: "not-a-cuid" })
    expect(result.success).toBe(false)
  })

   
  it("retourne une erreur si lotType invalide", async () => {
    mockAuthSession()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await createLot("society-1", { ...validInput, lotType: "INVALIDE" as any })
    expect(result.success).toBe(false)
  })

  it("retourne une erreur si abonnement inactif (ligne 30)", async () => {
    mockAuthSession()
    vi.mocked(checkSubscriptionActive).mockResolvedValueOnce({ active: false, message: "Abonnement inactif" } as never)
    const result = await createLot("society-1", validInput)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Abonnement inactif")
  })

  it("retourne une erreur si limite de lots atteinte (ligne 32)", async () => {
    mockAuthSession()
    vi.mocked(checkLotLimit).mockResolvedValueOnce({ allowed: false, message: "Limite de lots atteinte" } as never)
    const result = await createLot("society-1", validInput)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Limite de lots atteinte")
  })

  it("retourne une erreur si immeuble introuvable", async () => {
    mockAuthSession()
    prismaMock.building.findFirst.mockResolvedValue(null)
    const result = await createLot("society-1", validInput)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Immeuble introuvable")
  })

  it("retourne une erreur si numéro de lot dupliqué dans le même immeuble", async () => {
    mockAuthSession()
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_CUID } as never)
    prismaMock.lot.findMany.mockResolvedValue([buildLot()] as never)
    const result = await createLot("society-1", validInput)
    expect(result.success).toBe(false)
    expect(result.error).toContain("existe déjà")
  })

  it("crée le lot et retourne son id", async () => {
    mockAuthSession()
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_CUID } as never)
    prismaMock.lot.findFirst.mockResolvedValue(null)
    prismaMock.lot.create.mockResolvedValue(buildLot() as never)
    const result = await createLot("society-1", validInput)
    expect(result.success).toBe(true)
    expect(result.data?.id).toBe(VALID_CUID)
    expect(prismaMock.lot.create).toHaveBeenCalledOnce()
  })

  it("retourne une erreur générique si la BDD échoue dans createLot", async () => {
    mockAuthSession()
    prismaMock.building.findFirst.mockRejectedValue(new Error("DB connection lost"))
    const result = await createLot("society-1", validInput)
    expect(result).toEqual({ success: false, error: "Erreur lors de la création du lot" })
  })
})

describe("updateLot", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated()
    const result = await updateLot("society-1", { id: VALID_CUID, number: "B-202" })
    expect(result.success).toBe(false)
    expect(result.error).toBe("Non authentifié")
  })

  it("retourne une erreur Zod si id invalide (non-CUID)", async () => {
    mockAuthSession()
    const result = await updateLot("society-1", { id: "not-a-cuid", number: "B-202" })
    expect(result.success).toBe(false)
  })

  it("retourne une erreur si lot introuvable", async () => {
    mockAuthSession()
    prismaMock.lot.findFirst.mockResolvedValue(null)
    const result = await updateLot("society-1", { id: VALID_CUID, number: "B-202" })
    expect(result.success).toBe(false)
    expect(result.error).toBe("Lot introuvable")
  })

  it("met à jour le lot avec succès", async () => {
    mockAuthSession()
    const lot = buildLot()
    prismaMock.lot.findFirst.mockResolvedValue(lot as never)
    prismaMock.lot.update.mockResolvedValue(lot as never)
    const result = await updateLot("society-1", { id: VALID_CUID, number: "B-202" })
    expect(result.success).toBe(true)
    expect(prismaMock.lot.update).toHaveBeenCalledOnce()
  })

  it("retourne une erreur si rôle insuffisant pour updateLot", async () => {
    mockAuthSession(UserRole.LECTURE)
    const result = await updateLot("society-1", { id: VALID_CUID, number: "B-202" })
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/insuffisantes|refus/i)
  })

  it("retourne une erreur générique si la BDD échoue dans updateLot", async () => {
    mockAuthSession()
    prismaMock.lot.findFirst.mockRejectedValue(new Error("DB error"))
    const result = await updateLot("society-1", { id: VALID_CUID, number: "B-202" })
    expect(result).toEqual({ success: false, error: "Erreur lors de la mise à jour du lot" })
  })

  it("convertit les champs vides ('') en null (ligne 132)", async () => {
    mockAuthSession()
    const lot = buildLot()
    prismaMock.lot.findFirst.mockResolvedValue(lot as never)
    prismaMock.lot.update.mockResolvedValue(lot as never)
    const result = await updateLot("society-1", { id: VALID_CUID, description: "" })
    expect(result.success).toBe(true)
    expect(prismaMock.lot.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ description: null }),
      })
    )
  })
})

describe("deleteLot", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated()
    const result = await deleteLot("society-1", VALID_CUID)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Non authentifié")
  })

  it("retourne une erreur si role GESTIONNAIRE (insuffisant pour suppression)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const result = await deleteLot("society-1", VALID_CUID)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("retourne une erreur si lot introuvable", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.lot.findFirst.mockResolvedValue(null)
    const result = await deleteLot("society-1", VALID_CUID)
    expect(result.success).toBe(false)
    expect(result.error).toBe("Lot introuvable")
  })

  it("retourne une erreur si des baux existent", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.lot.findFirst.mockResolvedValue(buildLot({ _count: { leases: 3 } }) as never)
    const result = await deleteLot("society-1", VALID_CUID)
    expect(result.success).toBe(false)
    expect(result.error).toContain("3 bail(aux)")
  })

  it("supprime le lot avec succès", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.lot.findFirst.mockResolvedValue(buildLot({ _count: { leases: 0 } }) as never)
    prismaMock.lot.delete.mockResolvedValue(buildLot() as never)
    const result = await deleteLot("society-1", VALID_CUID)
    expect(result.success).toBe(true)
    expect(prismaMock.lot.delete).toHaveBeenCalledWith({ where: { id: VALID_CUID } })
  })

  it("retourne une erreur générique si la BDD échoue dans deleteLot", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.lot.findFirst.mockRejectedValue(new Error("DB connection lost"))
    const result = await deleteLot("society-1", VALID_CUID)
    expect(result).toEqual({ success: false, error: "Erreur lors de la suppression du lot" })
  })
})

describe("getLots", () => {
  it("retourne un tableau vide si non authentifié", async () => {
    mockUnauthenticated()
    const result = await getLots("society-1")
    expect(result).toEqual([])
  })

  it("retourne la liste des lots", async () => {
    mockAuthSession()
    const lots = [buildLot(), buildLot({ id: "clh3x2z4k0000qh8g7z1y2v5w", number: "A-102" })]
    prismaMock.lot.findMany.mockResolvedValue(lots as never)
    const result = await getLots("society-1")
    expect(result).toHaveLength(2)
  })
})

describe("getLotById", () => {
  it("retourne null si non authentifié", async () => {
    mockUnauthenticated()
    const result = await getLotById("society-1", VALID_CUID)
    expect(result).toBeNull()
  })

  it("retourne null si lot introuvable", async () => {
    mockAuthSession()
    prismaMock.lot.findFirst.mockResolvedValue(null)
    const result = await getLotById("society-1", VALID_CUID)
    expect(result).toBeNull()
  })

  it("retourne le lot avec ses relations", async () => {
    mockAuthSession()
    const lot = buildLot({
      building: { id: BUILDING_CUID, name: "Immeuble A", city: "Paris", postalCode: "75001" },
      leases: [],
      _count: { leases: 0 },
    })
    prismaMock.lot.findFirst.mockResolvedValue(lot as never)
    const result = await getLotById("society-1", VALID_CUID)
    expect(result).toBeDefined()
    expect(result?.number).toBe("A-101")
    expect(prismaMock.lot.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: VALID_CUID, building: { societyId: "society-1" } },
        include: expect.objectContaining({
          building: expect.anything(),
          leases: expect.anything(),
        }),
      })
    )
  })
})

describe("updateLot — cloisonnement de l'immeuble (anti-IDOR)", () => {
  const FOREIGN_BUILDING = "clh3x2z4k0000qh8g7z1y2v9z"

  it("refuse de rattacher le lot à un immeuble d'une autre société", async () => {
    mockAuthSession()
    prismaMock.lot.findFirst.mockResolvedValue(buildLot() as never)
    prismaMock.building.count.mockResolvedValue(0 as never)
    const result = await updateLot("society-1", { id: VALID_CUID, buildingId: FOREIGN_BUILDING })
    expect(result).toEqual({ success: false, error: "Immeuble introuvable dans cette société" })
    expect(prismaMock.building.count).toHaveBeenCalledWith({ where: { id: FOREIGN_BUILDING, societyId: "society-1" } })
    expect(prismaMock.lot.update).not.toHaveBeenCalled()
  })

  it("accepte un immeuble de la même société", async () => {
    mockAuthSession()
    prismaMock.lot.findFirst.mockResolvedValue(buildLot() as never)
    prismaMock.building.count.mockResolvedValue(1 as never)
    prismaMock.lot.update.mockResolvedValue(buildLot() as never)
    const result = await updateLot("society-1", { id: VALID_CUID, buildingId: BUILDING_CUID })
    expect(result.success).toBe(true)
    expect(prismaMock.lot.update).toHaveBeenCalledOnce()
  })
})

describe("getLotList (liste paginée côté serveur)", () => {
  it("null si non authentifié", async () => {
    mockUnauthenticated()
    const { parseLotListQuery } = await import("@/lib/lists/lot-list")
    expect(await getLotList("society-1", parseLotListQuery({}))).toBeNull()
  })

  it("filtre par la société de l'immeuble, pagine et compte par statut", async () => {
    mockAuthSession(UserRole.LECTURE)
    const { parseLotListQuery } = await import("@/lib/lists/lot-list")
    prismaMock.lot.count.mockResolvedValue(12 as never)
    prismaMock.lot.findMany.mockResolvedValue([{ id: "lot-1" }] as never)
    ;(prismaMock.lot.groupBy as unknown as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue([
      { status: "OCCUPE", _count: { _all: 8 } },
      { status: "VACANT", _count: { _all: 4 } },
    ] as never)

    const r = await getLotList("society-1", parseLotListQuery({ taille: "10", page: "2" }))
    expect(r).toMatchObject({ total: 12, page: 2, pageSize: 10, statusCounts: { OCCUPE: 8, VACANT: 4 } })
    const args = prismaMock.lot.findMany.mock.calls[0][0] as { where: { building: unknown }; skip: number }
    expect(args.where.building).toEqual({ is: { societyId: "society-1" } })
    expect(args.skip).toBe(10)
  })
})

describe("createLot — série de lots et avertissement de fin de période (relecture R20, m-6)", () => {
  it("seuil au lot créé (1), total annoncé sur les lots que la série ajoutera encore (borné à 500)", async () => {
    mockAuthSession()
    vi.mocked(checkSubscriptionActive).mockResolvedValue({ active: true } as never)
    vi.mocked(checkLotLimit).mockResolvedValue({ allowed: true })
    const { lotEndOfPeriodWarning } = await import("@/lib/plan-limits")
    vi.mocked(lotEndOfPeriodWarning).mockResolvedValueOnce("Au-delà de votre formule après le 10/01/2027 : … « SCI A » en comptera 80.")
    const result = await createLot("society-1", validInput, { seriesRemaining: 30 })
    expect(lotEndOfPeriodWarning).toHaveBeenLastCalledWith("society-1", 1, 30)
    expect(result).toMatchObject({ success: false, confirmationRequired: expect.stringContaining("en comptera 80") })

    vi.mocked(lotEndOfPeriodWarning).mockResolvedValueOnce(null)
    await createLot("society-1", validInput, { seriesRemaining: 1_000_000 })
    expect(lotEndOfPeriodWarning).toHaveBeenLastCalledWith("society-1", 1, 500)
  })
})
