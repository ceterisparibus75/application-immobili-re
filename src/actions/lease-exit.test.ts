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

  it("sous-location (art. 8) : ni date limite de restitution du dépôt ni mention de l'art. 22", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue({ ...exitLease, leaseType: "SOUS_LOCATION" } as never)
    prismaMock.invoice.findMany.mockResolvedValue([] as never)
    prismaMock.lease.updateMany.mockResolvedValue({ count: 1 } as never)
    prismaMock.invoice.create.mockResolvedValue({ id: "inv-final" } as never)

    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-04-15", inventoryConforms: false })

    expect(r.success).toBe(true)
    expect(r.data?.depositRefundDueDate).toBeNull()
    const event = prismaMock.legalEvent.create.mock.calls.at(-1)![0] as { data: { description: string; dueDate: Date | null } }
    expect(event.data.dueDate).toBeNull()
    expect(event.data.description).not.toContain("art. 22")
    expect(event.data.description).not.toContain("sous deux mois")
    expect(event.data.description).toContain("Restitution du dépôt de garantie selon le contrat de sous-location")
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
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never)
    prismaMock.invoice.deleteMany.mockResolvedValue({ count: 1 } as never)

    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-04-15", inventoryConforms: true })

    expect(r.success).toBe(true)
    expect(r.data?.warnings).toEqual([])
    expect(r.data?.finalInvoiceId).toBe("draft-avril")
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    const update = prismaMock.invoice.updateMany.mock.calls[0][0] as { where: { id: string; status: string }; data: { totalHT: number } }
    // A276 : réécriture conditionnée au statut BROUILLON, dans la transaction.
    expect(update.where).toEqual({ id: "draft-avril", societyId: "society-1", status: "BROUILLON" })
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
      prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never)

      const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-12-20", inventoryConforms: true })

      expect(r.data?.scheduled).toBe(true)
      expect(prismaMock.lot.updateMany).not.toHaveBeenCalled()
      const update = prismaMock.invoice.updateMany.mock.calls[0][0] as { data: { totalHT: number } }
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

  it("sous-location (art. 8) : congé sans préavis calculé, journal sans « 0 mois »", async () => {
    const { createAuditLog } = await import("@/lib/audit")
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: "tenant-1", leaseType: "SOUS_LOCATION", status: "EN_COURS", isFurnished: true,
      startDate: d("2026-01-01"), endDate: d("2027-07-01"), durationMonths: 18, exitDate: null,
      society: { naturalPersonLessor: true },
    } as never)
    prismaMock.legalEvent.create.mockResolvedValue({ id: "evt-2" } as never)
    const r = await recordLeaseNotice("society-1", { leaseId: LEASE_ID, givenBy: "LOCATAIRE", noticeDate: "2026-03-10" })
    expect(r.success).toBe(true)
    expect(r.data?.exitDate).toBeNull()
    const event = prismaMock.legalEvent.create.mock.calls.at(-1)![0] as { data: { description: string; dueDate: Date | null } }
    expect(event.data.dueDate).toBeNull()
    expect(event.data.description).toContain("Préavis : délais prévus au contrat de sous-location (art. 8 de la loi du 6 juillet 1989).")
    expect(event.data.description).not.toContain("0 mois")
    const details = (vi.mocked(createAuditLog).mock.calls.at(-1)![0] as { details: Record<string, unknown> }).details
    expect(details.noticeMonths).toBeNull()
    expect(details.contractual).toBe(true)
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
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: "tenant-1", leaseType: "HABITATION", currentRentHT: 900, paymentFrequency: "MENSUEL",
      depositAmount: 900, depositMovements: [], legalEvents: [],
    } as never)
    prismaMock.invoice.findMany.mockResolvedValue([])
    prismaMock.depositMovement.create.mockResolvedValue({ id: "mv-1" } as never)
    const r = await addDepositRetention("society-1", { leaseId: LEASE_ID, reason: "Peinture", amount: 200 })
    expect(r.success).toBe(true)
    expect(prismaMock.depositMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { leaseId: LEASE_ID, type: "RETENUE", amount: 200, reason: "Peinture" } }),
    )
  })

  it("deleteDepositMovement refuse un mouvement d'une autre société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1", { baux: ["delete"] })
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

