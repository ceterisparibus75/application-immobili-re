// @vitest-environment node
// Courriers de révision : scénarios de l'audit A535 à A538 (16/12/2026), inversés.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mockAuthSession } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
const emailMocks = vi.hoisted(() => ({ sendRevisionNotificationEmail: vi.fn(), resendUncertainEmailDeliveryProof: vi.fn() }))
vi.mock("@/lib/email", () => emailMocks)
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: async () => null }))
// Un PDF distinct par courrier : son contenu porte la date du courrier.
vi.mock("@/lib/revision-letter-pdf", () => ({
  renderRevisionLetterPdf: vi.fn(async (letter: { letterDate: Date }) =>
    Buffer.from(`%PDF courrier du ${letter.letterDate.toISOString()}`),
  ),
  revisionLetterFileName: vi.fn().mockReturnValue("revision-loyer_Imm_Lot_A1.pdf"),
}))
// Relecture R15 : montant dû d'un appel recalculé par le moteur des appels (simulé ici).
const draftMocks = vi.hoisted(() => ({ computeRentInvoiceDraft: vi.fn() }))
vi.mock("@/actions/invoice-shared", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  computeRentInvoiceDraft: draftMocks.computeRentInvoiceDraft,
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
        download: async (path: string) => {
          const body = storage.files.get(path)
          return body ? { data: { arrayBuffer: async () => body }, error: null } : { data: null, error: { message: "introuvable" } }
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
  fileRevisionLetter,
  markRevisionNotified,
  previewRevisionDatedDemand,
  resumeRevisionNotificationRecord,
  sendRevisionNotification,
  validateAndNotifyRevision,
} from "./rent-revision"
import { getSocietyRevisions } from "./rent-revision-list"
import { computeValidatedEffectiveDate } from "@/lib/rent-revision-proposal"
import { REVISION_SEND_RESERVATION_SUBJECT } from "@/lib/revision-notification-record"
import { createAuditLog } from "@/lib/audit"
import { datedDemandRegularizationMessage } from "@/lib/revision-dated-demand-server"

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

// Réseau interdit dans les tests (règle du 17/12/2026) : tout appel non simulé échoue.
vi.stubGlobal("fetch", async (input: unknown) => {
  throw new Error(`Appel réseau interdit dans les tests : ${String(input)}`)
})
process.env.RESEND_BASE_URL = "http://resend.invalid"

beforeEach(() => {
  prismaMock.lease.findFirst.mockResolvedValue({ currentRentHT: 1000, rentRevisions: [], amendments: [], rentSteps: [] } as never)
  storage.files.clear()
  storage.upserts.length = 0
  storage.removeError = null
  send.mockReset()
  mockAuthSession(UserRole.GESTIONNAIRE)
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-09-10T10:00:00Z"))
  send.mockResolvedValueOnce({ success: true, proofId: "p1" }).mockResolvedValueOnce({ success: true, proofId: "p2" })
  prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never)
  // Décision A du 17/12/2026 : réservation par la preuve d'envoi (aucune preuve existante par défaut).
  prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never)
  prismaMock.emailDeliveryProof.create.mockResolvedValue({ id: "reservation-1" } as never)
  prismaMock.invoice.findMany.mockResolvedValue([] as never)
  prismaMock.leaseRentStep.findMany.mockResolvedValue([] as never)
  draftMocks.computeRentInvoiceDraft.mockReset().mockResolvedValue(null)
  emailMocks.resendUncertainEmailDeliveryProof.mockReset()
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
      { leaseType: "HABITATION", indexationRegime: "LOI_1989", rentSteps: [] },
    )

  it("triennale : « Marquer notifiée » au 9 pour un effet au 1er reste refusé (A536), rien n'est enregistré", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow(
        { status: "VALIDEE", isValidated: true, scheduledDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 1) },
        { indexationRegime: "REVISION_TRIENNALE" },
      ) as never,
    )
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 9, 9) })
    expect(r.success).toBe(false)
    expect(r.error).toContain("01/09/2026")
    expect(prismaMock.rentRevision.update).not.toHaveBeenCalled()
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
  })

  // Décision « Accepter la saisie » du 17/12/2026 (relecture R15).
  it("habitation : « Marquer notifiée » au 9 pour un effet au 1er vaut demande datée du 9, date saisie signalée", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 9, 9) })
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: REVISION_ID, status: "VALIDEE", notifiedAt: null, effectiveDate: d(2026, 9, 1) },
      data: { notifiedAt: d(2026, 9, 9), notificationProofId: null, effectiveDate: d(2026, 9, 9) },
    })
    const warning = (r.data as { warning: string }).warning
    expect(warning).toContain("prend effet le 09/09/2026")
    expect(warning).toContain("l'application ne la prouve pas")
    expect(send).not.toHaveBeenCalled()
  })

  it("habitation : « Marquer notifiée » plus d'un an après l'échéance : refusé avec le motif, rien n'est enregistré", async () => {
    vi.setSystemTime(new Date("2027-10-10T10:00:00Z"))
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2027, 9, 2) })
    expect(r.success).toBe(false)
    expect(r.error).toContain("délai d'un an")
    expect(r.error).toContain("Rien n'a été enregistré")
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
  })

  it("« Marquer notifiée » avant la date d'effet : accepté", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 8, 25) })
    expect(r.success).toBe(true)
    expect(prismaMock.rentRevision.update).toHaveBeenCalled()
  })

  // Décision B du 17/12/2026 : « Nouvelle demande datée » (remplace « Courriel informatif » en habitation).
  it("nouvelle demande datée : le courriel vaut demande au jour de l'envoi et la date d'effet devient ce jour", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await run()
    expect(r.success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    const params = send.mock.calls[0][0]
    expect(params.datedDemand).toBe(true)
    expect(params.effectOverride.row).toBe("10/09/2026 (date de la présente demande)")
    expect(params.effectOverride.sentence).not.toContain("régularisation")
    expect(params.proofContext.evidence).toMatchObject({
      isDemand: true,
      datedDemand: { previousEffectiveDate: d(2026, 9, 1).toISOString(), effectiveDate: d(2026, 9, 10).toISOString() },
    })
    // Écriture conditionnelle : encore validée, sans demande, à l'ancienne date d'effet.
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: REVISION_ID, status: "VALIDEE", notifiedAt: null, effectiveDate: d(2026, 9, 1) },
      data: { notifiedAt: new Date("2026-09-10T10:00:00Z"), notificationProofId: "p1", effectiveDate: d(2026, 9, 10) },
    })
    const { createAuditLog } = await import("@/lib/audit")
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({
          action: "dated_demand",
          written: true,
          before: { effectiveDate: d(2026, 9, 1).toISOString(), notifiedAt: null },
          after: { effectiveDate: d(2026, 9, 10).toISOString(), notifiedAt: "2026-09-10T10:00:00.000Z" },
        }),
      }),
    )
    expect(r.data?.warning).toContain("Nouvelle demande datée envoyée")
    expect(r.data?.warning).toContain("prend effet le 10/09/2026")
    expect(r.data?.warning).not.toContain("Courriel informatif")
    expect(r.data?.recordPending).toBeUndefined()
  })

  // Décision « Signaler à régulariser » du 17/12/2026 (relecture R15).
  it("nouvelle demande datée : appels émis depuis l'ancienne date d'effet au loyer révisé « à régulariser », écart facturé moins dû", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    prismaMock.invoice.findMany
      .mockResolvedValueOnce([
        // Septembre facturé 1 050 € (loyer révisé + 10 € de ligne ajoutée à la main) : décision
        // « Facturé moins dû après » du 17/12/2026, la ligne manuelle entre dans l'écart.
        { id: "i-sept", invoiceNumber: "F-09", periodStart: d(2026, 9, 1), periodEnd: d(2026, 9, 30), totalTTC: 1050 },
        // Octobre facturé au loyer révisé : dû en entier, rien à régulariser.
        { id: "i-oct", invoiceNumber: "F-10", periodStart: d(2026, 10, 1), periodEnd: d(2026, 10, 31), totalTTC: 1040 },
      ] as never)
      .mockResolvedValueOnce([] as never)
    // Après l'écriture (effet au 10/09) : 1 028 € dus pour septembre, 1 040 € pour octobre.
    draftMocks.computeRentInvoiceDraft.mockImplementation(async (_s: string, _l: string, start: Date) =>
      start.getMonth() === 8 ? { totalTTC: 1028 } : { totalTTC: 1040 },
    )
    const r = await run()
    expect(r.success).toBe(true)
    expect(prismaMock.invoice.findMany.mock.calls[0][0]).toMatchObject({
      where: { status: { notIn: ["BROUILLON", "ANNULEE"] }, periodEnd: { gte: d(2026, 9, 1) } },
    })
    expect(r.data?.warning).toContain("1 appel(s) de loyer émis depuis le 01/09/2026 sont à régulariser")
    expect(r.data?.warning).toContain("F-09 (facturé 1 050,00 €, dû 1 028,00 €, écart +22,00 € TTC : trop facturé 22,00 €)")
    expect(r.data?.warning).not.toContain("F-10")
    expect(r.data?.warning).toContain("Aucune correction automatique")
    expect(r.data?.warning).not.toContain("ne sont pas régularisés")
    // Aucune facture modifiée.
    expect(prismaMock.invoice.update).not.toHaveBeenCalled()
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled()
  })

  // Relecture R17 (I-A), cas du relecteur : appel émis AU LOYER D'AVANT, demande datée.
  it("appel émis à l'ancien loyer : dû = recalcul après révision, écart négatif « reste dû »", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    prismaMock.invoice.findMany
      .mockResolvedValueOnce([
        { id: "i-sept", invoiceNumber: "AL-2026-09", periodStart: d(2026, 9, 1), periodEnd: d(2026, 9, 30), totalTTC: 1000 },
      ] as never)
      .mockResolvedValueOnce([] as never)
    // Après l'écriture (effet au 15/09) : 14 jours à 1 000 € et 16 jours à 1 040 € = 1 021,33 €.
    draftMocks.computeRentInvoiceDraft.mockResolvedValue({ totalTTC: 1021.33 })
    const r = await run()
    expect(r.success).toBe(true)
    expect(r.data?.warning).toContain("AL-2026-09 (facturé 1 000,00 €, dû 1 021,33 €, écart −21,33 € TTC : reste dû 21,33 €)")
    expect(r.data?.warning).toContain("Écart total (facturé moins dû) : −21,33 € TTC")
  })

  it("nouvelle demande datée plus d'un an après la date anniversaire : refusée avec le motif, rien n'est envoyé", async () => {
    vi.setSystemTime(new Date("2027-09-02T10:00:00Z"))
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    const r = await run()
    expect(r.success).toBe(false)
    expect(r.error).toContain("délai d'un an")
    expect(r.error).toContain("01/09/2027")
    expect(send).not.toHaveBeenCalled()
    expect(prismaMock.emailDeliveryProof.create).not.toHaveBeenCalled()
  })

  it("nouvelle demande datée le dernier jour du délai (même quantième un an après) : acceptée", async () => {
    vi.setSystemTime(new Date("2027-09-01T10:00:00Z"))
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    expect((await run()).success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("nouvelle demande datée : révision modifiée pendant l'envoi → rien n'est écrit, avertissement explicite", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 0 } as never)
    const r = await run()
    expect(r.success).toBe(true)
    expect(r.data?.warning).toContain("la révision n'a pas été mise à jour")
    expect(prismaMock.leaseRentStep.update).not.toHaveBeenCalled()
  })

  it("nouvelle demande datée : paliers de loyer reportés à la nouvelle date dans la même transaction", async () => {
    const row = validatedHabitation()
    prismaMock.rentRevision.findFirst.mockResolvedValue(row as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    const steps = [
      { id: "s1", label: "Loyer initial", startDate: d(2025, 9, 1), endDate: d(2026, 8, 31), rentHT: 1000 },
      { id: "s2", label: "Révision du 01/09/2026", startDate: d(2026, 9, 1), endDate: null, rentHT: 1040 },
    ]
    ;(row.lease as Record<string, unknown>).rentSteps = steps
    prismaMock.leaseRentStep.findMany.mockResolvedValue(steps as never)
    expect((await run()).success).toBe(true)
    expect(prismaMock.leaseRentStep.update).toHaveBeenCalledWith({
      where: { id: "s2" },
      data: { startDate: d(2026, 9, 10), label: "Révision du 10/09/2026" },
    })
    expect(prismaMock.leaseRentStep.update).toHaveBeenCalledWith({ where: { id: "s1" }, data: { endDate: d(2026, 9, 9) } })
  })

  it("nouvelle demande datée : calcul montré avant l'envoi (ancien loyer, nouveau loyer, date d'effet)", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    const r = await previewRevisionDatedDemand(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(true)
    expect(r.data).toEqual({
      previousRentHT: 1000,
      newRentHT: 1040,
      previousEffectiveDate: d(2026, 9, 1).toISOString(),
      effectiveDate: d(2026, 9, 10).toISOString(),
      anniversaryDate: d(2026, 9, 1).toISOString(),
    })
    expect(send).not.toHaveBeenCalled()
  })

  it("reprise d'une nouvelle demande datée non enregistrée : date de demande ET date d'effet", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    const sentAt = new Date("2026-09-10T10:00:00Z")
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      {
        id: "p1", sentAt, status: "SENT", providerMessageId: "em-1", attachmentStoragePath: null,
        evidence: { isDemand: true, datedDemand: { previousEffectiveDate: d(2026, 9, 1).toISOString(), effectiveDate: d(2026, 9, 10).toISOString() } },
      },
    ] as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(true)
    expect(r.data?.updated).toBe(true)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: REVISION_ID, status: "VALIDEE", notifiedAt: null, effectiveDate: d(2026, 9, 1) },
      data: { notifiedAt: sentAt, notificationProofId: "p1", effectiveDate: d(2026, 9, 10) },
    })
    expect(send).not.toHaveBeenCalled()
  })

  it("triennale validée dont l'effet est passé : le courriel reste informatif (inchangé)", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow(
        { status: "VALIDEE", isValidated: true, scheduledDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 1) },
        { indexationRegime: "REVISION_TRIENNALE", rentSteps: [] },
      ) as never,
    )
    const r = await run()
    expect(r.success).toBe(true)
    expect(send.mock.calls[0][0].proofContext.evidence).toMatchObject({ isDemand: false, effectWithoutDemand: true })
    expect(send.mock.calls[0][0].proofContext.evidence).not.toHaveProperty("datedDemand")
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
    expect(r.data?.warning).toContain("Courriel informatif")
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
    storage.files.set("leases/society-1/revisions/2026/x.pdf", Buffer.from("%PDF x"))
    prismaMock.document.create.mockClear()
    const resumed = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(resumed.success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(prismaMock.rentRevision.updateMany).toHaveBeenLastCalledWith({
      where: { id: REVISION_ID, notifiedAt: null },
      data: { notifiedAt: sentAt, notificationProofId: "p1" },
    })
    // Relecture R17 : courrier rattaché par écriture conditionnelle, puis classé dans la GED.
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: REVISION_ID, notificationFileUrl: null },
      data: { notificationFileUrl: "leases/society-1/revisions/2026/x.pdf" },
    })
    expect(prismaMock.document.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ storagePath: "leases/society-1/revisions/2026/x.pdf" }) }),
    )
  })

})

