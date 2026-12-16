/**
 * Sortie du locataire après un changement de titulaire dans le mois (audit
 * A275) et brouillon validé pendant la sortie (audit A276), 18/12/2026.
 *
 * Bail de 900 € HT par mois, sans TVA ni provision. A est titulaire du 1er au
 * 15 novembre 2026, B à compter du 16 ; sortie le 25 novembre.
 * Facturation ordinaire : A 15/30 × 900 = 450 €, B 10/30 × 900 = 300 €.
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

import { recordLeaseExit } from "./lease-exit"
import { buildRentCallLines, rentCallParts } from "./invoice-shared"
import { invoiceTotalsFromLines } from "@/lib/invoice-rounding"

const LEASE_ID = "clh3x2z4k0000qh8g7z1y2v3t"
const d = (s: string) => new Date(`${s}T00:00:00.000Z`)

const lease = {
  id: LEASE_ID,
  tenantId: "tenant-B",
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
  // Historique : début inclus, fin exclue.
  tenantHistories: [
    { tenantId: "tenant-A", startDate: d("2024-01-01"), endDate: d("2026-11-16") },
    { tenantId: "tenant-B", startDate: d("2026-11-16"), endDate: null },
  ],
}

type Row = {
  id: string; invoiceNumber: string | null; status: string; totalHT: number; totalTTC: number; tenantId: string;
  leaseId: string; periodStart: Date; periodEnd: Date; creditNotes: never[];
}
const row = (over: Partial<Row> & Pick<Row, "id" | "tenantId" | "periodStart" | "periodEnd" | "totalHT">): Row => ({
  invoiceNumber: null, status: "BROUILLON", totalTTC: over.totalHT, leaseId: LEASE_ID, creditNotes: [], ...over,
})

/** Statuts « en base », relus par les écritures conditionnées (updateMany / deleteMany). */
let statusStore: Map<string, string>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"))
  mockAuthSession(UserRole.GESTIONNAIRE, "society-1")
  statusStore = new Map()
  prismaMock.lease.findFirst.mockResolvedValue(lease as never)
  prismaMock.lease.updateMany.mockResolvedValue({ count: 1 } as never)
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

function existing(rows: Row[]) {
  for (const r of rows) statusStore.set(r.id, r.status)
  prismaMock.invoice.findMany.mockResolvedValue(rows as never)
}

function createdInvoices() {
  return prismaMock.invoice.create.mock.calls.map((c) => c[0].data as { tenantId: string; totalHT: number; periodStart: Date; periodEnd: Date })
}

