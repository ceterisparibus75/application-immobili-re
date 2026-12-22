import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({
  createAuditLog: vi.fn().mockResolvedValue(undefined),
}))
const emailMocks = vi.hoisted(() => ({
  sendRevisionNotificationEmail: vi.fn(),
}))
vi.mock("@/lib/email", () => emailMocks)
const pdfMocks = vi.hoisted(() => ({
  renderRevisionLetterPdf: vi.fn().mockResolvedValue(Buffer.from("%PDF-test")),
  revisionLetterFileName: vi.fn().mockReturnValue("revision-loyer.pdf"),
}))
vi.mock("@/lib/revision-letter-pdf", () => pdfMocks)

import { createAuditLog } from "@/lib/audit"
import {
  getPendingRevisions,
  validateRevision,
  rejectRevision,
  renounceRevision,
  recalculateRevision,
  createManualRevision,
  markRevisionNotified,
  sendRevisionNotification,
  getLeaseIndexationOverview,
} from "./rent-revision"

const VALID_CUID = "clh3x2z4k0000qh8g7z1y2v3t"
const LEASE_CUID = "clh3x2z4k0001qh8g7z1y2v3t"
const SOCIETY_ID = "society-1"
const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)

function leaseRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: LEASE_CUID,
    societyId: SOCIETY_ID,
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    indexationRegime: null,
    indexType: "ILC",
    baseIndexValue: 100,
    baseIndexQuarter: "T1 2023",
    initialIndexValue: 100,
    initialIndexQuarter: "T1 2023",
    currentRentHT: 1000,
    baseRentHT: 1000,
    startDate: d(2023, 7, 1),
    entryDate: null,
    revisionFrequency: 12,
    revisionDateBasis: "DATE_SIGNATURE",
    revisionCustomMonth: null,
    revisionCustomDay: null,
    fixedAnnualIndexationRate: null,
    tenantIsSme: false,
    comparisonIndexMode: null,
    lastRevisionCheckAt: null,
    lastRevisionCheckError: null,
    lot: { number: "A1", dpeClass: null, building: { name: "Immeuble A", postalCode: "75011", diagnostics: [] } },
    rentRevisions: [],
    ...overrides,
  }
}

function pendingRevision(overrides: Record<string, unknown> = {}) {
  return {
    id: VALID_CUID,
    leaseId: LEASE_CUID,
    status: "PROPOSEE",
    isValidated: false,
    scheduledDate: d(2024, 7, 1),
    effectiveDate: d(2024, 7, 1),
    previousRentHT: 1000,
    newRentHT: 1040,
    indexType: "ILC",
    baseIndexValue: 100,
    newIndexValue: 104,
    referenceQuarter: 1,
    referenceYear: 2024,
    formula: "1000.00 × (104 [T1 2024] / 100) = 1040.00 [+4.00%]",
    notifiedAt: null,
    lease: { id: LEASE_CUID, status: "EN_COURS", currentRentHT: 1000, leaseType: "COMMERCIAL_369", indexationRegime: null },
    ...overrides,
  }
}

const ILC = [
  { quarter: 1, year: 2023, value: 100 },
  { quarter: 1, year: 2024, value: 104 },
]

beforeEach(() => {
  prismaMock.lease.findFirst.mockResolvedValue({ currentRentHT: 1000, rentRevisions: [], amendments: [], rentSteps: [] } as never)
  vi.mocked(createAuditLog).mockClear()
  prismaMock.inseeIndex.findMany.mockResolvedValue(ILC as never)
})

afterEach(() => {
  vi.useRealTimers()
})

// ─── getPendingRevisions ─────────────────────────────────────────────────────

