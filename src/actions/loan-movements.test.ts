import { describe, it, expect, vi, beforeEach } from "vitest"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))

import { addLoanMovement, updateLoanMovement, deleteLoanMovement } from "./loan"

// ---------------------------------------------------------------------------
// Base simulée d'un compte courant d'associé : mouvements, solde enregistré,
// verrou de ligne (`SELECT … FOR UPDATE`) et transactions annulées en cas
// d'erreur. Chaque accès laisse passer un tour de boucle, comme une vraie
// requête, pour que deux appels simultanés s'entrelacent.
// ---------------------------------------------------------------------------

const SOCIETY_ID = "society-1"
const LOAN_ID = "clh3x2z4k0001qh8g7z1y2v3t"

type Kind = "APPORT" | "RETRAIT" | "INTERETS"
type Mv = {
  id: string; loanId: string; date: Date; createdAt: Date; type: Kind
  amount: number; balanceAfter: number; description: string | null
}
type Store = { loan: { id: string; societyId: string; currentBalance: number; maxAmount: number | null }; movements: Mv[] }

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
let store: Store
let seq = 0
let lockQueue: Promise<void> = Promise.resolve()

/** Mouvements initiaux (soldes enregistrés cohérents, dans l'ordre fourni). */
function seed(movements: Array<{ id: string; date: string; type: Kind; amount: number }>, maxAmount: number | null = null) {
  let balance = 0
  store = {
    loan: { id: LOAN_ID, societyId: SOCIETY_ID, currentBalance: 0, maxAmount },
    movements: movements.map((m, i) => {
      balance += m.type === "RETRAIT" ? -m.amount : m.amount
      return {
        id: m.id, loanId: LOAN_ID, date: new Date(m.date), createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
        type: m.type, amount: m.amount, balanceAfter: balance, description: null,
      }
    }),
  }
  store.loan.currentBalance = balance
}

const sortedMovements = () =>
  [...store.movements].sort((a, b) => a.date.getTime() - b.date.getTime() || a.createdAt.getTime() - b.createdAt.getTime())
const movementsSum = () => store.movements.reduce((s, m) => s + (m.type === "RETRAIT" ? -m.amount : m.amount), 0)

function client() {
  return {
    loan: {
      findFirst: async ({ where }: { where: { id: string; societyId: string } }) => {
        await tick()
        if (where.id !== store.loan.id || where.societyId !== store.loan.societyId) return null
        return { ...store.loan, label: "CCA" }
      },
      update: async ({ data }: { data: { currentBalance: number } }) => {
        await tick()
        Object.assign(store.loan, data)
        return { ...store.loan }
      },
    },
    loanMovement: {
      findMany: async ({ where }: { where: { loanId: string; id?: { not: string } } }) => {
        await tick()
        return sortedMovements()
          .filter((m) => m.loanId === where.loanId && (!where.id || m.id !== where.id.not))
          .map((m) => ({ ...m }))
      },
      findFirst: async ({ where }: { where: { id: string } }) => {
        await tick()
        const m = store.movements.find((x) => x.id === where.id)
        return m ? { ...m, loan: { id: LOAN_ID, loanType: "COMPTE_COURANT" } } : null
      },
      create: async ({ data }: { data: Omit<Mv, "id" | "createdAt"> & { createdAt?: Date } }) => {
        await tick()
        const created: Mv = {
          ...data, description: data.description ?? null, id: `mv-new-${++seq}`, createdAt: data.createdAt ?? new Date(),
        } as Mv
        store.movements.push(created)
        return { ...created }
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<Mv> }) => {
        await tick()
        const m = store.movements.find((x) => x.id === where.id)
        if (!m) throw new Error("mouvement absent")
        Object.assign(m, data)
        return { ...m }
      },
      delete: async ({ where }: { where: { id: string } }) => {
        await tick()
        store.movements = store.movements.filter((x) => x.id !== where.id)
        return {}
      },
    },
  }
}

