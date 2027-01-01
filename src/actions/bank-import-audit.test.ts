/**
 * A237 (audit Codex du 16/12/2026) : chaque ligne du relevé reçue par le
 * serveur a un sort — importée, rejetée avec un motif, ignorée explicitement
 * ou doublon — et les quatre totaux ont pour somme le nombre de lignes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { mockAuthSession } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/transaction-auto-tag", () => ({ applyAutoTag: vi.fn().mockResolvedValue(null) }))

import { importBankStatement, type ImportRow } from "./bank"

const ACCOUNT_ID = "clh3x2z4k0001qh8g7z1y2v3t"
const SOCIETY_ID = "society-1"

describe("importBankStatement — sort de chaque ligne (A237)", () => {
  beforeEach(() => {
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([])
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { banque: ["write"] })
    prismaMock.bankAccount.findFirst.mockResolvedValue({ id: ACCOUNT_ID } as never)
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { transactionDate: new Date("2026-02-10T00:00:00Z"), amount: 50, label: "DEJA LA", reference: "stable-1", externalId: "stable-1", importBatch: "csv-import-1" },
    ] as never)
    prismaMock.bankTransaction.createMany.mockImplementation((async (args: { data: unknown[] }) => ({
      count: args.data.length,
    })) as never)
    prismaMock.bankAccount.findUniqueOrThrow.mockResolvedValue({ initialBalance: 0 } as never)
    prismaMock.bankTransaction.aggregate.mockResolvedValue({ _sum: { amount: 0 } } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)
  })

  it("importées + rejetées + ignorées + doublons = lignes du fichier, avec motifs", async () => {
    const rows: ImportRow[] = [
      { transactionDate: "2026-02-05", amount: -125, label: "VIR LOYER", line: 2 },
      { transactionDate: "2026-02-06", amount: null, label: "FRAIS", line: 3, amountError: "montant « 12x34 » illisible" },
      { transactionDate: "", amount: null, label: "", line: 4 },
      { transactionDate: "2026-02-07", amount: 0, label: "ANNULATION", line: 5 },
      { transactionDate: "", amount: -292.1, label: "Total des opérations", line: 6 },
      { transactionDate: "2026-02-10", amount: 50, label: "DEJA LA", reference: "stable-1", line: 7 },
      { transactionDate: "2026-02-08", amount: 30, label: "", line: 8 },
    ]
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, rows)
    expect(r.success).toBe(true)
    const d = r.data!
    expect(d).toMatchObject({ totalRows: 7, imported: 1, skipped: 3, ignored: 2, duplicates: 1 })
    expect(d.imported + d.skipped + d.ignored + d.duplicates).toBe(d.totalRows)
    expect(d.rejected.map((x) => x.reason)).toEqual([
      "Ligne 3 : montant « 12x34 » illisible.",
      expect.stringContaining("Ligne 5 : montant nul"),
      "Ligne 8 : libellé absent.",
    ])
    expect(d.ignoredRows.map((x) => x.reason)).toEqual([
      "Ligne 4 : ligne vide.",
      expect.stringContaining("Ligne 6 : ligne de total"),
    ])
    // Aucun montant nul ou illisible n'est écrit.
    const written = prismaMock.bankTransaction.createMany.mock.calls.flatMap((c) => (c[0] as { data: Array<{ amount: number }> }).data)
    expect(written.map((w) => w.amount)).toEqual([-125])
  })
})
