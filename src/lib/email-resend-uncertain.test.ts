// @vitest-environment node
// Relecture R14 (16/12/2026) : le SDK Resend RÉEL (6.12) ne lève jamais d'exception ; coupure,
// délai dépassé et réponse illisible reviennent en `error.statusCode` null, une erreur du serveur
// en 5xx. sendMail doit les traiter en issue incertaine ; un 4xx reste un refus.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/env", () => ({ env: { RESEND_API_KEY: "re_test" } }))
const proofMocks = vi.hoisted(() => ({
  createEmailDeliveryProof: vi.fn().mockResolvedValue({ id: "proof-1" }),
  markEmailDeliveryProofSent: vi.fn().mockResolvedValue(undefined),
  markEmailDeliveryProofFailed: vi.fn().mockResolvedValue(undefined),
  markEmailDeliveryProofUncertain: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@/lib/email-delivery-proof", () => proofMocks)

import { sendMail } from "./email"

const ctx = { societyId: "soc-1", entityType: "RentRevision", entityId: "rev-1" }
const send = (keep: boolean) =>
  sendMail("locataire@example.org", "Sujet", "<p>x</p>", undefined, undefined, undefined, ctx, undefined, {
    keepProofPendingWhenUncertain: keep,
  })

const cases: Record<string, () => Promise<Response>> = {
  coupure: async () => {
    throw new TypeError("fetch failed")
  },
  delai: async () => {
    const e = new Error("The operation was aborted due to timeout")
    e.name = "TimeoutError"
    throw e
  },
  illisible200: async () => new Response("<html>passerelle</html>", { status: 200 }),
  passerelle504: async () =>
    new Response(JSON.stringify({ name: "internal_server_error", message: "504", statusCode: 504 }), {
      status: 504,
      headers: { "content-type": "application/json" },
    }),
}

beforeEach(() => {
  Object.values(proofMocks).forEach((m) => m.mockClear())
})
afterEach(() => vi.unstubAllGlobals())

describe("sendMail avec le vrai SDK Resend", () => {
  for (const [name, fetchImpl] of Object.entries(cases)) {
    it(`${name} : issue incertaine, preuve laissée en cours d'envoi (option des révisions)`, async () => {
      vi.stubGlobal("fetch", vi.fn(fetchImpl))
      const r = await send(true)
      expect(r.success).toBe(false)
      expect(r.uncertain).toBe(true)
      expect(proofMocks.markEmailDeliveryProofUncertain).toHaveBeenCalledWith("proof-1", expect.stringContaining("Issue incertaine"))
      expect(proofMocks.markEmailDeliveryProofFailed).not.toHaveBeenCalled()
    })
  }

  it("422 : refus explicite, preuve en échec, jamais incertain", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ name: "validation_error", message: "Adresse invalide", statusCode: 422 }), {
          status: 422,
          headers: { "content-type": "application/json" },
        }),
      ),
    )
    const r = await send(true)
    expect(r.success).toBe(false)
    expect(r.uncertain).toBeUndefined()
    expect(proofMocks.markEmailDeliveryProofFailed).toHaveBeenCalledWith("proof-1", "Adresse invalide")
    expect(proofMocks.markEmailDeliveryProofUncertain).not.toHaveBeenCalled()
  })

  it("200 avec identifiant : accepté", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ id: "em-1" }), { status: 200, headers: { "content-type": "application/json" } })),
    )
    const r = await send(true)
    expect(r).toMatchObject({ success: true, emailId: "em-1", proofId: "proof-1" })
  })

  it("200 sans identifiant : incertain avec l'option des révisions", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } })),
    )
    const r = await send(true)
    expect(r).toMatchObject({ success: false, uncertain: true })
    expect(proofMocks.markEmailDeliveryProofUncertain).toHaveBeenCalled()
  })

  it("autres appelants (sans l'option) : comportement inchangé — échec en preuve FAILED, succès sans identifiant", async () => {
    vi.stubGlobal("fetch", vi.fn(cases.passerelle504))
    const failed = await send(false)
    expect(failed.success).toBe(false)
    expect(proofMocks.markEmailDeliveryProofFailed).toHaveBeenCalled()
    expect(proofMocks.markEmailDeliveryProofUncertain).not.toHaveBeenCalled()

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } })),
    )
    expect((await send(false)).success).toBe(true)
  })

  it("503 sans l'option : échec certain, preuve FAILED, jamais `uncertain`", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ name: "internal_server_error", message: "Service indisponible", statusCode: 503 }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      ),
    )
    const r = await send(false)
    expect(r.success).toBe(false)
    expect(r.uncertain).toBeUndefined()
    expect(proofMocks.markEmailDeliveryProofFailed).toHaveBeenCalledWith("proof-1", "Service indisponible")
    expect(proofMocks.markEmailDeliveryProofUncertain).not.toHaveBeenCalled()
  })
})

it.each(["Invoice", "INVOICE", "RECEIPT"])("suspend %s sans réservation avant toute remise", async entityType => {
  const request = vi.fn()
  vi.stubGlobal("fetch", request)
  proofMocks.createEmailDeliveryProof.mockRejectedValueOnce(new Error("réservation refusée"))
  const result = await sendMail("test@example.org", "Essai", "Essai", undefined, undefined, undefined,
    { ...ctx, entityType, invoiceId: "i" })
  expect(result.error).toMatch(/Envoi suspendu/)
  expect(request).not.toHaveBeenCalled()
})

it("préserve une facture incertaine après une coupure", async () => {
  vi.stubGlobal("fetch", cases.coupure)
  const result = await sendMail("test@example.org", "Essai", "Essai", undefined, undefined, undefined,
    { ...ctx, entityType: "INVOICE", invoiceId: "i" })
  expect(result.uncertain).toBe(true)
  expect(proofMocks.markEmailDeliveryProofUncertain).toHaveBeenCalledOnce()
  expect(proofMocks.markEmailDeliveryProofFailed).not.toHaveBeenCalled()
})
