import { describe, it, expect, vi, beforeEach } from "vitest"
import { mockAuthSession } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { buildTenantPhysique } from "@/test/factories"
import { UserRole } from "@/generated/prisma/client"
import type { CreateLeaseInput } from "@/validations/lease"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))

import { createAuditLog } from "@/lib/audit"
import { createLease, updateLease } from "@/actions/lease"

const VALID_CUID = "clh3x2z4k0000qh8g7z1y2v3t"
const VALID_CUID2 = "clh3x2z4k0001qh8g7z1y2v3u"

const existingLease = {
  id: VALID_CUID,
  societyId: "society-1",
  leaseType: "HABITATION",
  status: "EN_COURS",
  indexType: "IRL",
  indexationRegime: null,
  baseIndexValue: 140,
  baseIndexQuarter: "T3 2023",
  currentRentHT: 800,
  baseRentHT: 750,
  revisionFrequency: 12,
  revisionDateBasis: "DATE_SIGNATURE",
  revisionCustomMonth: null,
  revisionCustomDay: null,
}

beforeEach(() => {
  vi.mocked(createAuditLog).mockClear()
})

describe("createLease — indexation", () => {
  it("fige l'indice initial et enregistre régime, PME et mode de comparaison", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lot.findMany.mockResolvedValue([{ id: VALID_CUID, buildingId: "b1" }] as never)
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenantPhysique({ id: VALID_CUID2 }) as never)
    prismaMock.leaseLot.findMany.mockResolvedValue([])
    prismaMock.lease.create.mockResolvedValue({ id: "lease-new" } as never)
    prismaMock.lot.updateMany.mockResolvedValue({ count: 1 } as never)
    prismaMock.lot.update.mockResolvedValue({} as never)

    const input = {
      lotIds: [VALID_CUID],
      tenantId: VALID_CUID2,
      leaseType: "COMMERCIAL_369",
      startDate: "2024-01-01",
      durationMonths: 108, // bail commercial : 9 ans minimum (L145-4)
      baseRentHT: 1500,
      indexType: "ILC",
      baseIndexValue: 130.5,
      baseIndexQuarter: "t4 2023",
      tenantIsSme: true,
      comparisonIndexMode: "MEME_TRIMESTRE_A_PARUTION",
    } as unknown as CreateLeaseInput // entrée formulaire partielle : les défauts sont appliqués par Zod

    const r = await createLease("society-1", input)
    expect(r.success).toBe(true)
    expect(prismaMock.lease.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          baseIndexQuarter: "T4 2023",
          initialIndexValue: 130.5,
          initialIndexQuarter: "T4 2023",
          tenantIsSme: true,
          comparisonIndexMode: "MEME_TRIMESTRE_A_PARUTION",
          indexationRegime: null,
        }),
      }),
    )
  })
})

describe("updateLease — indexation", () => {
  it("M11 : refuse une fréquence ≠ 12 mois sur un bail d'habitation existant", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(existingLease as never)
    const r = await updateLease("society-1", { id: VALID_CUID, revisionFrequency: 24 })
    expect(r.success).toBe(false)
    expect(r.error).toContain("12 mois")
    expect(prismaMock.lease.update).not.toHaveBeenCalled()
  })

  it("M11 : refuse un passage en date personnalisée sans jour/mois", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(existingLease as never)
    const r = await updateLease("society-1", { id: VALID_CUID, revisionDateBasis: "DATE_PERSONNALISEE" })
    expect(r.success).toBe(false)
  })

  it("I14 : l'audit trace l'avant/après des champs loyer et indice", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(existingLease as never)
    prismaMock.lease.update.mockResolvedValue({} as never)
    const r = await updateLease("society-1", {
      id: VALID_CUID,
      currentRentHT: 850,
      baseIndexQuarter: "T3 2024",
      baseIndexValue: 140,
    })
    expect(r.success).toBe(true)
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: "Lease",
        details: expect.objectContaining({
          changes: {
            currentRentHT: { before: 800, after: 850 },
            baseIndexQuarter: { before: "T3 2023", after: "T3 2024" },
          },
        }),
      }),
    )
  })

  it("clauses particulières : l'audit trace l'avant/après hausse uniquement, plancher et plafond", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue({
      ...existingLease,
      leaseType: "COMMERCIAL_369",
      indexType: "ILC",
      indexationUpOnly: false,
      indexationFloorPct: null,
      indexationCapPct: 5,
    } as never)
    prismaMock.lease.update.mockResolvedValue({} as never)
    const r = await updateLease("society-1", {
      id: VALID_CUID,
      indexationUpOnly: true,
      indexationFloorPct: 0,
      indexationCapPct: 3,
    })
    expect(r.success).toBe(true)
    expect(prismaMock.lease.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ indexationUpOnly: true, indexationFloorPct: 0, indexationCapPct: 3 }),
      }),
    )
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({
          changes: {
            indexationUpOnly: { before: false, after: true },
            indexationFloorPct: { before: null, after: 0 },
            indexationCapPct: { before: 5, after: 3 },
          },
        }),
      }),
    )
  })

  it("clauses particulières : refuse un plancher supérieur au plafond (valeurs fusionnées avec le bail)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue({ ...existingLease, indexationFloorPct: null, indexationCapPct: 2 } as never)
    const r = await updateLease("society-1", { id: VALID_CUID, indexationFloorPct: 3 })
    expect(r.success).toBe(false)
    expect(r.error).toContain("plancher")
    expect(prismaMock.lease.update).not.toHaveBeenCalled()
  })

  it("clauses particulières : refuse un plafond hors bornes (±50 %)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await updateLease("society-1", { id: VALID_CUID, indexationCapPct: 80 })
    expect(r.success).toBe(false)
    expect(r.error).toContain("+50 %")
  })
})

describe("createLease — clauses particulières", () => {
  it("enregistre hausse uniquement, plancher et plafond ; refuse plancher > plafond", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lot.findMany.mockResolvedValue([{ id: VALID_CUID, buildingId: "b1" }] as never)
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenantPhysique({ id: VALID_CUID2 }) as never)
    prismaMock.leaseLot.findMany.mockResolvedValue([])
    prismaMock.lease.create.mockResolvedValue({ id: "lease-new" } as never)
    prismaMock.lot.updateMany.mockResolvedValue({ count: 1 } as never)
    prismaMock.lot.update.mockResolvedValue({} as never)
    const base = {
      lotIds: [VALID_CUID],
      tenantId: VALID_CUID2,
      leaseType: "COMMERCIAL_369",
      startDate: "2024-01-01",
      durationMonths: 108, // bail commercial : 9 ans minimum (L145-4)
      baseRentHT: 1500,
      indexType: "ILC",
      baseIndexValue: 130.5,
      baseIndexQuarter: "T4 2023",
    }
    const ok = await createLease("society-1", {
      ...base,
      indexationUpOnly: true,
      indexationFloorPct: -2,
      indexationCapPct: 4,
    } as unknown as CreateLeaseInput)
    expect(ok.success).toBe(true)
    expect(prismaMock.lease.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ indexationUpOnly: true, indexationFloorPct: -2, indexationCapPct: 4 }),
      }),
    )

    const ko = await createLease("society-1", {
      ...base,
      indexationFloorPct: 5,
      indexationCapPct: 2,
    } as unknown as CreateLeaseInput)
    expect(ko.success).toBe(false)
    expect(ko.error).toContain("plancher")
  })
})
