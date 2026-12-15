import { describe, it, expect } from "vitest"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"
import { getLeaseIndexationArrears } from "./indexation-arrears"

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)

const leaseRecord = {
  id: "lease-1",
  societyId: "society-1",
  leaseType: "COMMERCIAL_369",
  status: "EN_COURS",
  indexationRegime: "ECHELLE_MOBILE",
  indexType: "ILC",
  baseIndexValue: 100,
  baseIndexQuarter: "T1 2020",
  initialIndexValue: 100,
  initialIndexQuarter: "T1 2020",
  currentRentHT: 1000,
  baseRentHT: 1000,
  startDate: d(2020, 7, 1),
  entryDate: null,
  revisionFrequency: 12,
  revisionDateBasis: "DATE_SIGNATURE",
  revisionCustomMonth: null,
  revisionCustomDay: null,
  fixedAnnualIndexationRate: null,
  tenantIsSme: false,
  comparisonIndexMode: null,
  indexationUpOnly: false,
  indexationFloorPct: null,
  indexationCapPct: null,
  lastRevisionCheckAt: null,
  lastRevisionCheckError: null,
  paymentFrequency: "MENSUEL",
  exitDate: null,
  rentFreeMonths: 0,
  progressiveRent: null,
  amendments: [],
  rentSteps: [],
  rentRevisions: [],
  lot: { number: "1", dpeClass: null, building: { name: "Imm", postalCode: "75011", diagnostics: [] } },
}

describe("getLeaseIndexationArrears", () => {
  it("refuse un utilisateur non authentifié", async () => {
    mockUnauthenticated()
    const r = await getLeaseIndexationArrears("society-1", "lease-1")
    expect(r.success).toBe(false)
  })

  it("accessible en LECTURE, lecture seule : aucune facture créée ni modifiée", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.lease.findFirst.mockResolvedValue(leaseRecord as never)
    prismaMock.inseeIndex.findMany.mockResolvedValue([
      { quarter: 1, year: 2025, value: 110, releasedAt: null },
      { quarter: 1, year: 2026, value: 112, releasedAt: null },
    ] as never)
    const now = new Date()
    const y = now.getFullYear()
    const m = now.getMonth()
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        id: "inv-1",
        leaseId: "lease-1",
        invoiceNumber: "F-1",
        invoiceType: "APPEL_LOYER",
        status: "PAYE",
        periodStart: new Date(y, m - 1, 1),
        periodEnd: new Date(y, m, 0),
        lines: [{ label: "Loyer Imm – Lot 1", totalHT: 1000 }],
        creditNotes: [],
      },
    ] as never)

    const r = await getLeaseIndexationArrears("society-1", "lease-1")
    expect(r.success).toBe(true)
    expect(r.data?.applicable).toBe(true)
    expect(r.data?.periods).toHaveLength(1)
    expect(typeof r.data?.periods[0].periodStart).toBe("string")
    // Requêtes scopées par société, appels de loyer non annulés uniquement.
    expect(prismaMock.lease.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "lease-1", societyId: "society-1", deletedAt: null } }),
    )
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          societyId: "society-1",
          invoiceType: "APPEL_LOYER",
          status: { notIn: ["BROUILLON", "ANNULEE"] },
        }),
      }),
    )
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    expect(prismaMock.invoice.update).not.toHaveBeenCalled()
  })

  it("bail introuvable", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.lease.findFirst.mockResolvedValue(null)
    const r = await getLeaseIndexationArrears("society-1", "lease-x")
    expect(r).toEqual({ success: false, error: "Bail introuvable" })
  })
})
