import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({ storage: { from: vi.fn() } })) }))
vi.mock("@/lib/encryption", () => ({ encrypt: vi.fn((v: string) => v), decrypt: vi.fn((v: string) => v) }))
vi.mock("@/lib/env", () => ({ env: process.env }))
vi.mock("@/lib/tenant-balances", () => ({ computeTenantBalances: vi.fn().mockResolvedValue(new Map([["tenant-1", 120]])) }))

import {
  addDepositRetention,
  deleteDepositMovement,
  getLeaseExitSummary,
  recordDepositRefund,
  recordLeaseExit,
  recordLeaseNotice,
} from "./lease-exit"

const LEASE_ID = "clh3x2z4k0000qh8g7z1y2v3t"
const d = (s: string) => new Date(`${s}T00:00:00.000Z`)

const exitLease = {
  id: LEASE_ID,
  tenantId: "tenant-1",
  leaseType: "HABITATION",
  status: "EN_COURS",
  startDate: d("2024-01-01"),
  entryDate: null,
  endDate: null,
  exitDate: null,
  currentRentHT: 900,
  progressiveRent: null,
  rentFreeMonths: 0,
  paymentFrequency: "MENSUEL",
  billingAnchorMonth: null,
  billingAnchorDay: null,
  vatApplicable: false,
  vatRate: 0,
  lot: { number: "12", building: { name: "Résidence A" } },
  leaseLots: [{ lotId: "lot-1" }],
  chargeProvisions: [{ label: "Provision sur charges", monthlyAmount: 60, vatRate: 0, startDate: d("2024-01-01"), endDate: null }],
  rentSteps: [],
  rentRevisions: [],
  amendments: [],
}

beforeEach(() => {
  prismaMock.$transaction.mockImplementation((async (callback: (tx: typeof prismaMock) => unknown) => callback(prismaMock)) as never)
})

