import { buildMembership } from "@/test/factories";
import { beforeEach, describe, it, expect, vi } from "vitest"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import { prismaMock } from "@/test/mocks/prisma"
import { UserRole } from "@/generated/prisma/client"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({
  createAuditLog: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@/lib/encryption", () => ({
  encrypt: vi.fn((v: string) => `encrypted_${v}`),
  decrypt: vi.fn((v: string) => v.replace("encrypted_", "")),
}))
vi.mock("@/lib/transaction-auto-tag", () => ({
  applyAutoTag: vi.fn().mockResolvedValue(null),
}))

const VALID_CUID = "clh3x2z4k0000qh8g7z1y2v3t"
const ACCOUNT_ID = "clh3x2z4k0001qh8g7z1y2v3t"
const SOCIETY_ID = "society-1"

import {
  createBankAccount,
  updateBankAccount,
  getBankAccounts,
  getBankAccountById,
  getBankAccountSummaryById,
  createBankTransaction,
  recalculateBankBalance,
  correctBankBalance,
  importBankStatement,
  type ImportRow,
} from "./bank"
import { encrypt } from "@/lib/encryption"
import { createAuditLog } from "@/lib/audit"

// ─── createBankAccount ──────────────────────────────────────────────────────

describe("createBankAccount", () => {
  const validInput = {
    bankName: "BNP Paribas",
    accountName: "Compte principal",
    iban: "FR7630006000011234567890189",
    initialBalance: 5000,
  }

  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await createBankAccount(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE (min COMPTABLE requis)", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await createBankAccount(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si bankName vide", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await createBankAccount(SOCIETY_ID, { ...validInput, bankName: "" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("banque")
  })

  it("erreur si accountName vide", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await createBankAccount(SOCIETY_ID, { ...validInput, accountName: "" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("compte")
  })

  it("erreur si IBAN trop court (< 15 chars)", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await createBankAccount(SOCIETY_ID, { ...validInput, iban: "FR76300" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("IBAN")
  })

  it("erreur si IBAN trop long (> 34 chars)", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await createBankAccount(SOCIETY_ID, {
      ...validInput,
      iban: "FR76300060000112345678901890000000000",
    })
    expect(r.success).toBe(false)
    expect(r.error).toContain("IBAN")
  })

  it("chiffre l'IBAN avant persistence", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.create.mockResolvedValue({ id: "ba-1" } as never)

    await createBankAccount(SOCIETY_ID, validInput)

    expect(encrypt).toHaveBeenCalledWith("FR7630006000011234567890189")
    expect(prismaMock.bankAccount.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ibanEncrypted: "encrypted_FR7630006000011234567890189",
        }),
      })
    )
  })

  it("initialise currentBalance au meme montant que initialBalance", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.create.mockResolvedValue({ id: "ba-1" } as never)

    await createBankAccount(SOCIETY_ID, validInput)

    expect(prismaMock.bankAccount.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          initialBalance: 5000,
          currentBalance: 5000,
        }),
      })
    )
  })

  it("succes avec creation et audit log", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.create.mockResolvedValue({ id: "ba-1" } as never)

    const r = await createBankAccount(SOCIETY_ID, validInput)

    expect(r.success).toBe(true)
    expect(r.data).toEqual({ id: "ba-1" })
    expect(prismaMock.bankAccount.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          societyId: SOCIETY_ID,
          bankName: "BNP Paribas",
          accountName: "Compte principal",
        }),
      })
    )
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE",
        entity: "BankAccount",
        entityId: "ba-1",
        details: expect.objectContaining({
          bankName: "BNP Paribas",
          accountName: "Compte principal",
        }),
      })
    )
  })

  it("normalise l'IBAN (supprime espaces, majuscules)", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.create.mockResolvedValue({ id: "ba-2" } as never)

    await createBankAccount(SOCIETY_ID, {
      ...validInput,
      iban: "fr76 3000 6000 0112 3456 7890 189",
    })

    // Zod transform removes spaces and uppercases
    expect(encrypt).toHaveBeenCalledWith("FR7630006000011234567890189")
  })

  it("retourne une erreur générique si la BDD échoue dans createBankAccount", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.create.mockRejectedValue(new Error("DB connection lost"))
    const r = await createBankAccount(SOCIETY_ID, validInput)
    expect(r).toEqual({ success: false, error: "Erreur lors de la création du compte" })
  })
})

// ─── updateBankAccount ──────────────────────────────────────────────────────