function wireStore() {
  const shared = client()
  prismaMock.loan.findFirst.mockImplementation(shared.loan.findFirst as never)
  prismaMock.loan.update.mockImplementation(shared.loan.update as never)
  prismaMock.loanMovement.findMany.mockImplementation(shared.loanMovement.findMany as never)
  prismaMock.loanMovement.findFirst.mockImplementation(shared.loanMovement.findFirst as never)
  prismaMock.loanMovement.create.mockImplementation(shared.loanMovement.create as never)
  prismaMock.loanMovement.update.mockImplementation(shared.loanMovement.update as never)
  prismaMock.loanMovement.delete.mockImplementation(shared.loanMovement.delete as never)

  prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
    // Instantané pris une fois le verrou obtenu : l'annulation ne doit pas
    // effacer les écritures d'une transaction précédente déjà validée.
    let snapshot: Store | null = null
    let release: (() => void) | null = null
    const tx = {
      ...client(),
      $queryRaw: async (_sql: TemplateStringsArray, ...values: unknown[]) => {
        // Verrou de ligne : attend la fin de la transaction qui le détient.
        const previous = lockQueue
        lockQueue = new Promise<void>((resolve) => { release = resolve })
        await previous
        snapshot = structuredClone(store)
        await tick()
        const [loanId, societyId] = values
        if (loanId !== store.loan.id || societyId !== store.loan.societyId) return []
        return [{ id: store.loan.id, maxAmount: store.loan.maxAmount }]
      },
    }
    try {
      return await fn(tx)
    } catch (error) {
      if (snapshot) store = snapshot
      throw error
    } finally {
      ;(release as (() => void) | null)?.()
    }
  }) as never)
}

beforeEach(() => {
  seq = 0
  lockQueue = Promise.resolve()
  mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID, { banque: ["write", "delete"] })
  seed([{ id: "mv-init", date: "2026-01-10", type: "APPORT", amount: 1000 }])
  wireStore()
})

// ─── A79 : retraits simultanés ───────────────────────────────────────────────

describe("addLoanMovement — retraits simultanés (A79)", () => {
  it("deux retraits de 700 € sur un solde de 1 000 € : un seul est accepté, solde 300 €", async () => {
    const retrait = { loanId: LOAN_ID, date: "2026-03-01", type: "RETRAIT", amount: 700 }
    const [r1, r2] = await Promise.all([
      addLoanMovement(SOCIETY_ID, retrait),
      addLoanMovement(SOCIETY_ID, retrait),
    ])

    const results = [r1, r2]
    expect(results.filter((r) => "data" in r && r.data)).toHaveLength(1)
    const refused = results.find((r) => "error" in r && r.error)
    expect(refused?.error).toMatch(/Solde insuffisant pour ce retrait/)
    expect(movementsSum()).toBe(300)
    expect(store.loan.currentBalance).toBe(300)
    expect(store.movements.every((m) => m.balanceAfter >= 0)).toBe(true)
  })

  it("verrouille la ligne du compte courant avant de relire le solde", async () => {
    let lockedSql = ""
    const original = prismaMock.$transaction.getMockImplementation()!
    prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) =>
      (original as (f: unknown) => Promise<unknown>)(async (tx: { $queryRaw: (...a: unknown[]) => unknown }) => {
        const queryRaw = tx.$queryRaw
        tx.$queryRaw = (sql: unknown, ...values: unknown[]) => {
          lockedSql = (sql as string[]).join("?")
          return queryRaw(sql, ...values)
        }
        return fn(tx)
      })) as never)

    await addLoanMovement(SOCIETY_ID, { loanId: LOAN_ID, date: "2026-03-01", type: "RETRAIT", amount: 100 })
    expect(lockedSql).toMatch(/FOR UPDATE/)
    expect(lockedSql).toMatch(/"Loan"/)
  })
})

// ─── A80 : mouvement antidaté ────────────────────────────────────────────────

