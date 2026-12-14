import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/env", () => ({ env: { RESEND_API_KEY: "re_test" } }))
const domainsApi = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  verify: vi.fn(),
  remove: vi.fn(),
}))
vi.mock("resend", () => ({
  Resend: vi.fn().mockImplementation(function () {
    return { domains: domainsApi }
  }),
}))

import { prismaMock } from "@/test/mocks/prisma"
import {
  isDomainOwnedByOtherTenant,
  isResendDomainReferencedElsewhere,
  releaseResendDomain,
} from "./resend-domains"

beforeEach(() => {
  Object.values(domainsApi).forEach((fn) => fn.mockReset())
  prismaMock.society.findMany.mockResolvedValue([] as never)
  prismaMock.user.findMany.mockResolvedValue([] as never)
  prismaMock.userSociety.findMany.mockResolvedValue([] as never)
  prismaMock.userSociety.findFirst.mockResolvedValue(null)
  prismaMock.society.count.mockResolvedValue(0)
  prismaMock.user.count.mockResolvedValue(0)
})

describe("isDomainOwnedByOtherTenant", () => {
  it("domaine libre → non", async () => {
    expect(await isDomainOwnedByOtherTenant("Exemple.FR", "me")).toBe(false)
    expect(prismaMock.society.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { senderEmail: { endsWith: "@exemple.fr", mode: "insensitive" } } })
    )
  })

  it("domaine utilisé par la société d'un autre client → oui", async () => {
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-victim", ownerId: "victim" }] as never)
    expect(await isDomainOwnedByOtherTenant("victime.fr", "me")).toBe(true)
  })

  it("domaine utilisé par l'expéditeur unifié d'un autre utilisateur → oui", async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: "victim" }] as never)
    expect(await isDomainOwnedByOtherTenant("victime.fr", "me")).toBe(true)
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { not: "me" } }) })
    )
  })

  it("domaine utilisé par une société que l'appelant administre ou possède → non", async () => {
    prismaMock.society.findMany.mockResolvedValue([
      { id: "soc-admin", ownerId: "someone" },
      { id: "soc-owned", ownerId: "me" },
    ] as never)
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: "soc-admin" }] as never)
    expect(await isDomainOwnedByOtherTenant("moi.fr", "me")).toBe(false)
  })

  it("un SUPER_ADMIN n'est pas bloqué", async () => {
    prismaMock.society.findMany.mockResolvedValue([{ id: "soc-victim", ownerId: "victim" }] as never)
    prismaMock.userSociety.findFirst.mockResolvedValue({ id: "m-sa" } as never)
    expect(await isDomainOwnedByOtherTenant("victime.fr", "me")).toBe(false)
  })
})

describe("releaseResendDomain", () => {
  it("ne supprime pas un domaine encore utilisé par une autre société", async () => {
    prismaMock.society.count.mockResolvedValue(1)
    await releaseResendDomain("dom-1", { societyId: "soc-1" }, "test")
    expect(domainsApi.remove).not.toHaveBeenCalled()
    expect(prismaMock.society.count).toHaveBeenCalledWith({
      where: { resendDomainId: "dom-1", id: { not: "soc-1" } },
    })
  })

  it("ne supprime pas un domaine encore utilisé par un expéditeur unifié", async () => {
    prismaMock.user.count.mockResolvedValue(1)
    expect(await isResendDomainReferencedElsewhere("dom-1", { userId: "me" })).toBe(true)
    await releaseResendDomain("dom-1", { userId: "me" }, "test")
    expect(domainsApi.remove).not.toHaveBeenCalled()
  })

  it("supprime un domaine qui n'est plus référencé", async () => {
    domainsApi.remove.mockResolvedValue({ error: null })
    await releaseResendDomain("dom-1", { societyId: "soc-1" }, "test")
    expect(domainsApi.remove).toHaveBeenCalledWith("dom-1")
  })

  it("ignore les erreurs Resend", async () => {
    domainsApi.remove.mockResolvedValue({ error: { message: "not found" } })
    await expect(releaseResendDomain("dom-1", {}, "test")).resolves.toBeUndefined()
  })
})
