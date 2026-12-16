// @vitest-environment node
// Courriers de révision : scénarios de l'audit A535 à A538 (16/12/2026), inversés.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mockAuthSession } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
const emailMocks = vi.hoisted(() => ({ sendRevisionNotificationEmail: vi.fn() }))
vi.mock("@/lib/email", () => emailMocks)
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: async () => null }))
// Un PDF distinct par courrier : son contenu porte la date du courrier.
vi.mock("@/lib/revision-letter-pdf", () => ({
  renderRevisionLetterPdf: vi.fn(async (letter: { letterDate: Date }) =>
    Buffer.from(`%PDF courrier du ${letter.letterDate.toISOString()}`),
  ),
  revisionLetterFileName: vi.fn().mockReturnValue("revision-loyer_Imm_Lot_A1.pdf"),
}))
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid", SUPABASE_SERVICE_ROLE_KEY: "fausse-cle" },
}))
const storage = vi.hoisted(() => ({ files: new Map<string, Buffer>(), upserts: [] as boolean[] }))
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    storage: {
      from: () => ({
        upload: async (path: string, body: Buffer, opts: { upsert?: boolean }) => {
          storage.upserts.push(Boolean(opts?.upsert))
          if (storage.files.has(path) && !opts?.upsert) return { error: { message: "collision" } }
          storage.files.set(path, body)
          return { error: null }
        },
        remove: async (paths: string[]) => {
          paths.forEach((p) => storage.files.delete(p))
          return { error: null }
        },
      }),
    },
  }),
}))

import {
  markRevisionNotified,
  resumeRevisionNotificationRecord,
  sendRevisionNotification,
} from "./rent-revision"
import { computeValidatedEffectiveDate } from "@/lib/rent-revision-proposal"

const REVISION_ID = "clh3x2z4k0000qh8g7z1y2v3t"
const LEASE_ID = "clh3x2z4k0001qh8g7z1y2v3t"
const SOCIETY_ID = "society-1"
const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)

function revisionRow(overrides: Record<string, unknown> = {}, leaseOverrides: Record<string, unknown> = {}) {
  return {
    id: REVISION_ID,
    leaseId: LEASE_ID,
    status: "PROPOSEE",
    isValidated: false,
    scheduledDate: d(2026, 7, 1),
    effectiveDate: d(2026, 7, 1),
    previousRentHT: 1000,
    newRentHT: 1040,
    indexType: "ILC",
    baseIndexValue: 100,
    newIndexValue: 104,
    baseQuarter: 1,
    baseYear: 2025,
    referenceQuarter: 1,
    referenceYear: 2026,
    formula: "1000.00 × (104 [T1 2026] / 100) = 1040.00 [+4.00%]",
    notifiedAt: null as Date | null,
    notificationFileUrl: null as string | null,
    ...overrides,
    lease: {
      id: LEASE_ID,
      societyId: SOCIETY_ID,
      tenantId: "t-1",
      leaseType: "COMMERCIAL_369",
      indexationRegime: null as string | null,
      startDate: d(2023, 7, 1),
      baseRentHT: 1000,
      fixedAnnualIndexationRate: null,
      tenant: {
        entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont",
        email: "jean@example.invalid", billingEmail: null, companyAddress: null, personalAddress: null,
      },
      lot: { number: "A1", building: { name: "Imm", addressLine1: "1 rue", addressLine2: null, postalCode: "75011", city: "Paris" } },
      society: {
        name: "SCI", email: "sci@example.invalid", addressLine1: "2 rue", addressLine2: null, postalCode: "75001", city: "Paris",
        phone: null, siret: null, signatoryName: null,
      },
      ...leaseOverrides,
    },
  }
}

const send = emailMocks.sendRevisionNotificationEmail
const run = () => sendRevisionNotification(SOCIETY_ID, REVISION_ID)

beforeEach(() => {
  storage.files.clear()
  storage.upserts.length = 0
  send.mockReset()
  mockAuthSession(UserRole.GESTIONNAIRE)
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-09-10T10:00:00Z"))
  send.mockResolvedValueOnce({ success: true, proofId: "p1" }).mockResolvedValueOnce({ success: true, proofId: "p2" })
  prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never)
})
afterEach(() => vi.useRealTimers())