describe("updateBankAccount", () => {
  const validInput = { id: VALID_CUID, bankName: "Societe Generale" }

  it("erreur si id invalide (non-CUID)", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await updateBankAccount(SOCIETY_ID, { id: "not-a-cuid", bankName: "Test" })
    expect(r.success).toBe(false)
  })

  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await updateBankAccount(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await updateBankAccount(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("un COMPTABLE ne peut pas archiver ou réactiver le compte via isActive", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({ id: VALID_CUID, isActive: true } as never)

    const r = await updateBankAccount(SOCIETY_ID, { id: VALID_CUID, isActive: false })
    expect(r).toEqual({ success: false, error: "Permissions insuffisantes pour cette action" })
    expect(prismaMock.bankAccount.update).not.toHaveBeenCalled()
  })

  it("un COMPTABLE peut modifier le compte si isActive est inchangé", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({ id: VALID_CUID, isActive: true } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)

    const r = await updateBankAccount(SOCIETY_ID, { id: VALID_CUID, bankName: "LCL", isActive: true })
    expect(r.success).toBe(true)
  })

  it("un gestionnaire sans écriture bancaire ne modifie aucun compte", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const result = await updateBankAccount(SOCIETY_ID, validInput)
    expect(result.success).toBe(false)
    expect(prismaMock.bankAccount.update).not.toHaveBeenCalled()
  })

  it("un GESTIONNAIRE avec écriture bancaire peut archiver le compte via isActive", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { banque: ["write"] })
    prismaMock.bankAccount.findFirst.mockResolvedValue({ id: VALID_CUID, isActive: true } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)

    const r = await updateBankAccount(SOCIETY_ID, { id: VALID_CUID, isActive: false })
    expect(r.success).toBe(true)
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith({
      where: { id: VALID_CUID },
      data: { isActive: false },
    })
  })

  it("erreur si compte introuvable", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue(null)

    const r = await updateBankAccount(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Compte introuvable")
  })

  it("succes avec mise a jour et audit log", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: VALID_CUID,
      societyId: SOCIETY_ID,
    } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)

    const r = await updateBankAccount(SOCIETY_ID, validInput)

    expect(r.success).toBe(true)
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: VALID_CUID },
        data: expect.objectContaining({ bankName: "Societe Generale" }),
      })
    )
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        entity: "BankAccount",
        entityId: VALID_CUID,
      })
    )
  })

  it("retourne une erreur générique si la BDD échoue dans updateBankAccount", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockRejectedValue(new Error("DB connection lost"))
    const r = await updateBankAccount(SOCIETY_ID, validInput)
    expect(r).toEqual({ success: false, error: "Erreur lors de la mise à jour" })
  })
})

// ─── getBankAccounts ────────────────────────────────────────────────────────

describe("getBankAccounts", () => {
  it("respecte la restriction du module malgré un rôle suffisant", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership("GESTIONNAIRE", {
      societyId: SOCIETY_ID, modulePermissions: { banque: [] },
    }));
    expect(await getBankAccounts(SOCIETY_ID)).toEqual([]);
    expect(prismaMock.bankAccount.findMany).not.toHaveBeenCalled();
  });

  it("retourne tableau vide si non authentifie", async () => {
    mockUnauthenticated()
    const r = await getBankAccounts(SOCIETY_ID)
    expect(r).toEqual([])
  })

  it("retourne les comptes avec IBAN masque", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findMany.mockResolvedValue([
      {
        id: "ba-1",
        societyId: SOCIETY_ID,
        bankName: "BNP",
        accountName: "Compte",
        ibanEncrypted: "encrypted_FR7630006000011234567890189",
        _count: { transactions: 5 },
      },
    ] as never)

    const r = await getBankAccounts(SOCIETY_ID)

    expect(r).toHaveLength(1)
    expect(r[0].ibanMasked).toBe("FR76 **** **** 0189")
    // Le chiffré ne part jamais au navigateur (revue de sécurité du 20/12/2026).
    expect(r[0]).not.toHaveProperty("ibanEncrypted")
    expect(r[0].bankName).toBe("BNP")
  })

  it("retourne IBAN masque '****' si dechiffrement echoue", async () => {
    mockAuthSession(UserRole.LECTURE)
    // Mock decrypt to throw for this test
    const { decrypt } = await import("@/lib/encryption")
    vi.mocked(decrypt).mockImplementationOnce(() => {
      throw new Error("decryption failed")
    })
    prismaMock.bankAccount.findMany.mockResolvedValue([
      {
        id: "ba-2",
        ibanEncrypted: "corrupted_data",
        _count: { transactions: 0 },
      },
    ] as never)

    const r = await getBankAccounts(SOCIETY_ID)

    expect(r).toHaveLength(1)
    expect(r[0].ibanMasked).toBe("****")
  })

  it("normalise les soldes nulls d anciens comptes bancaires", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findMany.mockResolvedValue([
      {
        id: "ba-legacy",
        societyId: SOCIETY_ID,
        bankName: "BNP",
        accountName: "Compte legacy",
        ibanEncrypted: "encrypted_FR7630006000011234567890189",
        initialBalance: null,
        currentBalance: null,
        _count: { transactions: 0 },
      },
    ] as never)

    const r = await getBankAccounts(SOCIETY_ID)

    expect(r[0].initialBalance).toBe(0)
    expect(r[0].currentBalance).toBe(0)
  })
})

