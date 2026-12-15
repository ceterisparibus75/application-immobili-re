import { describe, it, expect, vi, beforeEach } from "vitest"
import { prismaMock } from "@/test/mocks/prisma"

vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))

import { createAuditLog } from "@/lib/audit"
import { checkSubscriptionActive } from "@/lib/plan-limits"
import { detectPendingRevisions, REVISION_DETECTION_BATCH_SIZE } from "./rent-revision-detection"

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)
const NOW = d(2024, 7, 15)

function detectionLease(overrides: Record<string, unknown> = {}) {
  return {
    id: "lease-1",
    societyId: "society-1",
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
    tenant: { entityType: "PERSONNE_MORALE", companyName: "ACME", firstName: null, lastName: null },
    society: { userSocieties: [{ userId: "user-1" }, { userId: "user-2" }] },
    ...overrides,
  }
}

const ILC = [
  { quarter: 1, year: 2023, value: 100 },
  { quarter: 1, year: 2024, value: 104 },
]

beforeEach(() => {
  vi.mocked(createAuditLog).mockClear()
  vi.mocked(checkSubscriptionActive).mockClear()
  vi.mocked(checkSubscriptionActive).mockResolvedValue({ active: true })
  prismaMock.inseeIndex.findMany.mockResolvedValue(ILC as never)
  prismaMock.rentRevision.create.mockResolvedValue({ id: "rev-new" } as never)
  prismaMock.lease.update.mockResolvedValue({} as never)
})

