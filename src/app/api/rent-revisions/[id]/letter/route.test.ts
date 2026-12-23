// @vitest-environment node
// Relecture R15, défaut 1 : le courrier PDF qui vaut nouvelle demande datée passe par les
// mêmes contrôles que l'envoi (délai d'un an, gel F et G, paliers) ; refus → 409 avec le motif.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest, NextResponse } from "next/server"
import { prismaMock } from "@/test/mocks/prisma"

const mocks = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  renderRevisionLetterPdf: vi.fn(),
}))
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext: mocks.requireActiveSocietyRouteContext }))
vi.mock("@/lib/revision-letter-pdf", () => ({
  renderRevisionLetterPdf: mocks.renderRevisionLetterPdf,
  revisionLetterFileName: () => "revision.pdf",
}))
vi.mock("@/lib/society-logo", () => ({ loadSocietyLogoDataUrl: async () => null }))

import { GET } from "./route"

// Réseau interdit dans les tests (règle du 17/12/2026).
vi.stubGlobal("fetch", async (input: unknown) => {
  throw new Error(`Appel réseau interdit dans les tests : ${String(input)}`)
})

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)
const REVISION_ID = "clh3x2z4k0000qh8g7z1y2v3t"

function row(leaseOverrides: Record<string, unknown> = {}) {
  return {
    id: REVISION_ID, leaseId: "lease-1", status: "VALIDEE", scheduledDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 1),
    previousRentHT: 1000, newRentHT: 1040, indexType: "IRL", baseIndexValue: 100, newIndexValue: 104, baseQuarter: 1, baseYear: 2025,
    referenceQuarter: 1, referenceYear: 2026, formula: null, notifiedAt: null, notificationFileUrl: null,
    lease: {
      id: "lease-1", societyId: "society-1", tenantId: "t-1", leaseType: "HABITATION", indexationRegime: "LOI_1989",
      startDate: d(2023, 9, 1), endDate: null, durationMonths: 36, baseRentHT: 1000, fixedAnnualIndexationRate: null,
      fixedRateMode: null, revisionFrequency: null, amendments: [], rentSteps: [],
      tenant: {
        entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont", email: null, billingEmail: null,
        companyAddress: null, personalAddress: null,
      },
      lot: { number: "A1", dpeClass: null, building: { name: "Imm", addressLine1: "1 rue", addressLine2: null, postalCode: "75011", city: "Paris", diagnostics: [] } },
      society: {
        name: "SCI", addressLine1: null, addressLine2: null, postalCode: null, city: null, email: null, phone: null, siret: null,
        signatoryName: null, logoUrl: null, naturalPersonLessor: null,
      },
      ...leaseOverrides,
    },
  }
}

const request = () => new NextRequest(`https://exemple.invalid/api/rent-revisions/${REVISION_ID}/letter?dl=1`)
const params = { params: Promise.resolve({ id: REVISION_ID }) }

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  mocks.requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "society-1", userId: "u-1" })
  mocks.renderRevisionLetterPdf.mockResolvedValue(Buffer.from("%PDF"))
})
afterEach(() => vi.useRealTimers())

describe("GET /api/rent-revisions/[id]/letter — demande datée", () => {
  it("plus d'un an après l'échéance : 409 avec le motif, aucun PDF produit", async () => {
    vi.setSystemTime(new Date("2027-09-02T10:00:00Z"))
    prismaMock.rentRevision.findFirst.mockResolvedValue(row() as never)
    const response = await GET(request(), params)
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body.error.code).toBe("DATED_DEMAND_REFUSED")
    expect(body.error.message).toContain("délai d'un an")
    expect(mocks.renderRevisionLetterPdf).not.toHaveBeenCalled()
  })

  it("paliers non reportables : 409 avec le motif", async () => {
    vi.setSystemTime(new Date("2026-09-10T10:00:00Z"))
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      row({ rentSteps: [{ id: "s1", label: "Autre", startDate: d(2026, 8, 1), endDate: null, rentHT: 900 }] }) as never,
    )
    const response = await GET(request(), params)
    expect(response.status).toBe(409)
    expect((await response.json()).error.message).toContain("paliers de loyer")
    expect(mocks.renderRevisionLetterPdf).not.toHaveBeenCalled()
  })

  it("dans le délai, contrôles passés : PDF de la demande datée du jour", async () => {
    vi.setSystemTime(new Date("2026-09-10T10:00:00Z"))
    prismaMock.rentRevision.findFirst.mockResolvedValue(row() as never)
    const response = await GET(request(), params)
    expect(response.status).toBe(200)
    const letter = mocks.renderRevisionLetterPdf.mock.calls[0][0]
    expect(letter.datedDemand).toBe(true)
    expect(letter.effectiveDate).toEqual(d(2026, 9, 10))
  })

  it("rôle insuffisant : réponse du contrôle d'accès", async () => {
    mocks.requireActiveSocietyRouteContext.mockResolvedValue(NextResponse.json({}, { status: 401 }))
    expect((await GET(request(), params)).status).toBe(401)
    expect(mocks.requireActiveSocietyRouteContext).toHaveBeenCalledWith({ minRole: "LECTURE", access: { module: "baux", permission: "read" } })
  })
})