describe("A27 — état du dépôt recalculé à chaque mouvement", () => {
  // Dépôt de 1 000 €, restitution de 400 € (01/02) puis de 600 € (10/02) : dossier résolu.
  // Échéance de restitution au 15/02/2026, solde locataire nul, aucune facture en brouillon.
  const refund400 = { id: "mv-400", type: "RESTITUTION_PARTIELLE", amount: 400, reason: null, createdAt: d("2026-02-01") }
  const refund600 = { id: "mv-600", type: "RESTITUTION_TOTALE", amount: 600, reason: null, createdAt: d("2026-02-10") }
  const exitEvent = { id: "evt-exit", type: "AUTRE", title: "Sortie du locataire", eventDate: d("2026-01-15"), dueDate: d("2026-02-15"), description: null, status: "RESOLU" }
  const leaseWith = (movements: unknown[]) => ({
    id: LEASE_ID, tenantId: "tenant-1", leaseType: "HABITATION", status: "RESILIE", exitDate: d("2026-01-15"),
    currentRentHT: 900, paymentFrequency: "MENSUEL", depositAmount: 1000,
    depositMovements: movements,
    legalEvents: [exitEvent],
  })

  let inTransaction = false
  const writesInTransaction: string[] = []
  const writesOutside: string[] = []
  const track = (name: string) => () => {
    ;(inTransaction ? writesInTransaction : writesOutside).push(name)
    return Promise.resolve({ count: 1 }) as never
  }

  beforeEach(async () => {
    const { computeTenantBalances } = await import("@/lib/tenant-balances")
    vi.mocked(computeTenantBalances).mockResolvedValue(new Map([["tenant-1", 0]]))
    inTransaction = false
    writesInTransaction.length = 0
    writesOutside.length = 0
    prismaMock.$transaction.mockImplementation((async (callback: (tx: typeof prismaMock) => unknown) => {
      inTransaction = true
      try {
        return await callback(prismaMock)
      } finally {
        inTransaction = false
      }
    }) as never)
    prismaMock.depositMovement.delete.mockImplementation(track("depositMovement.delete"))
    prismaMock.lease.updateMany.mockImplementation(track("lease.updateMany"))
    prismaMock.legalEvent.updateMany.mockImplementation(track("legalEvent.updateMany"))
    prismaMock.depositMovement.updateMany.mockImplementation(track("depositMovement.updateMany"))
    prismaMock.invoice.findMany.mockResolvedValue([])
  })

  it("supprimer la restitution de 400 € rouvre le dossier, remonte le reste dû et réactive le retard", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1", { baux: ["delete"] })
    prismaMock.depositMovement.findFirst.mockResolvedValue({ ...refund400, leaseId: LEASE_ID, lease: { tenantId: "tenant-1" } } as never)
    prismaMock.lease.findFirst.mockResolvedValue(leaseWith([refund600]) as never)

    const r = await deleteDepositMovement("society-1", "mv-400")
    expect(r).toEqual({ success: true })

    // Dossier rouvert : plus résolu tant que le reste à restituer n'est pas nul.
    expect(prismaMock.legalEvent.updateMany).toHaveBeenCalledWith({
      where: { id: "evt-exit", societyId: "society-1" },
      data: { status: "EN_COURS", resolvedAt: null, resolvedNote: null },
    })
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith({
      where: { id: LEASE_ID, societyId: "society-1" },
      data: { depositReturnAmount: 600, depositReturnedAt: null },
    })
    // La restitution de 600 € ne solde plus le dépôt : elle redevient partielle.
    expect(prismaMock.depositMovement.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["mv-600"] }, leaseId: LEASE_ID },
      data: { type: "RESTITUTION_PARTIELLE" },
    })
    // Suppression et recalcul dans la même transaction.
    expect(writesOutside).toEqual([])
    expect(writesInTransaction).toEqual(expect.arrayContaining(["depositMovement.delete", "legalEvent.updateMany", "lease.updateMany"]))

    // Synthèse : reste dû de 400 € (+ majoration) et indicateur de retard actif.
    mockAuthSession(UserRole.LECTURE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue(leaseWith([refund600]) as never)
    const summary = await getLeaseExitSummary("society-1", LEASE_ID)
    expect(summary!.statement.remainingToRefund).toBe(400 + summary!.latePenalty.amount)
    expect(summary!.depositOverdue).toBe(true)
  })

  it("supprimer les deux restitutions rouvre aussi le dossier et efface la date de restitution", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1", { baux: ["delete"] })
    prismaMock.depositMovement.findFirst.mockResolvedValue({ ...refund600, leaseId: LEASE_ID, lease: { tenantId: "tenant-1" } } as never)
    prismaMock.lease.findFirst.mockResolvedValue(leaseWith([]) as never)

    const r = await deleteDepositMovement("society-1", "mv-600")
    expect(r).toEqual({ success: true })
    expect(prismaMock.legalEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "EN_COURS", resolvedAt: null, resolvedNote: null } }),
    )
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { depositReturnAmount: null, depositReturnedAt: null } }),
    )

    mockAuthSession(UserRole.LECTURE, "society-1")
    prismaMock.lease.findFirst.mockResolvedValue(leaseWith([]) as never)
    const summary = await getLeaseExitSummary("society-1", LEASE_ID)
    expect(summary!.statement.remainingToRefund).toBe(1000 + summary!.latePenalty.amount)
    expect(summary!.depositOverdue).toBe(true)
  })

  it("une restitution qui solde le dépôt résout le dossier dans la même transaction", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    prismaMock.lease.findFirst
      // loadExitSummary avant la restitution : seule la restitution de 400 € existe
      .mockResolvedValueOnce({ ...leaseWith([refund400]), legalEvents: [{ ...exitEvent, status: "EN_COURS" }] } as never)
      // recalcul dans la transaction, après création de la restitution de 600 €
      .mockResolvedValueOnce({ ...leaseWith([refund400, { ...refund600 }]), legalEvents: [{ ...exitEvent, status: "EN_COURS" }] } as never)
    prismaMock.depositMovement.create.mockImplementation((() => {
      ;(inTransaction ? writesInTransaction : writesOutside).push("depositMovement.create")
      return Promise.resolve({ id: "mv-600" })
    }) as never)

    const r = await recordDepositRefund("society-1", { leaseId: LEASE_ID, amount: 600, refundedAt: "2026-02-10" })
    expect(r.success).toBe(true)
    expect(prismaMock.legalEvent.updateMany).toHaveBeenCalledWith({
      where: { id: "evt-exit", societyId: "society-1" },
      data: { status: "RESOLU", resolvedAt: d("2026-02-10"), resolvedNote: "Dépôt de garantie restitué le 10/02/2026" },
    })
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { depositReturnAmount: 1000, depositReturnedAt: d("2026-02-10") } }),
    )
    expect(writesOutside).toEqual([])
  })
})

