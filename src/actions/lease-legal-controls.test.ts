import { describe, it, expect, vi } from "vitest"
import { mockAuthSession } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { buildTenantPhysique } from "@/test/factories"
import { UserRole } from "@/generated/prisma/client"
import type { CreateLeaseInput } from "@/validations/lease"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))

import { createLease, updateLease } from "@/actions/lease"

const LOT_ID = "clh3x2z4k0000qh8g7z1y2v3t"
const TENANT_ID = "clh3x2z4k0001qh8g7z1y2v3u"
const habitation = {
  lotIds: [LOT_ID], tenantId: TENANT_ID, leaseType: "HABITATION", startDate: "2026-01-01", durationMonths: 36,
  baseRentHT: 800, depositAmount: 800, paymentFrequency: "MENSUEL", vatApplicable: false, vatRate: 0,
  billingTerm: "A_ECHOIR", revisionFrequency: 12, rentFreeMonths: 0, entryFee: 0,
} as unknown as CreateLeaseInput

function mockCreatePath(legalForm: string | null) {
  prismaMock.society.findFirst.mockResolvedValue(legalForm ? ({ legalForm } as never) : null)
  prismaMock.lot.findMany.mockResolvedValue([{ id: LOT_ID, buildingId: "b1" }] as never)
  prismaMock.tenant.findFirst.mockResolvedValue(buildTenantPhysique({ id: TENANT_ID }) as never)
  prismaMock.leaseLot.findMany.mockResolvedValue([])
  prismaMock.lease.create.mockResolvedValue({ id: "lease-new" } as never)
  prismaMock.lot.updateMany.mockResolvedValue({ count: 1 } as never)
  prismaMock.lot.update.mockResolvedValue({} as never)
}

describe("createLease — contrôles légaux (B10)", () => {
  it("refuse un dépôt supérieur à un mois pour un bail vide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    mockCreatePath("PERSONNE_PHYSIQUE")
    const r = await createLease("society-1", { ...habitation, depositAmount: 1600 })
    expect(r.success).toBe(false)
    expect(r.error).toContain("dépasse 1 mois")
    expect(prismaMock.lease.create).not.toHaveBeenCalled()
  })

  it("refuse la TVA sur un bail d'habitation vide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    mockCreatePath("PERSONNE_PHYSIQUE")
    const r = await createLease("society-1", { ...habitation, vatApplicable: true, vatRate: 20 })
    expect(r.success).toBe(false)
    expect(r.error).toContain("261 D")
  })

  it("refuse 3 ans pour un bailleur SAS, accepte 3 ans avec avertissement pour une SCI", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    mockCreatePath("SAS")
    expect((await createLease("society-1", habitation)).error).toContain("6 ans")

    mockCreatePath("SCI")
    const r = await createLease("society-1", habitation)
    expect(r.success).toBe(true)
    expect(r.data?.warnings[0]).toContain("SCI familiale")
  })

  it("refuse un bail commercial de moins de 9 ans", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    mockCreatePath("SCI")
    const r = await createLease("society-1", { ...habitation, leaseType: "COMMERCIAL_369", durationMonths: 72, vatApplicable: true, vatRate: 20 } as CreateLeaseInput)
    expect(r.success).toBe(false)
    expect(r.error).toContain("L145-4")
  })
})

describe("updateLease — contrôles légaux (B10)", () => {
  const existing = {
    id: LOT_ID, societyId: "society-1", leaseType: "HABITATION", baseRentHT: 800, currentRentHT: 800,
    depositAmount: 800, durationMonths: 36, paymentFrequency: "MENSUEL", billingTerm: "A_ECHOIR",
    vatApplicable: false, status: "EN_COURS", indexType: null, indexationRegime: null, revisionFrequency: 12,
    revisionDateBasis: null, revisionCustomMonth: null, revisionCustomDay: null, indexationFloorPct: null, indexationCapPct: null,
  }

  it("refuse une modification qui crée une anomalie", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(existing as never)
    prismaMock.society.findFirst.mockResolvedValue({ legalForm: "PERSONNE_PHYSIQUE" } as never)
    const r = await updateLease("society-1", { id: LOT_ID, depositAmount: 2000 })
    expect(r.success).toBe(false)
    expect(prismaMock.lease.update).not.toHaveBeenCalled()
  })

  it("n'empêche pas d'éditer un bail ancien déjà non conforme (avertissement)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue({ ...existing, depositAmount: 2000 } as never)
    prismaMock.society.findFirst.mockResolvedValue({ legalForm: "PERSONNE_PHYSIQUE" } as never)
    prismaMock.lease.update.mockResolvedValue({} as never)
    const r = await updateLease("society-1", { id: LOT_ID, baseRentHT: 820 })
    expect(r.success).toBe(true)
    expect(r.data?.warnings.some((w) => w.startsWith("Anomalie existante"))).toBe(true)
  })

  it("ne contrôle pas un simple changement de statut", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue({ ...existing, depositAmount: 5000 } as never)
    prismaMock.lease.update.mockResolvedValue({} as never)
    const r = await updateLease("society-1", { id: LOT_ID, status: "EN_NEGOCIATION" })
    expect(r.success).toBe(true)
    expect(r.data?.warnings).toEqual([])
  })
})
