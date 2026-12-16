/**
 * Contre-audit des corrections de la sortie du locataire (16/12/2026) :
 * scénarios exacts A78 (brouillon validé pendant l'actualisation) et A92
 * (période « facturée ailleurs »). A88 (ventilation par titulaire, 450 € /
 * 300 €) est couvert par `lease-exit-titulaires.test.ts`.
 *
 * Bail de 900 € HT par mois, sans TVA ni provision, titulaire unique ; sortie
 * le 25 novembre 2026 → 25/30 × 900 = 750 €.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mockAuthSession } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({ storage: { from: vi.fn() } })) }))
vi.mock("@/lib/encryption", () => ({ encrypt: vi.fn((v: string) => v), decrypt: vi.fn((v: string) => v) }))
vi.mock("@/lib/env", () => ({ env: process.env }))

import { previewLeaseExit, recordLeaseExit } from "./lease-exit"

const LEASE_ID = "clh3x2z4k0000qh8g7z1y2v3t"
const d = (s: string) => new Date(`${s}T00:00:00.000Z`)

const baseLease = {
  id: LEASE_ID,
  tenantId: "tenant-A",
  leaseType: "COMMERCIAL",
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
  lot: { number: "4", building: { name: "Immeuble B" } },
  leaseLots: [{ lotId: "lot-4" }],
  chargeProvisions: [],
  rentSteps: [],
  rentRevisions: [],
  amendments: [],
  tenantHistories: [],
}

/** A du 1er au 15 novembre, B à compter du 16 (historique : fin exclue). */
const transferredLease = {
  ...baseLease,
  tenantId: "tenant-B",
  tenantHistories: [
    { tenantId: "tenant-A", startDate: d("2024-01-01"), endDate: d("2026-11-16") },
    { tenantId: "tenant-B", startDate: d("2026-11-16"), endDate: null },
  ],
}

const draftNov = {
  id: "draft-nov", invoiceNumber: null, status: "BROUILLON", totalHT: 900, totalTTC: 900, tenantId: "tenant-A",
  leaseId: LEASE_ID, periodStart: d("2026-11-01"), periodEnd: d("2026-11-30"), creditNotes: [],
}

let statusStore: Map<string, string>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"))
  mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
  statusStore = new Map()
  prismaMock.lease.findFirst.mockResolvedValue(baseLease as never)
  prismaMock.lease.updateMany.mockResolvedValue({ count: 1 } as never)
  prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([] as never)
  prismaMock.$transaction.mockImplementation((async (callback: (tx: typeof prismaMock) => unknown) => callback(prismaMock)) as never)
  let n = 0
  prismaMock.invoice.create.mockImplementation((async () => ({ id: `created-${++n}` })) as never)
  prismaMock.invoice.updateMany.mockImplementation((async (args: { where: { id: string; status?: string } }) => ({
    count: statusStore.get(args.where.id) === args.where.status ? 1 : 0,
  })) as never)
  prismaMock.invoice.deleteMany.mockImplementation((async (args: { where: { id: { in: string[] }; status?: string } }) => ({
    count: args.where.id.in.filter((id) => statusStore.get(id) === args.where.status).length,
  })) as never)
})

afterEach(() => {
  vi.useRealTimers()
})

function existing(rows: Array<typeof draftNov>) {
  for (const r of rows) statusStore.set(r.id, r.status)
  prismaMock.invoice.findMany.mockResolvedValue(rows as never)
}

const exitNov25 = () => recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-11-25", inventoryConforms: true })