describe("recordLeaseExit", () => {
  it("refuse un utilisateur non authentifié", async () => {
    mockUnauthenticated()
    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-04-15", inventoryConforms: true })
    expect(r).toEqual({ success: false, error: "Non authentifié" })
  })

  it("refuse le rôle LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-04-15", inventoryConforms: true })
    expect(r.success).toBe(false)
    expect(prismaMock.lease.updateMany).not.toHaveBeenCalled()
  })

  it("refuse le bail d'une autre société (anti-IDOR)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue(null)
    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-04-15", inventoryConforms: true })
    expect(r).toEqual({ success: false, error: "Bail introuvable" })
    expect(prismaMock.lease.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: LEASE_ID, societyId: "society-1", deletedAt: null }) }),
    )
    expect(prismaMock.lease.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
  })

  it("résilie le bail, libère les lots et crée la facture de sortie au prorata en brouillon", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue(exitLease as never)
    prismaMock.invoice.findMany.mockResolvedValue([] as never)
    prismaMock.lease.updateMany.mockResolvedValue({ count: 1 } as never)
    prismaMock.invoice.create.mockResolvedValue({ id: "inv-final" } as never)

    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-04-15", inventoryConforms: false })

    expect(r.success).toBe(true)
    expect(r.data?.finalInvoiceId).toBe("inv-final")
    // EDL non conforme : 2 mois
    expect(r.data?.depositRefundDueDate).toBe(d("2026-06-15").toISOString())
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: LEASE_ID, societyId: "society-1" }),
        data: { status: "RESILIE", exitDate: d("2026-04-15") },
      }),
    )
    expect(prismaMock.lot.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["lot-1"] }, building: { societyId: "society-1" } }, data: { status: "VACANT", currentRent: null } }),
    )
    const invoiceData = prismaMock.invoice.create.mock.calls[0][0].data as { status: string; totalHT: number; leaseId: string; societyId: string }
    expect(invoiceData.status).toBe("BROUILLON")
    expect(invoiceData.societyId).toBe("society-1")
    // 15/30 jours : 450 € de loyer + 30 € de provisions
    expect(invoiceData.totalHT).toBe(480)
    expect(prismaMock.legalEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ title: "Sortie du locataire", dueDate: d("2026-06-15") }) }),
    )
  })

  it("ne refacture pas une période déjà facturée et signale l'avoir à émettre", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue(exitLease as never)
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "inv-avril", invoiceNumber: "F-2026-0042", status: "VALIDEE", totalHT: 960, totalTTC: 960, leaseId: LEASE_ID, periodStart: d("2026-04-01"), periodEnd: d("2026-04-30"), creditNotes: [] },
    ] as never)
    prismaMock.lease.updateMany.mockResolvedValue({ count: 1 } as never)

    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-04-15", inventoryConforms: true })

    expect(r.success).toBe(true)
    expect(r.data?.finalInvoiceId).toBeNull()
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    expect(r.data?.warnings[0]).toContain("F-2026-0042")
    expect(r.data?.warnings[0]).toContain("480,00")
  })

  it("A78 : un brouillon de la période n'est pas une facture émise — il est mis à jour au prorata, sans avoir", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue(exitLease as never)
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "draft-avril", invoiceNumber: null, status: "BROUILLON", totalHT: 960, totalTTC: 960, leaseId: LEASE_ID, periodStart: d("2026-04-01"), periodEnd: d("2026-04-30"), creditNotes: [] },
      { id: "draft-mai", invoiceNumber: null, status: "BROUILLON", totalHT: 960, totalTTC: 960, leaseId: LEASE_ID, periodStart: d("2026-05-01"), periodEnd: d("2026-05-31"), creditNotes: [] },
    ] as never)
    prismaMock.lease.updateMany.mockResolvedValue({ count: 1 } as never)

    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-04-15", inventoryConforms: true })

    expect(r.success).toBe(true)
    expect(r.data?.warnings).toEqual([])
    expect(r.data?.finalInvoiceId).toBe("draft-avril")
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    const update = prismaMock.invoice.update.mock.calls[0][0] as { where: { id: string }; data: { totalHT: number } }
    expect(update.where.id).toBe("draft-avril")
    // 15/30 j. : 450 € de loyer + 30 € de provisions
    expect(update.data.totalHT).toBe(480)
    // Brouillon d'une période postérieure à la sortie : supprimé.
    expect(prismaMock.invoice.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["draft-mai"] }, societyId: "society-1", status: "BROUILLON" },
    })
  })

  describe("A77 : sortie datée dans le futur", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date("2026-12-15T10:00:00.000Z"))
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it("programme la sortie : bail actif, lot occupé, aucune résiliation ni facture avant la période", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
      prismaMock.lease.findFirst.mockResolvedValue(exitLease as never)
      prismaMock.invoice.findMany.mockResolvedValue([] as never)
      prismaMock.lease.updateMany.mockResolvedValue({ count: 1 } as never)

      const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2027-03-20", inventoryConforms: true })

      expect(r.success).toBe(true)
      expect(r.data?.scheduled).toBe(true)
      expect(prismaMock.lease.updateMany).toHaveBeenCalledWith({
        where: { id: LEASE_ID, societyId: "society-1", status: { not: "RESILIE" }, exitDate: null },
        data: { exitDate: d("2027-03-20") },
      })
      const leaseUpdates = prismaMock.lease.updateMany.mock.calls.map((c) => c[0].data)
      expect(leaseUpdates).not.toContainEqual(expect.objectContaining({ status: "RESILIE" }))
      expect(prismaMock.lot.updateMany).not.toHaveBeenCalled()
      expect(prismaMock.leaseTenantHistory.updateMany).not.toHaveBeenCalled()
      // La tâche quotidienne facturera mars au prorata le moment venu.
      expect(prismaMock.invoice.create).not.toHaveBeenCalled()
      expect(prismaMock.legalEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ title: "Sortie du locataire", description: expect.stringContaining("Sortie programmée") }),
        }),
      )
    })

    it("sortie programmée dans la période en cours : le brouillon déjà généré est proratisé", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
      prismaMock.lease.findFirst.mockResolvedValue(exitLease as never)
      prismaMock.invoice.findMany.mockResolvedValue([
        { id: "draft-dec", invoiceNumber: null, status: "BROUILLON", totalHT: 960, totalTTC: 960, leaseId: LEASE_ID, periodStart: d("2026-12-01"), periodEnd: d("2026-12-31"), creditNotes: [] },
      ] as never)
      prismaMock.lease.updateMany.mockResolvedValue({ count: 1 } as never)

      const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-12-20", inventoryConforms: true })

      expect(r.data?.scheduled).toBe(true)
      expect(prismaMock.lot.updateMany).not.toHaveBeenCalled()
      const update = prismaMock.invoice.update.mock.calls[0][0] as { data: { totalHT: number } }
      // 20/31 j. de 900 € + 60 €
      expect(update.data.totalHT).toBe(619.36)
    })

    it("refuse une deuxième sortie quand une sortie est déjà programmée", async () => {
      mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
      prismaMock.lease.findFirst.mockResolvedValue({ ...exitLease, exitDate: d("2027-03-20") } as never)
      const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2027-04-01", inventoryConforms: true })
      expect(r).toEqual({ success: false, error: "Une sortie est déjà enregistrée au 20/03/2027" })
    })
  })

  it("refuse un bail déjà résilié", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue({ ...exitLease, status: "RESILIE" } as never)
    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-04-15", inventoryConforms: true })
    expect(r).toEqual({ success: false, error: "Ce bail est déjà résilié" })
  })
})