describe("addLoanMovement — mouvement antidaté (A80)", () => {
  it("un apport de février saisi après un retrait de mars recalcule les soldes : 1 000 / 1 300 / 500", async () => {
    const retrait = await addLoanMovement(SOCIETY_ID, { loanId: LOAN_ID, date: "2026-03-10", type: "RETRAIT", amount: 800 })
    expect(retrait.data).toBeTruthy()
    const apport = await addLoanMovement(SOCIETY_ID, { loanId: LOAN_ID, date: "2026-02-10", type: "APPORT", amount: 300 })
    expect(apport.data).toBeTruthy()

    expect(sortedMovements().map((m) => m.balanceAfter)).toEqual([1000, 1300, 500])
    expect(store.loan.currentBalance).toBe(500)
  })

  it("refuse un retrait antidaté qui rendrait un solde intermédiaire négatif", async () => {
    await addLoanMovement(SOCIETY_ID, { loanId: LOAN_ID, date: "2026-03-10", type: "APPORT", amount: 2000 })
    // Solde final 3 000 €, mais 1 000 − 1 500 = −500 € au 01/02/2026.
    const r = await addLoanMovement(SOCIETY_ID, { loanId: LOAN_ID, date: "2026-02-01", type: "RETRAIT", amount: 1500 })
    expect(r.error).toMatch(/Solde insuffisant.*négatif.*01\/02\/2026/)
    expect(store.movements).toHaveLength(2)
    expect(store.loan.currentBalance).toBe(3000)
  })

  it("à date égale, l'ordre de création départage les mouvements", async () => {
    await addLoanMovement(SOCIETY_ID, { loanId: LOAN_ID, date: "2026-01-10", type: "RETRAIT", amount: 400 })
    expect(sortedMovements().map((m) => m.balanceAfter)).toEqual([1000, 600])
  })
})

// ─── A81 : suppression ou modification qui rendrait le solde négatif ─────────

describe("deleteLoanMovement / updateLoanMovement — solde négatif refusé (A81)", () => {
  beforeEach(() => {
    seed([
      { id: "mv-init", date: "2026-01-10", type: "APPORT", amount: 1000 },
      { id: "mv-fev", date: "2026-02-10", type: "APPORT", amount: 500 },
      { id: "mv-mars", date: "2026-03-10", type: "RETRAIT", amount: 1500 },
    ])
  })

  it("refuse la suppression d'un apport qui laisserait un solde de −500 €", async () => {
    const r = await deleteLoanMovement(SOCIETY_ID, "mv-fev")
    expect(r.error).toMatch(/^Suppression refusée : le solde du compte courant deviendrait négatif/)
    expect(r.error).toMatch(/500,00/)
    expect(store.movements).toHaveLength(3)
    expect(store.loan.currentBalance).toBe(0)
  })

  it("supprime un mouvement et recalcule les soldes suivants dans l'ordre chronologique", async () => {
    seed([
      { id: "mv-init", date: "2026-01-10", type: "APPORT", amount: 1000 },
      { id: "mv-mars", date: "2026-03-10", type: "RETRAIT", amount: 300 },
      { id: "mv-fev", date: "2026-02-10", type: "APPORT", amount: 500 },
    ])
    const r = await deleteLoanMovement(SOCIETY_ID, "mv-fev")
    expect(r.success).toBe(true)
    expect(sortedMovements().map((m) => [m.id, m.balanceAfter])).toEqual([["mv-init", 1000], ["mv-mars", 700]])
    expect(store.loan.currentBalance).toBe(700)
  })

  it("refuse la modification d'un apport qui rendrait le solde négatif", async () => {
    const r = await updateLoanMovement(SOCIETY_ID, "mv-fev", { date: "2026-02-10", type: "APPORT", amount: 100 })
    expect(r.error).toMatch(/^Modification refusée : le solde du compte courant deviendrait négatif/)
    expect(store.movements.find((m) => m.id === "mv-fev")?.amount).toBe(500)
  })

  it("refuse de déplacer un retrait avant l'apport qui le couvre", async () => {
    const r = await updateLoanMovement(SOCIETY_ID, "mv-mars", { date: "2026-01-20", type: "RETRAIT", amount: 1500 })
    expect(r.error).toMatch(/Modification refusée/)
  })

  it("modifie un mouvement et recalcule tous les soldes : 1 000 / 1 600 / 100", async () => {
    const r = await updateLoanMovement(SOCIETY_ID, "mv-fev", { date: "2026-02-10", type: "APPORT", amount: 600 })
    expect(r.data).toBeTruthy()
    expect(sortedMovements().map((m) => m.balanceAfter)).toEqual([1000, 1600, 100])
    expect(store.loan.currentBalance).toBe(100)
  })

  it("mouvement introuvable ou d'une autre société", async () => {
    const r = await updateLoanMovement(SOCIETY_ID, "mv-inconnu", { date: "2026-02-10", type: "APPORT", amount: 600 })
    expect(r.error).toBe("Mouvement introuvable")
    const d = await deleteLoanMovement(SOCIETY_ID, "mv-inconnu")
    expect(d.error).toBe("Mouvement introuvable")
  })
})