describe("detectPendingRevisions", () => {
  it("aucun bail : aucun traitement", async () => {
    prismaMock.lease.findMany.mockResolvedValue([])
    const r = await detectPendingRevisions({ now: NOW })
    expect(r).toEqual({ created: 0, autoValidated: 0, blocked: 0, skippedInactiveSubscription: 0, errors: [] })
  })

  it("crée la proposition, l'audit (I14), les notifications et le contrôle (I16)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([detectionLease()] as never)
    const r = await detectPendingRevisions({ now: NOW })

    expect(r.created).toBe(1)
    expect(prismaMock.rentRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        leaseId: "lease-1",
        status: "PROPOSEE",
        isValidated: false,
        source: "CRON",
        scheduledDate: d(2024, 7, 1),
        effectiveDate: d(2024, 7, 1),
        previousRentHT: 1000,
        newRentHT: 1040,
        referenceQuarter: 1,
        referenceYear: 2024,
        baseQuarter: 1,
        baseYear: 2023,
      }),
    })
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: "society-1",
        action: "CREATE",
        entity: "RentRevision",
        details: expect.objectContaining({ source: "CRON", newRentHT: 1040 }),
      }),
    )
    expect(prismaMock.notification.createMany).toHaveBeenCalledTimes(1)
    const notifications = prismaMock.notification.createMany.mock.calls[0][0]!.data as Array<{ userId: string; type: string }>
    expect(notifications.map((n) => n.userId)).toEqual(["user-1", "user-2"])
    expect(notifications.every((n) => n.type === "RENT_REVISION")).toBe(true)
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["lease-1"] } },
      data: { lastRevisionCheckAt: NOW, lastRevisionCheckError: null },
    })
    expect(prismaMock.lease.update).not.toHaveBeenCalled()
  })

  it("lit les indices une seule fois par type (cache)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      detectionLease({ id: "lease-1" }),
      detectionLease({ id: "lease-2" }),
    ] as never)
    await detectPendingRevisions({ now: NOW })
    expect(prismaMock.inseeIndex.findMany).toHaveBeenCalledTimes(1)
  })

  it("M4 : échéance sans variation → révision VALIDEE à 0 % enregistrée", async () => {
    prismaMock.inseeIndex.findMany.mockResolvedValue([
      { quarter: 1, year: 2023, value: 100 },
      { quarter: 1, year: 2024, value: 100 },
    ] as never)
    prismaMock.lease.findMany.mockResolvedValue([detectionLease()] as never)
    const r = await detectPendingRevisions({ now: NOW })

    expect(r.autoValidated).toBe(1)
    expect(r.created).toBe(0)
    expect(prismaMock.rentRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "VALIDEE", isValidated: true, newRentHT: 1000, source: "CRON", scheduledDate: d(2024, 7, 1) }),
    })
    expect(prismaMock.lease.update).toHaveBeenCalledWith({
      where: { id: "lease-1" },
      data: { baseIndexValue: 100, baseIndexQuarter: "T1 2024" },
    })
    expect(prismaMock.notification.createMany).not.toHaveBeenCalled()
  })

  it("I16 : motif de blocage enregistré sur le bail (trimestre manquant)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([detectionLease({ baseIndexQuarter: null })] as never)
    const r = await detectPendingRevisions({ now: NOW })
    expect(r.blocked).toBe(1)
    expect(prismaMock.rentRevision.create).not.toHaveBeenCalled()
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["lease-1"] } },
      data: { lastRevisionCheckAt: NOW, lastRevisionCheckError: expect.stringContaining("BASE_QUARTER_MISSING") },
    })
  })

  it("I7 : logement DPE G en habitation → bloqué, aucune proposition", async () => {
    prismaMock.inseeIndex.findMany.mockResolvedValue([
      { quarter: 3, year: 2022, value: 136.27 },
      { quarter: 3, year: 2023, value: 141.03 },
    ] as never)
    prismaMock.lease.findMany.mockResolvedValue([
      detectionLease({
        leaseType: "HABITATION",
        indexType: "IRL",
        baseIndexQuarter: "T3 2022",
        startDate: d(2023, 1, 1),
        lot: { number: "A1", dpeClass: "G", building: { name: "B", postalCode: "75011", diagnostics: [] } },
      }),
    ] as never)
    const r = await detectPendingRevisions({ now: d(2024, 1, 5) })
    expect(r.blocked).toBe(1)
    expect(prismaMock.rentRevision.create).not.toHaveBeenCalled()
  })

  it("échéance hors fenêtre : contrôle sans erreur, pas de création", async () => {
    prismaMock.lease.findMany.mockResolvedValue([detectionLease()] as never)
    const r = await detectPendingRevisions({ now: d(2024, 3, 1) })
    expect(r.created).toBe(0)
    expect(r.blocked).toBe(0)
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["lease-1"] } },
      data: { lastRevisionCheckAt: d(2024, 3, 1), lastRevisionCheckError: null },
    })
  })

  it("I1 : une révision rejetée n'est pas reproposée", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      detectionLease({
        rentRevisions: [
          {
            id: "rev-old",
            status: "REJETEE",
            scheduledDate: d(2024, 7, 1),
            effectiveDate: d(2024, 7, 1),
            previousRentHT: 1000,
            newRentHT: 1040,
            newIndexValue: 104,
            formula: null,
            notifiedAt: null,
            createdAt: d(2024, 7, 1),
          },
        ],
      }),
    ] as never)
    const r = await detectPendingRevisions({ now: NOW })
    expect(r.created).toBe(0)
    expect(prismaMock.rentRevision.create).not.toHaveBeenCalled()
  })

  it("M10 : sociétés à l'abonnement inactif ignorées (vérifié une fois par société)", async () => {
    vi.mocked(checkSubscriptionActive).mockResolvedValue({ active: false, message: "Expiré" })
    prismaMock.lease.findMany.mockResolvedValue([
      detectionLease({ id: "lease-1" }),
      detectionLease({ id: "lease-2" }),
    ] as never)
    const r = await detectPendingRevisions({ now: NOW })
    expect(r.skippedInactiveSubscription).toBe(2)
    expect(checkSubscriptionActive).toHaveBeenCalledTimes(1)
    expect(prismaMock.rentRevision.create).not.toHaveBeenCalled()
  })

  it("M10 : traitement par lots avec curseur", async () => {
    const fullPage = Array.from({ length: REVISION_DETECTION_BATCH_SIZE }, (_, i) =>
      detectionLease({ id: `lease-${String(i).padStart(4, "0")}`, indexType: null }),
    )
    prismaMock.lease.findMany
      .mockResolvedValueOnce(fullPage as never)
      .mockResolvedValueOnce([detectionLease({ id: "lease-last", indexType: null })] as never)
    await detectPendingRevisions({ now: NOW })
    expect(prismaMock.lease.findMany).toHaveBeenCalledTimes(2)
    expect(prismaMock.lease.findMany.mock.calls[1][0]).toMatchObject({
      skip: 1,
      cursor: { id: `lease-${String(REVISION_DETECTION_BATCH_SIZE - 1).padStart(4, "0")}` },
    })
  })

  it("I3 : conflit d'unicité (proposition créée en parallèle) ignoré", async () => {
    prismaMock.lease.findMany.mockResolvedValue([detectionLease()] as never)
    prismaMock.rentRevision.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }))
    const r = await detectPendingRevisions({ now: NOW })
    expect(r.created).toBe(0)
    expect(r.errors).toEqual([])
  })

  it("capture l'erreur d'un bail et l'enregistre comme contrôle en erreur", async () => {
    prismaMock.lease.findMany.mockResolvedValue([detectionLease()] as never)
    prismaMock.rentRevision.create.mockRejectedValue(new Error("DB down"))
    const r = await detectPendingRevisions({ now: NOW })
    expect(r.errors).toEqual(["Bail lease-1 : DB down"])
    expect(prismaMock.lease.updateMany).toHaveBeenLastCalledWith({
      where: { id: { in: ["lease-1"] } },
      data: { lastRevisionCheckAt: NOW, lastRevisionCheckError: "ERROR: DB down" },
    })
  })

  it("un bail en échec n'empêche pas les autres d'être traités", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      detectionLease({ id: "lease-1" }),
      detectionLease({ id: "lease-2" }),
      detectionLease({ id: "lease-3" }),
    ] as never)
    prismaMock.rentRevision.create
      .mockResolvedValueOnce({ id: "rev-1" } as never)
      .mockRejectedValueOnce(new Error("DB down"))
      .mockResolvedValueOnce({ id: "rev-3" } as never)
    const r = await detectPendingRevisions({ now: NOW })
    expect(r.created).toBe(2)
    expect(r.errors).toEqual(["Bail lease-2 : DB down"])
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["lease-1", "lease-3"] } },
      data: { lastRevisionCheckAt: NOW, lastRevisionCheckError: null },
    })
    expect(prismaMock.lease.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["lease-2"] } },
      data: { lastRevisionCheckAt: NOW, lastRevisionCheckError: "ERROR: DB down" },
    })
  })

  it("écritures groupées : un lot de baux sans échéance = une seule écriture de contrôle", async () => {
    const page = Array.from({ length: 150 }, (_, i) => detectionLease({ id: `lease-${i}` }))
    prismaMock.lease.findMany.mockResolvedValue(page as never)
    const r = await detectPendingRevisions({ now: d(2024, 3, 1) })
    expect(r.errors).toEqual([])
    // Avant : 150 lease.update ; désormais un updateMany pour le lot.
    expect(prismaMock.lease.update).not.toHaveBeenCalled()
    expect(prismaMock.lease.updateMany).toHaveBeenCalledTimes(1)
    expect(prismaMock.lease.updateMany.mock.calls[0][0]!.where).toEqual({ id: { in: page.map((l) => l.id) } })
  })

  it("écriture groupée en échec : reprise bail par bail, seul le bail fautif est signalé", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      detectionLease({ id: "lease-1" }),
      detectionLease({ id: "lease-2" }),
    ] as never)
    prismaMock.lease.updateMany.mockRejectedValue(new Error("lot refusé"))
    prismaMock.lease.update.mockImplementation((async (args: { where: { id: string } }) => {
      if (args.where.id === "lease-2") throw new Error("verrou")
      return {}
    }) as never)
    const r = await detectPendingRevisions({ now: d(2024, 3, 1) })
    expect(prismaMock.lease.update).toHaveBeenCalledTimes(2)
    expect(prismaMock.lease.update).toHaveBeenCalledWith({
      where: { id: "lease-1" },
      data: { lastRevisionCheckAt: d(2024, 3, 1), lastRevisionCheckError: null },
    })
    expect(r.errors).toEqual(["Bail lease-2 : verrou"])
  })

  it("capture l'erreur globale", async () => {
    prismaMock.lease.findMany.mockRejectedValue(new Error("boom"))
    const r = await detectPendingRevisions({ now: NOW })
    expect(r.errors).toEqual(["boom"])
  })
})