// ─── Relecture adverse R13 (16/12/2026), scénarios inversés ─────────────────────

describe("R13 — envois simultanés, reprise et indicateur", () => {
  const habitation = () => revisionRow({ indexType: "IRL" }, { leaseType: "HABITATION", indexationRegime: "LOI_1989" })
  const filterByStatus = (all: Array<Record<string, unknown>>) =>
    (async (args: { where: { status: { in: string[] } } }) => all.filter((p) => args.where.status.in.includes(p.status as string))) as never

  // Décision A du 17/12/2026 : réservation par la preuve d'envoi, sous verrou consultatif court.
  it("second envoi pendant un envoi en cours (preuve SENDING de moins de 10 min) : refusé sans rien envoyer", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      { status: "SENDING", providerMessageId: null, createdAt: new Date("2026-09-10T09:55:00Z"), sentAt: new Date("2026-09-10T09:55:00Z"), subject: REVISION_SEND_RESERVATION_SUBJECT },
    ] as never)
    const r = await run()
    expect(r.success).toBe(false)
    expect(r.error).toContain("déjà en cours")
    expect(send).not.toHaveBeenCalled()
    expect(prismaMock.emailDeliveryProof.create).not.toHaveBeenCalled()
  })

  it("verrou par révision, réservation créée dans la transaction courte, envoi hors transaction", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    let openTransactions = 0
    let openDuringSend = -1
    prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prismaMock) => unknown) => {
      openTransactions++
      try {
        return await fn(prismaMock)
      } finally {
        openTransactions--
      }
    }) as never)
    send.mockReset().mockImplementationOnce(async () => {
      openDuringSend = openTransactions
      return { success: true, proofId: "reservation-1" }
    })
    expect((await run()).success).toBe(true)
    expect(openDuringSend).toBe(0)
    const call = JSON.stringify(prismaMock.$executeRaw.mock.calls[0])
    expect(call).toContain("pg_advisory_xact_lock")
    expect(call).toContain(REVISION_ID)
    expect(prismaMock.emailDeliveryProof.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SENDING", entityType: "RentRevision", entityId: REVISION_ID }),
      }),
    )
    expect(send.mock.calls[0][0].reservedProofId).toBe("reservation-1")
  })

  it("réservation jamais complétée de plus de 10 min : abandonnée, nouvel envoi permis", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      { status: "SENDING", providerMessageId: null, createdAt: new Date("2026-09-10T09:45:00Z"), sentAt: new Date("2026-09-10T09:45:00Z"), subject: REVISION_SEND_RESERVATION_SUBJECT },
    ] as never)
    expect((await run()).success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("preuve SENDING ancienne AVEC identifiant du prestataire : envoi accepté « à vérifier », pas de second envoi sans « Renvoyer »", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      { status: "SENDING", providerMessageId: "em-1", createdAt: new Date("2026-09-09T10:00:00Z"), sentAt: new Date("2026-09-09T10:00:00Z") },
    ] as never)
    const r = await run()
    expect(r.success).toBe(false)
    expect(r.error).toContain("Renvoyer")
    expect(send).not.toHaveBeenCalled()
  })

  it("envoi accepté il y a moins de 10 min : refusé, même avec « Renvoyer »", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      { status: "SENT", providerMessageId: "em-1", createdAt: new Date("2026-09-10T09:58:00Z"), sentAt: new Date("2026-09-10T09:58:00Z") },
    ] as never)
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(false)
    expect(r.error).toContain("vient d'être envoyée")
    expect(send).not.toHaveBeenCalled()
  })

  it("envoi accepté ancien : refusé sans « Renvoyer », envoyé avec", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      { status: "DELIVERED", providerMessageId: "em-1", createdAt: new Date("2026-09-01T10:00:00Z"), sentAt: new Date("2026-09-01T10:00:00Z") },
    ] as never)
    const refused = await run()
    expect(refused.success).toBe(false)
    expect(refused.error).toContain("Renvoyer")
    expect(send).not.toHaveBeenCalled()
    expect((await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })).success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("échec sans envoi : la réservation jamais complétée est retirée (seulement elle)", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    send.mockReset().mockResolvedValueOnce({ success: false, notSent: true, error: "La réservation de cet envoi n'a pas pu être confirmée : rien n'a été envoyé." })
    const r = await run()
    expect(r.success).toBe(false)
    expect(r.error).toContain("rien n'a été envoyé")
    expect(storage.files.size).toBe(0)
    expect(prismaMock.emailDeliveryProof.deleteMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: "reservation-1",
        status: "SENDING",
        providerMessageId: null,
        subject: expect.stringContaining("envoi réservé"),
      }),
    })
  })

  it("exception avant l'envoi (rendu du PDF) : réservation retirée, erreur rendue", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    const { renderRevisionLetterPdf } = await import("@/lib/revision-letter-pdf")
    ;(renderRevisionLetterPdf as unknown as { mockRejectedValueOnce: (e: Error) => void }).mockRejectedValueOnce(new Error("rendu"))
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const r = await run()
    errorSpy.mockRestore()
    expect(r.success).toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(prismaMock.emailDeliveryProof.deleteMany).toHaveBeenCalled()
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
    expect(uncertain.get("rev-b")).toEqual({
      since: new Date("2026-09-11T10:00:00Z"), toVerify: true,
      retryUntil: new Date("2026-09-12T09:00:00Z"), retryWindowPassed: true,
    })
    expect(uncertain.get("rev-a")).toBeNull()
    // Décision « Courriel informatif » : alerte d'écart effet / demande sur la révision.
    const effect = new Map(r.data!.map((x) => [x.id, x.effectWithoutDemand]))
    expect(effect.get("rev-c")).toBe(true)
    expect(effect.get("rev-a")).toBe(false)
    // Décision A du 17/12/2026 : dernier envoi accepté (bouton « Renvoyer »).
    const lastSent = new Map(r.data!.map((x) => [x.id, x.lastAcceptedSendAt]))
    expect(lastSent.get("rev-a")).toEqual(new Date("2026-09-10T10:00:00Z"))
    expect(lastSent.get("rev-c")).toBeNull()
  })

  it("liste : une réservation jamais complétée n'est ni un envoi incertain ni un envoi accepté", async () => {
    vi.useRealTimers()
    prismaMock.rentRevision.findMany.mockResolvedValue([
      {
        id: "rev-r", status: "PROPOSEE", scheduledDate: d(2026, 7, 1), effectiveDate: d(2026, 7, 1), previousRentHT: 1000, newRentHT: 1040,
        indexType: "IRL", baseIndexValue: 100, newIndexValue: 104, formula: null, source: null, createdAt: d(2026, 6, 1),
        notifiedAt: null, notificationFileUrl: null, validatedAt: null, validatedBy: null, rejectedAt: null, rejectedById: null,
        rejectionReason: null,
        lease: {
          id: LEASE_ID, status: "EN_COURS", currentRentHT: 1000, leaseType: "HABITATION", indexationRegime: "LOI_1989",
          tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
          lot: { number: "A1", building: { name: "Imm", city: "Paris" } },
        },
      },
    ] as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      {
        id: "res", entityId: "rev-r", sentAt: new Date("2026-09-11T10:00:00Z"), status: "SENDING", providerMessageId: null,
        attachmentStoragePath: null, evidence: { reservation: true }, subject: REVISION_SEND_RESERVATION_SUBJECT,
      },
    ] as never)
    prismaMock.user.findMany.mockResolvedValue([] as never)
    mockAuthSession(UserRole.LECTURE)
    const r = await getSocietyRevisions(SOCIETY_ID, {})
    expect(r.data![0].notificationUncertain).toBeNull()
    expect(r.data![0].lastAcceptedSendAt).toBeNull()
    expect(r.data![0].notificationRecordPending).toBe(false)
  })

  it("liste (R19) : courrier rattaché absent des documents : « à classer » ; classé : non", async () => {
    vi.useRealTimers()
    const row = (id: string, path: string) => ({
      id, status: "PROPOSEE", scheduledDate: d(2026, 7, 1), effectiveDate: d(2026, 7, 1), previousRentHT: 1000, newRentHT: 1040,
      indexType: "IRL", baseIndexValue: 100, newIndexValue: 104, formula: null, source: null, createdAt: d(2026, 6, 1),
      notifiedAt: d(2026, 6, 20), notificationFileUrl: path, validatedAt: null, validatedBy: null, rejectedAt: null, rejectedById: null,
      rejectionReason: null,
      lease: {
        id: LEASE_ID, status: "EN_COURS", currentRentHT: 1000, leaseType: "HABITATION", indexationRegime: "LOI_1989",
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
        lot: { number: "A1", building: { name: "Imm", city: "Paris" } },
      },
    })
    prismaMock.rentRevision.findMany.mockResolvedValue([
      row("rev-x", "leases/society-1/revisions/2026/a-classer.pdf"),
      row("rev-y", "leases/society-1/revisions/2026/classe.pdf"),
    ] as never)
    // Un document à la corbeille ne compte pas comme classé (R20) : seuls les documents actifs sont lus.
    prismaMock.document.findMany.mockImplementation((async (args: { where: Record<string, unknown> }) =>
      args.where.deletedAt === null ? [{ storagePath: "leases/society-1/revisions/2026/classe.pdf" }] : [
        { storagePath: "leases/society-1/revisions/2026/classe.pdf" },
        { storagePath: "leases/society-1/revisions/2026/a-classer.pdf" },
      ]) as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never)
    prismaMock.user.findMany.mockResolvedValue([] as never)
    mockAuthSession(UserRole.LECTURE)
    const r = await getSocietyRevisions(SOCIETY_ID, {})
    const byId = new Map(r.data!.map((x) => [x.id, x.letterToFile]))
    expect(byId.get("rev-x")).toBe(true)
    expect(byId.get("rev-y")).toBe(false)
  })
})