describe("recordLeaseNotice", () => {
  it("refuse le bail d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue(null)
    const r = await recordLeaseNotice("society-1", { leaseId: LEASE_ID, givenBy: "LOCATAIRE", noticeDate: "2026-03-10" })
    expect(r).toEqual({ success: false, error: "Bail introuvable" })
    expect(prismaMock.legalEvent.create).not.toHaveBeenCalled()
  })

  it("enregistre un congé du locataire avec préavis réduit", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: "tenant-1", leaseType: "HABITATION", status: "EN_COURS",
      startDate: d("2024-01-01"), endDate: d("2027-01-01"), durationMonths: 36, exitDate: null,
    } as never)
    prismaMock.legalEvent.create.mockResolvedValue({ id: "evt-1" } as never)
    const r = await recordLeaseNotice("society-1", {
      leaseId: LEASE_ID, givenBy: "LOCATAIRE", noticeDate: "2026-03-10", reducedNotice: true, reducedReason: "ZONE_TENDUE",
    })
    expect(r.success).toBe(true)
    expect(r.data?.exitDate).toBe(d("2026-04-10").toISOString())
    expect(prismaMock.legalEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ societyId: "society-1", type: "CONGE", status: "EN_COURS" }) }),
    )
  })

  it("exige le motif du préavis réduit", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    const r = await recordLeaseNotice("society-1", { leaseId: LEASE_ID, givenBy: "LOCATAIRE", noticeDate: "2026-03-10", reducedNotice: true })
    expect(r.success).toBe(false)
    expect(r.error).toContain("motif")
  })
})

describe("dépôt de garantie", () => {
  it("addDepositRetention refuse le bail d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue(null)
    const r = await addDepositRetention("society-1", { leaseId: LEASE_ID, reason: "Peinture", amount: 200 })
    expect(r).toEqual({ success: false, error: "Bail introuvable" })
    expect(prismaMock.depositMovement.create).not.toHaveBeenCalled()
  })

  it("addDepositRetention crée une retenue motivée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue({ id: LEASE_ID, tenantId: "tenant-1" } as never)
    prismaMock.depositMovement.create.mockResolvedValue({ id: "mv-1" } as never)
    const r = await addDepositRetention("society-1", { leaseId: LEASE_ID, reason: "Peinture", amount: 200 })
    expect(r.success).toBe(true)
    expect(prismaMock.depositMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { leaseId: LEASE_ID, type: "RETENUE", amount: 200, reason: "Peinture" } }),
    )
  })

  it("deleteDepositMovement refuse un mouvement d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.depositMovement.findFirst.mockResolvedValue(null)
    const r = await deleteDepositMovement("society-1", "mv-other")
    expect(r).toEqual({ success: false, error: "Mouvement introuvable" })
    expect(prismaMock.depositMovement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "mv-other", lease: { societyId: "society-1", deletedAt: null } } }),
    )
    expect(prismaMock.depositMovement.delete).not.toHaveBeenCalled()
  })

  it("recordDepositRefund refuse un bail sans sortie enregistrée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: "tenant-1", leaseType: "HABITATION", status: "EN_COURS", exitDate: null,
      currentRentHT: 900, paymentFrequency: "MENSUEL", depositAmount: 900, depositMovements: [], legalEvents: [],
    } as never)
    prismaMock.invoice.findMany.mockResolvedValue([])
    const r = await recordDepositRefund("society-1", { leaseId: LEASE_ID, amount: 500, refundedAt: "2026-05-01" })
    expect(r.success).toBe(false)
    expect(prismaMock.depositMovement.create).not.toHaveBeenCalled()
  })
})

describe("getLeaseExitSummary", () => {
  it("retourne null sans accès à la société", async () => {
    mockUnauthenticated()
    expect(await getLeaseExitSummary("society-1", LEASE_ID)).toBeNull()
  })

  it("calcule le solde de tout compte et la majoration de retard", async () => {
    mockAuthSession(UserRole.LECTURE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: "tenant-1", leaseType: "HABITATION", status: "RESILIE", exitDate: d("2026-01-15"),
      currentRentHT: 900, paymentFrequency: "MENSUEL", depositAmount: 900,
      depositMovements: [{ id: "mv-1", type: "RETENUE", amount: 200, reason: "Peinture", createdAt: d("2026-01-20") }],
      legalEvents: [{ id: "e1", type: "AUTRE", title: "Sortie du locataire", eventDate: d("2026-01-15"), dueDate: d("2026-02-15"), description: null, status: "EN_COURS" }],
    } as never)
    prismaMock.invoice.findMany.mockResolvedValue([{ id: "inv-final", totalTTC: 300, periodStart: d("2026-01-01"), periodEnd: d("2026-01-15") }] as never)
    const summary = await getLeaseExitSummary("society-1", LEASE_ID)
    expect(summary).not.toBeNull()
    // 900 − 200 − (120 + 300) = 280, + majoration (dépassement > 0 mois au 14/12/2026)
    expect(summary!.statement.totalRetentions).toBe(200)
    expect(summary!.statement.balanceDue).toBe(420)
    expect(summary!.depositOverdue).toBe(true)
    expect(summary!.latePenalty.amount).toBeGreaterThan(0)
    expect(summary!.statement.remainingToRefund).toBe(280 + summary!.latePenalty.amount)
  })
})