describe("getPendingRevisions", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getPendingRevisions(SOCIETY_ID)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si rôle LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await getPendingRevisions(SOCIETY_ID)
    expect(r.success).toBe(false)
  })

  it("ne lit que les révisions au statut PROPOSEE (les rejetées n'apparaissent plus)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findMany.mockResolvedValue([pendingRevision()] as never)
    const r = await getPendingRevisions(SOCIETY_ID)
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.findMany.mock.calls[0][0]?.where).toMatchObject({ status: "PROPOSEE" })
  })

  it("erreur générique si la base échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findMany.mockRejectedValue(new Error("DB"))
    const r = await getPendingRevisions(SOCIETY_ID)
    expect(r.error).toBe("Erreur lors de la récupération des révisions")
  })
})

// ─── validateRevision (I2, I4, C3) ───────────────────────────────────────────

describe("validateRevision", () => {
  beforeEach(() => {
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.lease.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.leaseRentStep.findMany.mockResolvedValue([])
  })

  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si rôle COMPTABLE", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(false)
  })

  it("erreur Zod si identifiant invalide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await validateRevision(SOCIETY_ID, "bad")
    expect(r.success).toBe(false)
  })

  it("erreur si révision introuvable ou déjà validée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(null)
    expect((await validateRevision(SOCIETY_ID, VALID_CUID)).error).toBe("Révision introuvable")
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision({ status: "VALIDEE", isValidated: true }) as never)
    expect((await validateRevision(SOCIETY_ID, VALID_CUID)).error).toBe("Cette révision est déjà validée")
  })

  it("I2 : refuse si un avenant a modifié le loyer depuis la proposition", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      pendingRevision({ lease: { id: LEASE_CUID, status: "EN_COURS", currentRentHT: 1100, leaseType: "COMMERCIAL_369", indexationRegime: null } }) as never,
    )
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(false)
    expect(r.error).toContain("a changé depuis la proposition")
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })

  it("I2 : refuse si le bail n'est plus en cours", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      pendingRevision({ lease: { id: LEASE_CUID, status: "RESILIE", currentRentHT: 1000, leaseType: "COMMERCIAL_369", indexationRegime: null } }) as never,
    )
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.error).toContain("n'est pas en cours")
  })

  it("relit après verrouillage et refuse un indice déjà validé sur une autre échéance", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision() as never)
    prismaMock.lease.findFirst.mockResolvedValue({currentRentHT:1000, amendments:[], rentSteps:[],
      rentRevisions:[pendingRevision({status:"VALIDEE", effectiveDate:d(2023,7,1), scheduledDate:d(2023,7,1),
        previousRentHT:990, newRentHT:1000})]} as never)
    const result = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(result.error).toContain("déjà appliquée")
    expect(prismaMock.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(prismaMock.lease.findFirst.mock.invocationCallOrder[0])
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
  })

  it("I2 : double validation concurrente → conflit, rien n'est écrit sur le bail", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 0 })
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.error).toBe("Cette révision a déjà été traitée")
    expect(prismaMock.lease.updateMany).not.toHaveBeenCalled()
  })

  it("I2 : loyer modifié entre la lecture et l'écriture → conflit dans la transaction", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision() as never)
    prismaMock.lease.updateMany.mockResolvedValue({ count: 0 })
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.error).toContain("rejetez cette révision et recalculez-la")
  })

  it("valide atomiquement et met à jour loyer + indice de base", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision() as never)
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(true)
    expect(r.data?.newRentHT).toBe(1040)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: VALID_CUID, status: "PROPOSEE" },
      data: expect.objectContaining({ status: "VALIDEE", isValidated: true, validatedBy: "user-1", effectiveDate: d(2024, 7, 1) }),
    })
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith({
      where: { id: LEASE_CUID, status: "EN_COURS", currentRentHT: 1000 },
      data: { currentRentHT: 1040, baseIndexValue: 104, baseIndexQuarter: "T1 2024" },
    })
  })

  it("C3 : taux fixe → l'indice de base du bail n'est pas écrasé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      pendingRevision({ indexType: "POURCENTAGE_FIXE", baseIndexValue: 100, newIndexValue: 102, newRentHT: 1020, referenceQuarter: null, referenceYear: null, formula: "1000.00 × (1 + 2%) = 1020.00" }) as never,
    )
    await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { currentRentHT: 1020 } }),
    )
  })

  it("I4 : habitation validée en retard → effet à la date de validation", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(d(2026, 4, 2))
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      pendingRevision({
        indexType: "IRL",
        scheduledDate: d(2026, 1, 1),
        effectiveDate: d(2026, 1, 1),
        lease: { id: LEASE_CUID, status: "EN_COURS", currentRentHT: 1000, leaseType: "HABITATION", indexationRegime: null },
      }) as never,
    )
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(true)
    expect(r.data?.effectiveDate).toBe(d(2026, 4, 2).toISOString())
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ effectiveDate: d(2026, 4, 2) }) }),
    )
  })

  it("I4 : habitation notifiée avant la validation → effet à la notification", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(d(2026, 4, 2))
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      pendingRevision({
        indexType: "IRL",
        scheduledDate: d(2026, 1, 1),
        effectiveDate: d(2026, 1, 1),
        notifiedAt: d(2026, 2, 10),
        lease: { id: LEASE_CUID, status: "EN_COURS", currentRentHT: 1000, leaseType: "HABITATION", indexationRegime: null },
      }) as never,
    )
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.data?.effectiveDate).toBe(d(2026, 2, 10).toISOString())
  })

  describe("A440 : gel DPE (logement F/G), décision du 16/12/2026", () => {
    // Bail vide de 3 ans conclu le 01/01/2024 (après le 24/08/2022) : gel applicable.
    const habitation = (lot: unknown, contract: Record<string, unknown> = {}) => ({
      id: LEASE_CUID, status: "EN_COURS", currentRentHT: 1000, leaseType: "HABITATION", indexationRegime: null, lot,
      startDate: d(2024, 1, 1), endDate: d(2027, 1, 1), durationMonths: 36, amendments: [],
      society: { naturalPersonLessor: false }, ...contract,
    })
    const frozenProposal = (overrides: Record<string, unknown> = {}) =>
      pendingRevision({
        indexType: "IRL", scheduledDate: d(2027, 1, 1), effectiveDate: d(2027, 1, 1), newRentHT: 1020,
        lease: habitation({ dpeClass: "F", building: { diagnostics: [] } }),
        ...overrides,
      })

    it("refuse la validation d'une hausse : rien n'est écrit", async () => {
      vi.useFakeTimers()
      vi.setSystemTime(d(2026, 12, 16))
      mockAuthSession(UserRole.GESTIONNAIRE)
      prismaMock.rentRevision.findFirst.mockResolvedValue(frozenProposal() as never)
      const r = await validateRevision(SOCIETY_ID, VALID_CUID)
      expect(r.success).toBe(false)
      expect(r.error).toBe("Hausse non applicable : logement classé F ou G (art. 17-1, III, loi du 6 juillet 1989)")
      expect(prismaMock.$transaction).not.toHaveBeenCalled()
      expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
      expect(prismaMock.lease.updateMany).not.toHaveBeenCalled()
    })

    it("classe G déduite du dernier diagnostic de l'immeuble : même refus", async () => {
      vi.useFakeTimers()
      vi.setSystemTime(d(2026, 12, 16))
      mockAuthSession(UserRole.GESTIONNAIRE)
      prismaMock.rentRevision.findFirst.mockResolvedValue(
        frozenProposal({
          lease: habitation({ dpeClass: null, building: { diagnostics: [{ type: "DPE", performedAt: d(2025, 3, 1), result: "Classe G" }] } }),
        }) as never,
      )
      const r = await validateRevision(SOCIETY_ID, VALID_CUID)
      expect(r.error).toContain("Hausse non applicable : logement classé F ou G")
    })

    it("contrat en cours conclu avant le 24/08/2022 et pas encore reconduit : la hausse est validée (art. 159, IV)", async () => {
      vi.useFakeTimers()
      vi.setSystemTime(d(2026, 12, 16))
      mockAuthSession(UserRole.GESTIONNAIRE)
      // Bail de 6 ans du 01/03/2021 (fin 01/03/2027) : gel seulement à la reconduction.
      prismaMock.rentRevision.findFirst.mockResolvedValue(
        frozenProposal({
          lease: habitation(
            { dpeClass: "F", building: { postalCode: "69003", diagnostics: [] } },
            { startDate: d(2021, 3, 1), endDate: d(2027, 3, 1), durationMonths: 72 },
          ),
          scheduledDate: d(2026, 12, 1), effectiveDate: d(2026, 12, 16),
        }) as never,
      )
      const r = await validateRevision(SOCIETY_ID, VALID_CUID)
      expect(r.success).toBe(true)
      expect(r.data?.newRentHT).toBe(1020)
    })

    it("renouvellement enregistré après le 24/08/2022 : nouveau contrat, hausse refusée", async () => {
      vi.useFakeTimers()
      vi.setSystemTime(d(2026, 12, 16))
      mockAuthSession(UserRole.GESTIONNAIRE)
      prismaMock.rentRevision.findFirst.mockResolvedValue(
        frozenProposal({
          lease: habitation(
            { dpeClass: "F", building: { postalCode: "69003", diagnostics: [] } },
            {
              startDate: d(2017, 1, 1), endDate: d(2029, 1, 1), durationMonths: 72,
              amendments: [{ amendmentType: "RENOUVELLEMENT", effectiveDate: d(2023, 1, 1) }],
            },
          ),
        }) as never,
      )
      const r = await validateRevision(SOCIETY_ID, VALID_CUID)
      expect(r.error).toBe("Hausse non applicable : logement classé F ou G (art. 17-1, III, loi du 6 juillet 1989)")
    })

    it("proposition sans hausse : reste validable", async () => {
      vi.useFakeTimers()
      vi.setSystemTime(d(2026, 12, 16))
      mockAuthSession(UserRole.GESTIONNAIRE)
      prismaMock.rentRevision.findFirst.mockResolvedValue(frozenProposal({ newRentHT: 1000, newIndexValue: 100 }) as never)
      const r = await validateRevision(SOCIETY_ID, VALID_CUID)
      expect(r.success).toBe(true)
    })

    it("témoin : classe D, la hausse est validée", async () => {
      vi.useFakeTimers()
      vi.setSystemTime(d(2026, 12, 16))
      mockAuthSession(UserRole.GESTIONNAIRE)
      prismaMock.rentRevision.findFirst.mockResolvedValue(
        frozenProposal({ lease: habitation({ dpeClass: "D", building: { diagnostics: [] } }) }) as never,
      )
      const r = await validateRevision(SOCIETY_ID, VALID_CUID)
      expect(r.success).toBe(true)
      expect(r.data?.newRentHT).toBe(1020)
    })

    it("la validation groupée, qui appelle validateRevision, remonte le refus", async () => {
      vi.useFakeTimers()
      vi.setSystemTime(d(2026, 12, 16))
      mockAuthSession(UserRole.GESTIONNAIRE)
      prismaMock.rentRevision.findFirst.mockResolvedValue(frozenProposal() as never)
      const { runSequentialValidation } = await import("@/lib/revision-bulk-validation")
      const impact = vi.fn()
      const [result] = await runSequentialValidation(
        [{ revisionId: VALID_CUID, leaseId: LEASE_CUID, tenantName: "Locataire" }],
        { validate: (id) => validateRevision(SOCIETY_ID, id), impact },
      )
      expect(result.ok).toBe(false)
      expect(result.error).toContain("Hausse non applicable : logement classé F ou G")
      expect(impact).not.toHaveBeenCalled()
    })
  })

  it("erreur générique si la base échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockRejectedValue(new Error("DB"))
    const r = await validateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.error).toBe("Erreur lors de la validation de la révision")
  })
})