// Relecture adverse R15 (17/12/2026), scénarios inversés.
describe("R15 — envoi incertain, demande non enregistrée, date de référence", () => {
  const habitation = () => revisionRow({ indexType: "IRL" }, { leaseType: "HABITATION", indexationRegime: "LOI_1989" })
  const filled = (iso: string, over: Record<string, unknown> = {}) => ({
    id: "pu", status: "SENDING", providerMessageId: null, createdAt: new Date(iso), sentAt: new Date(iso),
    subject: "Révision de votre loyer — Imm — Lot A1 — 1 040,00 € HT", attachmentStoragePath: null,
    evidence: { isDemand: true, referenceDate: iso }, ...over,
  })
  const retry = emailMocks.resendUncertainEmailDeliveryProof

  it("défaut 2 : preuve complétée à l'issue incertaine (11 min) : refus sans « Renvoyer », rien n'est réservé ni envoyé", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([filled("2026-09-10T09:49:00Z")] as never)
    const r = await run()
    expect(r.success).toBe(false)
    expect(r.error).toContain("incertaine")
    expect(r.error).toContain("Renvoyer")
    expect(send).not.toHaveBeenCalled()
    expect(retry).not.toHaveBeenCalled()
    expect(prismaMock.emailDeliveryProof.create).not.toHaveBeenCalled()
  })

  it("défaut 2 : « Renvoyer » dans les 24 h reprend LA MÊME preuve (même contenu, même clé), sans nouvelle réservation", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    const pdf = Buffer.from("%PDF courrier d'origine")
    const path = "leases/society-1/revisions/2026/origine.pdf"
    storage.files.set(path, pdf)
    const { createHash } = await import("node:crypto")
    const html = "<p>courriel d'origine</p>"
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([filled("2026-09-09T12:00:00Z", { attachmentStoragePath: path })] as never)
    prismaMock.emailDeliveryProof.findFirst.mockResolvedValue({
      id: "pu", sentAt: new Date("2026-09-09T12:00:00Z"), recipientEmail: "jean@example.invalid",
      subject: "Révision de votre loyer — Imm — Lot A1 — 1 040,00 € HT", htmlSnapshot: html,
      htmlSha256: createHash("sha256").update(html).digest("hex"), replyTo: "sci@example.invalid", bcc: [],
      attachmentFileName: "revision.pdf", attachmentStoragePath: path,
      attachmentSha256: createHash("sha256").update(pdf).digest("hex"),
    } as never)
    retry.mockResolvedValueOnce({ success: true, emailId: "em-1", proofId: "pu", proofTransitioned: true })
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(true)
    expect(prismaMock.emailDeliveryProof.create).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(retry).toHaveBeenCalledTimes(1)
    expect(retry.mock.calls[0][0]).toMatchObject({
      proofId: "pu", to: "jean@example.invalid", html, replyTo: "sci@example.invalid",
      attachments: [{ filename: "revision.pdf", content: pdf, storagePath: path }],
    })
    // Demande enregistrée à la date de référence de l'envoi d'origine.
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: REVISION_ID, notifiedAt: null },
      data: { notifiedAt: new Date("2026-09-09T12:00:00Z"), notificationProofId: "pu" },
    })
    expect(r.data?.warning).toContain("un seul courriel")
  })

  it("défaut 2 : reprise toujours incertaine : la preuve n'est pas mise en échec, message explicite", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    const html = "<p>x</p>"
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([filled("2026-09-10T09:00:00Z")] as never)
    prismaMock.emailDeliveryProof.findFirst.mockResolvedValue({
      id: "pu", sentAt: new Date("2026-09-10T09:00:00Z"), recipientEmail: "jean@example.invalid", subject: "s", htmlSnapshot: html,
      htmlSha256: null, replyTo: null, bcc: [], attachmentFileName: null, attachmentStoragePath: null, attachmentSha256: null,
    } as never)
    retry.mockResolvedValueOnce({ success: false, uncertain: true, error: "Issue incertaine (réponse 504)", proofId: "pu" })
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(false)
    expect(r.error).toContain("reste incertaine")
    expect(r.error).toContain("11/09/2026")
    expect(prismaMock.emailDeliveryProof.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.emailDeliveryProof.deleteMany).not.toHaveBeenCalled()
  })

  it("défaut 2 : courrier d'origine illisible : pas de reprise sous la même clé, rien n'est envoyé", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([filled("2026-09-10T09:00:00Z")] as never)
    prismaMock.emailDeliveryProof.findFirst.mockResolvedValue({
      id: "pu", sentAt: new Date("2026-09-10T09:00:00Z"), recipientEmail: "jean@example.invalid", subject: "s", htmlSnapshot: "<p>x</p>",
      htmlSha256: null, replyTo: null, bcc: [], attachmentFileName: "revision.pdf",
      attachmentStoragePath: "leases/society-1/revisions/2026/absent.pdf", attachmentSha256: "abc",
    } as never)
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(false)
    expect(r.error).toContain("reproduit à l'identique")
    expect(retry).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it("défaut 2 : « Renvoyer » plus de 24 h après l'envoi incertain : nouvel envoi (nouvelle réservation)", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([filled("2026-09-09T09:59:00Z")] as never)
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(true)
    expect(retry).not.toHaveBeenCalled()
    expect(prismaMock.emailDeliveryProof.create).toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("défaut 3 : demande acceptée non enregistrée : « Renvoyer » refusé, renvoi vers « Reprendre l'enregistrement »", async () => {
    const validated = revisionRow(
      { status: "VALIDEE", isValidated: true, scheduledDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 1), indexType: "IRL" },
      { leaseType: "HABITATION", indexationRegime: "LOI_1989", rentSteps: [] },
    )
    prismaMock.rentRevision.findFirst.mockResolvedValue(validated as never)
    vi.setSystemTime(new Date("2026-09-12T10:00:00Z"))
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      {
        id: "p1", status: "SENT", providerMessageId: "em-1", createdAt: new Date("2026-09-10T10:00:00Z"),
        sentAt: new Date("2026-09-10T10:00:00Z"), subject: "Demande", attachmentStoragePath: null,
        evidence: {
          isDemand: true, referenceDate: "2026-09-10T10:00:00.000Z",
          datedDemand: { previousEffectiveDate: d(2026, 9, 1).toISOString(), effectiveDate: d(2026, 9, 10).toISOString() },
        },
      },
    ] as never)
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(false)
    expect(r.error).toContain("Reprendre l'enregistrement")
    expect(send).not.toHaveBeenCalled()
    expect(prismaMock.emailDeliveryProof.create).not.toHaveBeenCalled()
  })

  it("défaut 9 : une seule date de référence, inscrite à la réservation et sur la preuve, date le courrier et la demande", async () => {
    vi.setSystemTime(new Date("2026-09-10T21:59:59Z")) // 23:59:59 à Paris
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    const reference = new Date("2026-09-10T21:59:59Z")
    send.mockReset().mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2026-09-10T22:00:30Z")) // l'envoi passe minuit
      return { success: true, proofId: "reservation-1" }
    })
    expect((await run()).success).toBe(true)
    const reservation = prismaMock.emailDeliveryProof.create.mock.calls[0][0] as { data: { evidence: Record<string, unknown> } }
    expect(reservation.data.evidence.referenceDate).toBe(reference.toISOString())
    const params = send.mock.calls[0][0]
    expect(params.now).toEqual(reference)
    expect(params.proofContext.evidence.referenceDate).toBe(reference.toISOString())
    expect(prismaMock.rentRevision.updateMany).toHaveBeenCalledWith({
      where: { id: REVISION_ID, notifiedAt: null },
      data: { notifiedAt: reference, notificationProofId: "reservation-1" },
    })
  })
})

