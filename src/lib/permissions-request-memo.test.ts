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

const { requireSocietyAccess, ForbiddenError, MODULES } = await import("@/lib/permissions")

beforeEach(() => {
  requestStore = new Map()
})

describe("requireSocietyAccess — mémo de la requête", () => {
  it("ne relit pas la base pour un même accès accordé dans la même requête", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "autre", proprietaire: null } as never)
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(UserRole.GESTIONNAIRE))

    await Promise.all([
      requireSocietyAccess("user-1", "society-1", { module: "baux", permission: "read" }),
      requireSocietyAccess("user-1", "society-1", { minRole: UserRole.LECTURE, module: "baux", permission: "read" }),
      requireSocietyAccess("user-1", "society-1", { module: "baux", permission: "read" }),
    ])

    expect(prismaMock.society.findUnique).toHaveBeenCalledTimes(1)
    expect(prismaMock.userSociety.findUnique).toHaveBeenCalledTimes(1)
  })

  it("applique le rôle minimum à chaque appel, même servi par le mémo", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(UserRole.LECTURE))

    await expect(requireSocietyAccess("user-1", "society-1", { module: "baux", permission: "read" })).resolves.toBeDefined()
    await expect(requireSocietyAccess("user-1", "society-1", { minRole: UserRole.GESTIONNAIRE, module: "baux", permission: "read" })).rejects.toThrow(ForbiddenError)
  })

  it("le propriétaire reste ADMIN_SOCIETE et SUPER_ADMIN lui est refusé", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1", proprietaire: null } as never)

    await expect(requireSocietyAccess("user-1", "society-1", { module: "baux", permission: "read" })).resolves.toMatchObject({ role: "ADMIN_SOCIETE" })
    await expect(requireSocietyAccess("user-1", "society-1", { minRole: UserRole.SUPER_ADMIN, module: "baux", permission: "read" })).rejects.toThrow(ForbiddenError)
    expect(prismaMock.society.findUnique).toHaveBeenCalledTimes(1)
    expect(prismaMock.userSociety.findUnique).not.toHaveBeenCalled()
  })

  it("ne mémorise pas un refus : une adhésion créée ensuite est vue", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockResolvedValueOnce(null)

    await expect(requireSocietyAccess("user-1", "society-1", { module: "baux", permission: "read" })).rejects.toThrow(ForbiddenError)

    prismaMock.userSociety.findUnique.mockResolvedValueOnce(buildMembership(UserRole.GESTIONNAIRE))
    await expect(requireSocietyAccess("user-1", "society-1", { module: "baux", permission: "read" })).resolves.toMatchObject({ role: UserRole.GESTIONNAIRE })
    expect(prismaMock.userSociety.findUnique).toHaveBeenCalledTimes(2)
  })

  it("ne partage rien entre utilisateurs ni entre sociétés", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockImplementation((async (args: { where: { userId_societyId: { userId: string; societyId: string } } }) => {
      const { userId, societyId } = args.where.userId_societyId
      return userId === "user-1" && societyId === "society-1" ? buildMembership(UserRole.GESTIONNAIRE) : null
    }) as never)

    await expect(requireSocietyAccess("user-1", "society-1", { module: "baux", permission: "read" })).resolves.toBeDefined()
    await expect(requireSocietyAccess("user-2", "society-1", { module: "baux", permission: "read" })).rejects.toThrow(ForbiddenError)
    await expect(requireSocietyAccess("user-1", "society-2", { module: "baux", permission: "read" })).rejects.toThrow(ForbiddenError)
  })

  it("une nouvelle requête relit la base", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(UserRole.GESTIONNAIRE))

    await requireSocietyAccess("user-1", "society-1", { module: "baux", permission: "read" })
    requestStore = new Map()
    await requireSocietyAccess("user-1", "society-1", { module: "baux", permission: "read" })

    expect(prismaMock.userSociety.findUnique).toHaveBeenCalledTimes(2)
  })
})