// ─── rejectRevision / renounceRevision (I1, I14) ─────────────────────────────

describe("rejectRevision", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    expect((await rejectRevision(SOCIETY_ID, VALID_CUID, "Motif")).error).toBe("Non authentifié")
  })

  it("erreur Zod si identifiant invalide", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    expect((await rejectRevision(SOCIETY_ID, "bad", "Motif")).success).toBe(false)
  })

  it("erreur si introuvable ou déjà validée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(null)
    expect((await rejectRevision(SOCIETY_ID, VALID_CUID, "Motif")).error).toBe("Révision introuvable")
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision({ status: "VALIDEE" }) as never)
    expect((await rejectRevision(SOCIETY_ID, VALID_CUID, "Motif")).error).toBe("Impossible de rejeter une révision déjà validée")
  })

  it("I1 : passe au statut REJETEE (plus de suppression), motif et montants tracés", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 })
    const r = await rejectRevision(SOCIETY_ID, VALID_CUID, "Geste commercial")
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.delete).not.toHaveBeenCalled()
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: VALID_CUID, status: "PROPOSEE" },
      data: expect.objectContaining({ status: "REJETEE", isValidated: false, rejectedById: "user-1", rejectionReason: "Geste commercial" }),
    })
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        details: expect.objectContaining({ action: "reject", previousRentHT: 1000, newRentHT: 1040, reason: "Geste commercial" }),
      }),
    )
  })

  it("révision déjà traitée entre-temps → erreur", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 0 })
    expect((await rejectRevision(SOCIETY_ID, VALID_CUID, "Motif")).error).toBe("Cette révision a déjà été traitée")
  })

  it("rôle insuffisant", async () => {
    mockAuthSession(UserRole.LECTURE)
    expect((await rejectRevision(SOCIETY_ID, VALID_CUID, "Motif")).success).toBe(false)
  })

  it("motif obligatoire : vide ou blanc refusé sans écriture", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    expect((await rejectRevision(SOCIETY_ID, VALID_CUID, "   ")).error).toBe("Le motif du rejet est obligatoire")
    expect((await rejectRevision(SOCIETY_ID, VALID_CUID, null as unknown as string)).error).toBe(
      "Le motif du rejet est obligatoire",
    )
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
  })
})