// ─── Comportements conservés ─────────────────────────────────────────────────

describe("mouvements de compte courant — contrôles généraux", () => {
  const apport = { loanId: LOAN_ID, date: "2026-03-15", type: "APPORT", amount: 5000 }

  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    expect((await addLoanMovement(SOCIETY_ID, apport)).error).toBe("Non authentifié")
    expect((await deleteLoanMovement(SOCIETY_ID, "mv-init")).error).toBe("Non authentifié")
    expect((await updateLoanMovement(SOCIETY_ID, "mv-init", apport)).error).toBe("Non authentifié")
  })

  it("accès refusé en lecture seule", async () => {
    mockAuthSession(UserRole.LECTURE, SOCIETY_ID)
    expect((await addLoanMovement(SOCIETY_ID, apport)).error).toMatch(/refus/i)
    expect((await deleteLoanMovement(SOCIETY_ID, "mv-init")).error).toMatch(/refus/i)
  })

  it("compte courant introuvable (autre société ou autre type d'emprunt)", async () => {
    const r2 = await addLoanMovement(SOCIETY_ID, { ...apport, loanId: "clh3x2z4k0009qh8g7z1y2v3t" })
    expect(r2.error).toBe("Compte courant introuvable")
  })

  it("données invalides (Zod)", async () => {
    expect((await addLoanMovement(SOCIETY_ID, { ...apport, amount: -5 })).error).toBeTruthy()
    expect((await updateLoanMovement(SOCIETY_ID, "mv-init", { date: "", type: "APPORT", amount: 5 })).error).toBeTruthy()
  })

  it("additionne apports et intérêts au solde", async () => {
    await addLoanMovement(SOCIETY_ID, apport)
    await addLoanMovement(SOCIETY_ID, { ...apport, type: "INTERETS", amount: 200, date: "2026-04-01" })
    expect(store.loan.currentBalance).toBe(6200)
  })

  it("refuse un apport qui dépasserait le plafond", async () => {
    seed([{ id: "mv-init", date: "2026-01-10", type: "APPORT", amount: 9000 }], 10000)
    const r = await addLoanMovement(SOCIETY_ID, apport)
    expect(r.error).toContain("plafond")
    expect(store.loan.currentBalance).toBe(9000)
  })

  it("accepte un apport qui rétablit un compte déjà négatif (données anciennes)", async () => {
    seed([
      { id: "mv-init", date: "2026-01-10", type: "APPORT", amount: 1000 },
      { id: "mv-old", date: "2026-02-10", type: "RETRAIT", amount: 1400 },
    ])
    const r = await addLoanMovement(SOCIETY_ID, { ...apport, amount: 1000 })
    expect(r.data).toBeTruthy()
    expect(store.loan.currentBalance).toBe(600)
  })

  it("relance une erreur inattendue de la base", async () => {
    prismaMock.$transaction.mockRejectedValueOnce(new Error("DB unexpected"))
    await expect(addLoanMovement(SOCIETY_ID, apport)).rejects.toThrow("DB unexpected")
  })
})