describe("Décision par société, rôle et module", () => {
  const write = { minRole: UserRole.COMPTABLE, module: "banque", permission: "write" } as const

  it("réévalue l'opération sur le même rattachement sans seconde requête", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(UserRole.GESTIONNAIRE))
    await expect(requireSocietyAccess("u", "A", { ...write, permission: "read" })).resolves.toBeDefined()
    await expect(requireSocietyAccess("u", "A", write)).rejects.toThrow(ForbiddenError)
    expect(prismaMock.userSociety.findUnique).toHaveBeenCalledTimes(1)
  })

  it("applique les permissions propres à chaque société pour une même personne", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockImplementation((async ({ where }: { where: { userId_societyId: { societyId: string } } }) => ({
      ...buildMembership(UserRole.COMPTABLE),
      societyId: where.userId_societyId.societyId,
      modulePermissions: { banque: where.userId_societyId.societyId === "A" ? ["write"] : ["read"] },
    })) as never)
    await Promise.all([
      expect(requireSocietyAccess("u", "A", write)).resolves.toMatchObject({ societyId: "A" }),
      expect(requireSocietyAccess("u", "B", write)).rejects.toThrow(ForbiddenError),
    ])
  })

  it("ne remplace pas le seuil de rôle par une permission personnalisée", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockResolvedValue({
      ...buildMembership(UserRole.LECTURE), modulePermissions: { banque: ["write"] },
    })
    await expect(requireSocietyAccess("u", "A", write)).rejects.toThrow(ForbiddenError)
  })

  it.each(["", "  ", " A "])("écarte une société invalide avant lecture (%j)", async (id) => {
    await expect(requireSocietyAccess("u", id, write)).rejects.toThrow(ForbiddenError)
    expect(prismaMock.society.findUnique).not.toHaveBeenCalled()
  })
})

const profiles = [
  { role: UserRole.LECTURE, leases: false, bank: false },
  { role: UserRole.COMPTABLE, leases: false, bank: true },
  { role: UserRole.GESTIONNAIRE, leases: true, bank: false },
  { role: UserRole.ADMIN_SOCIETE, leases: true, bank: true },
  { role: UserRole.SUPER_ADMIN, leases: true, bank: true },
]

describe.each(profiles)("Droits entre deux requêtes, rôle initial $role", initial => {
  it.each(profiles)("applique le rôle $role dans Atlas et conserve le rôle comptable dans Boréal", async next => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    for (const profile of [initial, next]) {
      requestStore = new Map()
      prismaMock.userSociety.findUnique.mockImplementation((async ({ where }: {
        where: { userId_societyId: { userId: string; societyId: string } }
      }) => {
        const key = where.userId_societyId
        const localRole = key.societyId === "Atlas" ? profile.role : UserRole.COMPTABLE
        return buildMembership(localRole, { ...key, modulePermissions: null })
      }) as never)
      for (const society of ["Atlas", "Boreal", "Atlas"]) {
        const expected = society === "Atlas" ? profile : { role: UserRole.COMPTABLE, bank: true, leases: false }
        await expect(requireSocietyAccess("user-1", society, { module: "dashboard", permission: "read" }))
          .resolves.toMatchObject({ societyId: society, role: expected.role })
        for (const [module, granted] of [["banque", expected.bank], ["baux", expected.leases]] as const) {
          const decision = requireSocietyAccess("user-1", society, { module, permission: "write" })
          if (granted) await expect(decision).resolves.toMatchObject({ societyId: society, role: expected.role })
          else await expect(decision).rejects.toThrow(ForbiddenError)
        }
      }
    }
    expect(prismaMock.userSociety.findUnique).toHaveBeenCalledTimes(4)
  })
})

