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
const storage = vi.hoisted(() => ({ files: new Map<string, Buffer>(), upserts: [] as boolean[], removeError: null as null | { message: string } }))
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
          if (storage.removeError) return { error: storage.removeError }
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
import { getSocietyRevisions } from "./rent-revision-list"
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
  storage.removeError = null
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
    // Écriture conditionnelle : une date saisie entre-temps n'est jamais écrasée (relecture R13).
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: REVISION_ID, notifiedAt: null },
      data: { notifiedAt: new Date("2026-09-10T10:00:00Z"), notificationProofId: "p1" },
    })
    // Le courrier envoyé est écrit à part.
    expect(prismaMock.rentRevision.update).toHaveBeenCalledWith({
      where: { id: REVISION_ID },
      data: { notificationFileUrl: expect.stringMatching(/^leases\/society-1\/revisions\//) },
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

  it("décision « Courriel informatif » : premier courriel après l'effet d'une révision validée → part, sans valeur de demande", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    const r = await run()
    expect(r.success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0].proofContext.evidence).toMatchObject({ isDemand: false, effectWithoutDemand: true })
    // Ni date ni preuve de demande.
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
    for (const [arg] of prismaMock.rentRevision.update.mock.calls) {
      expect(arg.data).not.toHaveProperty("notifiedAt")
      expect(arg.data).not.toHaveProperty("notificationProofId")
    }
    expect(r.data?.warning).toContain("Courriel informatif")
    expect(r.data?.recordPending).toBeUndefined()
  })

  it("courriel le jour même de l'effet : vaut demande (effet non antérieur à la demande)", async () => {
    vi.setSystemTime(new Date("2026-09-01T10:00:00Z"))
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    expect((await run()).success).toBe(true)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalled()
  })

  it("révision commerciale à échelle mobile : pas de contrôle (l'effet ne dépend pas de la demande)", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "VALIDEE", isValidated: true, effectiveDate: d(2026, 9, 1) }) as never,
    )
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 9, 9) })
    expect(r.success).toBe(true)
  })
})

describe("Décision « Formule sans date » — courriel triennal avant la demande", () => {
  it("PDF et courriel d'information, sans date d'effet chiffrée", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(revisionRow({}, { indexationRegime: "REVISION_TRIENNALE" }) as never)
    expect((await run()).success).toBe(true)
    const { renderRevisionLetterPdf } = await import("@/lib/revision-letter-pdf")
    const letter = (renderRevisionLetterPdf as unknown as { mock: { calls: Array<[{ triennialInformation?: boolean }]> } }).mock.calls.at(-1)![0]
    expect(letter.triennialInformation).toBe(true)
    expect(send.mock.calls[0][0].triennialInformation).toBe(true)
    expect(send.mock.calls[0][0].proofContext.evidence.effectiveDate).toBeNull()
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

  it("courriel refusé : PDF retiré, preuve détachée, rien dans la GED, message explicite", async () => {
    send.mockReset().mockResolvedValueOnce({ success: false, error: "adresse invalide", proofId: "pf" })
    prismaMock.rentRevision.findFirst.mockResolvedValue(revisionRow() as never)
    const r = await run()
    expect(r.success).toBe(false)
    expect(r.error).toContain("Courriel refusé par la messagerie")
    expect(storage.files.size).toBe(0)
    expect(prismaMock.document.create).not.toHaveBeenCalled()
    expect(prismaMock.emailDeliveryProof.updateMany).toHaveBeenCalledWith({
      where: { id: "pf", societyId: SOCIETY_ID, attachmentStoragePath: expect.any(String) },
      data: { attachmentStoragePath: null },
    })
  })

  it("retrait du PDF en échec : la réponse du stockage est contrôlée et journalisée", async () => {
    storage.removeError = { message: "stockage indisponible" }
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    send.mockReset().mockResolvedValueOnce({ success: false, error: "refus" })
    prismaMock.rentRevision.findFirst.mockResolvedValue(revisionRow() as never)
    expect((await run()).success).toBe(false)
    expect(errorSpy.mock.calls.some((c) => String(c[0]).includes("Retrait du courrier impossible"))).toBe(true)
    errorSpy.mockRestore()
  })

  it("issue incertaine (délai dépassé) : PDF conservé, aucune invitation à renvoyer", async () => {
    send.mockReset().mockResolvedValueOnce({ success: false, error: "timeout", proofId: "pu", uncertain: true })
    prismaMock.rentRevision.findFirst.mockResolvedValue(revisionRow() as never)
    const r = await run()
    expect(r.success).toBe(false)
    expect(r.error).toContain("incertaine")
    expect(storage.files.size).toBe(1)
    expect(prismaMock.emailDeliveryProof.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.document.create).not.toHaveBeenCalled()
  })

  it("document GED « envoyé par email » créé seulement après l'acceptation", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(revisionRow() as never)
    let createdBeforeSend = false
    send.mockReset().mockImplementationOnce(async () => {
      createdBeforeSend = prismaMock.document.create.mock.calls.length > 0
      return { success: true, proofId: "p1" }
    })
    expect((await run()).success).toBe(true)
    expect(createdBeforeSend).toBe(false)
    expect(prismaMock.document.create).toHaveBeenCalledTimes(1)
  })
})