describe("A281 — restitution supérieure au reste à restituer", () => {
  // Dépôt de 900 €, retenue de 200 € : reste à restituer 700 € (sortie le 15/11/2026,
  // restitution le 01/12/2026, avant l'échéance : aucune majoration).
  const lease900 = {
    id: LEASE_ID, tenantId: "tenant-1", leaseType: "HABITATION", status: "RESILIE", exitDate: d("2026-11-15"),
    currentRentHT: 900, paymentFrequency: "MENSUEL", depositAmount: 900,
    depositMovements: [{ id: "mv-ret", type: "RETENUE", amount: 200, reason: "Peinture", createdAt: d("2026-11-20") }],
    legalEvents: [{ id: "evt-exit", type: "AUTRE", title: "Sortie du locataire", eventDate: d("2026-11-15"), dueDate: d("2026-12-15"), description: null, status: "EN_COURS" }],
  }

  beforeEach(async () => {
    const { computeTenantBalances } = await import("@/lib/tenant-balances")
    vi.mocked(computeTenantBalances).mockResolvedValue(new Map([["tenant-1", 0]]))
    prismaMock.invoice.findMany.mockResolvedValue([])
    prismaMock.lease.findFirst.mockResolvedValue(lease900 as never)
    prismaMock.depositMovement.create.mockResolvedValue({ id: "mv-new" } as never)
  })

  it("900 € demandés pour 700 € restants : refus sans confirmation, dépassement de 200 € chiffré, rien d'écrit", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    const r = await recordDepositRefund("society-1", { leaseId: LEASE_ID, amount: 900, refundedAt: "2026-12-01" })
    expect(r.success).toBe(false)
    expect(r.depassementRestitution).toEqual({ resteARestituer: 700, montant: 900, depassement: 200 })
    expect(r.error).toMatch(/dépasse le reste à restituer.*débiteur/)
    expect(prismaMock.depositMovement.create).not.toHaveBeenCalled()
  })

  it("dépassement confirmé explicitement : restitution enregistrée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    const r = await recordDepositRefund("society-1", { leaseId: LEASE_ID, amount: 900, refundedAt: "2026-12-01", confirmerDepassement: true })
    expect(r.success).toBe(true)
    expect(prismaMock.depositMovement.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ amount: 900 }) }))
  })

  it("montant égal au reste à restituer : aucune confirmation demandée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    const r = await recordDepositRefund("society-1", { leaseId: LEASE_ID, amount: 700, refundedAt: "2026-12-01" })
    expect(r.success).toBe(true)
    expect(r.depassementRestitution).toBeUndefined()
  })
})