describe.each(MODULES)("Cycle d’adhésion pour %s", module => {
  it.each(["read", "write", "delete"] as const)("suit le droit %s entre cinq requêtes", async permission => {
    prismaMock.society.findUnique.mockResolvedValue(null)
    const member = (userId: string, societyId: string, enabled: boolean) =>
      buildMembership(UserRole.GESTIONNAIRE, {
        userId, societyId, modulePermissions: { [module]: enabled ? [permission] : [] },
      })
    const colleague = member("lou", "Atlas", true)
    const secondFirm = member("camille", "Boreal", false)
    const steps = [
      { label: "attribution", row: member("camille", "Atlas", true), granted: true },
      { label: "retrait du droit", row: member("camille", "Atlas", false), granted: false },
      { label: "rétablissement", row: member("camille", "Atlas", true), granted: true },
      { label: "départ", row: null, granted: false },
      { label: "nouvelle adhésion sans droit", row: member("camille", "Atlas", false), granted: false },
    ]
    for (const { label, row, granted } of steps) {
      requestStore = new Map()
      prismaMock.userSociety.findUnique.mockImplementation((async ({ where }: {
        where: { userId_societyId: { userId: string; societyId: string } }
      }) => {
        const { userId, societyId } = where.userId_societyId
        return [row, colleague, secondFirm].find(m => m?.userId === userId && m.societyId === societyId) ?? null
      }) as never)
      for (const [userId, societyId, allowed] of [
        ["camille", "Atlas", granted], ["lou", "Atlas", true], ["camille", "Boreal", false],
      ] as const) {
        const decision = requireSocietyAccess(userId, societyId, { module, permission })
        if (allowed) await expect(decision, label).resolves.toMatchObject({ userId, societyId })
        else await expect(decision, label).rejects.toThrow(ForbiddenError)
      }
    }
  })
})

describe.each(["direct", "fiche propriétaire"])("Transfert de propriété par %s", source => {
  it.each(MODULES)("réattribue les droits du propriétaire sur %s à la requête suivante", async module => {
    const people = ["Lou", "Camille"]
    for (const owner of people) {
      requestStore = new Map()
      prismaMock.society.findUnique.mockImplementation((async ({ where }: { where: { id: string } }) => {
        if (where.id === "Boreal") return { ownerId: "Lou", proprietaire: null }
        return source === "direct"
          ? { ownerId: owner, proprietaire: null }
          : { ownerId: null, proprietaire: { userId: owner } }
      }) as never)
      prismaMock.userSociety.findUnique.mockImplementation((async ({ where }: {
        where: { userId_societyId: { userId: string; societyId: string } }
      }) => buildMembership(UserRole.LECTURE, {
        ...where.userId_societyId, modulePermissions: { [module]: ["read"] },
      })) as never)

      for (const userId of people) {
        for (const [societyId, localOwner] of [["Atlas", owner], ["Boreal", "Lou"]] as const) {
          const role = userId === localOwner ? UserRole.ADMIN_SOCIETE : UserRole.LECTURE
          for (const permission of ["read", "write", "delete"] as const) {
            const result = requireSocietyAccess(userId, societyId, { module, permission })
            const label = [owner, userId, societyId, permission].join(" / ")
            if (userId === localOwner || permission === "read") {
              await expect(result, label).resolves.toMatchObject({ userId, societyId, role })
            } else {
              await expect(result, label).rejects.toThrow(ForbiddenError)
            }
          }
        }
      }
    }
  })
})

describe.each(MODULES)("Reprise après indisponibilité temporaire pour %s", module => {
  it.each(["read", "write", "delete"] as const)("relit uniquement l’adhésion interrompue pour %s", async permission => {
    const calls: string[] = []
    const outage = new Error("Lecture temporairement indisponible")
    prismaMock.society.findUnique.mockResolvedValue(null)
    prismaMock.userSociety.findUnique.mockImplementation((async ({ where }: {
      where: { userId_societyId: { userId: string; societyId: string } }
    }) => {
      const key = where.userId_societyId
      const firstAttempt = !calls.includes(key.societyId)
      calls.push(key.societyId)
      if (key.societyId === "Atlas" && firstAttempt) throw outage
      return buildMembership(UserRole.GESTIONNAIRE, {
        ...key, modulePermissions: { [module]: key.societyId === "Atlas" ? [permission] : [] },
      })
    }) as never)
    const decide = (societyId: string) => requireSocietyAccess("Lou", societyId, { module, permission })
    await Promise.all([
      expect(decide("Atlas")).rejects.toBe(outage),
      expect(decide("Boreal")).rejects.toThrow(ForbiddenError),
      expect(decide("Atlas")).rejects.toBe(outage),
    ])
    await Promise.all([
      expect(decide("Atlas")).resolves.toMatchObject({ societyId: "Atlas", userId: "Lou" }),
      expect(decide("Boreal")).rejects.toThrow(ForbiddenError),
    ])
    expect(calls.sort()).toEqual(["Atlas", "Atlas", "Boreal"])
  })
})