// ─── getBankAccountById ─────────────────────────────────────────────────────

describe("getBankAccountById", () => {
  it("retourne null si non authentifie", async () => {
    mockUnauthenticated()
    const r = await getBankAccountById(SOCIETY_ID, "ba-1")
    expect(r).toBeNull()
  })

  it("retourne null si compte introuvable", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findFirst.mockResolvedValue(null as never)
    prismaMock.bankTransaction.count.mockResolvedValue(0 as never)

    const r = await getBankAccountById(SOCIETY_ID, "ba-nonexistent")
    expect(r).toBeNull()
  })

  it("succes avec IBAN dechiffre et unreconciledCount", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: "ba-1",
      societyId: SOCIETY_ID,
      ibanEncrypted: "encrypted_FR7630006000011234567890189",
      transactions: [],
      connection: null,
      _count: { transactions: 10 },
    } as never)
    prismaMock.bankTransaction.count.mockResolvedValue(3 as never)

    const r = await getBankAccountById(SOCIETY_ID, "ba-1")

    expect(r).not.toBeNull()
    expect(r!.ibanMasked).toBe("FR76 **** **** 0189")
    expect(r!.unreconciledCount).toBe(3)
  })

  it("limite le nombre de transactions chargees pour eviter un rendu serveur trop long", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: "ba-1",
      societyId: SOCIETY_ID,
      ibanEncrypted: "encrypted_FR7630006000011234567890189",
      initialBalance: 0,
      currentBalance: 0,
      transactions: [],
      connection: null,
      _count: { transactions: 1200 },
    } as never)
    prismaMock.bankTransaction.count.mockResolvedValue(0 as never)

    await getBankAccountById(SOCIETY_ID, "ba-1")

    expect(prismaMock.bankAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          transactions: expect.objectContaining({
            take: 250,
          }),
        }),
      })
    )
  })

  it("ne selectionne pas journalEntryId sur la fiche banque pour rester compatible avec les bases non migrees", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: "ba-1",
      societyId: SOCIETY_ID,
      ibanEncrypted: "encrypted_FR7630006000011234567890189",
      initialBalance: 0,
      currentBalance: 0,
      transactions: [],
      connection: null,
      _count: { transactions: 0 },
    } as never)
    prismaMock.bankTransaction.count.mockResolvedValue(0 as never)

    await getBankAccountById(SOCIETY_ID, "ba-1")

    const query = prismaMock.bankAccount.findFirst.mock.calls[0]?.[0] as {
      include?: { transactions?: { select?: Record<string, boolean> } };
    };

    expect(query.include?.transactions?.select).toEqual({
      id: true,
      transactionDate: true,
      amount: true,
      label: true,
      reference: true,
      category: true,
      isReconciled: true,
    })
    expect(query.include?.transactions?.select).not.toHaveProperty("journalEntryId")
  })

  it("charge les 30 derniers jours par defaut quand aucune periode n'est choisie", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: "ba-1",
      societyId: SOCIETY_ID,
      ibanEncrypted: "encrypted_FR7630006000011234567890189",
      initialBalance: 0,
      currentBalance: 0,
      transactions: [],
      connection: null,
      _count: { transactions: 10 },
    } as never)
    prismaMock.bankTransaction.count.mockResolvedValue(0 as never)

    await getBankAccountById(SOCIETY_ID, "ba-1")

    expect(prismaMock.bankAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          transactions: expect.objectContaining({
            where: expect.objectContaining({
              transactionDate: expect.objectContaining({ gte: expect.any(Date) }),
            }),
          }),
        }),
      })
    )
  })

  it("filtre les transactions sur le mois choisi", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: "ba-1",
      societyId: SOCIETY_ID,
      ibanEncrypted: "encrypted_FR7630006000011234567890189",
      initialBalance: 0,
      currentBalance: 0,
      transactions: [],
      connection: null,
      _count: { transactions: 10 },
    } as never)
    prismaMock.bankTransaction.count.mockResolvedValue(0 as never)

    await getBankAccountById(SOCIETY_ID, "ba-1", { period: "month", month: "2026-04" })

    expect(prismaMock.bankAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          transactions: expect.objectContaining({
            where: expect.objectContaining({
              transactionDate: expect.objectContaining({
                gte: new Date("2026-04-01T00:00:00.000Z"),
                lte: new Date("2026-04-30T23:59:59.999Z"),
              }),
            }),
          }),
        }),
      })
    )
  })

  it("normalise les soldes et montants nulls d anciennes données bancaires", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: "ba-legacy",
      societyId: SOCIETY_ID,
      ibanEncrypted: "encrypted_FR7630006000011234567890189",
      initialBalance: null,
      currentBalance: null,
      transactions: [
        {
          id: "tx-legacy",
          transactionDate: new Date("2026-01-10"),
          amount: null,
          label: "Transaction legacy",
          reference: null,
          category: null,
          isReconciled: null,
        },
      ],
      connection: null,
      _count: { transactions: 1 },
    } as never)
    prismaMock.bankTransaction.count.mockResolvedValue(1 as never)

    const r = await getBankAccountById(SOCIETY_ID, "ba-legacy")

    expect(r).not.toBeNull()
    expect(r!.initialBalance).toBe(0)
    expect(r!.currentBalance).toBe(0)
    expect(r!.transactions[0].amount).toBe(0)
    expect(r!.transactions[0].isReconciled).toBe(false)
  })
})