describe("renounceRevision", () => {
  it("I1 : enregistre la renonciation (statut RENONCEE)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 })
    const r = await renounceRevision(SOCIETY_ID, VALID_CUID, "Plus d'un an écoulé")
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "RENONCEE" }) }),
    )
  })

  it("motif obligatoire", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    expect((await renounceRevision(SOCIETY_ID, VALID_CUID, "")).error).toBe("Le motif de la renonciation est obligatoire")
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
  })

  it("refuse une révision déjà rejetée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision({ status: "REJETEE" }) as never)
    expect((await renounceRevision(SOCIETY_ID, VALID_CUID, "Motif")).error).toBe("Cette révision a déjà été traitée")
  })
})

// ─── createManualRevision (I3, I15) ──────────────────────────────────────────

describe("createManualRevision", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(d(2024, 7, 15))
    prismaMock.rentRevision.create.mockResolvedValue({ id: "rev-new" } as never)
  })

  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    expect((await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID })).error).toBe("Non authentifié")
  })

  it("I3 : date d'effet invalide refusée (z.coerce.date)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID, effectiveDate: "pas-une-date" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("date d'effet est invalide")
  })

  it("bail introuvable ou inactif", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(null)
    expect((await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID })).error).toBe("Bail introuvable ou inactif")
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord({ status: "RESILIE" }) as never)
    expect((await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID })).error).toBe("Bail introuvable ou inactif")
  })

  it("calcule côté serveur via le service unique et enregistre les champs structurés", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord() as never)
    const r = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID, newIndexValue: 999 })
    expect(r.success).toBe(true)
    expect(r.data).toEqual({ id: "rev-new", autoValidated: false })
    expect(prismaMock.rentRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: "PROPOSEE",
        source: "MANUEL",
        createdById: "user-1",
        scheduledDate: d(2024, 7, 1),
        newRentHT: 1040,
        newIndexValue: 104,
        referenceQuarter: 1,
        referenceYear: 2024,
      }),
    })
  })

  it("I3 : une révision déjà en attente bloque la création (anti-doublon)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(
      leaseRecord({
        rentRevisions: [
          { id: "rev-p", status: "PROPOSEE", scheduledDate: d(2024, 7, 1), effectiveDate: d(2024, 7, 1), previousRentHT: 1000, newRentHT: 1040, newIndexValue: 104, formula: null, notifiedAt: null, createdAt: d(2024, 7, 1) },
        ],
      }) as never,
    )
    const r = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID })
    expect(r.error).toBe("Une révision est déjà en attente de validation.")
    expect(prismaMock.rentRevision.create).not.toHaveBeenCalled()
  })

  it("I3 : index unique partiel (double clic simultané) → message clair", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord() as never)
    prismaMock.rentRevision.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }))
    const r = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID })
    expect(r.error).toBe("Une révision est déjà en attente de validation.")
  })

  it("aperçu obsolète (autre trimestre affiché) refusé", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord() as never)
    const r = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID, newIndexQuarter: "T1 2023" })
    expect(r.error).toContain("L'indice applicable est T1 2024")
  })

  it("date d'effet antérieure à la date calculée refusée, postérieure acceptée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord() as never)
    const early = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID, effectiveDate: "2024-06-01" })
    expect(early.error).toContain("ne peut pas précéder")
    const later = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID, effectiveDate: "2024-08-01" })
    expect(later.success).toBe(true)
  })

  it("C3 : bail à taux fixe sans indice de base → révision calculée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(
      leaseRecord({ indexType: "POURCENTAGE_FIXE", baseIndexValue: null, baseIndexQuarter: null, fixedAnnualIndexationRate: 2 }) as never,
    )
    const r = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID })
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ indexType: "POURCENTAGE_FIXE", newRentHT: 1020, baseIndexValue: 100, newIndexValue: 102 }),
    })
  })

  it("motif de blocage renvoyé tel quel (trimestre de base manquant)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord({ baseIndexQuarter: null }) as never)
    const r = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID })
    expect(r.error).toContain("Trimestre de référence")
  })

  it("M4 : aucune variation → échéance enregistrée comme traitée (VALIDEE à 0 %)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.inseeIndex.findMany.mockResolvedValue([
      { quarter: 1, year: 2023, value: 100 },
      { quarter: 1, year: 2024, value: 100 },
    ] as never)
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord() as never)
    const r = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID })
    expect(r.data).toEqual({ id: "rev-new", autoValidated: true })
    expect(prismaMock.rentRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "VALIDEE", isValidated: true, newRentHT: 1000 }),
    })
  })

  it("erreur générique si la base échoue", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.lease.findFirst.mockRejectedValue(new Error("DB"))
    const r = await createManualRevision(SOCIETY_ID, { leaseId: LEASE_CUID })
    expect(r.error).toBe("Erreur lors de la création de la révision")
  })
})