describe("A78 — brouillon de 900 € validé pendant l'actualisation de la sortie", () => {
  it("sans validation concurrente : le brouillon est ramené de 900 € à 750 € sous condition BROUILLON", async () => {
    existing([draftNov])
    const r = await exitNov25()
    expect(r.success).toBe(true)
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "draft-nov", societyId: "society-1", status: "BROUILLON" },
      data: expect.objectContaining({ totalHT: 750 }),
    }))
  })

  it("validation intercalée : la facture validée garde ses 900 €, la sortie est refusée avec un message clair", async () => {
    existing([draftNov])
    prismaMock.$transaction.mockImplementation((async (callback: (tx: typeof prismaMock) => unknown) => {
      statusStore.set("draft-nov", "VALIDEE")
      return callback(prismaMock)
    }) as never)

    const r = await exitNov25()

    expect(r.success).toBe(false)
    expect(r.error).toMatch(/vient d'être validé ou modifié par ailleurs : la sortie n'a pas été enregistrée et rien n'a été modifié/)
    // Écriture conditionnée tentée, aucun effet (count 0) : ni lignes réécrites, ni facture créée.
    const results = await Promise.all(prismaMock.invoice.updateMany.mock.results.map((res) => res.value))
    expect(results).toEqual([{ count: 0 }])
    expect(prismaMock.invoiceLine.deleteMany).not.toHaveBeenCalled()
    expect(prismaMock.invoiceLine.createMany).not.toHaveBeenCalled()
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    // La transaction échoue : résiliation et événement annulés par PostgreSQL.
    await expect(prismaMock.$transaction.mock.results[0]!.value).rejects.toThrow(/vient d'être validé/)
  })
})

describe("A92 — période « facturée ailleurs » à la sortie", () => {
  const exclusion = (start: string, end: string) => ({
    id: "excl-1", leaseId: LEASE_ID, periodStart: d(start), periodEnd: d(end), reason: "Facturée dans l'ancien logiciel",
  })

  it("novembre exclu : aucune facture de sortie de 750 €, avertissement, filtre par société et par bail", async () => {
    existing([])
    prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([exclusion("2026-11-01", "2026-11-30")] as never)

    const r = await exitNov25()

    expect(r.success).toBe(true)
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    expect(r.data?.finalInvoiceIds).toEqual([])
    expect(r.data?.warnings.join(" ")).toMatch(/facturée ailleurs/)
    expect(prismaMock.invoiceGenerationExclusion.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ societyId: "society-1", leaseId: LEASE_ID }),
    }))
    // Le bail est bien résilié.
    expect(prismaMock.lease.updateMany).toHaveBeenCalled()
  })

  it("novembre exclu avec un brouillon de 900 € : il n'est pas réécrit à 750 € mais supprimé (doublon)", async () => {
    existing([draftNov])
    prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([exclusion("2026-11-01", "2026-11-30")] as never)

    const r = await exitNov25()

    expect(r.success).toBe(true)
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    expect(prismaMock.invoice.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["draft-nov"] }, societyId: "society-1", status: "BROUILLON" },
    })
  })

  it("exclusion partielle (10 au 20 novembre) : règle du cron, la période n'est pas exclue, 750 € facturés", async () => {
    existing([])
    prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([exclusion("2026-11-10", "2026-11-20")] as never)

    const r = await exitNov25()

    expect(r.success).toBe(true)
    const created = prismaMock.invoice.create.mock.calls.map((c) => (c[0].data as { totalHT: number }).totalHT)
    expect(created).toEqual([750])
  })

  it("changement de titulaire : seule la part de A (1–15/11) est exclue, B reçoit sa part de 300 €", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(transferredLease as never)
    existing([])
    prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([exclusion("2026-11-01", "2026-11-15")] as never)

    const r = await exitNov25()

    expect(r.success).toBe(true)
    const created = prismaMock.invoice.create.mock.calls.map((c) => c[0].data as { tenantId: string; totalHT: number })
    expect(created.map((c) => [c.tenantId, c.totalHT])).toEqual([["tenant-B", 300]])
    expect(r.data?.warnings.join(" ")).toMatch(/facturée ailleurs.*pour ce titulaire/)
  })

  it("l'aperçu signale la période exclue", async () => {
    prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([exclusion("2026-11-01", "2026-11-30")] as never)
    const preview = await previewLeaseExit("society-1", LEASE_ID, "2026-11-25")
    expect(preview?.excluded).toBe(true)
  })
})