describe("R21 — sous-location : motif de majoration jamais écrit, date de mise en ligne lue hors transaction", () => {
  // Sous-location de 1 000 €/mois, dépôt 800 €, sortie avec une ancienne échéance au
  // 01/11/2026 : restitution tardive du 21/12/2026 (l'ancienne règle aurait ajouté 200 €).
  const subLease = {
    id: LEASE_ID, tenantId: "tenant-1", leaseType: "SOUS_LOCATION", status: "RESILIE", exitDate: d("2026-10-01"),
    currentRentHT: 1000, paymentFrequency: "MENSUEL", depositAmount: 800,
    depositMovements: [{ id: "mv-enc", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: d("2025-01-01") }],
    legalEvents: [{ id: "evt-exit", type: "AUTRE", title: "Sortie du locataire", eventDate: d("2026-10-01"), dueDate: d("2026-11-01"), description: null, status: "EN_COURS" }],
  }
  let inTransaction = false
  const settingReads: boolean[] = []

  beforeEach(async () => {
    const { resetSubleaseCutoverCacheForTests } = await import("@/lib/sublease-penalty-cutover")
    resetSubleaseCutoverCacheForTests()
    const { computeTenantBalances } = await import("@/lib/tenant-balances")
    vi.mocked(computeTenantBalances).mockResolvedValue(new Map([["tenant-1", 0]]))
    inTransaction = false
    settingReads.length = 0
    prismaMock.$transaction.mockImplementation((async (callback: (tx: typeof prismaMock) => unknown) => {
      inTransaction = true
      try {
        return await callback(prismaMock)
      } finally {
        inTransaction = false
      }
    }) as never)
    prismaMock.appSetting.findUnique.mockImplementation((() => {
      settingReads.push(inTransaction)
      // Valeur absente : rien n'est gardé en mémoire, chaque lecture est observée.
      return Promise.resolve(null)
    }) as never)
    prismaMock.invoice.findMany.mockResolvedValue([])
    prismaMock.lease.findFirst.mockResolvedValue(subLease as never)
    prismaMock.depositMovement.create.mockResolvedValue({ id: "mv-new" } as never)
  })

  it("restitution tardive d'une sous-location : motif sans « majoration de retard »", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    const r = await recordDepositRefund("society-1", { leaseId: LEASE_ID, amount: 800, refundedAt: "2026-12-21" })
    expect(r.success).toBe(true)
    const data = (prismaMock.depositMovement.create.mock.calls[0][0] as { data: { reason: string } }).data
    expect(data.reason).toBe("Restitution du 21/12/2026")
    expect(data.reason).not.toMatch(/majoration/i)
  })

  it("date de mise en ligne lue avant la transaction, jamais dedans", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
    await recordDepositRefund("society-1", { leaseId: LEASE_ID, amount: 800, refundedAt: "2026-12-21" })
    prismaMock.depositMovement.findFirst.mockResolvedValue({
      id: "mv-x", leaseId: LEASE_ID, type: "RETENUE", amount: 10, lease: { tenantId: "tenant-1", leaseType: "SOUS_LOCATION" },
    } as never)
    await deleteDepositMovement("society-1", "mv-x")
    expect(settingReads.length).toBeGreaterThan(0)
    expect(settingReads).not.toContain(true)
  })
})