// ─── recalculateRevision (I2) ────────────────────────────────────────────────

describe("recalculateRevision", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(d(2024, 7, 15))
  })

  it("conserve l'ancienne proposition en REJETEE et recalcule sur le loyer actuel", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision() as never)
    prismaMock.lease.findFirst.mockResolvedValue(
      leaseRecord({
        currentRentHT: 1100,
        rentRevisions: [
          { id: VALID_CUID, status: "PROPOSEE", scheduledDate: d(2024, 7, 1), effectiveDate: d(2024, 7, 1), previousRentHT: 1000, newRentHT: 1040, newIndexValue: 104, formula: null, notifiedAt: null, createdAt: d(2024, 7, 1) },
        ],
      }) as never,
    )
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.rentRevision.create.mockResolvedValue({ id: "rev-2" } as never)

    const r = await recalculateRevision(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "REJETEE" }) }),
    )
    expect(prismaMock.rentRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ previousRentHT: 1100, newRentHT: 1144, scheduledDate: d(2024, 7, 1), status: "PROPOSEE" }),
    })
  })

  it("refuse une révision qui n'est pas en attente", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(pendingRevision({ status: "VALIDEE" }) as never)
    expect((await recalculateRevision(SOCIETY_ID, VALID_CUID)).error).toBe("Seule une révision en attente peut être recalculée")
  })
})