describe("A538 — un envoi accepté n'est jamais présenté comme à refaire", () => {
  it("panne d'enregistrement après l'envoi : succès avec avertissement, puis reprise sans renvoi", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow({ indexType: "IRL" }, { leaseType: "HABITATION", indexationRegime: "LOI_1989" }) as never,
    )
    prismaMock.rentRevision.updateMany.mockRejectedValueOnce(new Error("panne après remise"))
    const first = await run()
    expect(first.success).toBe(true)
    expect(first.data?.recordPending).toBe(true)
    expect(first.data?.warning).toContain("ne le renvoyez pas")
    expect(send).toHaveBeenCalledTimes(1)

    const sentAt = new Date("2026-09-10T10:00:00Z")
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      {
        id: "p1", sentAt, status: "SENT", providerMessageId: "em-1",
        attachmentStoragePath: "leases/society-1/revisions/2026/x.pdf", evidence: { isDemand: true },
      },
    ] as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    const resumed = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(resumed.success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenLastCalledWith({
      where: { id: REVISION_ID, notifiedAt: null },
      data: { notifiedAt: sentAt, notificationProofId: "p1" },
    })
    expect(prismaMock.rentRevision.update).toHaveBeenLastCalledWith({
      where: { id: REVISION_ID },
      data: { notificationFileUrl: "leases/society-1/revisions/2026/x.pdf" },
    })
  })

})

// ─── Relecture adverse R13 (16/12/2026), scénarios inversés ─────────────────────