// Relecture adverse R16 (17/12/2026), scénarios inversés.
describe("R16 — reprises simultanées, « Marquer notifiée », preuve fournie", () => {
  const habitation = () => revisionRow({ indexType: "IRL" }, { leaseType: "HABITATION", indexationRegime: "LOI_1989" })
  const validatedHabitation = () =>
    revisionRow(
      { status: "VALIDEE", isValidated: true, scheduledDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 1), indexType: "IRL" },
      { leaseType: "HABITATION", indexationRegime: "LOI_1989", rentSteps: [] },
    )
  const retry = emailMocks.resendUncertainEmailDeliveryProof
  const uncertainRow = (iso: string) => ({
    id: "pu", status: "SENDING", providerMessageId: null, createdAt: new Date(iso), sentAt: new Date(iso),
    subject: "Révision de votre loyer", errorMessage: "Issue incertaine (réponse 504)", attachmentStoragePath: null,
    evidence: { isDemand: true, referenceDate: iso, sender: "\"SCI\" <sci@example.invalid>" },
  })
  // Écritures conditionnelles simulées : la première l'emporte (demande, courrier rattaché).
  const conditionalRevisionWrites = () => {
    const wins = { file: 0, demand: 0 }
    prismaMock.rentRevision.updateMany.mockImplementation((async (args: { where: Record<string, unknown> }) => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      if ("notificationFileUrl" in args.where) {
        if (wins.file > 0) return { count: 0 }
        wins.file++
        return { count: 1 }
      }
      if ("notifiedAt" in args.where) {
        if (wins.demand > 0) return { count: 0 }
        wins.demand++
        return { count: 1 }
      }
      return { count: 1 }
    }) as never)
    return wins
  }
  const auditCalls = () => vi.mocked(createAuditLog).mock.calls as unknown as Array<[{ details: Record<string, unknown> }]>
  const resumeJournals = () => auditCalls().filter(([e]) => e.details.action === "resume_notification_record")
  const acceptedJournals = () => auditCalls().filter(([e]) => e.details.outcome === "accepted")
  beforeEach(() => {
    vi.mocked(createAuditLog).mockClear()
    prismaMock.document.create.mockClear()
    prismaMock.document.findFirst.mockResolvedValue(null as never)
  })
  const LETTER_PATH = "leases/society-1/revisions/2026/origine.pdf"
  const sentProofRow = () => ({
    id: "pu", status: "SENT", providerMessageId: "em-1", createdAt: new Date("2026-09-10T08:00:00Z"),
    sentAt: new Date("2026-09-10T08:00:00Z"), subject: "Révision de votre loyer", errorMessage: null,
    attachmentStoragePath: LETTER_PATH,
    evidence: { isDemand: true, referenceDate: "2026-09-10T08:00:00Z", pdfFileName: "revision.pdf" },
  })
  const retryReadyProof = async () => {
    const { createHash } = await import("node:crypto")
    const pdf = Buffer.from("%PDF origine")
    storage.files.set(LETTER_PATH, pdf)
    prismaMock.emailDeliveryProof.findFirst.mockResolvedValue({
      id: "pu", sentAt: new Date("2026-09-10T08:00:00Z"), recipientEmail: "jean@example.invalid", subject: "Révision de votre loyer",
      htmlSnapshot: "<p>o</p>", htmlSha256: null, replyTo: null, bcc: [], attachmentFileName: "revision.pdf", attachmentStoragePath: LETTER_PATH,
      attachmentSha256: createHash("sha256").update(pdf).digest("hex"), evidence: { sender: "\"SCI\" <sci@example.invalid>" },
    } as never)
  }

  it("I-B (R17) : webhook arrivé avant, « Reprendre l'enregistrement » : demande enregistrée, courrier classé une fois, un journal", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    storage.files.set(LETTER_PATH, Buffer.from("%PDF origine"))
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([sentProofRow()] as never)
    const wins = conditionalRevisionWrites()
    const results = await Promise.all([1, 2].map(() => resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)))
    expect(results.every((r) => r.success)).toBe(true)
    expect(prismaMock.document.create).toHaveBeenCalledTimes(1)
    expect(prismaMock.document.create.mock.calls[0][0]).toMatchObject({ data: { storagePath: LETTER_PATH, fileName: "revision.pdf" } })
    expect(wins).toEqual({ file: 1, demand: 1 })
    expect(resumeJournals()).toHaveLength(1)
    expect(results.some((r) => r.data?.warning?.includes("déjà en cours"))).toBe(true)
  })

  it("I-B (R17) : webhook pendant la reprise : la reprise enregistre et classe le courrier, sans journal « accepté »", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    await retryReadyProof()
    let calls = 0
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async () => {
      calls++
      // 1re lecture (réservation) : incertaine ; ensuite le webhook l'a passée à SENT.
      return calls === 1 ? [{ ...uncertainRow("2026-09-10T08:00:00Z"), attachmentStoragePath: LETTER_PATH }] : [sentProofRow()]
    }) as never)
    retry.mockResolvedValue({ success: true, emailId: "em-1", proofId: "pu", proofTransitioned: false })
    const wins = conditionalRevisionWrites()
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(true)
    expect(r.data?.warning).toContain("confirmation avait déjà été reçue")
    expect(r.data?.warning).not.toContain("Reprendre l'enregistrement")
    expect(prismaMock.document.create).toHaveBeenCalledTimes(1)
    expect(wins).toEqual({ file: 1, demand: 1 })
    expect(resumeJournals()).toHaveLength(1)
    expect(acceptedJournals()).toHaveLength(0)
  })

  it("I-B (R17) : « Reprendre l'enregistrement » en même temps que la reprise : un document, un journal d'enregistrement", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    await retryReadyProof()
    let status = "SENDING"
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async () =>
      status === "SENDING" ? [{ ...uncertainRow("2026-09-10T08:00:00Z"), attachmentStoragePath: LETTER_PATH }] : [sentProofRow()]) as never)
    let markSent: () => void = () => {}
    const proofSent = new Promise<void>((resolve) => (markSent = resolve))
    retry.mockImplementation(async () => {
      status = "SENT"
      markSent()
      await new Promise((resolve) => setTimeout(resolve, 2))
      return { success: true, emailId: "em-1", proofId: "pu", proofTransitioned: true }
    })
    const wins = conditionalRevisionWrites()
    // « Reprendre l'enregistrement » part dès que la preuve est SENT, pendant la reprise.
    const [b, a] = await Promise.all([
      sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true }),
      proofSent.then(() => resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)),
    ])
    expect(a.success && b.success).toBe(true)
    expect(prismaMock.document.create).toHaveBeenCalledTimes(1)
    expect(wins).toEqual({ file: 1, demand: 1 })
    expect(resumeJournals()).toHaveLength(1)
    expect(acceptedJournals()).toHaveLength(1)
  })

  it("I-B (R17) : courrier déjà classé sous ce chemin (envoi d'origine) : pas de second document", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    storage.files.set(LETTER_PATH, Buffer.from("%PDF origine"))
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([sentProofRow()] as never)
    prismaMock.document.findFirst.mockResolvedValue({ id: "doc-existant" } as never)
    conditionalRevisionWrites()
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(true)
    expect(prismaMock.document.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societyId: SOCIETY_ID, storagePath: LETTER_PATH, deletedAt: null } }),
    )
    expect(prismaMock.document.create).not.toHaveBeenCalled()
  })

  it("F1 (R19) : classement en panne après le rattachement : courrier « à classer », puis « Reprendre » et « Classer le courrier » le classent une fois", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    storage.files.set(LETTER_PATH, Buffer.from("%PDF origine"))
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([sentProofRow()] as never)
    const wins = conditionalRevisionWrites()
    prismaMock.document.create.mockRejectedValueOnce(new Error("base indisponible"))
    const first = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(first.success).toBe(true)
    expect(first.data?.warning).toContain("Courrier à classer dans les documents")
    expect(wins).toEqual({ file: 1, demand: 1 })
    // La révision garde le rattachement : la reprise suivante classe le courrier resté à classer.
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow({ indexType: "IRL", notifiedAt: new Date("2026-09-10T08:00:00Z"), notificationFileUrl: LETTER_PATH },
        { leaseType: "HABITATION", indexationRegime: "LOI_1989" }) as never,
    )
    prismaMock.document.create.mockResolvedValue({ id: "doc-1" } as never)
    const second = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(second.success).toBe(true)
    expect(second.data?.warning).toContain("Courrier classé dans les documents")
    expect(prismaMock.document.create).toHaveBeenCalledTimes(2) // 1 échec, 1 réussite
    expect(prismaMock.$executeRaw).toHaveBeenCalled() // verrou sur le chemin du courrier
    // « Classer le courrier » : déjà classé, aucun second document.
    prismaMock.document.findFirst.mockResolvedValue({ id: "doc-1" } as never)
    const third = await fileRevisionLetter(SOCIETY_ID, REVISION_ID)
    expect(third.success).toBe(true)
    expect(third.data?.filed).toBe(false)
    expect(prismaMock.document.create).toHaveBeenCalledTimes(2)
  })

  it("F1 (R19) : « Classer le courrier » classe un courrier resté à classer et le journalise", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow({ indexType: "IRL", notifiedAt: new Date("2026-09-10T08:00:00Z"), notificationFileUrl: LETTER_PATH },
        { leaseType: "HABITATION", indexationRegime: "LOI_1989" }) as never,
    )
    storage.files.set(LETTER_PATH, Buffer.from("%PDF origine"))
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([sentProofRow()] as never)
    const r = await fileRevisionLetter(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(true)
    expect(r.data?.filed).toBe(true)
    expect(prismaMock.document.create.mock.calls[0][0]).toMatchObject({ data: { storagePath: LETTER_PATH, fileName: "revision.pdf" } })
    expect(auditCalls().filter(([e]) => e.details.action === "file_revision_letter")).toHaveLength(1)
  })

  it("corbeille (R20) : un courrier dont le document est à la corbeille est reclassé dans un nouveau document actif", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(
      revisionRow({ indexType: "IRL", notifiedAt: new Date("2026-09-10T08:00:00Z"), notificationFileUrl: LETTER_PATH },
        { leaseType: "HABITATION", indexationRegime: "LOI_1989" }) as never,
    )
    storage.files.set(LETTER_PATH, Buffer.from("%PDF origine"))
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([sentProofRow()] as never)
    // Seul un document à la corbeille existe sous ce chemin.
    prismaMock.document.findFirst.mockImplementation((async (args: { where: Record<string, unknown> }) =>
      args.where.deletedAt === null ? null : { id: "doc-corbeille" }) as never)
    const r = await fileRevisionLetter(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(true)
    expect(r.data?.filed).toBe(true)
    expect(prismaMock.document.create).toHaveBeenCalledTimes(1)
    expect(prismaMock.document.update).not.toHaveBeenCalled()
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled()
  })

  it("F2 (R19) : « Renvoyer » accepté, classement puis demande en panne : les deux avertissements remontent", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    await retryReadyProof()
    let status = "SENDING"
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async () =>
      status === "SENDING" ? [{ ...uncertainRow("2026-09-10T08:00:00Z"), attachmentStoragePath: LETTER_PATH }] : [sentProofRow()]) as never)
    retry.mockImplementation(async () => {
      status = "SENT"
      return { success: true, emailId: "em-1", proofId: "pu", proofTransitioned: true }
    })
    prismaMock.rentRevision.updateMany.mockImplementation((async (args: { where: Record<string, unknown> }) => {
      if ("notifiedAt" in args.where) throw new Error("panne de la base")
      return { count: 1 }
    }) as never)
    prismaMock.document.create.mockRejectedValueOnce(new Error("base indisponible"))
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(true)
    expect(r.data?.recordPending).toBe(true)
    expect(r.data?.warning).toContain("ne le renvoyez pas")
    expect(r.data?.warning).toContain("Reprendre l'enregistrement")
    expect(r.data?.warning).toContain("Courrier à classer dans les documents")
    expect(auditCalls().filter(([e]) => e.details.action === "resume_notification_record" && e.details.demandError)).toHaveLength(1)
  })

  it("m-1 (R19) : prise perdue sur un instantané périmé, tout déjà fait : « déjà enregistré », pas « en cours »", async () => {
    prismaMock.rentRevision.findFirst
      .mockResolvedValueOnce(habitation() as never)
      .mockResolvedValue({ notificationFileUrl: LETTER_PATH, notifiedAt: new Date("2026-09-10T08:00:00Z") } as never)
    storage.files.set(LETTER_PATH, Buffer.from("%PDF origine"))
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([sentProofRow()] as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 0 } as never)
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(true)
    expect(r.data?.warning).toContain("déjà enregistré")
    expect(prismaMock.document.create).not.toHaveBeenCalled()
  })

  it("m-2 (R19) : « Renvoyer » d'un envoi déjà confirmé par le webhook : tentative journalisée à part", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    await retryReadyProof()
    let calls = 0
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async () =>
      ++calls === 1 ? [{ ...uncertainRow("2026-09-10T08:00:00Z"), attachmentStoragePath: LETTER_PATH }] : [sentProofRow()]) as never)
    retry.mockResolvedValue({ success: true, emailId: "em-1", proofId: "pu", proofTransitioned: false })
    conditionalRevisionWrites()
    await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(acceptedJournals()).toHaveLength(0)
    expect(auditCalls().filter(([e]) => e.details.outcome === "accepted_already_confirmed")).toHaveLength(1)
  })

  it("m-3 (R19) : PDF illisible : demande enregistrée, aucun chemin de courrier inscrit au journal", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([sentProofRow()] as never)
    conditionalRevisionWrites()
    const r = await resumeRevisionNotificationRecord(SOCIETY_ID, REVISION_ID)
    expect(r.success).toBe(true)
    expect(r.data?.warning).toContain("n'a pas pu être relu")
    const [journal] = resumeJournals()
    expect(journal[0].details.notificationFileUrl).toBeNull()
    expect(journal[0].details.notifiedAt).toBeTruthy()
  })

  it("m-4 (R19) : l'écart total exclut les appels qui ont déjà un avoir, signalés à part", () => {
    const msg = datedDemandRegularizationMessage(
      [
        { id: "a", invoiceNumber: "AL-09", periodStart: null, periodEnd: null, billedTTC: 1040, dueTTC: 1028, gapTTC: 12, hasCreditNote: true },
        { id: "b", invoiceNumber: "AL-10", periodStart: null, periodEnd: null, billedTTC: 1090, dueTTC: 1040, gapTTC: 50, hasCreditNote: false },
      ],
      { previousEffectiveDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 10) },
    )
    expect(msg).toContain("un avoir a déjà été émis pour cet appel : écart à vérifier")
    expect(msg).toContain("Écart total (facturé moins dû) : +50,00 € TTC, hors 1 appel(s) ayant déjà un avoir, à vérifier à part.")
  })

  it("m-d (R20) : total nul avec exclusions : la mention reste ; montant non calculable signalé", () => {
    const base = { periodStart: null, periodEnd: null, billedTTC: 1040, dueTTC: 1040, hasCreditNote: false }
    const msg = datedDemandRegularizationMessage(
      [
        { ...base, id: "a", invoiceNumber: "AL-09", gapTTC: 20 },
        { ...base, id: "b", invoiceNumber: "AL-10", gapTTC: -20 },
        { ...base, id: "c", invoiceNumber: "AL-11", gapTTC: 12, hasCreditNote: true },
        { ...base, id: "d", invoiceNumber: "AL-12", gapTTC: null, dueTTC: null },
      ],
      { previousEffectiveDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 10) },
    )
    expect(msg).toContain("AL-12 (facturé 1 040,00 € TTC, montant dû non calculable)")
    expect(msg).toContain(
      "Écart total (facturé moins dû) : 0,00 € TTC, hors 1 appel(s) ayant déjà un avoir et 1 appel(s) au montant dû non calculable, à vérifier à part.",
    )
  })

  it("m-d (R17) : mise à jour de la preuve en échec après acceptation : enregistrement fait, jamais « déjà pris en compte »", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    await retryReadyProof()
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([{ ...uncertainRow("2026-09-10T08:00:00Z"), attachmentStoragePath: LETTER_PATH }] as never)
    retry.mockResolvedValue({ success: true, emailId: "em-1", proofId: "pu", proofError: "base indisponible" })
    const wins = conditionalRevisionWrites()
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(true)
    expect(r.data?.warning).toContain("n'a pas pu être mise à jour")
    expect(r.data?.warning).not.toContain("déjà été reçue")
    expect(wins).toEqual({ file: 1, demand: 1 })
    expect(prismaMock.document.create).toHaveBeenCalledTimes(1)
    expect(acceptedJournals()).toHaveLength(1)
  })

  it("I1 : trois « Renvoyer » simultanés : un seul enregistrement, un seul document GED, un seul journal « accepté »", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    const { createHash } = await import("node:crypto")
    const pdf = Buffer.from("%PDF origine")
    const path = "leases/society-1/revisions/2026/origine.pdf"
    storage.files.set(path, pdf)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([{ ...uncertainRow("2026-09-10T08:00:00Z"), attachmentStoragePath: path }] as never)
    prismaMock.emailDeliveryProof.findFirst.mockResolvedValue({
      id: "pu", sentAt: new Date("2026-09-10T08:00:00Z"), recipientEmail: "jean@example.invalid", subject: "Révision de votre loyer",
      htmlSnapshot: "<p>o</p>", htmlSha256: null, replyTo: null, bcc: [], attachmentFileName: "revision.pdf", attachmentStoragePath: path,
      attachmentSha256: createHash("sha256").update(pdf).digest("hex"), evidence: { sender: "\"SCI\" <sci@example.invalid>" },
    } as never)
    // Resend rend la même réponse aux trois ; l'écriture conditionnelle SENDING → SENT ne réussit qu'une fois.
    let status = "SENDING"
    retry.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      const transitioned = status === "SENDING"
      status = "SENT"
      return { success: true, emailId: "em-1", proofId: "pu", proofTransitioned: transitioned }
    })
    const wins = conditionalRevisionWrites()
    const results = await Promise.all([1, 2, 3].map(() => sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })))
    expect(results.map((r) => r.error ?? "ok")).toEqual(["ok", "ok", "ok"])
    expect(retry).toHaveBeenCalledTimes(3)
    expect(retry.mock.calls[0][0].sender).toBe("\"SCI\" <sci@example.invalid>")
    expect(prismaMock.document.create).toHaveBeenCalledTimes(1)
    expect(wins).toEqual({ file: 1, demand: 1 })
    expect(resumeJournals()).toHaveLength(1)
    expect(acceptedJournals()).toHaveLength(1)
  })

  it("m2 : conflit d'idempotence « contenu différent » : message propre, aucun second courriel", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([uncertainRow("2026-09-10T08:00:00Z")] as never)
    prismaMock.emailDeliveryProof.findFirst.mockResolvedValue({
      id: "pu", sentAt: new Date("2026-09-10T08:00:00Z"), recipientEmail: "jean@example.invalid", subject: "s", htmlSnapshot: "<p>x</p>",
      htmlSha256: null, replyTo: null, bcc: [], attachmentFileName: null, attachmentStoragePath: null, attachmentSha256: null, evidence: {},
    } as never)
    retry.mockResolvedValueOnce({ success: false, uncertain: true, errorCode: "invalid_idempotent_request", error: "409", proofId: "pu" })
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(false)
    expect(r.error).toContain("ne correspond plus à celui de l'envoi d'origine")
  })

  it("m3 : preuve complétée en attente de la réponse de la messagerie : « Renvoyer » refusé (envoi en cours), aucune reprise", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([{ ...uncertainRow("2026-09-10T09:58:00Z"), errorMessage: null }] as never)
    const r = await sendRevisionNotification(SOCIETY_ID, REVISION_ID, { resend: true })
    expect(r.success).toBe(false)
    expect(r.error).toContain("déjà en cours")
    expect(retry).not.toHaveBeenCalled()
  })

  it("I2 : « Marquer notifiée » au 12/09 alors qu'une demande du 05/09 a été acceptée sans être enregistrée : refusé", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    vi.setSystemTime(new Date("2026-09-13T10:00:00Z"))
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      {
        id: "p1", status: "SENT", providerMessageId: "em-1", createdAt: new Date("2026-09-05T10:00:00Z"), sentAt: new Date("2026-09-05T10:00:00Z"),
        subject: "Demande", errorMessage: null, attachmentStoragePath: null,
        evidence: { isDemand: true, referenceDate: "2026-09-05T10:00:00.000Z", datedDemand: { previousEffectiveDate: d(2026, 9, 1).toISOString(), effectiveDate: d(2026, 9, 5).toISOString() } },
      },
    ] as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 9, 12) })
    expect(r.success).toBe(false)
    expect(r.error).toContain("Reprendre l'enregistrement")
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
  })

  it("I2 : envoi à l'issue incertaine de moins de 23 h : « Marquer notifiée » refusé", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(validatedHabitation() as never)
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([uncertainRow("2026-09-10T08:00:00Z")] as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 9, 9) })
    expect(r.success).toBe(false)
    expect(r.error).toContain("issue incertaine")
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
  })

  it("m8 : preuve fournie par le navigateur qui n'appartient pas à cette révision : refusée, rien n'est écrit", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(habitation() as never)
    prismaMock.emailDeliveryProof.findFirst.mockResolvedValue(null as never)
    const r = await markRevisionNotified(SOCIETY_ID, { revisionId: REVISION_ID, notifiedAt: d(2026, 6, 20), notificationProofId: "clh3x2z4k0009qh8g7z1y2v3t" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("Preuve d'envoi inconnue")
    expect(prismaMock.emailDeliveryProof.findFirst.mock.calls[0][0]).toMatchObject({
      where: { id: "clh3x2z4k0009qh8g7z1y2v3t", societyId: SOCIETY_ID, entityType: "RentRevision", entityId: REVISION_ID },
    })
    expect(prismaMock.rentRevision.update).not.toHaveBeenCalled()
  })
})