// ─── Notification (I4) ───────────────────────────────────────────────────────

describe("markRevisionNotified", () => {
  it("enregistre la date de demande au locataire", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue({ id: VALID_CUID, leaseId: LEASE_CUID, status: "PROPOSEE", notifiedAt: null } as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: VALID_CUID, notifiedAt: "2024-07-05" })
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.update).toHaveBeenCalledWith({
      where: { id: VALID_CUID },
      data: { notifiedAt: new Date("2024-07-05"), notificationProofId: null },
    })
  })

  it("refuse une date future", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue({ id: VALID_CUID, leaseId: LEASE_CUID, status: "PROPOSEE", notifiedAt: null } as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: VALID_CUID, notifiedAt: new Date(Date.now() + 5 * 86_400_000) })
    expect(r.error).toContain("futur")
  })
})

describe("sendRevisionNotification", () => {
  beforeEach(() => {
    // Décision A du 17/12/2026 : réservation par la preuve d'envoi.
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never)
    prismaMock.emailDeliveryProof.create.mockResolvedValue({ id: "reservation-1" } as never)
  })
  const withLease = (overrides: Record<string, unknown> = {}) => ({
    ...pendingRevision(overrides),
    baseQuarter: 1,
    baseYear: 2023,
    notificationFileUrl: null,
    lease: {
      id: LEASE_CUID,
      societyId: SOCIETY_ID,
      tenantId: "t-1",
      leaseType: "COMMERCIAL_369",
      indexationRegime: null,
      startDate: d(2023, 7, 1),
      baseRentHT: 1000,
      fixedAnnualIndexationRate: null,
      tenant: {
        entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont",
        email: "j@d.fr", billingEmail: null, companyAddress: null, personalAddress: null,
      },
      lot: { number: "A1", building: { name: "Imm", addressLine1: "1 rue", addressLine2: null, postalCode: "75011", city: "Paris" } },
      society: {
        name: "SCI", email: "sci@x.fr", addressLine1: "2 rue", addressLine2: null, postalCode: "75001", city: "Paris",
        phone: null, siret: null, signatoryName: null,
      },
    },
  })

  it("possible dès la proposition : joint le courrier PDF, fixe notifiedAt et la preuve d'envoi", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(withLease() as never)
    emailMocks.sendRevisionNotificationEmail.mockResolvedValue({ success: true, emailId: "em-1", proofId: "proof-1" })
    const r = await sendRevisionNotification(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(true)
    expect(pdfMocks.renderRevisionLetterPdf).toHaveBeenCalledWith(
      expect.objectContaining({ regime: "ECHELLE_MOBILE", newRentHT: 1040, propertyLabel: "Imm — Lot A1" }),
    )
    expect(emailMocks.sendRevisionNotificationEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        regime: "ECHELLE_MOBILE",
        pdfAttachment: { filename: "revision-loyer.pdf", content: expect.any(Buffer) },
        proofContext: expect.objectContaining({ societyId: SOCIETY_ID, entityType: "RentRevision" }),
      }),
    )
    // Storage non configuré en test : pas de notificationFileUrl. Écriture conditionnelle (R13).
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: VALID_CUID, notifiedAt: null },
      data: { notifiedAt: expect.any(Date), notificationProofId: "proof-1" },
    })
    expect(prismaMock.rentRevision.update).not.toHaveBeenCalled()
  })

  it("renvoi : ne décale pas la date de notification", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(withLease({ notifiedAt: d(2024, 6, 1) }) as never)
    emailMocks.sendRevisionNotificationEmail.mockResolvedValue({ success: true, emailId: "em-2", proofId: "proof-2" })
    const r = await sendRevisionNotification(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.update).not.toHaveBeenCalled()
  })

  it("échec d'envoi : rien n'est enregistré", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(withLease() as never)
    emailMocks.sendRevisionNotificationEmail.mockResolvedValue({ success: false, error: "quota" })
    const r = await sendRevisionNotification(SOCIETY_ID, VALID_CUID)
    expect(r.error).toContain("quota")
    expect(prismaMock.rentRevision.update).not.toHaveBeenCalled()
  })

  it("refuse une révision rejetée", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.rentRevision.findFirst.mockResolvedValue(withLease({ status: "REJETEE" }) as never)
    const r = await sendRevisionNotification(SOCIETY_ID, VALID_CUID)
    expect(r.error).toContain("abandonnée")
  })
})