describe("A535 — le courriel ne fixe pas la date de demande triennale", () => {
  it("triennale : l'envoi par courriel n'enregistre ni date de demande ni preuve de demande", async () => {
    const row = revisionRow({}, { indexationRegime: "REVISION_TRIENNALE" })
    prismaMock.rentRevision.findFirst.mockResolvedValue(row as never)
    expect((await run()).success).toBe(true)
    const data = prismaMock.rentRevision.update.mock.calls[0]?.[0].data ?? {}
    expect(data).not.toHaveProperty("notifiedAt")
    expect(data).not.toHaveProperty("notificationProofId")
    // Validation le 25 sans demande formelle : effet au 25, jamais au jour du courriel.
    const effect = computeValidatedEffectiveDate({
      regime: "REVISION_TRIENNALE",
      scheduledDate: row.scheduledDate,
      proposedEffectiveDate: row.effectiveDate,
      notifiedAt: (data as { notifiedAt?: Date }).notifiedAt ?? null,
      validationDate: d(2026, 9, 25),
    })
    expect(effect).toEqual(d(2026, 9, 25))
  })

  it("habitation : le courriel reste la demande (non-régression)", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow({ indexType: "IRL" }, { leaseType: "HABITATION", indexationRegime: "LOI_1989" }) as never,
    )
    expect((await run()).success).toBe(true)
    expect(prismaMock.rentRevision.update.mock.calls[0][0].data).toMatchObject({
      notifiedAt: new Date("2026-09-10T10:00:00Z"),
      notificationProofId: "p1",
    })
  })
})

describe("A536 — une notification ne peut pas suivre la date d'effet d'une révision validée", () => {
  const validatedHabitation = () =>
    revisionRow(
      { status: "VALIDEE", isValidated: true, scheduledDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 1), indexType: "IRL" },
      { leaseType: "HABITATION", indexationRegime: "LOI_1989" },
    )

  it("« Marquer notifiée » au 9 pour un effet au 1er : refusé, rien n'est enregistré", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 9, 9) })
    expect(r.success).toBe(false)
    expect(r.error).toContain("01/09/2026")
    expect(prismaMock.rentRevision.update).not.toHaveBeenCalled()
  })

  it("« Marquer notifiée » avant la date d'effet : accepté", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 8, 25) })
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.update).toHaveBeenCalled()
  })

  it("premier courriel après la date d'effet d'une révision validée : refusé avant tout envoi", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    const r = await run()
    expect(r.success).toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(prismaMock.rentRevision.update).not.toHaveBeenCalled()
  })

  it("révision commerciale à échelle mobile : pas de contrôle (l'effet ne dépend pas de la demande)", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "VALIDEE", isValidated: true, effectiveDate: d(2026, 9, 1) }) as never,
    )
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 9, 9) })
    expect(r.success).toBe(true)
  })
})

describe("A537 — chaque envoi garde son propre PDF", () => {
  it("renvoi : deux chemins distincts, sans remplacement, chacun avec son courrier", async () => {
    const row = revisionRow()
    prismaMock.rentRevision.findFirst.mockResolvedValue(row as never)
    expect((await run()).success).toBe(true)
    Object.assign(row, prismaMock.rentRevision.update.mock.calls[0][0].data)
    vi.setSystemTime(new Date("2026-09-12T10:00:00Z"))
    expect((await run()).success).toBe(true)

    const attachments = send.mock.calls.map(([arg]) => arg.pdfAttachment as { content: Buffer; storagePath?: string })
    const paths = attachments.map((a) => a.storagePath)
    expect(paths[0]).toBeTruthy()
    expect(paths[1]).toBeTruthy()
    expect(paths[0]).not.toBe(paths[1])
    expect(storage.upserts).toEqual([false, false])
    expect(storage.files.get(paths[0]!)?.toString()).toBe(attachments[0].content.toString())
    expect(storage.files.get(paths[1]!)?.toString()).toBe(attachments[1].content.toString())
    expect(attachments[0].content.toString()).not.toBe(attachments[1].content.toString())
  })

  it("courriel refusé : le PDF déposé pour cet envoi est retiré", async () => {
    send.mockReset().mockResolvedValueOnce({ success: false, error: "refus" })
    prismaMock.rentRevision.findFirst.mockResolvedValue(revisionRow() as never)
    const r = await run()
    expect(r.success).toBe(false)
    expect(storage.files.size).toBe(0)
    expect(prismaMock.document.deleteMany).toHaveBeenCalled()
  })
})

describe("A538 — un envoi accepté n'est jamais présenté comme à refaire", () => {
  it("panne d'enregistrement après l'envoi : succès avec avertissement, puis reprise sans renvoi", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow({ indexType: "IRL" }, { leaseType: "HABITATION", indexationRegime: "LOI_1989" }) as never,
    )
    prismaMock.rentRevision.update.mockRejectedValueOnce(new Error("panne après remise"))
    const first = await run()
    expect(first.success).toBe(true)
    expect(first.data?.recordPending).toBe(true)
    expect(first.data?.warning).toContain("ne le renvoyez pas")
    expect(send).toHaveBeenCalledTimes(1)

    const sentAt = new Date("2026-09-10T10:00:00Z")
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      { id: "p1", sentAt, status: "SENT", attachmentStoragePath: "leases/society-1/revisions/2026/x.pdf" },
    ] as never)
    const resumed = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(resumed.success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(prismaMock.rentRevision.update).toHaveBeenLastCalledWith({
      where: { id: REVISION_ID },
      data: { notifiedAt: sentAt, notificationProofId: "p1", notificationFileUrl: "leases/society-1/revisions/2026/x.pdf" },
    })
  })
})