describe("validation et notification", () => {
  function prepare() {
    const row = revisionRow({}, { status: "EN_COURS", currentRentHT: 1000 })
    prismaMock.rentRevision.findFirst.mockResolvedValueOnce(row as never)
      .mockResolvedValue({ ...row, status: "VALIDEE" } as never)
    prismaMock.rentRevision.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.lease.updateMany.mockResolvedValue({ count: 1 })
  }
  it("valide une seule fois puis adresse le courrier, même après double clic", async () => {
    prepare()
    expect(await validateAndNotifyRevision(SOCIETY_ID, REVISION_ID)).toMatchObject({ validated: true, notification: { success: true } })
    expect((await validateAndNotifyRevision(SOCIETY_ID, REVISION_ID)).validated).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
    expect(prismaMock.lease.updateMany).toHaveBeenCalledTimes(1)
  })
  it("bloque une rupture entre révision et avenant avant validation et envoi isolé", async () => {
    prepare()
    prismaMock.lease.findFirst.mockResolvedValue({
      currentRentHT: 1000, rentSteps: [],
      rentRevisions: [{ status: "VALIDEE", effectiveDate: d(2026, 4, 9), previousRentHT: 1000, newRentHT: 990 }],
      amendments: [{ amendmentNumber: 1, effectiveDate: d(2026, 4, 22), previousRentHT: 800, newRentHT: 1000 }],
    } as never)
    expect(await validateAndNotifyRevision(SOCIETY_ID, REVISION_ID)).toMatchObject({ validated: false, error: expect.stringContaining("incohérent") })
    expect((await run()).error).toContain("incohérent")
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.emailDeliveryProof.create).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
  it("distingue un refus de messagerie après validation", async () => {
    prepare()
    send.mockReset().mockResolvedValue({ success: false, error: "refus" })
    expect(await validateAndNotifyRevision(SOCIETY_ID, REVISION_ID)).toMatchObject({ validated: true, notification: { success: false } })
    expect(send).toHaveBeenCalledTimes(1)
  })
  it("refuse avant écriture sans destinataire", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(revisionRow({}, { tenant: { email: null, billingEmail: null } }) as never)
    expect((await validateAndNotifyRevision(SOCIETY_ID, REVISION_ID)).error).toContain("courriel")
    expect(prismaMock.rentRevision.updateMany).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
})