// ─── getLeaseIndexationOverview (I15, I16) ───────────────────────────────────

describe("getLeaseIndexationOverview", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(d(2024, 7, 15))
  })

  it("bail introuvable", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.lease.findFirst.mockResolvedValue(null)
    expect((await getLeaseIndexationOverview(SOCIETY_ID, LEASE_CUID)).error).toBe("Bail introuvable")
  })

  it("bail sans indexation", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord({ indexType: null }) as never)
    const r = await getLeaseIndexationOverview(SOCIETY_ID, LEASE_CUID)
    expect(r.data?.isIndexed).toBe(false)
    expect(r.data?.statusLabel).toBe("Sans indexation")
    expect(r.data?.blockCode).toBe("NOT_INDEXED")
  })

  it("même calcul que le cron : échéance, indice, montant, préparation possible", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.lease.findFirst.mockResolvedValue(
      leaseRecord({ lastRevisionCheckAt: d(2024, 7, 1), lastRevisionCheckError: null }) as never,
    )
    const r = await getLeaseIndexationOverview(SOCIETY_ID, LEASE_CUID)
    expect(r.data).toMatchObject({
      regime: "ECHELLE_MOBILE",
      scheduledDate: d(2024, 7, 1).toISOString(),
      referenceIndexValue: 104,
      referenceIndexQuarter: "T1",
      referenceIndexYear: 2024,
      estimatedNewRentHT: 1040,
      canGenerateRevision: true,
      blockReason: null,
      lastRevisionCheckAt: d(2024, 7, 1).toISOString(),
    })
  })

  it("attente INSEE : statut dédié et préparation impossible", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.inseeIndex.findMany.mockResolvedValue([ILC[0]] as never)
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord() as never)
    const r = await getLeaseIndexationOverview(SOCIETY_ID, LEASE_CUID)
    expect(r.data?.statusLabel).toBe("En attente parution INSEE")
    expect(r.data?.canGenerateRevision).toBe(false)
    expect(r.data?.blockCode).toBe("INDEX_NOT_PUBLISHED")
  })

  it("proposition obsolète signalée (loyer modifié depuis)", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.lease.findFirst.mockResolvedValue(
      leaseRecord({
        currentRentHT: 1100,
        rentRevisions: [
          { id: "rev-p", status: "PROPOSEE", scheduledDate: d(2024, 7, 1), effectiveDate: d(2024, 7, 1), previousRentHT: 1000, newRentHT: 1040, newIndexValue: 104, formula: null, notifiedAt: null, createdAt: d(2024, 7, 1) },
        ],
      }) as never,
    )
    const r = await getLeaseIndexationOverview(SOCIETY_ID, LEASE_CUID)
    expect(r.data?.blockCode).toBe("RENT_CHANGED")
    expect(r.data?.pendingRevision?.isStale).toBe(true)
  })
})
