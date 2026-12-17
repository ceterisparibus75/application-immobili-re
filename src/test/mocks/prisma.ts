import { mockDeep, mockReset } from "vitest-mock-extended"
import type { PrismaClient } from "@/generated/prisma/client"
import { beforeEach } from "vitest"

export const prismaMock = mockDeep<PrismaClient>()

beforeEach(() => {
  mockReset(prismaMock)
  prismaMock.$transaction.mockImplementation(((arg: unknown) => {
    if (typeof arg === "function") return (arg as (tx: typeof prismaMock) => unknown)(prismaMock)
    if (Array.isArray(arg)) return Promise.all(arg)
    return Promise.resolve(undefined)
  }) as never)
  // Par defaut, tous les tests disposent d'un exercice fiscal ouvert : les
  // helpers requireOpenFiscalYearIdForDate / resolveOpenFiscalYearIdForDate
  // trouvent toujours un FiscalYear valide. Les tests qui veulent couvrir le
  // cas "aucun exercice ouvert" (NoOpenFiscalYearError) ou "exercice clos"
  // (ClosedFiscalYearError) surchargent explicitement ce mock.
  // Numérotation des baux (src/lib/lease-numbering.ts) : l'attribution
  // atomique « UPDATE "Society" … RETURNING "nextLeaseNumber" » renvoie par
  // défaut le numéro 1 d'une société sans préfixe ni nom (→ BAIL-AAAA-0001).
  // Toute autre requête brute garde le comportement par défaut (undefined).
  prismaMock.$queryRaw.mockImplementation(((query: unknown, ...rest: unknown[]) => {
    const sql = (query as { sql?: unknown } | null)?.sql
    if (typeof sql === "string" && sql.includes('UPDATE "Society"') && sql.includes('"nextLeaseNumber"')) {
      return Promise.resolve([{ value: 1, leasePrefix: null, name: null }])
    }
    // Appel de loyer sous verrou du bail (src/lib/tenant-locks.ts,
    // createRentCallUnderLeaseLock) : par défaut, titulaire inchangé.
    // Requête balisée (tableau de chaînes + valeurs) ou objet Prisma.sql.
    const tagged = Array.isArray(query) ? (query as string[]).join("?") : sql
    if (typeof tagged === "string" && tagged.includes('FROM "Lease"') && tagged.includes('"tenantId" =') && tagged.includes("FOR SHARE")) {
      const values = Array.isArray(query) ? rest : ((query as { values?: unknown[] }).values ?? [])
      return Promise.resolve([{ id: values[0] }])
    }
    return Promise.resolve(undefined)
  }) as never)
  prismaMock.fiscalYear.findFirst.mockResolvedValue({
    id: "fy-default",
    isClosed: false,
  } as never)
})
