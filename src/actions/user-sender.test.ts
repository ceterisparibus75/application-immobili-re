import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLogsForUserSocieties: vi.fn().mockResolvedValue(undefined) }))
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
import { configureUnifiedSender, removeUnifiedSender } from "./user-sender"

const details = { id: "dom-new", name: "client.fr", status: "not_started", records: [] }

beforeEach(() => {
  Object.values(resend).forEach((fn) => fn.mockClear())
  resend.isResendConfigured.mockReturnValue(true)
  resend.isDomainOwnedByOtherTenant.mockResolvedValue(false)
  resend.findOrCreateResendDomain.mockResolvedValue(details)
  resend.releaseResendDomain.mockResolvedValue(undefined)
  prismaMock.userSociety.findMany.mockResolvedValue([] as never)
  prismaMock.society.findMany.mockResolvedValue([] as never)
})

describe("configureUnifiedSender", () => {
  it("refuse un domaine déjà configuré par un autre client", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.user.findUnique.mockResolvedValue({ unifiedResendDomainId: null, unifiedSenderEmail: null } as never)
    resend.isDomainOwnedByOtherTenant.mockResolvedValue(true)
    const r = await configureUnifiedSender({ senderEmail: "contact@victime.fr" })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/déjà utilisé par un autre compte/)
    expect(resend.findOrCreateResendDomain).not.toHaveBeenCalled()
    expect(prismaMock.user.update).not.toHaveBeenCalled()
  })

  it("changement de domaine : libère l'ancien via releaseResendDomain", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.user.findUnique.mockResolvedValue({ unifiedResendDomainId: "dom-old", unifiedSenderEmail: "a@ancien.fr" } as never)
    await configureUnifiedSender({ senderEmail: "contact@client.fr" })
    expect(resend.findOrCreateResendDomain).toHaveBeenCalledWith("client.fr")
    expect(resend.releaseResendDomain).toHaveBeenCalledWith("dom-old", { userId: "user-1" }, "configureUnifiedSender")
  })
})

describe("removeUnifiedSender", () => {
  it("passe par releaseResendDomain", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.user.findUnique.mockResolvedValue({ unifiedResendDomainId: "dom-1" } as never)
    await removeUnifiedSender()
    expect(resend.releaseResendDomain).toHaveBeenCalledWith("dom-1", { userId: "user-1" }, "removeUnifiedSender")
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ unifiedResendDomainId: null }) })
    )
  })
})