// ─── getBankAccountSummaryById ──────────────────────────────────────────────

describe("getBankAccountSummaryById", () => {
  it("retourne null si non authentifie", async () => {
    mockUnauthenticated()
    const r = await getBankAccountSummaryById(SOCIETY_ID, "ba-1")
    expect(r).toBeNull()
  })

  it("charge uniquement les champs utiles au header de rapprochement", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: "ba-1",
      bankName: "BNP Paribas",
      accountName: "Compte principal",
    } as never)

    const r = await getBankAccountSummaryById(SOCIETY_ID, "ba-1")

    expect(r).toEqual({
      id: "ba-1",
      bankName: "BNP Paribas",
      accountName: "Compte principal",
    })
    expect(prismaMock.bankAccount.findFirst).toHaveBeenCalledWith({
      where: { id: "ba-1", societyId: SOCIETY_ID },
      select: {
        id: true,
        bankName: true,
        accountName: true,
      },
    })
  })
})

// ─── createBankTransaction ──────────────────────────────────────────────────

describe("createBankTransaction", () => {
  const validInput = {
    bankAccountId: VALID_CUID,
    transactionDate: "2026-03-15",
    amount: -150.5,
    label: "Taxe fonciere",
    reference: "TF-2026",
    category: "IMPOT",
  }

  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await createBankTransaction(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await createBankTransaction(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si label vide", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await createBankTransaction(SOCIETY_ID, { ...validInput, label: "" })
    expect(r.success).toBe(false)
    expect(r.error).toContain("libellé")
  })

  it("erreur si transactionDate vide", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await createBankTransaction(SOCIETY_ID, {
      ...validInput,
      transactionDate: "",
    })
    expect(r.success).toBe(false)
  })

  it("erreur si compte introuvable", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue(null)

    const r = await createBankTransaction(SOCIETY_ID, validInput)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Compte introuvable")
  })

  it("succes avec creation, increment du solde et audit log", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: VALID_CUID,
      societyId: SOCIETY_ID,
    } as never)
    prismaMock.bankTransaction.create.mockResolvedValue({ id: "tx-1" } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)

    const r = await createBankTransaction(SOCIETY_ID, validInput)

    expect(r.success).toBe(true)
    expect(r.data).toEqual({ id: "tx-1" })

    // Verify transaction creation
    expect(prismaMock.bankTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          bankAccountId: VALID_CUID,
          amount: -150.5,
          label: "Taxe fonciere",
          reference: "TF-2026",
          category: "IMPOT",
        }),
      })
    )

    // Verify balance update via increment
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: VALID_CUID },
        data: { currentBalance: { increment: -150.5 } },
      })
    )

    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE",
        entity: "BankTransaction",
        entityId: "tx-1",
        details: expect.objectContaining({ amount: -150.5, label: "Taxe fonciere" }),
      })
    )
  })

  it("gere reference et category null", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: VALID_CUID,
      societyId: SOCIETY_ID,
    } as never)
    prismaMock.bankTransaction.create.mockResolvedValue({ id: "tx-2" } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)

    const r = await createBankTransaction(SOCIETY_ID, {
      bankAccountId: VALID_CUID,
      transactionDate: "2026-01-01",
      amount: 1000,
      label: "Virement loyer",
    })

    expect(r.success).toBe(true)
    expect(prismaMock.bankTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reference: null,
          category: null,
        }),
      })
    )
  })

  it("retourne une erreur générique si la BDD échoue dans createBankTransaction", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockRejectedValue(new Error("DB connection lost"))
    const r = await createBankTransaction(SOCIETY_ID, validInput)
    expect(r).toEqual({ success: false, error: "Erreur lors de la création de la transaction" })
  })
})

// ─── recalculateBankBalance ─────────────────────────────────────────────────

