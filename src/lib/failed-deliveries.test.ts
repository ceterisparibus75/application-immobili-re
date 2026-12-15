/// @vitest-environment node
import { describe, it, expect } from "vitest"
import { prismaMock } from "@/test/mocks/prisma"
import { getInvoicesWithFailedDelivery } from "@/lib/failed-deliveries"

type Proof = {
  invoiceId: string
  status: string
  createdAt: Date
  recipientEmail: string
  recipientName: string | null
  errorMessage: string | null
  sentAt: Date
  bouncedAt: Date | null
  complainedAt: Date | null
}

function proof(invoiceId: string, status: string, day: number, extra: Partial<Proof> = {}): Proof {
  const at = new Date(Date.UTC(2026, 11, day))
  return {
    invoiceId,
    status,
    createdAt: at,
    recipientEmail: `${invoiceId}@exemple.fr`,
    recipientName: null,
    errorMessage: null,
    sentAt: at,
    bouncedAt: status === "BOUNCED" ? at : null,
    complainedAt: null,
    ...extra,
  }
}

/** Reproduit le filtrage de Prisma sur un jeu de preuves en mémoire. */
function mockProofs(proofs: Proof[]) {
  prismaMock.emailDeliveryProof.findMany.mockImplementation((async (args: {
    where: { status?: { in: string[] }; invoiceId?: { in?: string[] } }
    orderBy?: unknown
  }) => {
    let rows = proofs
    if (args.where.status?.in) rows = rows.filter((p) => args.where.status!.in.includes(p.status))
    if (args.where.invoiceId?.in) rows = rows.filter((p) => args.where.invoiceId!.in!.includes(p.invoiceId))
    rows = [...rows].sort((a, b) =>
      a.invoiceId === b.invoiceId ? b.createdAt.getTime() - a.createdAt.getTime() : a.invoiceId.localeCompare(b.invoiceId)
    )
    const seen = new Set<string>()
    return rows.filter((p) => (seen.has(p.invoiceId) ? false : (seen.add(p.invoiceId), true)))
  }) as never)
}

function mockInvoices(ids: string[]) {
  prismaMock.invoice.findMany.mockImplementation((async (args: { where: { id: { in: string[] } } }) =>
    ids
      .filter((id) => args.where.id.in.includes(id))
      .map((id) => ({
        id,
        invoiceNumber: `F-${id}`,
        totalTTC: 100,
        issueDate: new Date(Date.UTC(2026, 10, 1)),
        tenantId: "t-1",
        tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jeanne", lastName: "Martin", companyName: null, displayName: null },
        lease: { lot: { building: { name: "Les Tilleuls", addressLine1: "1 rue" } } },
      }))) as never)
}

describe("getInvoicesWithFailedDelivery", () => {
  it("ne lit aucune autre table quand aucune preuve n'est en échec", async () => {
    mockProofs([proof("a", "DELIVERED", 1), proof("b", "SENT", 2)])

    await expect(getInvoicesWithFailedDelivery("s-1")).resolves.toEqual([])
    expect(prismaMock.emailDeliveryProof.findMany).toHaveBeenCalledTimes(1)
    expect(prismaMock.invoice.findMany).not.toHaveBeenCalled()
  })

  it("garde la facture dont la dernière preuve est en échec, écarte celle renvoyée avec succès", async () => {
    mockProofs([
      proof("a", "DELIVERED", 1),
      proof("a", "BOUNCED", 3), // dernière preuve en échec → retenue
      proof("b", "FAILED", 2),
      proof("b", "DELIVERED", 4), // renvoi réussi → écartée
      proof("c", "DELIVERED", 5), // jamais en échec
      proof("d", "COMPLAINED", 6, { complainedAt: new Date(Date.UTC(2026, 11, 6)) }),
    ])
    mockInvoices(["a", "b", "c", "d"])

    const rows = await getInvoicesWithFailedDelivery("s-1")

    expect(rows.map((r) => [r.invoiceId, r.status])).toEqual([
      ["d", "COMPLAINED"],
      ["a", "BOUNCED"],
    ])
    expect(rows[1]).toMatchObject({ tenantName: "Jeanne Martin", buildingName: "Les Tilleuls" })
  })

  it("filtre chaque lecture par la société", async () => {
    mockProofs([proof("a", "BOUNCED", 1)])
    mockInvoices(["a"])

    await getInvoicesWithFailedDelivery("s-1")

    for (const call of prismaMock.emailDeliveryProof.findMany.mock.calls) {
      expect(call[0]?.where).toMatchObject({ societyId: "s-1" })
    }
    expect(prismaMock.invoice.findMany.mock.calls[0][0]?.where).toMatchObject({ societyId: "s-1" })
  })
})
