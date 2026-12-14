import { describe, it, expect, vi, beforeEach } from "vitest"

const { mockEnv } = vi.hoisted(() => ({ mockEnv: { PA_MANDATAIRE_SIRET: "12345678900011" as string | undefined } }))
vi.mock("@/lib/env", () => ({ env: mockEnv }))
vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(),
  PLANS: {},
  planIdFromPriceId: vi.fn(() => null),
}))
// Override le mock global du setup pour tester le vrai module
vi.mock("@/lib/plan-limits", async (importOriginal) => await importOriginal())

import { prismaMock } from "@/test/mocks/prisma"
import { isSocietyBillingExempt } from "@/lib/plan-limits"
import { checkProprietaireLinkable, isMandataireSiret, isUserSuperAdmin } from "./proprietaire-access"

beforeEach(() => {
  mockEnv.PA_MANDATAIRE_SIRET = "12345678900011"
})

describe("isSocietyBillingExempt", () => {
  it("n'exempte pas une société dont le Proprietaire porte le SIRET mandataire mais appartient à un simple utilisateur", async () => {
    prismaMock.society.findUnique.mockResolvedValue({
      proprietaire: { siret: "12345678900011", userId: "attacker" },
    } as never)
    prismaMock.userSociety.findFirst.mockResolvedValue(null)
    expect(await isSocietyBillingExempt("soc-1")).toBe(false)
    expect(prismaMock.userSociety.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "attacker", role: "SUPER_ADMIN" } })
    )
  })

  it("exempte quand le propriétaire du Proprietaire est SUPER_ADMIN", async () => {
    prismaMock.society.findUnique.mockResolvedValue({
      proprietaire: { siret: "123 456 789 00011", userId: "owner" },
    } as never)
    prismaMock.userSociety.findFirst.mockResolvedValue({ id: "m-sa" } as never)
    expect(await isSocietyBillingExempt("soc-1")).toBe(true)
  })

  it("n'exempte pas si le SIRET diffère", async () => {
    prismaMock.society.findUnique.mockResolvedValue({
      proprietaire: { siret: "99999999900011", userId: "owner" },
    } as never)
    prismaMock.userSociety.findFirst.mockResolvedValue({ id: "m-sa" } as never)
    expect(await isSocietyBillingExempt("soc-1")).toBe(false)
  })

  it("n'exempte rien si la variable n'est pas configurée", async () => {
    mockEnv.PA_MANDATAIRE_SIRET = undefined
    expect(await isSocietyBillingExempt("soc-1")).toBe(false)
    expect(prismaMock.society.findUnique).not.toHaveBeenCalled()
  })

  it("n'exempte pas une société sans Proprietaire, ni si la base échoue", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ proprietaire: null } as never)
    expect(await isSocietyBillingExempt("soc-1")).toBe(false)
    prismaMock.society.findUnique.mockRejectedValue(new Error("DB"))
    expect(await isSocietyBillingExempt("soc-1")).toBe(false)
  })
})

describe("proprietaire-access", () => {
  it("isMandataireSiret normalise espaces, points et tirets", () => {
    expect(isMandataireSiret("123.456.789-00011")).toBe(true)
    expect(isMandataireSiret("")).toBe(false)
    expect(isMandataireSiret(null)).toBe(false)
    mockEnv.PA_MANDATAIRE_SIRET = ""
    expect(isMandataireSiret("")).toBe(false)
  })

  it("isUserSuperAdmin", async () => {
    expect(await isUserSuperAdmin(null)).toBe(false)
    prismaMock.userSociety.findFirst.mockResolvedValue({ id: "m" } as never)
    expect(await isUserSuperAdmin("u")).toBe(true)
  })

  it("checkProprietaireLinkable", async () => {
    prismaMock.proprietaire.findUnique.mockResolvedValue(null)
    expect(await checkProprietaireLinkable("u", "p")).toBe("Propriétaire introuvable")

    prismaMock.proprietaire.findUnique.mockResolvedValue({ userId: "u" } as never)
    expect(await checkProprietaireLinkable("u", "p")).toBeNull()

    prismaMock.proprietaire.findUnique.mockResolvedValue({ userId: "other" } as never)
    prismaMock.userSociety.findFirst.mockResolvedValue(null)
    expect(await checkProprietaireLinkable("u", "p")).toMatch(/que vous avez créé/)

    prismaMock.userSociety.findFirst.mockResolvedValue({ id: "m-sa" } as never)
    expect(await checkProprietaireLinkable("u", "p")).toBeNull()
  })
})