describe("recalculateBankBalance", () => {
  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await recalculateBankBalance(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await recalculateBankBalance(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si compte introuvable", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue(null)

    const r = await recalculateBankBalance(SOCIETY_ID, VALID_CUID)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Compte introuvable")
  })

  it("recalcule le solde = initialBalance + sum(transactions)", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: VALID_CUID,
      initialBalance: 10000,
      currentBalance: 9999, // stale value
    } as never)
    prismaMock.bankTransaction.aggregate.mockResolvedValue({
      _sum: { amount: -2500 },
    } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)

    const r = await recalculateBankBalance(SOCIETY_ID, VALID_CUID)

    expect(r.success).toBe(true)
    expect(r.data).toEqual({ newBalance: 7500 })
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: VALID_CUID },
        data: { currentBalance: 7500 },
      })
    )
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        entity: "BankAccount",
        details: expect.objectContaining({
          action: "recalculate_balance",
          oldBalance: 9999,
          newBalance: 7500,
        }),
      })
    )
  })

  it("gere le cas sans transactions (sum null)", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: VALID_CUID,
      initialBalance: 5000,
      currentBalance: 5000,
    } as never)
    prismaMock.bankTransaction.aggregate.mockResolvedValue({
      _sum: { amount: null },
    } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)

    const r = await recalculateBankBalance(SOCIETY_ID, VALID_CUID)

    expect(r.success).toBe(true)
    expect(r.data).toEqual({ newBalance: 5000 })
  })

  it("retourne une erreur générique si la BDD échoue dans recalculateBankBalance", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    prismaMock.bankAccount.findFirst.mockRejectedValue(new Error("DB connection lost"))
    const r = await recalculateBankBalance(SOCIETY_ID, VALID_CUID)
    expect(r).toEqual({ success: false, error: "Erreur lors du recalcul du solde" })
  })
})

// ─── correctBankBalance ─────────────────────────────────────────────────────

describe("correctBankBalance", () => {
  it("erreur si non authentifie", async () => {
    mockUnauthenticated()
    const r = await correctBankBalance(SOCIETY_ID, VALID_CUID, 10000)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Non authentifié")
  })

  it("erreur si role GESTIONNAIRE (min ADMIN_SOCIETE requis)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await correctBankBalance(SOCIETY_ID, VALID_CUID, 10000)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si role COMPTABLE", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await correctBankBalance(SOCIETY_ID, VALID_CUID, 10000)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Permissions insuffisantes pour cette action")
  })

  it("erreur si compte introuvable", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.bankAccount.findFirst.mockResolvedValue(null)

    const r = await correctBankBalance(SOCIETY_ID, VALID_CUID, 10000)
    expect(r.success).toBe(false)
    expect(r.error).toBe("Compte introuvable")
  })

  it("ajuste initialBalance pour atteindre le solde cible", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: VALID_CUID,
      initialBalance: 5000,
      currentBalance: 7500,
    } as never)
    prismaMock.bankTransaction.aggregate.mockResolvedValue({
      _sum: { amount: 2500 },
    } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)

    // Target: 12000, txSum: 2500 => newInitialBalance = 12000 - 2500 = 9500
    const r = await correctBankBalance(SOCIETY_ID, VALID_CUID, 12000)

    expect(r.success).toBe(true)
    expect(r.data).toEqual({ newBalance: 12000 })
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: VALID_CUID },
        data: { initialBalance: 9500, currentBalance: 12000 },
      })
    )
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        entity: "BankAccount",
        details: expect.objectContaining({
          action: "correct_balance",
          oldBalance: 7500,
          newBalance: 12000,
          oldInitialBalance: 5000,
          newInitialBalance: 9500,
        }),
      })
    )
  })

  it("gere le cas sans transactions (sum null)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.bankAccount.findFirst.mockResolvedValue({
      id: VALID_CUID,
      initialBalance: 0,
      currentBalance: 0,
    } as never)
    prismaMock.bankTransaction.aggregate.mockResolvedValue({
      _sum: { amount: null },
    } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)

    // Target: 3000, txSum: 0 => newInitialBalance = 3000
    const r = await correctBankBalance(SOCIETY_ID, VALID_CUID, 3000)

    expect(r.success).toBe(true)
    expect(r.data).toEqual({ newBalance: 3000 })
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { initialBalance: 3000, currentBalance: 3000 },
      })
    )
  })

  it("retourne une erreur générique si la BDD échoue dans correctBankBalance", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.bankAccount.findFirst.mockRejectedValue(new Error("DB connection lost"))
    const r = await correctBankBalance(SOCIETY_ID, VALID_CUID, 10000)
    expect(r).toEqual({ success: false, error: "Erreur lors de la correction du solde" })
  })
})

// ─── importBankStatement ────────────────────────────────────────────────────

const validRows: ImportRow[] = [
  { transactionDate: "2025-01-15", amount: -500, label: "Virement loyer" },
  { transactionDate: "2025-01-20", amount: 1000, label: "Remboursement caution" },
]