describe("R13 — envois simultanés, reprise et indicateur", () => {
  const habitation = () => revisionRow({ indexType: "IRL" }, { leaseType: "HABITATION", indexationRegime: "LOI_1989" })
  const filterByStatus = (all: Array<Record<string, unknown>>) =>
    (async (args: { where: { status: { in: string[] } } }) => all.filter((p) => args.where.status.in.includes(p.status as string))) as never

  it("second envoi simultané de la même révision : refusé sans rien envoyer (verrou par révision)", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.$queryRaw.mockResolvedValueOnce([{ locked: false }] as never)
    const r = await run()
    expect(r.success).toBe(false)
    expect(r.error).toContain("déjà en cours")
    expect(send).not.toHaveBeenCalled()
  })

  it("le verrou est demandé par révision", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.$queryRaw.mockResolvedValueOnce([{ locked: true }] as never)
    expect((await run()).success).toBe(true)
    const sql = (prismaMock.$queryRaw.mock.calls[0][0] as unknown as { sql?: string; strings?: string[] })
    expect(JSON.stringify(sql)).toContain("pg_try_advisory_xact_lock")
    expect(JSON.stringify(prismaMock.$queryRaw.mock.calls[0])).toContain(REVISION_ID)
  })

  it("R3 inversé : la date de demande n'est écrite que si notifiedAt est encore vide", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    await run()
    expect(prismaMock.rentRevision.updateMany.mock.calls[0][0].where).toEqual({ id: REVISION_ID, notifiedAt: null })
  })

  it("R4 inversé : preuve restée SENDING mais avec identifiant du prestataire = envoi accepté", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    const sentAt = new Date("2026-09-10T10:00:00Z")
    prismaMock.emailDeliveryProof.findMany.mockImplementation(
      filterByStatus([{ id: "p1", sentAt, status: "SENDING", providerMessageId: "em-1", attachmentStoragePath: null, evidence: { isDemand: true } }]),
    )
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: REVISION_ID, notifiedAt: null },
      data: { notifiedAt: sentAt, notificationProofId: "p1" },
    })
  })

  it("SENDING sans identifiant : ignorée, sauf si l'envoi a rendu l'identifiant du prestataire", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    const sentAt = new Date("2026-09-10T10:00:00Z")
    prismaMock.emailDeliveryProof.findMany.mockImplementation(
      filterByStatus([{ id: "p1", sentAt, status: "SENDING", providerMessageId: null, attachmentStoragePath: null, evidence: { isDemand: true } }]),
    )
    expect((await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)).success).toBe(false)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID, { proofId: "p1", providerMessageId: "em-1" })
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { notifiedAt: sentAt, notificationProofId: "p1" } }))
  })

  it("preuve impossible à créer : l'identifiant du prestataire rendu par l'envoi suffit à la reprise", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    send.mockReset().mockResolvedValueOnce({ success: true, emailId: "em-9", proofError: "base indisponible" })
    prismaMock.rentRevision.updateMany.mockRejectedValueOnce(new Error("panne"))
    const first = await run()
    expect(first.data?.recordPending).toBe(true)
    expect(first.data?.accepted).toMatchObject({ proofId: null, providerMessageId: "em-9" })
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID, first.data!.accepted)
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenLastCalledWith({
      where: { id: REVISION_ID, notifiedAt: null },
      data: { notifiedAt: new Date("2026-09-10T10:00:00Z"), notificationProofId: null },
    })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("chemin de courrier reçu du navigateur hors du préfixe de la société : ignoré", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(revisionRow() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never)
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID, {
      providerMessageId: "em-9", sentAt: new Date("2026-09-10T09:00:00Z").toISOString(), storagePath: "leases/autre-societe/revisions/x.pdf",
    })
    expect(prismaMock.rentRevision.update).not.toHaveBeenCalled()
    expect(r.success).toBe(true)
  })

  it("R5 inversé : preuves BOUNCED et COMPLAINED écartées de la reprise", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockImplementation(
      filterByStatus([
        { id: "pb", sentAt: new Date("2026-09-10T10:00:00Z"), status: "BOUNCED", providerMessageId: "e1", attachmentStoragePath: "x", evidence: { isDemand: true } },
        { id: "pc", sentAt: new Date("2026-09-10T11:00:00Z"), status: "COMPLAINED", providerMessageId: "e2", attachmentStoragePath: "y", evidence: { isDemand: true } },
      ]),
    )
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(false)
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.rentRevision.update).not.toHaveBeenCalled()
  })

  it("la valeur de demande vient de la preuve (evidence.isDemand), pas du régime actuel du bail", async () => {
    // Bail aujourd'hui en habitation, mais courriel envoyé comme informatif (triennale à l'époque).
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      { id: "p1", sentAt: new Date("2026-09-10T10:00:00Z"), status: "DELIVERED", providerMessageId: "e1", attachmentStoragePath: null, evidence: { isDemand: false } },
    ] as never)
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(true)
    expect(r.data?.updated).toBe(false)
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
  })

  it("indicateur serveur « Reprendre l'enregistrement » : survit au rechargement", async () => {
    vi.useRealTimers()
    const listRow = (id: string, extra: Record<string, unknown> = {}) => ({
      id, status: "PROPOSEE", scheduledDate: d(2026, 7, 1), effectiveDate: d(2026, 7, 1), previousRentHT: 1000, newRentHT: 1040,
      indexType: "IRL", baseIndexValue: 100, newIndexValue: 104, formula: null, source: null, createdAt: d(2026, 6, 1),
      notifiedAt: null, notificationFileUrl: null, validatedAt: null, validatedBy: null, rejectedAt: null, rejectedById: null,
      rejectionReason: null,
      lease: {
        id: LEASE_ID, status: "EN_COURS", currentRentHT: 1000, leaseType: "HABITATION", indexationRegime: "LOI_1989",
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
        lot: { number: "A1", building: { name: "Imm", city: "Paris" } },
      },
      ...extra,
    })
    prismaMock.rentRevision.findMany.mockResolvedValue([
      listRow("rev-c", { status: "VALIDEE", effectiveDate: d(2026, 9, 1) }),
      listRow("rev-a"),
      listRow("rev-b", { notifiedAt: new Date("2026-09-10T10:00:00Z"), notificationFileUrl: "leases/society-1/revisions/2026/b.pdf" }),
    ] as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      { id: "pa", entityId: "rev-a", sentAt: new Date("2026-09-10T10:00:00Z"), status: "SENT", providerMessageId: "e1", attachmentStoragePath: null, evidence: { isDemand: true } },
      { id: "pb", entityId: "rev-b", sentAt: new Date("2026-09-10T10:00:00Z"), status: "SENT", providerMessageId: "e2", attachmentStoragePath: "leases/society-1/revisions/2026/b.pdf", evidence: { isDemand: true } },
      // Issue incertaine restée sans confirmation (R14) : « à vérifier » après 24 h.
      { id: "pu", entityId: "rev-b", sentAt: new Date("2026-09-11T10:00:00Z"), status: "SENDING", providerMessageId: null, attachmentStoragePath: null, evidence: { isDemand: true } },
    ] as never)
    prismaMock.user.findMany.mockResolvedValue([] as never)
    mockAuthSession(UserRole.LECTURE)
    const r = await getSocietyRevisions(SOCIETY_ID, {})
    expect(r.success).toBe(true)
    const byId = new Map(r.data!.map((x) => [x.id, x.notificationRecordPending]))
    expect(byId.get("rev-a")).toBe(true)
    expect(byId.get("rev-b")).toBe(false)
    const uncertain = new Map(r.data!.map((x) => [x.id, x.notificationUncertain]))
    expect(uncertain.get("rev-b")).toEqual({ since: new Date("2026-09-11T10:00:00Z"), toVerify: true })
    expect(uncertain.get("rev-a")).toBeNull()
    // Décision « Courriel informatif » : alerte d'écart effet / demande sur la révision.
    const effect = new Map(r.data!.map((x) => [x.id, x.effectWithoutDemand]))
    expect(effect.get("rev-c")).toBe(true)
    expect(effect.get("rev-a")).toBe(false)
  })
})