describe("A275 — sortie après changement de titulaire dans le mois", () => {
  it("sans brouillon : une facture par titulaire, A 450 € (1–15/11) et B 300 € (16–25/11), total 750 €", async () => {
    existing([])
    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-11-25", inventoryConforms: true })

    expect(r.success).toBe(true)
    expect(r.data?.finalInvoiceIds).toEqual(["created-1", "created-2"])
    const created = createdInvoices()
    expect(created.map((c) => [c.tenantId, c.totalHT])).toEqual([["tenant-A", 450], ["tenant-B", 300]])
    expect(created.reduce((s, c) => s + c.totalHT, 0)).toBe(750)
    // Jours de Paris, comme les parts de la facturation ordinaire (A88).
    const paris = (date: Date) => date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })
    expect([paris(created[0]!.periodStart), paris(created[0]!.periodEnd)]).toEqual(["01/11/2026", "15/11/2026"])
    expect([paris(created[1]!.periodStart), paris(created[1]!.periodEnd)]).toEqual(["16/11/2026", "25/11/2026"])
  })

  it("mêmes parts que la facturation ordinaire (segments rentCallParts)", async () => {
    const leaseAtExit = { ...lease, exitDate: d("2026-11-25") }
    const parts = rentCallParts(leaseAtExit as never, d("2026-11-01"), d("2026-11-30"), false)
    const totals: Array<[string, number]> = []
    for (const part of parts) {
      const { lines } = await buildRentCallLines({
        lease: leaseAtExit as never, prorated: part.prorated, periodStart: d("2026-11-01"), periodEnd: d("2026-11-30"),
        lotLabel: "Lot 4", periodLabel: "novembre 2026",
      })
      totals.push([part.tenantId, invoiceTotalsFromLines(lines).totalHT])
    }
    expect(totals).toEqual([["tenant-A", 450], ["tenant-B", 300]])
  })

  it("brouillon du mois entier au nom de A : réécrit à 450 € pour A, facture de 300 € créée pour B", async () => {
    existing([row({ id: "draft-nov", tenantId: "tenant-A", totalHT: 900, periodStart: d("2026-11-01"), periodEnd: d("2026-11-30") })])
    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-11-25", inventoryConforms: true })

    expect(r.success).toBe(true)
    const update = prismaMock.invoice.updateMany.mock.calls[0]![0] as { where: { id: string }; data: { tenantId: string; totalHT: number } }
    expect(update.where.id).toBe("draft-nov")
    expect(update.data).toMatchObject({ tenantId: "tenant-A", totalHT: 450 })
    expect(createdInvoices().map((c) => [c.tenantId, c.totalHT])).toEqual([["tenant-B", 300]])
    expect(prismaMock.invoice.deleteMany).not.toHaveBeenCalled()
  })

  it("relance sur les deux brouillons déjà découpés : aucun doublon, chaque brouillon reste à son titulaire", async () => {
    existing([
      row({ id: "draft-A", tenantId: "tenant-A", totalHT: 450, periodStart: d("2026-11-01"), periodEnd: d("2026-11-15") }),
      row({ id: "draft-B", tenantId: "tenant-B", totalHT: 300, periodStart: d("2026-11-16"), periodEnd: d("2026-11-25") }),
    ])
    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-11-25", inventoryConforms: true })

    expect(r.success).toBe(true)
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    expect(prismaMock.invoice.deleteMany).not.toHaveBeenCalled()
    const updates = prismaMock.invoice.updateMany.mock.calls.map((c) => c[0] as { where: { id: string }; data: { tenantId: string; totalHT: number } })
    expect(updates.map((u) => [u.where.id, u.data.tenantId, u.data.totalHT])).toEqual([
      ["draft-A", "tenant-A", 450],
      ["draft-B", "tenant-B", 300],
    ])
  })

  it("facture émise pour A (mois entier) : rien n'est créé pour A, avoir signalé ; B reçoit sa part de 300 €", async () => {
    existing([row({ id: "fac-nov", invoiceNumber: "F-2026-0101", status: "VALIDEE", tenantId: "tenant-A", totalHT: 900, periodStart: d("2026-11-01"), periodEnd: d("2026-11-30") })])
    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-11-25", inventoryConforms: true })

    expect(r.success).toBe(true)
    // La facture du mois entier bloque les deux parts (elle couvre toute la période).
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    expect(r.data?.warnings[0]).toContain("F-2026-0101")
    // 900 − (450 + 300) = 150 € de jours non occupés.
    expect(r.data?.warnings[0]).toContain("150,00")
  })
})

describe("A276 — brouillon validé pendant l'enregistrement de la sortie", () => {
  it("la validation concurrente passe entre la lecture et l'écriture : sortie abandonnée, message explicite, aucune ligne réécrite", async () => {
    existing([row({ id: "draft-nov", tenantId: "tenant-A", totalHT: 900, periodStart: d("2026-11-01"), periodEnd: d("2026-11-30") })])
    // Une autre session valide le brouillon juste après la lecture préparatoire, avant la transaction de sortie.
    prismaMock.$transaction.mockImplementation((async (callback: (tx: typeof prismaMock) => unknown) => {
      statusStore.set("draft-nov", "VALIDEE")
      return callback(prismaMock)
    }) as never)

    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-11-25", inventoryConforms: true })

    expect(r.success).toBe(false)
    expect(r.error).toMatch(/vient d'être validé.*rien n'a été modifié/)
    // La réécriture est conditionnée au statut BROUILLON…
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "draft-nov", societyId: "society-1", status: "BROUILLON" },
    }))
    // … elle n'a rien modifié : ni lignes, ni nouvelle facture.
    expect(prismaMock.invoiceLine.deleteMany).not.toHaveBeenCalled()
    expect(prismaMock.invoiceLine.createMany).not.toHaveBeenCalled()
    expect(prismaMock.invoice.create).not.toHaveBeenCalled()
    // La transaction est interrompue par une erreur : PostgreSQL annule la résiliation et l'événement.
    await expect(prismaMock.$transaction.mock.results[0]!.value).rejects.toThrow(/vient d'être validé/)
  })

  it("un brouillon postérieur à supprimer, validé entre-temps : sortie abandonnée aussi", async () => {
    existing([row({ id: "draft-dec", tenantId: "tenant-B", totalHT: 900, periodStart: d("2026-12-01"), periodEnd: d("2026-12-31") })])
    prismaMock.$transaction.mockImplementation((async (callback: (tx: typeof prismaMock) => unknown) => {
      statusStore.set("draft-dec", "VALIDEE")
      return callback(prismaMock)
    }) as never)

    const r = await recordLeaseExit("society-1", { leaseId: LEASE_ID, exitDate: "2026-11-25", inventoryConforms: true })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/rien n'a été modifié/)
  })
})