describe("importBankStatement", () => {
  beforeEach(() => {
    prismaMock.transactionAutoTag.findMany.mockResolvedValue([])
    mockAuthSession(UserRole.GESTIONNAIRE, undefined, { banque: ["write"] })
    prismaMock.bankAccount.findFirst.mockResolvedValue({ id: ACCOUNT_ID } as never)
    prismaMock.bankTransaction.findMany.mockResolvedValue([])
    prismaMock.bankTransaction.createMany.mockImplementation((async (args: { data: unknown[] }) => ({
      count: args.data.length,
    })) as never)
    prismaMock.bankAccount.findUniqueOrThrow.mockResolvedValue({ initialBalance: 0 } as never)
    prismaMock.bankTransaction.aggregate.mockResolvedValue({ _sum: { amount: 500 } } as never)
    prismaMock.bankAccount.update.mockResolvedValue({} as never)
  })

  function createdRows(): Array<{ transactionDate: Date; amount: number; label: string; externalId: string | null }> {
    return prismaMock.bankTransaction.createMany.mock.calls.flatMap(
      (call) => (call[0] as { data: never[] }).data
    )
  }

  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, validRows)
    expect(r.success).toBe(false)
  })

  it("erreur si aucune ligne à importer", async () => {
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [])
    expect(r.success).toBe(false)
    expect(r.error).toContain("Aucune ligne")
  })

  it("erreur si trop de lignes (> 2000)", async () => {
    const rows = Array.from({ length: 2001 }, (_, i) => ({
      transactionDate: "2025-01-15",
      amount: -100,
      label: `Transaction ${i}`,
    }))
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, rows)
    expect(r.success).toBe(false)
    expect(r.error).toContain("2000 lignes")
  })

  it("erreur si le compte est introuvable", async () => {
    prismaMock.bankAccount.findFirst.mockResolvedValue(null as never)
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, validRows)
    expect(r.success).toBe(false)
    expect(r.error).toContain("introuvable")
  })

  it("erreur si aucune date valide dans le fichier", async () => {
    const badRows: ImportRow[] = [{ transactionDate: "not-a-date", amount: -100, label: "Test" }]
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, badRows)
    expect(r.success).toBe(false)
    expect(r.error).toContain("date valide")
  })

  it("importe les transactions et met à jour le solde", async () => {
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, validRows)
    expect(r.success).toBe(true)
    expect(r.data?.imported).toBe(2)
    expect(r.data?.skipped).toBe(0)
    expect(r.data?.duplicates).toBe(0)
    expect(createdRows()).toHaveLength(2)
    // Solde recalculé (solde initial + somme des opérations), dans la transaction du lot
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ACCOUNT_ID },
        data: { currentBalance: 500 },
      })
    )
  })

  it("suspend les opérations sans identifiant malgré une empreinte identique", async () => {
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        transactionDate: new Date("2025-01-15"),
        amount: -500,
        label: "Virement loyer",
        externalId: null,
      },
    ] as never)

    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "2025-01-15", amount: -500, label: "Virement loyer" },
    ])
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/doublon possible/)
    expect(createdRows()).toHaveLength(0)
    expect(prismaMock.bankAccount.update).not.toHaveBeenCalled()
  })

  it("saute les lignes avec des données invalides (label vide)", async () => {
    const mixedRows: ImportRow[] = [
      { transactionDate: "2025-01-15", amount: -500, label: "Virement loyer" },
      { transactionDate: "2025-01-16", amount: 0, label: "" },
    ]
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, mixedRows)
    expect(r.success).toBe(true)
    expect(r.data?.imported).toBe(1)
    expect(r.data?.skipped).toBe(1)
  })

  it("déduplique par référence externe", async () => {
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        transactionDate: new Date("2025-01-15"),
        amount: -500,
        label: "Virement loyer",
        externalId: "REF-123",
      },
    ] as never)

    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "2025-01-15", amount: -500, label: "Virement loyer", reference: "REF-123" },
    ])
    expect(r.success).toBe(true)
    expect(r.data?.duplicates).toBe(1)
    expect(r.data?.imported).toBe(0)
  })

  it("tolérance ±1 jour : suspend et signale « doublon possible » (jamais de rejet silencieux)", async () => {
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        transactionDate: new Date("2025-01-14"),
        amount: -500,
        label: "Virement loyer",
        externalId: null,
      },
    ] as never)

    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "2025-01-15", amount: -500, label: "Virement loyer", line: 7 },
    ])
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/doublon possible/)
    expect(createdRows()).toHaveLength(0)
    expect(prismaMock.bankAccount.update).not.toHaveBeenCalled()
  })

  it("accepte les dates au format français (dd/MM/yyyy)", async () => {
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "15/01/2025", amount: -500, label: "Virement loyer" },
    ])
    expect(r.success).toBe(true)
    expect(r.data?.imported).toBe(1)
  })

  it("retourne une erreur si rôle insuffisant pour importBankStatement", async () => {
    mockAuthSession(UserRole.LECTURE)
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, validRows)
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/insuffisantes|refus/i)
  })

  it("retourne une erreur générique si la BDD échoue dans importBankStatement", async () => {
    prismaMock.bankAccount.findFirst.mockRejectedValue(new Error("DB connection lost"))
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, validRows)
    expect(r).toEqual({ success: false, error: "Erreur lors de l'import du relevé" })
  })

  it("ajoute la référence au set si la ligne importée a une référence (branche if(row.reference))", async () => {
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "2025-01-15", amount: -500, label: "Virement loyer", reference: "REF-NEW-001" },
    ])
    expect(r.success).toBe(true)
    expect(r.data?.imported).toBe(1)
  })

  it("saute une ligne avec transactionDate vide (parseFlexDate retourne null)", async () => {
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "", amount: -500, label: "Virement loyer" },
      { transactionDate: "2025-01-15", amount: -200, label: "EDF" },
    ])
    expect(r.success).toBe(true)
    expect(r.data?.imported).toBe(1)
    expect(r.data?.skipped).toBe(1)
  })

  it("saute une ligne avec date ISO invalide (ex: mois 13) → B44 arm0 L554", async () => {
    // "2024-13-01" passe le regex ISO mais new Date("2024-13-01") = Invalid Date → null → skipped
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "2025-01-15", amount: -200, label: "EDF" },
      { transactionDate: "2024-13-01", amount: -100, label: "Invalid date row" },
    ])
    expect(r.success).toBe(true)
    expect(r.data?.imported).toBe(1)
    expect(r.data?.skipped).toBe(1)
  })


  // ── Audit A29 : faux doublons à ±1 jour ────────────────────────────────
  it("A29 — deux virements aux références différentes à un jour d'écart ne sont pas des doublons", async () => {
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        transactionDate: new Date(2026, 1, 1),
        amount: 750,
        label: "VIR LOYER",
        reference: "A1",
        externalId: "A1",
        importBatch: "csv-import-1",
      },
    ] as never)

    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "02/02/2026", amount: 750, label: "VIR LOYER", reference: "B2" },
    ])
    expect(r.success).toBe(true)
    expect(r.data?.imported).toBe(1)
    expect(r.data?.duplicates).toBe(0)
    expect(r.data?.possibleDuplicateCount).toBe(0)
    expect(createdRows()).toEqual([
      expect.objectContaining({ amount: 750, label: "VIR LOYER", externalId: "B2" }),
    ])
  })

  it("A29 — les deux virements dans le même fichier sont tous deux importés", async () => {
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "01/02/2026", amount: 750, label: "VIR LOYER", reference: "A1" },
      { transactionDate: "02/02/2026", amount: 750, label: "VIR LOYER", reference: "B2" },
    ])
    expect(r.data?.imported).toBe(2)
    expect(r.data?.duplicates).toBe(0)
  })

  it("A29 — un vrai doublon (même date, montant, libellé et référence) reste écarté", async () => {
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        transactionDate: new Date(2026, 1, 1),
        amount: 750,
        label: "VIR LOYER",
        reference: "A1",
        externalId: "A1",
        importBatch: "csv-import-1",
      },
    ] as never)
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "01/02/2026", amount: 750, label: "VIR LOYER", reference: "A1" },
    ])
    expect(r.data?.imported).toBe(0)
    expect(r.data?.duplicates).toBe(1)
  })

  // ── Audit A30 : import interrompu puis relancé ─────────────────────────
  it("A30 — la reprise d'un import interrompu donne le solde juste (950 € et non 200 €)", async () => {
    // Base simulée : la 1re tentative a écrit le virement de 750 € puis s'est
    // interrompue avant la mise à jour du solde (solde resté à 0 €).
    const store: Array<{ transactionDate: Date; amount: number; label: string; reference: string | null; externalId: string | null; importBatch: string | null }> = [
      { transactionDate: new Date(2026, 1, 1), amount: 750, label: "VIR LOYER", reference: "A1", externalId: "A1", importBatch: "csv-import-1" },
    ]
    prismaMock.bankTransaction.findMany.mockImplementation((async () => store.map((t) => ({ ...t }))) as never)
    prismaMock.bankTransaction.createMany.mockImplementation((async (args: { data: typeof store }) => {
      store.push(...args.data)
      return { count: args.data.length }
    }) as never)
    prismaMock.bankTransaction.aggregate.mockImplementation((async () => ({
      _sum: { amount: store.reduce((s, t) => s + t.amount, 0) },
    })) as never)

    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "01/02/2026", amount: 750, label: "VIR LOYER", reference: "A1" },
      { transactionDate: "05/02/2026", amount: 200, label: "VIR CAUTION", reference: "C3" },
    ])
    expect(r.data?.imported).toBe(1)
    expect(r.data?.duplicates).toBe(1)
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith({
      where: { id: ACCOUNT_ID },
      data: { currentBalance: 950 },
    })
  })

  it("A30 — compte relié à la banque : solde incrémenté du lot dans la transaction, jamais recalculé", async () => {
    prismaMock.bankAccount.findFirst.mockResolvedValue({ id: ACCOUNT_ID, powensAccountId: "pw-1" } as never)
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "01/02/2026", amount: 750, label: "VIR LOYER", reference: "A1" },
      { transactionDate: "05/02/2026", amount: 200, label: "VIR CAUTION", reference: "C3" },
    ])
    expect(r.data?.imported).toBe(2)
    expect(prismaMock.bankTransaction.aggregate).not.toHaveBeenCalled()
    expect(prismaMock.bankAccount.update).toHaveBeenCalledWith({
      where: { id: ACCOUNT_ID },
      data: { currentBalance: { increment: 950 } },
    })
  })

  it("A30 — compte relié : un lot interrompu n'écrit ni opérations ni solde, la reprise complète", async () => {
    prismaMock.bankAccount.findFirst.mockResolvedValue({ id: ACCOUNT_ID, connectionId: "cx-1" } as never)
    // Base simulée avec transaction réelle : le lot échoue avant validation, rien n'est conservé.
    const store: Array<{ transactionDate: Date; amount: number; label: string; reference: string | null; externalId: string | null; importBatch: string | null }> = []
    let balance = 0
    let failNextLot = true
    prismaMock.bankTransaction.findMany.mockImplementation((async () => store.map((t) => ({ ...t }))) as never)
    prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
      const pending: typeof store = []
      let pendingDelta = 0
      const tx = {
        transactionAutoTag: prismaMock.transactionAutoTag,
        $queryRaw: prismaMock.$queryRaw,
        bankTransaction: {
          findMany: prismaMock.bankTransaction.findMany,
          createMany: async (args: { data: typeof store }) => {
            pending.push(...args.data)
            return { count: args.data.length }
          },
        },
        bankAccount: {
          findFirst: prismaMock.bankAccount.findFirst,
          update: async (args: { data: { currentBalance: { increment: number } } }) => {
            pendingDelta += args.data.currentBalance.increment
            if (failNextLot) {
              failNextLot = false
              return Promise.reject(new Error("connexion perdue"))
            }
            return {}
          },
        },
      }
      const out = await fn(tx)
      store.push(...pending)
      balance += pendingDelta
      return out
    }) as never)

    const rows: ImportRow[] = [
      { transactionDate: "01/02/2026", amount: 750, label: "VIR LOYER", reference: "A1" },
      { transactionDate: "05/02/2026", amount: 200, label: "VIR CAUTION", reference: "C3" },
    ]
    const first = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, rows)
    expect(first.success).toBe(false)
    expect(store).toHaveLength(0)
    expect(balance).toBe(0)

    const second = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, rows)
    expect(second.data?.imported).toBe(2)
    expect(balance).toBe(950)
  })

  it("A30 — insertion et solde dans une même transaction, par lots de 200", async () => {
    const rows: ImportRow[] = Array.from({ length: 450 }, (_, i) => ({
      transactionDate: "2026-02-10",
      amount: -1,
      label: `Opération ${i}`,
      reference: `R${i}`,
    }))
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, rows)
    expect(r.data?.imported).toBe(450)
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
    expect(prismaMock.bankTransaction.createMany).toHaveBeenCalledTimes(3)
    expect(prismaMock.bankAccount.update).toHaveBeenCalledTimes(1)
  })

  // ── Audit A31 : dates inexistantes ─────────────────────────────────────
  it("A31 — rejette le 31/02/2026 avec le numéro de ligne au lieu de l'enregistrer au 03/03/2026", async () => {
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "15/02/2026", amount: -80, label: "EDF", line: 2 },
      { transactionDate: "31/02/2026", amount: -120, label: "Assurance", line: 3 },
    ])
    expect(r.success).toBe(true)
    expect(r.data?.imported).toBe(1)
    expect(r.data?.skipped).toBe(1)
    expect(r.data?.rejected).toHaveLength(1)
    expect(r.data?.rejected[0].line).toBe(3)
    expect(r.data?.rejected[0].reason).toContain("Ligne 3")
    expect(r.data?.rejected[0].reason).toContain("31/02/2026")
    const months = createdRows().map((row) => row.transactionDate.getMonth())
    expect(months).toEqual([1])
  })

  it("A31 — rejette aussi une date ISO inexistante (2026-02-31)", async () => {
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "2026-02-15", amount: -80, label: "EDF" },
      { transactionDate: "2026-02-31", amount: -120, label: "Assurance" },
    ])
    expect(r.data?.imported).toBe(1)
    expect(r.data?.rejected[0].reason).toContain("Ligne 2")
  })

  it("A31 — fichier dont toutes les dates sont inexistantes : message avec la ligne", async () => {
    const r = await importBankStatement(SOCIETY_ID, ACCOUNT_ID, [
      { transactionDate: "30/02/2026", amount: -120, label: "Assurance", line: 2 },
    ])
    expect(r.success).toBe(false)
    expect(r.error).toContain("date valide")
    expect(r.error).toContain("Ligne 2")
  })

})
