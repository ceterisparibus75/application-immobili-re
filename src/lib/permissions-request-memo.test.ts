/// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prismaMock } from "@/test/mocks/prisma"
import { buildMembership } from "@/test/factories"
import { UserRole } from "@/generated/prisma/client"

// Simule une requête serveur : `cache` de React rend la même table à chaque
// appel tant que la requête dure (ici : tant que `requestStore` n'est pas vidé).
let requestStore: Map<unknown, unknown> | null = null
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>()
  return {
    ...actual,
    cache: <T,>(fn: () => T) => () => {
      if (!requestStore) return fn()
      if (!requestStore.has(fn)) requestStore.set(fn, fn())
      return requestStore.get(fn) as T
    },
  }
})

const { requireSocietyAccess, ForbiddenError } = await import("@/lib/permissions")

beforeEach(() => {
  requestStore = new Map()
})

describe("requireSocietyAccess — mémo de la requête", () => {
  it("ne relit pas la base pour un même accès accordé dans la même requête", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "autre", proprietaire: null } as never)
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(UserRole.GESTIONNAIRE))

    await Promise.all([
      requireSocietyAccess("user-1", "society-1"),
      requireSocietyAccess("user-1", "society-1", UserRole.LECTURE),
      requireSocietyAccess("user-1", "society-1"),
    ])

    expect(prismaMock.society.findUnique).toHaveBeenCalledTimes(1)
    expect(prismaMock.userSociety.findUnique).toHaveBeenCalledTimes(1)
  })

  it("applique le rôle minimum à chaque appel, même servi par le mémo", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(UserRole.LECTURE))

    await expect(requireSocietyAccess("user-1", "society-1")).resolves.toBeDefined()
    await expect(requireSocietyAccess("user-1", "society-1", UserRole.GESTIONNAIRE)).rejects.toThrow(ForbiddenError)
  })

  it("le propriétaire reste ADMIN_SOCIETE et SUPER_ADMIN lui est refusé", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never)

    await expect(requireSocietyAccess("user-1", "society-1")).resolves.toMatchObject({ role: "ADMIN_SOCIETE" })
    await expect(requireSocietyAccess("user-1", "society-1", UserRole.SUPER_ADMIN)).rejects.toThrow(ForbiddenError)
    expect(prismaMock.society.findUnique).toHaveBeenCalledTimes(1)
    expect(prismaMock.userSociety.findUnique).not.toHaveBeenCalled()
  })

  it("ne mémorise pas un refus : une adhésion créée ensuite est vue", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockResolvedValueOnce(null)

    await expect(requireSocietyAccess("user-1", "society-1")).rejects.toThrow(ForbiddenError)

    prismaMock.userSociety.findUnique.mockResolvedValueOnce(buildMembership(UserRole.GESTIONNAIRE))
    await expect(requireSocietyAccess("user-1", "society-1")).resolves.toMatchObject({ role: UserRole.GESTIONNAIRE })
    expect(prismaMock.userSociety.findUnique).toHaveBeenCalledTimes(2)
  })

  it("ne partage rien entre utilisateurs ni entre sociétés", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockImplementation((async (args: { where: { userId_societyId: { userId: string; societyId: string } } }) => {
      const { userId, societyId } = args.where.userId_societyId
      return userId === "user-1" && societyId === "society-1" ? buildMembership(UserRole.GESTIONNAIRE) : null
    }) as never)

    await expect(requireSocietyAccess("user-1", "society-1")).resolves.toBeDefined()
    await expect(requireSocietyAccess("user-2", "society-1")).rejects.toThrow(ForbiddenError)
    await expect(requireSocietyAccess("user-1", "society-2")).rejects.toThrow(ForbiddenError)
  })

  it("une nouvelle requête relit la base", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(UserRole.GESTIONNAIRE))

    await requireSocietyAccess("user-1", "society-1")
    requestStore = new Map()
    await requireSocietyAccess("user-1", "society-1")

    expect(prismaMock.userSociety.findUnique).toHaveBeenCalledTimes(2)
  })
})
