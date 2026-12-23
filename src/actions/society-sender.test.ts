import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
const resend = vi.hoisted(() => ({
  isResendConfigured: vi.fn(() => true),
  findOrCreateResendDomain: vi.fn(),
  getResendDomain: vi.fn(),
  verifyResendDomain: vi.fn(),
  isDomainOwnedByOtherTenant: vi.fn(),
  releaseResendDomain: vi.fn(),
}))
vi.mock("@/lib/resend-domains", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/resend-domains")>()),
  ...resend,
}))

import { prismaMock } from "@/test/mocks/prisma"
import { mockAuthSession } from "@/test/helpers"
import { UserRole } from "@/generated/prisma/client"
import { configureSenderDomain, removeSenderDomain } from "./society-sender"

const SID = "society-1"
const details = { id: "dom-new", name: "client.fr", status: "not_started", records: [] }

beforeEach(() => {
  Object.values(resend).forEach((fn) => fn.mockClear())
  resend.isResendConfigured.mockReturnValue(true)
  resend.isDomainOwnedByOtherTenant.mockResolvedValue(false)
  resend.findOrCreateResendDomain.mockResolvedValue(details)
  resend.releaseResendDomain.mockResolvedValue(undefined)
})

describe("configureSenderDomain", () => {
  it("refuse un GESTIONNAIRE", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SID)
    const r = await configureSenderDomain(SID, { senderEmail: "contact@client.fr" })
    expect(r.success).toBe(false)
    expect(resend.findOrCreateResendDomain).not.toHaveBeenCalled()
  })

  it("refuse un domaine déjà configuré par un autre client, sans le reprendre", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SID)
    prismaMock.society.findUnique.mockResolvedValue({ resendDomainId: null, senderEmail: null } as never)
    resend.isDomainOwnedByOtherTenant.mockResolvedValue(true)
    const r = await configureSenderDomain(SID, { senderEmail: "contact@victime.fr" })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/déjà utilisé par un autre compte/)
    expect(resend.isDomainOwnedByOtherTenant).toHaveBeenCalledWith("victime.fr", "user-1")
    expect(resend.findOrCreateResendDomain).not.toHaveBeenCalled()
    expect(prismaMock.society.update).not.toHaveBeenCalled()
  })

  it("changement de domaine : crée le nouveau puis libère l'ancien via releaseResendDomain", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SID)
    prismaMock.society.findUnique.mockResolvedValue({ resendDomainId: "dom-old", senderEmail: "a@ancien.fr" } as never)
    const r = await configureSenderDomain(SID, { senderEmail: "contact@client.fr" })
    expect(resend.findOrCreateResendDomain).toHaveBeenCalledWith("client.fr")
    expect(resend.releaseResendDomain).toHaveBeenCalledWith("dom-old", { societyId: SID }, "configureSenderDomain")
    expect(r.success).toBe(true)
  })
})

describe("removeSenderDomain", () => {
  it("passe par releaseResendDomain (qui ne supprime pas un domaine partagé)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE, SID, { parametres: ["delete"] })
    prismaMock.society.findUnique.mockResolvedValue({ resendDomainId: "dom-1" } as never)
    const r = await removeSenderDomain(SID)
    expect(resend.releaseResendDomain).toHaveBeenCalledWith("dom-1", { societyId: SID }, "removeSenderDomain")
    expect(prismaMock.society.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ resendDomainId: null }) })
    )
    expect(r.success).toBe(true)
  })
})
